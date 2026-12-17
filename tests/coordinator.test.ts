import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DispatchRequest } from '../src/harnesses/types.js';
import { exists, git, read, write } from './helpers/fakes.js';
import { builds, finding, line, verdict, type Step } from './helpers/line.js';

const autonomy = (level: number) => ({ autonomy: { level } });
const main = (root: string) => git(root, ['rev-parse', 'main']);

describe('the happy path', () => {
  it('plans, builds in a worktree, gets an independent review and waits for a person', async () => {
    const { root, harness, coordinator, ctx } = line();
    const before = main(root);
    const [item] = await coordinator().run();
    expect(item).toMatchObject({ id: 'a', state: 'ready_for_approval', modelCalls: 3 });
    expect(harness.roles()).toEqual(['architect', 'builder', 'reviewer']);
    const [plan, build, review] = harness.calls as [DispatchRequest, DispatchRequest, DispatchRequest];
    expect(plan.readOnly).toBe(true);
    expect(build).toMatchObject({ readOnly: false, cwd: path.join(root, '.factory', 'worktrees', 'a') });
    expect(review.readOnly).toBe(true);
    expect(review.model.family).not.toBe(build.model.family);
    expect(item!.reviews[0]).toMatchObject({ kind: 'full', verdict: 'PASS', sha: item!.headSha, family: review.model.family });

    // Nothing reached main, and the main checkout is clean.
    expect(main(root)).toBe(before);
    expect(git(root, ['status', '--porcelain'])).toBe('');
    expect(exists(root, 'specs', 'active', 'a.md')).toBe(true);
    expect(read(root, '.factory', 'receipts', 'a.md')).toContain(item!.headSha!.slice(0, 12));
    expect(ctx.text()).toContain('needs your approval: sfactory run --item a --approve');
  });

  it('merges after a person approves', async () => {
    const { root, coordinator } = line();
    const [item] = await coordinator().run();
    const done = await coordinator().approve('a', 'Ada');
    expect(done).toMatchObject({ state: 'completed', approval: { by: 'Ada', sha: item!.headSha } });
    expect(main(root)).toBe(done.mergeSha);
    expect(read(root, 'work.txt')).toBe('version 1\n');
    expect(git(root, ['status', '--porcelain'])).toBe('');
    expect(read(root, 'specs', 'completed', 'a.md')).toContain('Approved by Ada');
    expect(exists(root, '.factory', 'worktrees', 'a')).toBe(false);
    await expect(coordinator().approve('a', 'Ada')).rejects.toThrow(/nothing to approve/);
  });

  it('notices a merge made by hand', async () => {
    const { root, coordinator } = line();
    const [item] = await coordinator().run();
    git(root, ['merge', '--quiet', '--no-ff', '--message', 'Merge by hand', item!.branch!]);
    await coordinator().run();
    expect(coordinator().store.get('a')).toMatchObject({ state: 'completed', mergeSha: main(root) });
  });

  it('works through the queue by priority, or stops after one item', async () => {
    const { coordinator } = line({ specs: { low: '# Low', high: '---\npriority: 1\n---\n# High' } });
    expect((await coordinator().run({ once: true })).map((i) => i.id)).toEqual(['high']);
    expect((await coordinator().run()).map((i) => i.id)).toEqual(['low']);
  });
});

describe('dry run', () => {
  it('shows the plan and changes nothing', async () => {
    const { root, harness, coordinator } = line();
    const [plan] = await coordinator().preview();
    expect(plan).toMatchObject({ id: 'a', state: 'queued', slot: 'general-coder', outcome: 'wait for your approval' });
    expect(plan!.reviewer).not.toBe('none');
    expect(harness.calls).toHaveLength(0);
    expect(exists(root, '.factory')).toBe(false);
    expect(exists(root, 'specs', 'inbox', 'a.md')).toBe(true);
    await expect(coordinator().preview('ghost')).rejects.toThrow(/no open or ready item/);
  });
});

describe('autonomy', () => {
  it('level 0 only plans and leaves the tracker alone', async () => {
    const { root, harness, coordinator } = line();
    const [item] = await coordinator(autonomy(0)).run();
    expect(item).toMatchObject({ state: 'planning', planned: true });
    expect(harness.roles()).toEqual(['architect']);
    expect(exists(root, 'specs', 'inbox', 'a.md')).toBe(true);
    expect(read(root, '.factory', 'artifacts', 'a', 'plan.md')).toBe('1. Do the work.\n');
    // Planning again would cost money for nothing.
    expect(await coordinator(autonomy(0)).run()).toEqual([]);
    // A higher level continues from the plan.
    expect((await coordinator(autonomy(1)).run())[0]).toMatchObject({ state: 'ready_for_approval' });
    expect(harness.roles()).toEqual(['architect', 'builder', 'reviewer']);
  });

  it.each([2, 3])('level %i without a remote still waits for a person on normal work', async (level) => {
    const { harness, coordinator } = line();
    harness.steps.builder = [builds({ 'work.txt': 'x\n', 'src/big.js': 'export const a = 1;\n'.repeat(60) })];
    expect((await coordinator(autonomy(level)).run())[0]).toMatchObject({ state: 'ready_for_approval', risk: 'yellow' });
  });

  it('level 3 merges low-risk work alone', async () => {
    const { root, harness, coordinator } = line({ specs: { a: '# Fix a typo in the docs' } });
    harness.steps.builder = [builds({ 'README.md': '# Sample project\n' })];
    const [item] = await coordinator({ ...autonomy(3), checks: { required: { test: [process.execPath, '--version'] } } }).run();
    expect(item).toMatchObject({ state: 'completed', risk: 'green', approval: { by: expect.stringContaining('level 3') as string } });
    expect(read(root, 'README.md')).toBe('# Sample project\n');
  });

  it('level 4 never merges sensitive work alone', async () => {
    const { root, harness, coordinator } = line({ config: { ...autonomy(4), tracker: { provider: 'local', poll_seconds: 0 } } });
    const before = main(root);
    harness.steps.builder = [builds({ 'work.txt': 'x\n', 'migrations/001_users.sql': 'alter table users add x int;\n' })];
    const [item] = await coordinator().run();
    expect(item).toMatchObject({ state: 'ready_for_approval', risk: 'red', humanReview: true });
    expect(main(root)).toBe(before);
  });

  it('requires a person when the project has no checks', async () => {
    const { coordinator } = line({ config: { ...autonomy(4), tracker: { provider: 'local', poll_seconds: 0 }, checks: {} } });
    expect((await coordinator().run())[0]).toMatchObject({ state: 'ready_for_approval', humanReview: true });
  });

  it('level 2 opens one pull request, and completes when a person merges it', async () => {
    const gh: string[][] = [];
    let merged = false;
    const { root, coordinator } = line({
      config: autonomy(2),
      exec: ({ exec }) => async (command, args, options) => {
        if (command === 'gh') {
          gh.push([...args]);
          const stdout = args[1] === 'create' ? 'https://github.com/o/r/pull/5\n' : JSON.stringify(merged ? { state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } } : { state: 'OPEN' });
          return { code: 0, stdout, stderr: '' };
        }
        if (args[0] === 'push') {
          gh.push(['push', ...args.slice(1)]);
          return { code: 0, stdout: '', stderr: '' };
        }
        return exec(command, args, options);
      },
    });
    git(root, ['remote', 'add', 'origin', 'https://github.com/o/r.git']);
    const [item] = await coordinator().run();
    expect(item).toMatchObject({ state: 'ready_for_approval', pr: { number: 5 } });
    expect(gh[0]).toEqual(['push', '--set-upstream', 'origin', 'factory/a']);
    expect(gh.filter((a) => a[1] === 'create')).toHaveLength(1);
    expect(gh.filter((a) => a[1] === 'merge')).toHaveLength(0);
    merged = true;
    await coordinator().run();
    expect(coordinator().store.get('a')).toMatchObject({ state: 'completed', mergeSha: 'c'.repeat(40) });
  });
});

describe('reviews', () => {
  it('sends findings back once and reviews the repair', async () => {
    const { harness, coordinator } = line();
    harness.steps.reviewer = [verdict('REVISE')];
    const [item] = await coordinator().run();
    expect(harness.roles()).toEqual(['architect', 'builder', 'reviewer', 'builder', 'reviewer']);
    expect(harness.calls[3]!.prompt).toContain('expected 1, found 2');
    expect(item!.reviews.map((r) => [r.kind, r.verdict])).toEqual([['full', 'REVISE'], ['followup', 'PASS']]);
    expect(item!.state).toBe('ready_for_approval');
  });

  it('stops at three reviews', async () => {
    const { root, harness, coordinator } = line();
    harness.steps.reviewer = Array.from({ length: 9 }, () => verdict('REVISE'));
    const [item] = await coordinator().run();
    expect(item).toMatchObject({ state: 'blocked', blockedReason: expect.stringContaining('expected 1, found 2') as string });
    expect(harness.roles().filter((r) => r === 'reviewer')).toHaveLength(3);
    expect(exists(root, 'specs', 'blocked', 'a.md')).toBe(true);
    // Asking again does not buy a fourth review.
    await expect(coordinator().run({ item: 'a' })).rejects.toThrow(/cannot resume/);
  });

  it.each<[string, Step, RegExp]>([
    ['has no verdict', () => ({ reply: 'Looks good to me!' }), /did not return a valid verdict/],
    ['is about another commit', () => ({ output: { verdict: 'PASS', reviewed_sha: 'f'.repeat(40), summary: '', findings: [] } }), /judged ffffffffffff, not the candidate/],
    ['rejects without findings', verdict('REVISE', []), /without a single finding/],
    ['could not judge', verdict('BLOCKED'), /could not judge/],
    ['comes from the author family', (r) => ({ ...verdict('PASS')(r), family: 'anthropic' }), /which also wrote the change/],
    [
      'edited the candidate',
      (r) => {
        const answer = verdict('PASS')(r);
        write(r.cwd, { 'work.txt': 'helpful fix\n' });
        return answer;
      },
      /changed the candidate/,
    ],
  ])('never accepts an answer that %s', async (_name, step, reason) => {
    const { harness, coordinator } = line();
    harness.steps.builder = [builds({ 'work.txt': 'x\n' }, { family: 'anthropic' })];
    harness.steps.reviewer = [step];
    const [item] = await coordinator().run();
    expect(item!.state).toBe('blocked');
    expect(item!.blockedReason).toMatch(reason);
  });

  it('rejects leftovers through the clutter gate even when the reviewer passes', async () => {
    const { harness, coordinator } = line();
    harness.steps.builder = [builds({ 'work.txt': 'x\n', 'debug.log': 'noise\n' })];
    const [item] = await coordinator().run();
    expect(item!.reviews[0]!.verdict).toBe('REVISE');
    expect(item!.clutterGates).toBeGreaterThan(0);
  });

  it('adds a visual review for interface changes', async () => {
    const { harness, coordinator } = line();
    harness.steps.builder = [builds({ 'work.txt': 'x\n', 'src/Button.tsx': 'export const Button = () => null;\n' })];
    harness.steps['visual-reviewer'] = [verdict('REVISE', [finding('Text is cut off', 'overflow')])];
    const [item] = await coordinator().run();
    expect(harness.roles()).toEqual(['architect', 'builder', 'reviewer', 'visual-reviewer', 'builder', 'reviewer', 'visual-reviewer']);
    expect(item).toMatchObject({ state: 'ready_for_approval', visual: { verdict: 'PASS', sha: item!.headSha } });
    const builder = harness.calls.find((c) => c.role === 'builder')!;
    expect(harness.calls.filter((c) => c.role === 'visual-reviewer').every((c) => c.model.family !== builder.model.family)).toBe(true);
  });
});

describe('failures', () => {
  it('sends failing checks back, without spending a review', async () => {
    const { harness, coordinator } = line();
    harness.steps.builder = [builds({ 'other.txt': 'x\n' })];
    const [item] = await coordinator().run();
    expect(harness.roles()).toEqual(['architect', 'builder', 'builder', 'reviewer']);
    expect(harness.calls[2]!.prompt).toContain('Check "test"');
    expect(item!.state).toBe('ready_for_approval');
  });

  it('blocks after three failing builds', async () => {
    const { harness, coordinator } = line({ config: { checks: { required: { test: [process.execPath, '-e', 'process.exit(1)'] } } } });
    const [item] = await coordinator().run();
    expect(item!.blockedReason).toContain('failed 3 times in a row: test');
    expect(harness.roles()).not.toContain('reviewer');
  });

  it('blocks a build without a change, and resumes when a person asks', async () => {
    const { harness, coordinator } = line();
    harness.steps.builder = [() => ({})];
    expect((await coordinator().run())[0]!.blockedReason).toContain('produced no change');
    expect(await coordinator().run()).toEqual([]);
    expect((await coordinator().run({ item: 'a' }))[0]!.state).toBe('ready_for_approval');
  });

  it('resumes when the spec moves back to the inbox', async () => {
    const { root, harness, coordinator } = line();
    harness.steps.builder = [() => ({ status: 'failed', error: 'usage limit' })];
    expect((await coordinator().run())[0]!.blockedReason).toContain('usage limit');
    fs.renameSync(path.join(root, 'specs', 'blocked', 'a.md'), path.join(root, 'specs', 'inbox', 'a.md'));
    expect((await coordinator().run())[0]!.state).toBe('ready_for_approval');
  });

  it('respects the limit of agent calls', async () => {
    const { coordinator } = line({ config: { budget: { max_model_calls: 2 } } });
    const [item] = await coordinator().run();
    expect(item).toMatchObject({ state: 'blocked', modelCalls: 2, blockedReason: expect.stringContaining('limit of 2 agent calls') as string });
  });

  it('refuses a stale approval', async () => {
    const { root, coordinator } = line();
    const [item] = await coordinator().run();
    const before = main(root);
    write(item!.worktree!, { 'work.txt': 'changed later\n' });
    git(item!.worktree!, ['commit', '--quiet', '--all', '--message', 'fix: by hand']);
    await expect(coordinator().approve('a', 'Ada')).rejects.toThrow(/changed after its review/);
    expect(main(root)).toBe(before);
    // The new commit gets its own review, without another build.
    const [again] = await coordinator().run();
    expect(again).toMatchObject({ state: 'ready_for_approval', builders: item!.builders });
    expect(again!.headSha).not.toBe(item!.headSha);
    expect((await coordinator().approve('a', 'Ada')).state).toBe('completed');
  });

  it('runs the checks again when main moved, and merges nothing if they fail', async () => {
    const { root, coordinator } = line({
      config: { checks: { required: { test: [process.execPath, '-e', "process.exit(require('fs').existsSync('conflicting.txt') ? 1 : 0)"] } } },
    });
    await coordinator().run();
    write(root, { 'conflicting.txt': 'x\n' });
    git(root, ['add', '--all']);
    git(root, ['commit', '--quiet', '--message', 'feat: meanwhile']);
    const before = main(root);
    await expect(coordinator().approve('a', 'Ada')).rejects.toThrow(/main moved on.*Nothing was merged/);
    expect(main(root)).toBe(before);
    expect(git(root, ['worktree', 'list'])).not.toContain('merge-a');
  });

  it('keeps a tracker update that failed and retries it', async () => {
    const { root, tracker, coordinator, ctx } = line();
    const update = tracker.updateStatus.bind(tracker);
    tracker.updateStatus = async () => Promise.reject(new Error('offline'));
    expect((await coordinator().run())[0]!.state).toBe('ready_for_approval');
    expect(ctx.text()).toContain('will be retried: offline');
    expect(coordinator().store.pendingSync).toHaveLength(3);
    tracker.updateStatus = update;
    await coordinator().run();
    expect(coordinator().store.pendingSync).toHaveLength(0);
    expect(read(root, 'specs', 'active', 'a.md').match(/Status:/g)).toHaveLength(3);
  });

  it('allows one run at a time', async () => {
    const { coordinator } = line();
    const release = coordinator().store.lock();
    // The lock belongs to this very process, which is alive.
    await expect(coordinator().run()).rejects.toThrow(/Another "sfactory run" is active/);
    release();
    expect(await coordinator().run({ once: true })).toHaveLength(1);
  });

  it('waits when no independent reviewer is available', async () => {
    const { harness, coordinator } = line({ config: { harness: { mode: 'standalone', enabled: ['claude'] } } });
    const [item] = await coordinator().run();
    expect(item!.state).toBe('building');
    expect(item!.waiting).toBeTruthy();
    expect(harness.roles()).not.toContain('builder');
  });
});

describe('harnesses that behave differently', () => {
  it('waits for the person in skill-only mode and continues the same step', async () => {
    const { harness, coordinator } = line();
    harness.mode = 'skill-only';
    harness.steps.architect = [() => ({ status: 'manual', instructions: 'Do this by hand' })];
    expect((await coordinator().run())[0]).toMatchObject({ state: 'planning', modelCalls: 0, waiting: 'waiting for your agent (architect)' });
    harness.steps.builder = [() => ({ status: 'manual', instructions: '' }), builds({ 'work.txt': 'x\n' }, { family: 'google' })];
    expect((await coordinator().run())[0]).toMatchObject({ state: 'building', builders: [] });
    const [item] = await coordinator().run();
    expect(item).toMatchObject({ state: 'ready_for_approval', authorFamilies: ['google'] });
    expect(item!.reviews[0]!.family).not.toBe('google');
  });

  it('lets T3 Code create worktrees, continue threads and hand off long ones', async () => {
    const { root, harness, coordinator } = line({ config: { handoff: { warn_after_turns: 1, force_after_turns: 2 } } });
    harness.mode = 't3';
    harness.managesWorktrees = true;
    const dispatch = harness.dispatch.bind(harness);
    let threads = 0;
    harness.dispatch = async (request) => {
      let { cwd } = request;
      if (request.worktree) {
        cwd = path.join(root, '.factory', `t3-${++threads}`);
        git(root, ['worktree', 'add', '--quiet', '-b', request.worktree.branch, cwd, request.worktree.base]);
      }
      const result = await dispatch({ ...request, cwd });
      return { ...result, threadId: request.threadId ?? `thread-${threads}` };
    };
    harness.steps.reviewer = [verdict('REVISE'), verdict('REVISE')];
    const [item] = await coordinator().run();
    expect(item!.state).toBe('ready_for_approval');
    const built = harness.calls.filter((c) => c.role === 'builder');
    expect(built.map((c) => c.threadId)).toEqual([undefined, 'thread-1', undefined]);
    expect(built[2]!.worktree).toEqual({ base: item!.reviews[1]!.sha, branch: 'factory/a-2' });
    expect(built[2]!.prompt).toContain('Make it work.');
    expect(harness.calls.filter((c) => c.role === 'reviewer').every((c) => c.worktree !== undefined && c.threadId === undefined)).toBe(true);
  });
});
