import path from 'node:path';
import type { FactoryConfig, HarnessId } from '../config/factory-schema.js';
import type { Provider } from '../config/models-schema.js';
import type { Context } from '../context.js';
import { HARNESS_DEFINITIONS, detectHarnesses } from '../detect/harnesses.js';
import { installSkills, type InstallOptions, type InstallReport } from '../installer/skills.js';
import { failureText } from '../util/exec.js';
import { readIfExists, writeFileAtomic } from '../util/fs.js';
import { asNumber, asString, parseJsonObject, schemaFile } from './support.js';
import type { DispatchRequest, DispatchResult, HarnessAdapter, HarnessHealth } from './types.js';

interface Invocation {
  args: string[];
  input?: string;
}

interface Driver {
  invoke(request: DispatchRequest): Invocation;
  read(stdout: string): Omit<DispatchResult, 'status'> & { failed?: boolean };
}

/**
 * For command lines that take the prompt only as an argument: the prompt goes into a file inside
 * the checkout (ignored by git) and the argument points at it. Arguments have length limits and
 * Windows command shims drop everything after a line break.
 */
function promptPointer(request: DispatchRequest): string {
  const relative = `.factory/prompts/${request.role}.md`;
  writeFileAtomic(path.join(request.cwd, relative), request.prompt);
  return `Read the file ${relative} in this folder and follow its instructions exactly.`;
}

const plain = (stdout: string) => ({ reply: stdout.trim() });

/** Headless invocations. None of them disables an agent's own permission checks. */
const DRIVERS: Record<Exclude<HarnessId, 't3'>, Driver> = {
  claude: {
    invoke(request) {
      const commands = [['git', 'status'], ['git', 'diff'], ['git', 'log'], ['git', 'show'], ...request.allowedCommands];
      if (!request.readOnly) commands.push(['git', 'add'], ['git', 'commit']);
      return {
        args: [
          '--print',
          '--output-format', 'json',
          '--model', request.model.modelId,
          '--effort', request.model.effort,
          '--permission-mode', request.readOnly ? 'default' : 'acceptEdits',
          ...(request.outputSchema ? ['--json-schema', JSON.stringify(request.outputSchema)] : []),
          ...(request.readOnly ? ['--disallowedTools', 'Edit', 'Write', 'NotebookEdit'] : []),
          '--allowedTools', 'Read', 'Glob', 'Grep', ...commands.map((c) => `Bash(${c.join(' ')}:*)`),
        ],
        input: request.prompt,
      };
    },
    read(stdout) {
      const data = parseJsonObject(stdout);
      if (!data) return plain(stdout);
      const usage = (data.usage ?? {}) as Record<string, unknown>;
      return {
        reply: asString(data.result) ?? '',
        failed: data.is_error === true,
        ...(data.structured_output === undefined ? {} : { output: data.structured_output }),
        usage: {
          inputTokens: asNumber(usage.input_tokens) ?? 0,
          outputTokens: asNumber(usage.output_tokens) ?? 0,
          costUsd: asNumber(data.total_cost_usd) ?? 0,
        },
      };
    },
  },
  codex: {
    invoke: (request) => ({
      args: [
        'exec',
        '--cd', request.cwd,
        '--model', request.model.modelId,
        '--config', `model_reasoning_effort="${request.model.effort}"`,
        '--sandbox', request.readOnly ? 'read-only' : 'workspace-write',
        '--color', 'never',
        ...(request.outputSchema ? ['--output-schema', schemaFile(request.repoRoot, request.outputSchema)] : []),
        '-',
      ],
      input: request.prompt,
    }),
    // Codex writes progress to stderr and only the final message to stdout.
    read: plain,
  },
  antigravity: {
    invoke: (request) => ({
      args: [
        '--model', request.model.modelId,
        '--effort', request.model.effort,
        '--mode', request.readOnly ? 'plan' : 'accept-edits',
        '--output-format', 'json',
        ...(request.outputSchema ? ['--json-schema', schemaFile(request.repoRoot, request.outputSchema)] : []),
        '--print', promptPointer(request),
      ],
    }),
    read(stdout) {
      const data = parseJsonObject(stdout);
      if (!data) return plain(stdout);
      const usage = (data.usage ?? {}) as Record<string, unknown>;
      const error = asString(data.error);
      return {
        reply: asString(data.response) ?? '',
        failed: data.status !== undefined && data.status !== 'SUCCESS',
        ...(error ? { error } : {}),
        ...(data.structured_output === undefined ? {} : { output: data.structured_output }),
        usage: { inputTokens: asNumber(usage.input_tokens) ?? 0, outputTokens: asNumber(usage.output_tokens) ?? 0 },
      };
    },
  },
  // The headless profile prints only the final text. It documents no model, effort or read-only
  // flag, so DSH uses its own configured DeepSeek model and the factory checks for stray edits.
  dsh: {
    invoke: (request) => ({ args: ['--profile', 'headless', promptPointer(request)] }),
    read: plain,
  },
  cursor: {
    invoke: (request) => ({
      args: [
        '--print',
        '--output-format', 'json',
        '--model', request.model.modelId,
        ...(request.readOnly ? ['--mode', 'plan'] : ['--force']),
        promptPointer(request),
      ],
    }),
    read(stdout) {
      const data = parseJsonObject(stdout);
      return data ? { reply: asString(data.result) ?? '', failed: data.is_error === true } : plain(stdout);
    },
  },
};

const harnessFor = (provider: Provider): Exclude<HarnessId, 't3'> | undefined =>
  (Object.keys(DRIVERS) as Exclude<HarnessId, 't3'>[]).find((id) => HARNESS_DEFINITIONS[id].provider === provider);

/**
 * Starts each agent's own command line without a person. In skill-only mode it starts nothing: it
 * prints the prompt for the agent you already use and picks up the answer on the next run.
 */
export class StandaloneAgentAdapter implements HarnessAdapter {
  readonly mode: 'standalone' | 'skill-only';
  readonly managesWorktrees = false;

  constructor(
    private readonly ctx: Context,
    private readonly config: FactoryConfig['harness'],
  ) {
    this.mode = config.mode === 'skill-only' ? 'skill-only' : 'standalone';
  }

  async detect(): Promise<HarnessHealth> {
    if (this.mode === 'skill-only') return { ok: true, message: 'prompts are printed for your own agent' };
    const detected = detectHarnesses(this.ctx.which, this.ctx.home);
    const enabled = this.config.enabled.filter((id) => id !== 't3');
    if (enabled.length === 0) return { ok: false, message: 'no harness is enabled in factory.yaml' };
    const missing = enabled.filter((id) => !detected.find((d) => d.id === id)?.command);
    return missing.length === 0
      ? { ok: true, message: enabled.map((id) => HARNESS_DEFINITIONS[id].name).join(', ') }
      : { ok: false, message: `command not found: ${missing.map((id) => HARNESS_DEFINITIONS[id].commands[0]).join(', ')}` };
  }

  installSkills(options: Omit<InstallOptions, 'harnesses'>): InstallReport[] {
    return installSkills(this.ctx, { ...options, harnesses: this.config.enabled });
  }

  async dispatch(request: DispatchRequest): Promise<DispatchResult> {
    if (this.mode === 'skill-only') return this.handOver(request);

    const id = harnessFor(request.model.provider);
    if (!id) return { status: 'failed', reply: '', error: `No harness runs provider "${request.model.provider}".` };
    const definition = HARNESS_DEFINITIONS[id];
    const command = definition.commands.map((c) => this.ctx.which(c)).find(Boolean) ?? definition.commands[0]!;
    const { args, input } = DRIVERS[id].invoke(request);
    // Extra arguments go first: the prompt, and Claude Code's tool lists, must stay last.
    const extra = this.config.extra_args[id] ?? [];
    const all = id === 'codex' ? [args[0]!, ...extra, ...args.slice(1)] : [...extra, ...args];
    const result = await this.ctx.exec(command, all, {
      cwd: request.cwd,
      timeoutMs: request.timeoutMs,
      ...(input === undefined ? {} : { input }),
    });
    const { failed, ...answer } = DRIVERS[id].read(result.stdout);
    if (result.code === 0 && !failed) return { status: 'completed', ...answer };
    const error = result.notFound
      ? `${definition.name} is not installed (${definition.commands[0]}).`
      : result.timedOut
        ? `${definition.name} did not finish in ${Math.round(request.timeoutMs / 60_000)} minutes.`
        : (answer.error ?? (failureText(result) || answer.reply.slice(0, 500)));
    return { ...answer, status: 'failed', error };
  }

  private handOver(request: DispatchRequest): DispatchResult {
    const answer = readIfExists(request.resultFile);
    if (answer?.trim()) {
      const output = parseJsonObject(answer);
      const family = (asString(output?.family) ?? /^family\s*:\s*([\w-]+)/im.exec(answer)?.[1])?.toLowerCase();
      return { status: 'completed', reply: answer, ...(output ? { output } : {}), ...(family ? { family } : {}) };
    }
    const promptFile = request.resultFile.replace(/\.(md|json)$/, '.prompt.md');
    writeFileAtomic(promptFile, request.prompt);
    const { name, family, effort } = request.model;
    return {
      status: 'manual',
      reply: '',
      instructions: [
        `${request.role.toUpperCase()} for ${request.itemId}: ${request.title}`,
        '',
        `1. Open a new agent session in ${request.cwd}`,
        `   Suggested model: ${name}, ${effort} effort (family: ${family}).`,
        `2. Give it the prompt in ${promptFile}`,
        `3. Save its answer to ${request.resultFile}`,
        `   If another model family did the work, include a line such as "family: google".`,
        `4. Run: sfactory run --item ${request.itemId}`,
      ].join('\n'),
    };
  }
}
