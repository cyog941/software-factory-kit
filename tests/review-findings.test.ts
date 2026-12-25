import fs from 'node:fs';
import path from 'node:path';
import prompts from 'prompts';
import { describe, expect, it } from 'vitest';
import { runRun } from '../src/commands/run.js';
import type { DispatchRequest } from '../src/harnesses/types.js';
import { exists, git, read, write } from './helpers/fakes.js';
import { builds, captures, fakePr, line, verdict, type FakePr, type Line, type Step } from './helpers/line.js';

const autonomy = (level: number) => ({ autonomy: { level } });
const main = (root: string) => git(root, ['rev-parse', 'main']);
const spec = (root: string, folder: string, text: string): void => write(root, { [`specs/${folder}/a.md`]: text });
const move = (root: string, from: string, to: string): void => fs.renameSync(path.join(root, 'specs', from, 'a.md'), path.join(root, 'specs', to, 'a.md'));
const saved = ({ coordinator }: Line, id = 'a') => coordinator().store.get(id)!;
/** Not a real token. Split, so that no scanner takes it for one. */
const TOKEN = `gh${'p'}_${'a1B2'.repeat(9)}`;
/** The same token as a JavaScript expression, so that the command line itself does not hold it. */
const TOKEN_CODE = `'${TOKEN.slice(0, 4)}' + '${TOKEN.slice(4)}'`;

/** A line whose project has a GitHub remote, with one pull request. */
function published(config: Record<string, unknown>, overrides: Partial<FakePr> = {}): Line & { pr: FakePr } {
  const { pr, exec } = fakePr(overrides);
  const setup = line({ config, exec });
  git(setup.root, ['remote', 'add', 'origin', 'https://github.com/o/r.git']);
  return { ...setup, pr };
}
const merges = (pr: FakePr): number => pr.calls.filter((c) => c[1] === 'merge').length;
const pushes = (pr: FakePr): string[][] => pr.calls.filter((c) => c[0] === 'push');

describe('lowering autonomy to 0', () => {
  it('refuses an approval', async () => {
    const { root, coordinator } = line();
    const [item] = await coordinator().run();
    const before = main(root);
    await expect(coordinator(autonomy(0)).approve('a', 'Ada', item!.headSha!)).rejects.toThrow(/level 0 only plans/);
    expect(main(root)).toBe(before);
  });

  it('pauses a saved build, also when it is named', async () => {
    const { harness, coordinator } = line();
    harness.steps.builder = [() => ({ status: 'needs_input', error: 'a question' })];
    expect((await coordinator().run())[0]!.state).toBe('building');
    const calls = harness.calls.length;
    await coordinator(autonomy(0)).run();
    const [named] = await coordinator(autonomy(0)).run({ item: 'a' });
    expect(named).toMatchObject({ state: 'building', waiting: expect.stringContaining('only plans') as string });
    expect(harness.calls).toHaveLength(calls);
    expect((await coordinator().run())[0]!.state).toBe('ready_for_approval');
  });

  it('neither sends waiting tracker updates nor closes merged work', async () => {
    const { root, tracker, coordinator } = line();
    const update = tracker.updateStatus.bind(tracker);
    tracker.updateStatus = async () => Promise.reject(new Error('offline'));
    const [item] = await coordinator().run();
    tracker.updateStatus = update;
    git(root, ['merge', '--quiet', '--no-ff', '--message', 'By hand', item!.branch!]);
    const waiting = coordinator().store.pendingSync.length;
    expect(waiting).toBeGreaterThan(0);
    await coordinator(autonomy(0)).run();
    expect(coordinator().store.pendingSync).toHaveLength(waiting);
    expect(coordinator().store.get('a')!.state).toBe('ready_for_approval');
  });
});

describe('work that a higher level left behind', () => {
  it.each(['inbox', 'blocked'])('keeps its worktree, branch and files at level 0 when the request in %s changed', async (folder) => {
    const setup = line();
    setup.harness.steps.builder = [builds({ 'work.txt': 'x\n' }), () => ({ status: 'failed', error: 'x' })];
    const fails = { checks: { required: { test: [process.execPath, '-e', 'process.exit(1)'] } } };
    await setup.coordinator(fails).run();
    const before = saved(setup);
    expect(before).toMatchObject({ state: 'blocked', branch: 'factory/a' });
    if (folder === 'inbox') move(setup.root, 'blocked', 'inbox');
    spec(setup.root, folder, '# Add a thing\n\nAnother scope.\n');
    const calls = setup.harness.calls.length;

    expect(await setup.coordinator(autonomy(0)).run()).toEqual([]);
    await expect(setup.coordinator(autonomy(0)).run({ item: 'a' })).rejects.toThrow(/level 0 only plans/);
    expect(saved(setup)).toEqual(before);
    expect(exists(before.worktree!, 'work.txt')).toBe(true);
    expect(exists(setup.root, '.factory', 'artifacts', 'a', 'plan.md')).toBe(true);
    expect(exists(setup.root, '.factory', 'artifacts', 'a', 'superseded-1')).toBe(false);
    expect(setup.harness.calls).toHaveLength(calls);
  });
});

describe('command arguments', () => {
  const PASSWORD = 'Tr0ub4dor';
  const files = (dir: string): string[] => (fs.readdirSync(dir, { recursive: true }) as string[]).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile());

  it('never reach saved state, prompts, receipts or the tracker', async () => {
    const check = (code: string): string[] => [process.execPath, '-e', code, '--', '--password', PASSWORD];
    const checks = {
      setup: [check('0')],
      required: { test: check("console.log('> tool ' + process.argv.slice(1).join(' ')); process.exit(require('fs').existsSync('ok.txt') ? 0 : 1)"), lint: ['node', '--version'] },
    };
    const setup = line({ config: { checks } });
    setup.harness.steps.builder = [builds({ 'a.txt': 'x\n' }), builds({ 'ok.txt': 'x\n' })];
    expect((await setup.coordinator().run())[0]!.state).toBe('ready_for_approval');
    const repair = setup.harness.calls.filter((c) => c.role === 'builder')[1]!;
    expect(repair.prompt).toContain('Check "test" fails:');
    expect(repair.prompt).toContain('--password [redacted]');
    for (const call of setup.harness.calls) expect(JSON.stringify(call)).not.toContain(PASSWORD);
    expect(repair.allowedCommands).toEqual([['node', '--version']]);
    for (const file of [...files(path.join(setup.root, '.factory')), ...files(path.join(setup.root, 'specs'))]) expect(fs.readFileSync(file, 'latin1'), file).not.toContain(PASSWORD);
  });

  it.each<[string, string[], string]>([
    ['--password=12345', ['--password=12345'], '12345'],
    ['-p=12345', ['-p=12345'], '12345'],
    ['--token 9x7', ['--token', '9x7'], '9x7'],
    ['a nested command line', ["tool --password='q w' --verbose"], 'q w'],
    ['an address', ['https://me:12345@example.com'], '12345'],
    ['a header', ['Authorization: Basic 12345'], '12345'],
    ['a variable', ['DB_PASSWORD=12345'], '12345'],
  ])('are cleaned from output that prints only the value (%s)', async (_what, options, value) => {
    const print = "const v = process.argv.slice(1).join(' '); console.log('argv ' + v, 'value ' + (/12345|9x7|q w/.exec(v) ?? [])[0]);";
    const check = (code: string): string[] => [process.execPath, '-e', code, '--', ...options];
    const checks = { setup: [check('0')], required: { test: check(`${print} process.exit(require('fs').existsSync('ok.txt') ? 0 : 1)`), lint: ['node', '--version'] } };
    const setup = line({ config: { checks } });
    setup.harness.steps.builder = [builds({ 'a.txt': 'x\n' }), builds({ 'ok.txt': 'x\n' })];
    expect((await setup.coordinator().run())[0]!.state).toBe('ready_for_approval');
    const repair = setup.harness.calls.filter((c) => c.role === 'builder')[1]!;
    expect(repair.prompt).toContain('value [redacted]');
    expect(repair.allowedCommands).toEqual([['node', '--version']]);
    const word = new RegExp(`(?<![\\w.])${value}(?!\\w)`);
    for (const call of setup.harness.calls) expect(JSON.stringify([call.prompt, call.allowedCommands])).not.toMatch(word);
    for (const file of [...files(path.join(setup.root, '.factory', 'artifacts')), path.join(setup.root, '.factory', 'state.json'), ...files(path.join(setup.root, 'specs'))]) {
      expect(fs.readFileSync(file, 'latin1'), file).not.toMatch(word);
    }
  });

  it('are cleaned from what an agent says, where plain words stay', async () => {
    const setup = line({ config: { checks: { setup: [], required: { test: [process.execPath, '-e', '0', '--', '--password=12345', '--token=test'] } } } });
    setup.harness.steps.architect = [() => ({ reply: '1. Log in with 12345 and run the test.' })];
    setup.harness.steps.reviewer = [(r) => ({ output: { ...(verdict('PASS')(r).output as object), summary: 'The test uses 12345.' } })];
    const [item] = await setup.coordinator().run();
    expect(setup.harness.calls[1]!.prompt).toContain('1. Log in with [redacted] and run the test.');
    expect(item!.reviews[0]!.summary).toBe('The test uses [redacted].');

    const failing = line({ config: { checks: { required: { test: ['node', '-e', '0', '--', '--token=9x7'] } } } });
    failing.harness.steps.builder = [() => ({ status: 'failed', error: 'refused 9x7' })];
    expect((await failing.coordinator().run())[0]!.blockedReason).toContain('refused [redacted]');
  });

  it('are cleaned from the output of a failed setup command, also when another command prints them', async () => {
    const setup = line({ config: { checks: { setup: [['node', '-e', '0', '--', '--password=12345'], [process.execPath, '-e', "console.error('login with ' + (12344 + 1) + ' refused'); process.exit(1)"]] } } });
    const [item] = await setup.coordinator().run();
    expect(item!.blockedReason).toContain('login with [redacted] refused');
    expect(read(setup.root, '.factory', 'state.json')).not.toContain('with 12345');
  });

  it('are not named when a setup command fails', async () => {
    const setup = line({ config: { checks: { setup: [['node', '--version'], ['no-such-tool', '--password', PASSWORD]] } } });
    const [item] = await setup.coordinator().run();
    expect(item!.blockedReason).toMatch(/^Preparing the worktree failed \(command 2 of checks\.setup\): /);
    const note = read(setup.root, 'specs', 'blocked', 'a.md');
    expect(note).toContain('Preparing the worktree failed (command 2 of checks.setup). The details are in');
    expect(note).not.toMatch(/no-such-tool|password/);
    expect(read(setup.root, '.factory', 'state.json')).not.toContain(PASSWORD);
  });
});

describe('an item that is named', () => {
  /** Linear and Jira accept a claim by state alone, so the label has to be checked before. */
  const lenient = (setup: Line): void => {
    const claim = setup.tracker.claim.bind(setup.tracker);
    setup.tracker.claim = async (id) => {
      await claim(id);
      return true;
    };
  };

  it.each([['planned before', true], ['new', false]])('is not started when it is not ready (%s)', async (_what, planned) => {
    const setup = line();
    lenient(setup);
    if (planned) await setup.coordinator(autonomy(0)).run();
    const calls = setup.harness.calls.length;
    spec(setup.root, 'inbox', '---\nstatus: draft\n---\n# Add a thing\n\nMake it work.\n');
    await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow(/not marked as ready/);
    expect(setup.harness.calls).toHaveLength(calls);
  });

  it('is checked again at the moment of the claim', async () => {
    for (const [text, reason] of [
      ['---\nstatus: draft\n---\n# Add a thing\n\nMake it work.\n', /not list this item as ready/],
      ['# Add a thing\n\nChange the payment total.\n', /request changed since it was planned/],
    ] as const) {
      const setup = line();
      lenient(setup);
      await setup.coordinator(autonomy(0)).run();
      // The tracker changes after the item was opened and before it is claimed.
      const get = setup.tracker.get.bind(setup.tracker);
      const listReady = setup.tracker.listReady.bind(setup.tracker);
      let reads = 0;
      setup.tracker.listReady = async () => {
        const items = await listReady();
        if (++reads === 1) spec(setup.root, 'inbox', text);
        return items;
      };
      setup.tracker.get = get;
      const [item] = await setup.coordinator().run({ item: 'a' });
      expect(item!.waiting).toMatch(reason);
      expect(item!.claimed).toBe(false);
      expect(setup.harness.roles()).toEqual(['architect']);
    }
  });

  it('can be resumed from blocked without the ready mark, also after an interruption', async () => {
    const setup = line();
    setup.harness.steps.builder = [() => ({ status: 'failed', error: 'x' })];
    await setup.coordinator().run();
    expect(saved(setup).state).toBe('blocked');
    const claim = setup.tracker.claim.bind(setup.tracker);
    setup.tracker.claim = async () => Promise.reject(new Error('offline'));
    await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow('offline');
    setup.tracker.claim = claim;
    const [item] = await setup.coordinator().run({ item: 'a' });
    expect(item).toMatchObject({ state: 'ready_for_approval', claimed: true });
    expect(item!.resumed).toBeUndefined();
  });

  /** Blocked, resumed by name, and interrupted at the claim. */
  const interrupted = async (): Promise<Line> => {
    const setup = line();
    setup.harness.steps.builder = [() => ({ status: 'failed', error: 'x' })];
    await setup.coordinator().run();
    const claim = setup.tracker.claim.bind(setup.tracker);
    setup.tracker.claim = async () => Promise.reject(new Error('offline'));
    await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow('offline');
    setup.tracker.claim = claim;
    lenient(setup);
    return setup;
  };

  it('needs the ready mark again when the request changed after an interrupted resume', async () => {
    const setup = await interrupted();
    const calls = setup.harness.calls.length;
    spec(setup.root, 'blocked', '# Add a thing\n\nChange the payment total.\n');
    for (let i = 0; i < 2; i++) await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow(/not marked as ready/);
    expect(setup.harness.calls).toHaveLength(calls);
    expect(saved(setup)).toMatchObject({ claimed: false, title: 'Add a thing' });

    // With the mark it starts over, and nothing is left of the earlier decision.
    move(setup.root, 'blocked', 'inbox');
    expect((await setup.coordinator(autonomy(0)).run({ item: 'a' }).catch((e: Error) => e.message))).toMatch(/level 0 only plans/);
    const claim = setup.tracker.claim.bind(setup.tracker);
    setup.tracker.claim = async () => Promise.reject(new Error('offline'));
    await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow('offline');
    expect(saved(setup)).toMatchObject({ claimed: false, risk: 'red' });
    expect(saved(setup).resumed).toBeUndefined();
    setup.tracker.claim = claim;
    move(setup.root, 'inbox', 'blocked');
    await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow(/not marked as ready/);
    expect(setup.harness.calls).toHaveLength(calls);
  });

  it('is not claimed when the request changes between the resume and the claim', async () => {
    const setup = await interrupted();
    const calls = setup.harness.calls.length;
    const get = setup.tracker.get.bind(setup.tracker);
    setup.tracker.get = async (id) => {
      const work = await get(id);
      spec(setup.root, 'blocked', '# Add a thing\n\nChange the payment total.\n');
      return work;
    };
    const [item] = await setup.coordinator().run({ item: 'a' });
    expect(item).toMatchObject({ claimed: false, waiting: expect.stringContaining('request changed') as string });
    expect(setup.harness.calls).toHaveLength(calls);
  });
});

describe('an item whose saved files are missing', () => {
  it.each(['spec.md', 'plan.md'])('stops before any agent starts, and starts over when it is queued again (%s)', async (file) => {
    const setup = line();
    setup.harness.steps.builder = [() => ({ status: 'needs_input', error: 'a question' })];
    await setup.coordinator().run();
    expect(saved(setup)).toMatchObject({ state: 'building', claimed: true });
    fs.rmSync(path.join(setup.root, '.factory', 'artifacts', 'a', file));
    const calls = setup.harness.calls.length;
    const [item] = await setup.coordinator().run();
    expect(item).toMatchObject({ state: 'blocked', blockedReason: expect.stringContaining('Re-queue this item') as string });
    expect(setup.harness.calls).toHaveLength(calls);
    expect(read(setup.root, 'specs', 'blocked', 'a.md')).toContain('Re-queue this item');

    move(setup.root, 'blocked', 'inbox');
    expect((await setup.coordinator().run())[0]!.state).toBe('ready_for_approval');
    expect(setup.harness.calls.slice(calls).map((c) => c.role)).toEqual(['architect', 'builder', 'reviewer']);
  });

  /** Versions before the digest saved everything else. */
  const forgetDigest = (setup: Line): void => {
    const { store } = setup.coordinator();
    const item = store.get('a')!;
    delete item.request;
    store.put(item);
  };
  const reviewedItem = async (): Promise<Line> => {
    const setup = line();
    setup.harness.steps.reviewer = [verdict('BLOCKED')];
    await setup.coordinator().run();
    forgetDigest(setup);
    return setup;
  };
  const activeItem = async (): Promise<Line> => {
    const setup = line();
    setup.harness.steps.builder = [() => ({ status: 'needs_input', error: 'a question' })];
    await setup.coordinator().run();
    forgetDigest(setup);
    return setup;
  };

  it.each(['by name', 'from the queue'])('keeps the plan and the reviews of an item from before the digest when its request is the same (%s)', async (how) => {
    const setup = await reviewedItem();
    if (how === 'from the queue') move(setup.root, 'blocked', 'inbox');
    const [item] = await setup.coordinator().run(how === 'by name' ? { item: 'a' } : {});
    expect(item).toMatchObject({ state: 'ready_for_approval', branch: 'factory/a', request: expect.stringMatching(/^[0-9a-f]{64}$/) as string });
    expect(item!.reviews.map((r) => [r.kind, r.verdict])).toEqual([['full', 'BLOCKED'], ['followup', 'PASS']]);
    expect(setup.harness.calls.filter((c) => c.role === 'architect')).toHaveLength(1);

    const active = await activeItem();
    expect((await active.coordinator().run())[0]).toMatchObject({ state: 'ready_for_approval', branch: 'factory/a' });
    expect(active.harness.calls.filter((c) => c.role === 'architect')).toHaveLength(1);
  });

  it('stops an item from before the digest when its request changed or is gone, and says what to do when it was reviewed', async () => {
    const changed = await reviewedItem();
    spec(changed.root, 'blocked', '# Add a thing\n\nAnother scope.\n');
    await expect(changed.coordinator().run({ item: 'a' })).rejects.toThrow(/Re-queue this item: put its text into a new item/);
    const gone = await reviewedItem();
    fs.rmSync(path.join(gone.root, '.factory', 'artifacts', 'a', 'spec.md'));
    await expect(gone.coordinator().run({ item: 'a' })).rejects.toThrow(/Re-queue this item: put its text into a new item/);

    const active = await activeItem();
    spec(active.root, 'active', '# Add a thing\n\nAnother scope.\n');
    const calls = active.harness.calls.length;
    expect((await active.coordinator().run())[0]).toMatchObject({ state: 'blocked', blockedReason: expect.stringContaining('Re-queue this item') as string });
    expect(active.harness.calls).toHaveLength(calls);
  });
});

describe('approval', () => {
  it('covers only the commit that was shown', async () => {
    const { root, coordinator } = line();
    const [item] = await coordinator().run();
    const before = main(root);
    await expect(coordinator().approve('a', 'Ada', 'f'.repeat(40))).rejects.toThrow(/changed while you decided/);
    expect(coordinator().store.get('a')).toMatchObject({ state: 'ready_for_approval', headSha: item!.headSha });
    expect(main(root)).toBe(before);
  });

  it('is refused when another run replaces the candidate during the question', async () => {
    const { root, ctx, coordinator } = line();
    write(root, { 'factory.yaml': 'version: 1\nproject: { name: sample }\n' });
    fs.copyFileSync(path.join(ctx.packageRoot, 'presets', 'models', '2026-12.yaml'), path.join(root, 'models.yaml'));
    const [item] = await coordinator().run();
    const before = main(root);
    const { store } = coordinator();
    // The person sees the first commit. Before they answer, the saved state moves to another one.
    let shown = false;
    const log = ctx.out.log.bind(ctx.out);
    ctx.out.log = (message = '') => {
      log(message);
      if (shown || !message.includes(item!.headSha!.slice(0, 12))) return;
      shown = true;
      store.put({ ...item!, headSha: 'e'.repeat(40) });
    };
    prompts.inject([true]);
    await expect(runRun({ ...ctx, interactive: true }, { item: 'a', approve: true })).rejects.toThrow(/changed while you decided/);
    expect(shown).toBe(true);
    expect(main(root)).toBe(before);
  });
});

describe('release', () => {
  it('never pushes a commit that nobody reviewed', async () => {
    const { pr, coordinator, tracker } = published(autonomy(2));
    // The branch moves right after the verdict, before the release.
    const update = tracker.updateStatus.bind(tracker);
    let sneaked = '';
    tracker.updateStatus = async (id, state) => {
      if (state === 'ready_for_approval' && !sneaked) {
        const { worktree } = coordinator().store.get('a')!;
        write(worktree!, { 'work.txt': 'sneaked in\n' });
        git(worktree!, ['commit', '--quiet', '--all', '--message', 'sneaked in']);
        sneaked = git(worktree!, ['rev-parse', 'HEAD']);
      }
      return update(id, state);
    };
    const [item] = await coordinator().run();
    // It went back for its own checks and review, and only then left this machine.
    expect(item!.reviews.map((r) => r.sha)).toEqual([expect.not.stringMatching(sneaked), sneaked]);
    expect(pushes(pr)).toEqual([['push', 'origin', `${sneaked}:refs/heads/factory/a`]]);
  });

  it('does not merge before the checks of the pull request reported', async () => {
    const setup = published(autonomy(4), { checks: { code: 1, stderr: "no checks reported on the 'factory/a' branch" } });
    const [item] = await setup.coordinator().run();
    expect(item!.state).toBe('ready_for_approval');
    expect(item!.waiting).toMatch(/check/);
    expect(merges(setup.pr)).toBe(0);
    setup.pr.checks = { code: 8, stderr: '' };
    await setup.coordinator().run();
    expect(merges(setup.pr)).toBe(0);
    setup.pr.checks = { code: 0, stderr: '' };
    expect((await setup.coordinator().run())[0]).toMatchObject({ state: 'completed', mergeSha: 'c'.repeat(40) });
  });

  it('merges without checks only where the project says that it has none', async () => {
    const config = { ...autonomy(4), checks: { required: { test: [process.execPath, '--version'] }, require_pr_checks: false } };
    const none = published(config, { checks: { code: 1, stderr: 'no checks reported' } });
    expect((await none.coordinator().run())[0]!.state).toBe('completed');
    const failing = published(config, { checks: { code: 1, stderr: 'some checks failed' } });
    expect((await failing.coordinator().run())[0]!.state).toBe('ready_for_approval');
    expect(merges(failing.pr)).toBe(0);
  });

  it.each<[string, Partial<FakePr>, RegExp]>([
    ['with extra commits', { headRefOid: 'd'.repeat(40) }, /dddddddddddd/],
    ['into another branch', { baseRefName: 'staging' }, /staging/],
  ])('does not count a pull request that was merged %s', async (_why, change, reason) => {
    const setup = published(autonomy(2));
    await setup.coordinator().run();
    Object.assign(setup.pr, { state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) }, ...change });
    await setup.coordinator().run();
    expect(saved(setup).state).toBe('blocked');
    expect(saved(setup).blockedReason).toMatch(reason);
    expect(exists(setup.root, 'specs', 'blocked', 'a.md')).toBe(true);
  });

  it('does not merge a pull request that was retargeted', async () => {
    const setup = published(autonomy(2));
    const [item] = await setup.coordinator().run();
    setup.pr.baseRefName = 'staging';
    await expect(setup.coordinator().approve('a', 'Ada', item!.headSha!)).rejects.toThrow(/staging/);
    expect(merges(setup.pr)).toBe(0);
  });
});

describe('credentials in raw output', () => {
  it('keeps the output of a failed setup out of the tracker and the token out of everything', async () => {
    const setup = line({ config: { checks: { setup: [[process.execPath, '-e', `console.error('registry refused: ' + ${TOKEN_CODE}); process.exit(1)`]] } } });
    const [item] = await setup.coordinator().run();
    expect(item!.state).toBe('blocked');
    expect(item!.blockedReason).toContain('registry refused: [redacted]');
    const note = read(setup.root, 'specs', 'blocked', 'a.md');
    expect(note).not.toContain('[redacted]');
    expect(note).toContain('sfactory status');
    expect(item!.history.at(-1)!.reason).not.toContain('[redacted]');
    expect(read(setup.root, '.factory', 'state.json')).not.toContain(TOKEN);
  });

  it('gives the tracker a summary when an agent fails', async () => {
    const setup = line();
    setup.harness.steps.builder = [() => ({ status: 'failed', error: `401 for ${TOKEN} at https://user:hunter2hunter2@host/x` })];
    const [item] = await setup.coordinator().run();
    expect(item!.blockedReason).toContain('401 for [redacted]');
    expect(item!.blockedReason).not.toContain('hunter2');
    expect(read(setup.root, 'specs', 'blocked', 'a.md')).not.toContain('401');
    expect(read(setup.root, '.factory', 'state.json')).not.toContain(TOKEN);
  });

  it('cleans check output before it is saved and sent to the builder', async () => {
    const code = `const ok = require('fs').existsSync('ok.txt'); if (!ok) console.log('using ' + ${TOKEN_CODE}); process.exit(ok ? 0 : 1)`;
    const setup = line({ config: { checks: { required: { test: [process.execPath, '-e', code] } } } });
    setup.harness.steps.builder = [builds({ 'a.txt': 'x\n' }), builds({ 'ok.txt': 'x\n' })];
    await setup.coordinator().run();
    const repair = setup.harness.calls.filter((c) => c.role === 'builder')[1]!;
    expect(repair.prompt).toContain('using [redacted]');
    expect(repair.prompt).not.toContain(TOKEN);
    expect(read(setup.root, '.factory', 'state.json')).not.toContain(TOKEN);
  });

  it('cleans what a reviewer quotes', async () => {
    const setup = line();
    setup.harness.steps.reviewer = [(r) => ({ output: { ...(verdict('PASS')(r).output as object), summary: `Found ${TOKEN} in a log.` } })];
    expect((await setup.coordinator().run())[0]!.reviews[0]!.summary).toBe('Found [redacted] in a log.');
  });
});

describe('the queue', () => {
  it('saves only the item it takes', async () => {
    const setup = line({ specs: { a: '---\npriority: 1\n---\n# First', b: '# Second' } });
    await setup.coordinator().run({ once: true });
    expect(setup.coordinator().store.items().map((i) => i.id)).toEqual(['a']);
  });

  it('builds nothing that is no longer ready', async () => {
    const setup = line();
    await setup.coordinator(autonomy(0)).run();
    expect(saved(setup)).toMatchObject({ state: 'planning', claimed: false });
    spec(setup.root, 'inbox', '---\nstatus: draft\n---\n# Add a thing\n\nMake it work.\n');
    expect(await setup.coordinator().run()).toEqual([]);
    expect(await setup.coordinator().preview()).toEqual([]);
    expect(setup.harness.roles()).toEqual(['architect']);
  });

  it('plans and classifies again when the request changed before it was claimed', async () => {
    const setup = line();
    await setup.coordinator(autonomy(0)).run();
    expect(saved(setup).risk).toBe('yellow');
    spec(setup.root, 'inbox', '# Add a thing\n\nAlso change the payment total.\n');
    expect((await setup.coordinator().preview())[0]).toMatchObject({ risk: 'red', slot: 'high-stakes-coder' });
    const [item] = await setup.coordinator().run();
    expect(item).toMatchObject({ risk: 'red', humanReview: true, slot: 'high-stakes-coder', state: 'ready_for_approval' });
    expect(setup.harness.roles()).toEqual(['architect', 'architect', 'builder', 'reviewer']);
    expect(setup.harness.calls[1]!.prompt).toContain('payment total');
    expect(setup.harness.calls[2]!.prompt).toContain('payment total');
  });

  it('goes on with the others when one item cannot resume', async () => {
    const setup = line({ specs: { a: '# Add a thing', b: '# Second' } });
    setup.harness.steps.reviewer = [verdict('REVISE'), verdict('REVISE'), verdict('REVISE')];
    await setup.coordinator().run({ once: true });
    expect(saved(setup).state).toBe('blocked');
    move(setup.root, 'blocked', 'inbox');
    expect((await setup.coordinator().run()).map((i) => i.id)).toEqual(['b']);
    expect(setup.ctx.text()).toContain('cannot resume');
  });
});

describe('resuming with another request', () => {
  const blockedBuild = async (): Promise<Line> => {
    const setup = line({ config: { checks: { required: { test: [process.execPath, '-e', "process.exit(require('fs').existsSync('ok.txt') ? 0 : 1)"] } } } });
    await setup.coordinator().run();
    expect(saved(setup)).toMatchObject({ state: 'blocked', risk: 'green', headSha: expect.any(String) as string });
    return setup;
  };

  it('needs the ready mark, because the decision to resume was about the old request', async () => {
    const setup = await blockedBuild();
    const before = saved(setup);
    spec(setup.root, 'blocked', '# Add a login\n\nCheck the password.\n');
    await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow(/not marked as ready/);
    expect(saved(setup)).toEqual(before);
  });

  it.each([['in the queue', {}], ['by name', { item: 'a' }]])('starts over once it is marked as ready, with a new class, plan and branch (%s)', async (_how, options) => {
    const setup = await blockedBuild();
    const old = saved(setup);
    move(setup.root, 'blocked', 'inbox');
    spec(setup.root, 'inbox', '# Add a login\n\nCheck the password.\n');
    setup.harness.steps.builder = [builds({ 'ok.txt': 'x\n' })];
    const [item] = await setup.coordinator().run(options);
    expect(item).toMatchObject({ title: 'Add a login', risk: 'red', slot: 'high-stakes-coder', humanReview: true, state: 'ready_for_approval', branch: 'factory/a-2' });
    expect(setup.harness.calls.filter((c) => c.role === 'architect')).toHaveLength(2);
    // Nothing of the old candidate is in the new one, and nothing of it is lost.
    expect(git(setup.root, ['ls-tree', '--name-only', item!.headSha!])).not.toContain('work.txt');
    expect(git(setup.root, ['rev-parse', 'factory/a'])).toBe(old.headSha);
    expect(exists(setup.root, '.factory', 'artifacts', 'a', 'superseded-1', 'plan.md')).toBe(true);
  });

  it('continues the old candidate when the request is the same', async () => {
    const setup = await blockedBuild();
    setup.harness.steps.builder = [builds({ 'ok.txt': 'x\n' })];
    expect((await setup.coordinator().run({ item: 'a' }))[0]).toMatchObject({ state: 'ready_for_approval', branch: 'factory/a' });
    expect(setup.harness.calls.filter((c) => c.role === 'architect')).toHaveLength(1);
  });

  it('asks for a new item once the old request was reviewed', async () => {
    const setup = line();
    setup.harness.steps.reviewer = [verdict('BLOCKED')];
    await setup.coordinator().run();
    spec(setup.root, 'blocked', '# Add a login\n');
    await expect(setup.coordinator().run({ item: 'a' })).rejects.toThrow(/Put the new scope into a new item/);
    expect(saved(setup)).toMatchObject({ state: 'blocked', title: 'Add a thing' });
  });
});

describe('the visual gate', () => {
  const pass: Step = verdict('PASS');
  const ui = (step: Step): Line => {
    const setup = line();
    setup.harness.steps.builder = [builds({ 'work.txt': 'x\n', 'src/Button.tsx': 'export const Button = () => null;\n' }, { family: 'anthropic' })];
    setup.harness.steps['visual-reviewer'] = [step];
    return setup;
  };
  const answeredBy = (family: string): Step => (r) => {
    captures(r);
    return { ...pass(r), family };
  };

  it('rejects a judge from the family of the author', async () => {
    const [item] = await ui(answeredBy('anthropic')).coordinator().run();
    expect(item!.state).toBe('blocked');
    expect(item!.blockedReason).toContain('anthropic');
    expect(item!.visual).toBeUndefined();
  });

  it('records which family really judged', async () => {
    const [item] = await ui(answeredBy('deepseek')).coordinator().run();
    expect(item).toMatchObject({ state: 'ready_for_approval', visual: { verdict: 'PASS', family: 'deepseek' } });
  });

  const damage = (r: DispatchRequest): void => {
    captures(r);
    write(/--out "([^"]+)"/.exec(r.prompt)![1]!, { 'capture.json': '{' });
  };
  it.each<[string, (r: DispatchRequest) => void]>([
    ['nothing was captured', () => undefined],
    ['the manifest is damaged', damage],
    ['a step failed', (r) => captures(r, { status: 'failed', failures: [{ step: 'Save' }] })],
    ['the captures show another commit', (r) => captures(r, { commit: 'b'.repeat(40) })],
    ['the checkout had changes', (r) => captures(r, { dirty: true })],
    ['a size is missing', (r) => captures(r, { shots: [{ viewport: '1440x900', file: '1440x900-01-home.png' }] })],
    ['a file is missing', (r) => captures(r, {}, true)],
    ['the manifest stands in for the pictures', (r) => captures(r, { shots: ['1440x900', '390x844'].map((viewport) => ({ viewport, file: 'capture.json' })) })],
    ['a file is outside of the folder', (r) => captures(r, { shots: ['1440x900', '390x844'].map((viewport) => ({ viewport, file: '../../spec.md' })) })],
  ])('never accepts PASS when %s', async (_why, capture) => {
    const setup = ui((r) => {
      capture(r);
      return pass(r);
    });
    const [item] = await setup.coordinator().run();
    expect(setup.harness.roles()).toContain('visual-reviewer');
    expect(item!.state).toBe('blocked');
    expect(item!.visual).toBeUndefined();
  });
});

describe('judges with their own worktree', () => {
  /** Like T3 Code: every thread without an id gets a new worktree. */
  const t3 = (tamper?: (cwd: string) => void, lost = false): Line => {
    const setup = line();
    const { harness, root } = setup;
    harness.managesWorktrees = true;
    const dispatch = harness.dispatch.bind(harness);
    let n = 0;
    harness.dispatch = async (request) => {
      let { cwd } = request;
      if (request.worktree) {
        cwd = path.join(root, '.factory', `t3-${++n}`);
        const branch = lost && request.role === 'reviewer' ? 'elsewhere' : request.worktree.branch;
        git(root, ['worktree', 'add', '--quiet', '-b', branch, cwd, request.worktree.base]);
      }
      const answer = await dispatch({ ...request, cwd });
      if (request.role === 'reviewer') tamper?.(cwd);
      return { ...answer, threadId: request.threadId ?? `thread-${n}` };
    };
    return setup;
  };

  it('accepts a judge that left its checkout alone', async () => {
    expect((await t3().coordinator().run())[0]!.state).toBe('ready_for_approval');
  });

  it.each<[string, (cwd: string) => void]>([
    ['edits', (cwd) => write(cwd, { 'work.txt': 'helpful fix\n' })],
    ['adds a file', (cwd) => write(cwd, { 'extra.txt': 'x\n' })],
    ['commits', (cwd) => void git(cwd, ['commit', '--quiet', '--allow-empty', '--message', 'x'])],
  ])('rejects a judge that %s there', async (_what, tamper) => {
    const [item] = await t3(tamper).coordinator().run();
    expect(item).toMatchObject({ state: 'blocked', reviews: [] });
    expect(item!.blockedReason).toMatch(/changed/);
  });

  it('rejects a judge whose checkout cannot be found', async () => {
    const [item] = await t3(undefined, true).coordinator().run();
    expect(item).toMatchObject({ state: 'blocked', reviews: [] });
    expect(item!.blockedReason).toContain('not found');
  });
});

describe('tracker updates', () => {
  it('stay in order behind one that failed', async () => {
    const { tracker, coordinator, root } = line();
    const update = tracker.updateStatus.bind(tracker);
    const complete = tracker.complete.bind(tracker);
    const sent: string[] = [];
    let offline = true;
    tracker.updateStatus = async (id, state) => {
      if (offline) throw new Error('offline');
      sent.push(state);
      return update(id, state);
    };
    tracker.complete = async (id, summary) => {
      sent.push('completed');
      return complete(id, summary);
    };
    const [item] = await coordinator().run();
    // Status updates still fail when the merge is reported.
    await coordinator().approve('a', 'Ada', item!.headSha!);
    expect(sent).toEqual([]);
    offline = false;
    await coordinator().run();
    expect(sent.at(-1)).toBe('completed');
    expect(sent.filter((s) => s === 'completed')).toHaveLength(1);
    expect(coordinator().store.pendingSync).toEqual([]);
    expect(exists(root, 'specs', 'completed', 'a.md')).toBe(true);
    expect(exists(root, 'specs', 'active', 'a.md')).toBe(false);
  });

  it('catch up within a run as soon as the tracker answers again', async () => {
    const { tracker, coordinator } = line();
    const update = tracker.updateStatus.bind(tracker);
    let failures = 1;
    tracker.updateStatus = async (id, state) => (failures-- > 0 ? Promise.reject(new Error('blip')) : update(id, state));
    await coordinator().run();
    expect(coordinator().store.pendingSync).toEqual([]);
  });
});

describe('the review limit', () => {
  const invalid: Step = () => ({ reply: 'Looks good to me!' });

  it('counts answers that cannot be used', async () => {
    const { harness, coordinator } = line();
    harness.steps.reviewer = [invalid, (r) => ({ output: { ...(verdict('PASS')(r).output as object), reviewed_sha: 'f'.repeat(40) } }), invalid];
    await coordinator().run();
    await coordinator().run({ item: 'a' });
    const [item] = await coordinator().run({ item: 'a' });
    expect(item).toMatchObject({ state: 'blocked', reviewAttempts: 3, reviews: [] });
    await expect(coordinator().run({ item: 'a' })).rejects.toThrow(/cannot resume/);
    expect(harness.roles().filter((r) => r === 'reviewer')).toHaveLength(3);
  });

  it('asks for a follow-up after an answer that could not be used', async () => {
    const { harness, coordinator } = line();
    harness.steps.reviewer = [invalid, verdict('REVISE')];
    await coordinator().run();
    await coordinator().run({ item: 'a' });
    const [first, second, third] = harness.calls.filter((c) => c.role === 'reviewer').map((c) => c.prompt);
    expect(first).toContain('This is the only full review');
    expect(second).toContain('This is a follow-up review. No earlier findings are on record');
    expect(second).not.toContain('only full review');
    expect(third).toContain('Confirm that each earlier finding is really fixed');
    expect(third).toContain('Duplicate record');
  });

  it('is saved before the reviewer starts', async () => {
    const { harness, coordinator } = line();
    let during: number | undefined;
    harness.steps.reviewer = [(r) => {
      during = coordinator().store.get('a')!.reviewAttempts;
      return verdict('PASS')(r);
    }];
    await coordinator().run();
    expect(during).toBe(1);
  });

  it('is not spent while a person has not answered, or when no review took place', async () => {
    const { harness, coordinator } = line();
    harness.steps.reviewer = [() => ({ status: 'manual', instructions: '' }), () => ({ status: 'manual', instructions: '' }), () => ({ status: 'failed', error: 'not signed in' })];
    await coordinator().run();
    await coordinator().run();
    await coordinator().run();
    const [item] = await coordinator().run({ item: 'a' });
    expect(item).toMatchObject({ state: 'ready_for_approval', reviewAttempts: 1, reviews: [{ kind: 'full' }] });
    // The same step, so the same answer file.
    expect(new Set(harness.calls.filter((c) => c.role === 'reviewer').map((c) => path.basename(c.resultFile)))).toEqual(new Set(['review-1.json']));
  });
});

describe('usage during a run', () => {
  it('honors a cap that is recorded while the factory is working', async () => {
    const { harness, coordinator } = line();
    const running = coordinator();
    harness.steps.architect = [(): ReturnType<Step> => {
      // Another process: sfactory budget --set
      for (const plan of ['claude', 'codex', 'antigravity', 'deepseek']) coordinator().usage.setUsed(plan, 80);
      return { reply: 'Plan.' };
    }];
    const [item] = await running.run();
    expect(item!.state).toBe('building');
    expect(item!.waiting).toMatch(/cap/);
    expect(harness.roles()).toEqual(['architect']);
    expect(coordinator().usage.isCapped('claude')).toBe(true);
  });
});
