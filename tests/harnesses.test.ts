import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HarnessId } from '../src/config/factory-schema.js';
import { VERDICT_JSON_SCHEMA } from '../src/core/verdict.js';
import { createHarness } from '../src/harnesses/index.js';
import { StandaloneAgentAdapter } from '../src/harnesses/standalone.js';
import { T3CodeAdapter } from '../src/harnesses/t3.js';
import type { DispatchRequest } from '../src/harnesses/types.js';
import type { ResolvedModel } from '../src/core/routing.js';
import { SHA_A, exists, factoryConfig, fakeExec, read, tempDir, testContext, write } from './helpers/fakes.js';

const model = (overrides: Partial<ResolvedModel> = {}): ResolvedModel => ({
  slot: 'general-coder', key: 'm', name: 'Model M', family: 'anthropic', plan: 'claude', provider: 'claude-code', modelId: 'model-m', effort: 'high', humanReview: false, ...overrides,
});

function request(overrides: Partial<DispatchRequest> = {}): DispatchRequest {
  const root = tempDir();
  return {
    role: 'builder', itemId: 'a', title: 'Do the thing', model: model(), prompt: 'Line one\nLine two', cwd: root, repoRoot: root, readOnly: false,
    allowedCommands: [['npm', 'run', 'test']], resultFile: path.join(root, '.factory', 'artifacts', 'a', 'build-1.md'), timeoutMs: 60_000, ...overrides,
  };
}

/** The value that follows a flag. */
const flag = (args: string[], name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

describe('T3 Code', () => {
  const reply = (data: Record<string, unknown>, code = 0) => fakeExec(({ args }) => (args[0] === 'project' ? { code: 1, stderr: 'already added' } : { code, stdout: JSON.stringify(data) }));
  const completed = { threadId: 't1', runId: 'r1', status: 'completed', reply: 'Done.', error: null };

  it('starts a thread in its own worktree with the prompt on stdin', async () => {
    const exec = reply(completed);
    const work = request({ model: model({ provider: 't3' }), worktree: { base: SHA_A, branch: 'factory/a' }, title: 'Multi\nline   title' });
    const result = await new T3CodeAdapter(testContext({ exec })).dispatch(work);
    expect(result).toEqual({ status: 'completed', reply: 'Done.', threadId: 't1' });
    expect(exec.calls[0]).toMatchObject({ command: 't3', args: ['project', 'add', work.repoRoot] });
    const { args, options } = exec.calls[1]!;
    expect(args).toEqual([
      'thread', 'start', '--title', '[builder] Multi line title', '--provider', 'claudeAgent', '--model', 'model-m', '--option', 'effort=high',
      '--worktree', SHA_A, '--branch', 'factory/a', '--wait', '--json', work.repoRoot, '-',
    ]);
    expect(options).toMatchObject({ input: work.prompt, timeoutMs: 60_000 });
  });

  it.each([
    ['openai', 'codex', 'reasoningEffort=high'],
    ['google', 'antigravity', 'thought_level=high'],
    ['deepseek', 'deepseek-harness', 'reasoning_effort=high'],
  ])('maps family %s to provider %s', async (family, provider, option) => {
    const exec = reply(completed);
    await new T3CodeAdapter(testContext({ exec })).dispatch(request({ model: model({ family }) }));
    expect(flag(exec.calls[1]!.args, '--provider')).toBe(provider);
    expect(flag(exec.calls[1]!.args, '--option')).toBe(option);
  });

  it('accepts other provider names from factory.yaml and rejects unknown families', async () => {
    const exec = reply(completed);
    const adapter = createHarness(testContext({ exec }), factoryConfig({ harness: { mode: 't3', t3_providers: { anthropic: 'claude_work' } } }));
    await adapter.dispatch(request());
    expect(flag(exec.calls[1]!.args, '--provider')).toBe('claude_work');
    expect(await adapter.dispatch(request({ model: model({ family: 'other' }) }))).toMatchObject({ status: 'failed', error: expect.stringContaining('t3_providers') as string });
  });

  it('returns structured output and passes a schema file', async () => {
    const exec = reply({ ...completed, output: { verdict: 'PASS' } });
    const work = request({ outputSchema: VERDICT_JSON_SCHEMA });
    expect(await new T3CodeAdapter(testContext({ exec })).dispatch(work)).toMatchObject({ output: { verdict: 'PASS' } });
    expect(JSON.parse(read(flag(exec.calls[1]!.args, '--output-schema')!))).toEqual(VERDICT_JSON_SCHEMA);
  });

  it('continues an existing thread', async () => {
    const exec = reply(completed);
    await new T3CodeAdapter(testContext({ exec })).dispatch(request({ threadId: 't1' }));
    expect(exec.calls.map((c) => c.args)).toEqual([['thread', 'send', '--wait', '--json', 't1', '-']]);
  });

  it('tells a question from a failure', async () => {
    expect(await new T3CodeAdapter(testContext({ exec: reply({ threadId: 't1', status: 'waiting', reply: null }, 2) })).dispatch(request())).toMatchObject({ status: 'needs_input', threadId: 't1' });
    expect(await new T3CodeAdapter(testContext({ exec: reply({ threadId: 't1', status: 'failed', error: 'limit reached' }, 1) })).dispatch(request())).toMatchObject({ status: 'failed', error: 'limit reached' });
  });

  it('reads the thread when the reply is missing', async () => {
    const exec = fakeExec(({ args }) => ({ stdout: JSON.stringify(args[1] === 'show' ? { messages: [{ text: 'From the thread' }] } : { threadId: 't1' }) }));
    expect(await new T3CodeAdapter(testContext({ exec })).dispatch(request())).toMatchObject({ reply: 'From the thread' });
    expect(exec.calls.at(-1)!.args).toEqual(['thread', 'show', '--messages', '1', '--json', 't1']);
  });

  it('detects the command', async () => {
    expect(await new T3CodeAdapter(testContext({ exec: fakeExec({ stdout: '1.2.3\n' }) })).detect()).toEqual({ ok: true, message: 't3 1.2.3' });
    expect(await new T3CodeAdapter(testContext({ exec: fakeExec(() => undefined) })).detect()).toMatchObject({ ok: false, message: 'the t3 command was not found' });
  });

  it('installs skills into the folders of the agents it runs', () => {
    const root = tempDir();
    const [report] = new T3CodeAdapter(testContext()).installSkills({ scope: 'project', root, copy: true });
    expect(report!.note).toBe(path.join(root, '.factory', 't3-code.md'));
    expect(exists(root, '.claude', 'skills', 'ship', 'SKILL.md')).toBe(true);
    expect(exists(root, '.agents', 'skills', 'ship', 'SKILL.md')).toBe(true);
  });
});

describe('standalone agents', () => {
  const adapter = (exec: ReturnType<typeof fakeExec>, enabled: HarnessId[] = ['claude'], extra = {}) =>
    new StandaloneAgentAdapter(testContext({ exec }), factoryConfig({ harness: { mode: 'standalone', enabled, ...extra } }).harness);

  it('runs Claude Code headlessly with limited permissions', async () => {
    const exec = fakeExec({ stdout: JSON.stringify({ result: 'Done.', is_error: false, total_cost_usd: 0.12, usage: { input_tokens: 5, output_tokens: 7 } }) });
    const work = request();
    expect(await adapter(exec).dispatch(work)).toEqual({ status: 'completed', reply: 'Done.', usage: { inputTokens: 5, outputTokens: 7, costUsd: 0.12 } });
    const { command, args, options } = exec.calls[0]!;
    expect(command).toBe('claude');
    expect(args.slice(0, 9)).toEqual(['--print', '--output-format', 'json', '--model', 'model-m', '--effort', 'high', '--permission-mode', 'acceptEdits']);
    expect(args).toContain('Bash(npm run test:*)');
    expect(args).toContain('Bash(git commit:*)');
    expect(args).not.toContain('Bash(git push:*)');
    expect(options).toMatchObject({ cwd: work.cwd, input: work.prompt });
  });

  it('gives a Claude Code reviewer no way to edit', async () => {
    const exec = fakeExec({ stdout: JSON.stringify({ result: '', structured_output: { verdict: 'PASS' } }) });
    expect(await adapter(exec).dispatch(request({ role: 'reviewer', readOnly: true, outputSchema: VERDICT_JSON_SCHEMA }))).toMatchObject({ output: { verdict: 'PASS' } });
    const { args } = exec.calls[0]!;
    expect(flag(args, '--permission-mode')).toBe('default');
    expect(args.slice(args.indexOf('--disallowedTools'), args.indexOf('--allowedTools'))).toEqual(['--disallowedTools', 'Edit', 'Write', 'NotebookEdit']);
    expect(args).not.toContain('Bash(git commit:*)');
    expect(JSON.parse(flag(args, '--json-schema')!)).toEqual(VERDICT_JSON_SCHEMA);
  });

  it('runs Codex in a sandbox that fits the role', async () => {
    const exec = fakeExec({ stdout: 'Final message\n', stderr: 'progress' });
    const codex = adapter(exec, ['codex'], { extra_args: { codex: ['--ephemeral'] } });
    const openai = model({ provider: 'codex', family: 'openai' });
    expect(await codex.dispatch(request({ model: openai }))).toMatchObject({ status: 'completed', reply: 'Final message' });
    await codex.dispatch(request({ model: openai, readOnly: true, outputSchema: VERDICT_JSON_SCHEMA }));
    const [build, review] = exec.calls.map((c) => c.args);
    expect(build!.slice(0, 3)).toEqual(['exec', '--ephemeral', '--cd']);
    expect(flag(build!, '--sandbox')).toBe('workspace-write');
    expect(flag(build!, '--config')).toBe('model_reasoning_effort="high"');
    expect(build!.at(-1)).toBe('-');
    expect(flag(review!, '--sandbox')).toBe('read-only');
    expect(fs.existsSync(flag(review!, '--output-schema')!)).toBe(true);
  });

  it('gives argument-only agents a prompt file instead of a multi-line argument', async () => {
    const cases = [
      { id: 'antigravity', provider: 'antigravity', command: 'agy', stdout: JSON.stringify({ status: 'SUCCESS', response: 'ok', structured_output: { a: 1 }, usage: { input_tokens: 1, output_tokens: 2 } }), expected: { reply: 'ok', output: { a: 1 } } },
      { id: 'dsh', provider: 'deepseek', command: 'dsh', stdout: 'ok\n', expected: { reply: 'ok' } },
      { id: 'cursor', provider: 'cursor', command: 'cursor-agent', stdout: JSON.stringify({ result: 'ok', is_error: false }), expected: { reply: 'ok' } },
    ] as const;
    for (const { id, provider, command, stdout, expected } of cases) {
      const exec = fakeExec({ stdout });
      const work = request({ model: model({ provider }) });
      expect(await adapter(exec, [id]).dispatch(work)).toMatchObject({ status: 'completed', ...expected });
      expect(exec.calls[0]!.command).toBe(command);
      const last = exec.calls[0]!.args.at(-1)!;
      expect(last).toContain('.factory/prompts/builder.md');
      expect(last).not.toContain('\n');
      expect(read(work.cwd, '.factory', 'prompts', 'builder.md')).toBe(work.prompt);
    }
  });

  it('keeps Antigravity in plan mode for judges', async () => {
    const exec = fakeExec({ stdout: '{"status":"SUCCESS","response":"x"}' });
    await adapter(exec, ['antigravity']).dispatch(request({ readOnly: true, model: model({ provider: 'antigravity' }) }));
    expect(flag(exec.calls[0]!.args, '--mode')).toBe('plan');
  });

  it('reports failures in plain words', async () => {
    expect(await adapter(fakeExec(() => undefined)).dispatch(request())).toMatchObject({ status: 'failed', error: 'Claude Code is not installed (claude).' });
    expect(await adapter(fakeExec({ code: 124, timedOut: true })).dispatch(request())).toMatchObject({ status: 'failed', error: 'Claude Code did not finish in 1 minutes.' });
    expect(await adapter(fakeExec({ code: 1, stderr: 'usage limit' })).dispatch(request())).toMatchObject({ status: 'failed', error: 'usage limit' });
    expect(await adapter(fakeExec({ stdout: JSON.stringify({ is_error: true, result: 'limit' }) })).dispatch(request())).toMatchObject({ status: 'failed', reply: 'limit' });
    expect(await adapter(fakeExec()).dispatch(request({ model: model({ provider: 't3' }) }))).toMatchObject({ status: 'failed' });
  });

  it('never disables an agent\'s permission checks', async () => {
    const source = read(testContext().packageRoot, 'src', 'harnesses', 'standalone.ts');
    expect(source).not.toMatch(/--dangerously|danger-full-access|bypassPermissions/);
  });

  it('detects missing commands', async () => {
    const ctx = testContext({ which: (c) => (c === 'claude' ? '/bin/claude' : undefined) });
    const detect = (enabled: HarnessId[]) => new StandaloneAgentAdapter(ctx, factoryConfig({ harness: { mode: 'standalone', enabled } }).harness).detect();
    expect(await detect(['claude'])).toEqual({ ok: true, message: 'Claude Code' });
    expect(await detect(['claude', 'codex'])).toEqual({ ok: false, message: 'command not found: codex' });
    expect(await detect([])).toMatchObject({ ok: false });
  });
});

describe('skill-only mode', () => {
  it('prints instructions, then picks up the answer', async () => {
    const exec = fakeExec();
    const adapter = new StandaloneAgentAdapter(testContext({ exec }), factoryConfig().harness);
    const work = request({ role: 'reviewer', resultFile: path.join(tempDir(), 'review-1.json') });
    const first = await adapter.dispatch(work);
    expect(first.status).toBe('manual');
    expect(first.instructions).toContain('Suggested model: Model M, high effort (family: anthropic).');
    expect(read(path.dirname(work.resultFile), 'review-1.prompt.md')).toBe(work.prompt);

    write(path.dirname(work.resultFile), { 'review-1.json': '{"verdict":"PASS","family":"Google"}' });
    expect(await adapter.dispatch(work)).toMatchObject({ status: 'completed', family: 'google', output: { verdict: 'PASS' } });
    expect(exec.calls).toHaveLength(0);
  });
});
