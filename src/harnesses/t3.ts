import type { Context } from '../context.js';
import { HARNESS_DEFINITIONS } from '../detect/harnesses.js';
import { installSkills, type InstallOptions, type InstallReport } from '../installer/skills.js';
import { failureText, type ExecResult } from '../util/exec.js';
import { asString, parseJsonObject, schemaFile } from './support.js';
import type { DispatchRequest, DispatchResult, HarnessAdapter, HarnessHealth } from './types.js';

/** T3 Code's default provider instance for each model family, and that provider's effort option. */
const FAMILY_PROVIDERS: Record<string, { instance: string; effortOption: string }> = {
  anthropic: { instance: 'claudeAgent', effortOption: 'effort' },
  openai: { instance: 'codex', effortOption: 'reasoningEffort' },
  google: { instance: 'antigravity', effortOption: 'thought_level' },
  deepseek: { instance: 'deepseek-harness', effortOption: 'reasoning_effort' },
};

/**
 * Drives the T3 Code app through its "t3" command. Each build runs in a worktree that T3 creates,
 * repairs continue the same thread, and prompts travel over stdin.
 */
export class T3CodeAdapter implements HarnessAdapter {
  readonly mode = 't3';
  readonly managesWorktrees = true;
  private projectAdded = false;

  constructor(
    private readonly ctx: Context,
    /** Overrides from factory.yaml: family → provider instance id. */
    private readonly providers: Record<string, string> = {},
  ) {}

  private t3(args: string[], options: { input?: string; timeoutMs?: number; cwd?: string } = {}): Promise<ExecResult> {
    return this.ctx.exec(this.ctx.which('t3') ?? 't3', args, options);
  }

  async detect(): Promise<HarnessHealth> {
    const result = await this.t3(['--version'], { timeoutMs: 20_000 });
    return result.code === 0
      ? { ok: true, message: `t3 ${result.stdout.trim()}` }
      : { ok: false, message: result.notFound ? 'the t3 command was not found' : `t3 does not respond: ${failureText(result)}` };
  }

  installSkills(options: Omit<InstallOptions, 'harnesses'>): InstallReport[] {
    return installSkills(this.ctx, { ...options, harnesses: [HARNESS_DEFINITIONS.t3.id] });
  }

  async dispatch(request: DispatchRequest): Promise<DispatchResult> {
    const { model } = request;
    const known = FAMILY_PROVIDERS[model.family];
    const instance = this.providers[model.family] ?? known?.instance;
    if (!instance) {
      return { status: 'failed', reply: '', error: `No T3 Code provider is known for family "${model.family}". Set harness.t3_providers in factory.yaml.` };
    }
    const schema = request.outputSchema ? ['--output-schema', schemaFile(request.repoRoot, request.outputSchema)] : [];

    let args: string[];
    if (request.threadId) {
      args = ['thread', 'send', ...schema, '--wait', '--json', request.threadId, '-'];
    } else {
      if (!this.projectAdded) {
        // Fails harmlessly when the project is already known; a real problem shows up in "thread start".
        await this.t3(['project', 'add', request.repoRoot], { timeoutMs: 60_000 });
        this.projectAdded = true;
      }
      args = [
        'thread', 'start',
        '--title', `[${request.role}] ${request.title}`.replace(/\s+/g, ' ').slice(0, 80),
        '--provider', instance,
        '--model', model.modelId,
        ...(known ? ['--option', `${known.effortOption}=${model.effort}`] : []),
        ...(request.worktree ? ['--worktree', request.worktree.base, '--branch', request.worktree.branch] : []),
        ...schema,
        '--wait', '--json',
        request.repoRoot,
        '-',
      ];
    }
    const result = await this.t3(args, { input: request.prompt, timeoutMs: request.timeoutMs, cwd: request.repoRoot });
    return this.read(result, request.threadId);
  }

  /** "--wait --json" prints { threadId, runId, status, reply, error, output? } and exits 0, 1 or 2. */
  private async read(result: ExecResult, knownThread: string | undefined): Promise<DispatchResult> {
    const data = parseJsonObject(result.stdout) ?? {};
    const threadId = asString(data.threadId) ?? knownThread;
    const thread = threadId ? { threadId } : {};
    if (result.code === 2) {
      return { status: 'needs_input', reply: asString(data.reply) ?? '', error: 'The thread is waiting for an answer in T3 Code.', ...thread };
    }
    if (result.code !== 0) {
      return { status: 'failed', reply: '', error: asString(data.error) ?? failureText(result), ...thread };
    }
    let reply = asString(data.reply);
    if (reply === undefined && data.output === undefined && threadId) reply = await this.lastReply(threadId);
    return { status: 'completed', reply: reply ?? '', ...(data.output === undefined ? {} : { output: data.output }), ...thread };
  }

  private async lastReply(threadId: string): Promise<string | undefined> {
    const shown = await this.t3(['thread', 'show', '--messages', '1', '--json', threadId], { timeoutMs: 60_000 });
    const messages = parseJsonObject(shown.stdout)?.messages;
    const last: unknown = Array.isArray(messages) ? messages.at(-1) : undefined;
    return asString((last as { text?: unknown } | undefined)?.text);
  }
}
