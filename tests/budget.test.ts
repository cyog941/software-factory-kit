import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { UsageLedger, clutterGateAvailable, handoffAdvice, nextReview, parsePlanSetting } from '../src/core/budget.js';
import { withFileLock } from '../src/util/fs.js';
import { factoryConfig, item, packageRoot, read, review, tempDir, write } from './helpers/fakes.js';

const DAY = 86_400_000;

function ledger(plans: Record<string, unknown> = { claude: { window_days: 7, reset_anchor: '2026-12-14T00:00:00Z' } }, start = '2026-12-14T00:00:00Z') {
  const file = path.join(tempDir(), 'usage.json');
  const clock = { now: new Date(start) };
  const config = factoryConfig({ budget: { plans } }).budget;
  const open = (): UsageLedger => new UsageLedger(file, config, () => clock.now);
  return { file, clock, open, usage: open() };
}

describe('plan usage', () => {
  it('stops a plan at exactly 80%', () => {
    const { usage } = ledger();
    usage.setUsed('claude', 79.9);
    expect(usage.isCapped('claude')).toBe(false);
    usage.setUsed('claude', 80);
    expect(usage.status('claude')).toMatchObject({ capped: true, pace: 'capped', dailyAllowance: 0 });
  });

  it('honors a stricter cap', () => {
    const file = path.join(tempDir(), 'usage.json');
    const usage = new UsageLedger(file, factoryConfig({ budget: { plan_usage_threshold: 0.5, plans: { claude: {} } } }).budget, () => new Date());
    usage.setUsed('claude', 50);
    expect(usage.isCapped('claude')).toBe(true);
  });

  it('spreads what is left over the days until the reset', () => {
    const { usage, clock } = ledger();
    clock.now = new Date('2026-12-17T00:00:00Z');
    usage.setUsed('claude', 40);
    const status = usage.status('claude');
    expect(status.resetsAt.toISOString()).toBe('2026-12-21T00:00:00.000Z');
    expect(status.daysLeft).toBe(4);
    expect(status.dailyAllowance).toBe(10);
    expect(status.pace).toBe('on pace');
    usage.setUsed('claude', 60);
    expect(usage.status('claude').pace).toBe('ahead of pace');
  });

  it('forgets a percentage when its window is over', () => {
    const { usage, clock } = ledger();
    usage.setUsed('claude', 95);
    clock.now = new Date(clock.now.getTime() + 7 * DAY + 1);
    expect(usage.status('claude')).toMatchObject({ capped: false, pace: 'unknown' });
    expect(usage.status('claude').usedPct).toBeUndefined();
  });

  it('starts the window at the first record when no reset date is known', () => {
    const { usage, clock } = ledger({ codex: { window_days: 2 } });
    usage.setUsed('codex', 90);
    clock.now = new Date(clock.now.getTime() + DAY);
    expect(usage.isCapped('codex')).toBe(true);
    clock.now = new Date(clock.now.getTime() + 1.5 * DAY);
    expect(usage.isCapped('codex')).toBe(false);
  });

  it('reports missing data as unknown, never as zero', () => {
    const { usage } = ledger();
    expect(usage.status('claude')).toMatchObject({ pace: 'unknown', capped: false });
    expect('usedPct' in usage.status('claude')).toBe(false);
  });

  it('adds up calls and cost in usage.json', () => {
    const { usage, open, file } = ledger();
    usage.recordCall('claude', { inputTokens: 10, outputTokens: 5, costUsd: 0.25 });
    usage.recordCall('claude', { costUsd: 0.5 });
    expect(open().status('claude')).toMatchObject({ calls: 2, costUsd: 0.75 });
    expect(JSON.parse(read(file))).toMatchObject({ version: 1, plans: { claude: { inputTokens: 10, outputTokens: 5 } } });
  });

  it('refuses a damaged usage file, because ignoring it would lift the cap', () => {
    const { file, open } = ledger();
    write(path.dirname(file), { 'usage.json': '{' });
    expect(open).toThrow(/not valid JSON/);
    write(path.dirname(file), { 'usage.json': '{"version":1,"plans":{"claude":{"usedPct":"lots"}}}' });
    expect(open).toThrow(/unexpected format/);
  });

  it('sees and keeps what another process recorded', () => {
    const { usage, open } = ledger({ claude: {}, codex: {} });
    const other = open();
    usage.recordCall('claude', { costUsd: 1 });
    other.setUsed('claude', 85);
    expect(usage.isCapped('claude')).toBe(true);
    usage.recordCall('claude', { costUsd: 1 });
    other.recordCall('codex');
    expect(open().status('claude')).toMatchObject({ usedPct: 85, calls: 2, costUsd: 2, capped: true });
    expect(open().status('codex').calls).toBe(1);
  });

  it('loses no update when processes write at the same time', async () => {
    const dir = tempDir();
    const source = fs.readFileSync(path.join(packageRoot, 'src', 'util', 'fs.ts'), 'utf8');
    const options = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };
    write(dir, {
      'count.json': '0',
      'fs.mjs': ts.transpileModule(source, { compilerOptions: options }).outputText,
      'errors.js': 'export class FactoryError extends Error {}',
      'package.json': '{"type":"module"}',
      'writer.mjs': `
        import fs from 'node:fs';
        import { withFileLock } from './fs.mjs';
        for (let i = 0; i < 20; i++) withFileLock('count.json', () => fs.writeFileSync('count.json', String(Number(fs.readFileSync('count.json', 'utf8')) + 1)));`,
    });
    await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, ['writer.mjs'], { cwd: dir })));
    expect(read(dir, 'count.json')).toBe('60');
    expect(fs.existsSync(path.join(dir, 'count.json.lock'))).toBe(false);
  }, 60_000);

  const locked = (age: number, owner: string | number): { file: string; lock: string } => {
    const file = path.join(tempDir(), 'usage.json');
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, `${owner} token`);
    const then = new Date(Date.now() - age);
    fs.utimesSync(lock, then, then);
    return { file, lock };
  };

  it('never takes a lock from a living process, however slow it is', () => {
    const { file, lock } = locked(60_000, process.ppid);
    // The owner finishes after a moment, so that the test does not wait for the whole time limit.
    const owner = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').rmSync(${JSON.stringify(lock)}), 600)`], { stdio: 'ignore' });
    const started = Date.now();
    withFileLock(file, () => undefined);
    expect(Date.now() - started).toBeGreaterThan(400);
    owner.kill();
  });

  it('keeps the lock of a living process for any time, also the one that guards the recovery', () => {
    const old = new Date(Date.now() - 86_400_000);
    const alive = locked(86_400_000, process.ppid);
    const guarded = locked(86_400_000, 999_999_999);
    fs.writeFileSync(`${guarded.lock}.recover`, String(process.ppid));
    fs.utimesSync(`${guarded.lock}.recover`, old, old);
    for (const [{ file }, held] of [[alive, alive.lock], [guarded, `${guarded.lock}.recover`]] as const) {
      const owner = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').rmSync(${JSON.stringify(held)}), 600)`], { stdio: 'ignore' });
      const started = Date.now();
      withFileLock(file, () => undefined);
      expect(Date.now() - started).toBeGreaterThan(400);
      owner.kill();
    }
  });

  it('recovers a lock at once when its owner is dead, and one without an owner after a long time', () => {
    for (const { file, lock } of [locked(0, 999_999_999), locked(3_600_000, '')]) {
      const started = Date.now();
      withFileLock(file, () => undefined);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(fs.readdirSync(path.dirname(lock))).toEqual([]);
    }
  });

  it('releases only its own lock', () => {
    const { file, lock } = locked(0, 999_999_999);
    withFileLock(file, () => fs.writeFileSync(lock, 'somebody else'));
    expect(read(lock)).toBe('somebody else');
  });

  it('parses --set values', () => {
    expect(parsePlanSetting('claude=45')).toEqual({ plan: 'claude', usedPct: 45 });
    expect(parsePlanSetting('codex=12.5%')).toEqual({ plan: 'codex', usedPct: 12.5 });
    for (const bad of ['claude', 'claude=', 'claude=101', '=5', 'claude=-1', 'claude=abc']) expect(() => parsePlanSetting(bad)).toThrow(/plan=percent/);
  });
});

describe('review limits', () => {
  it('allows one full review and two follow-ups', () => {
    const work = item();
    expect(nextReview(work, 2)).toEqual({ allowed: true, kind: 'full' });
    work.reviews.push(review());
    expect(nextReview(work, 2)).toEqual({ allowed: true, kind: 'followup' });
    work.reviews.push(review({ kind: 'followup' }));
    expect(nextReview(work, 2)).toEqual({ allowed: true, kind: 'followup' });
    work.reviews.push(review({ kind: 'followup' }));
    expect(nextReview(work, 2)).toMatchObject({ allowed: false });
    expect(nextReview(work, 99)).toMatchObject({ allowed: false });
  });

  it('counts attempts that gave no usable verdict', () => {
    expect(nextReview(item({ reviewAttempts: 1 }), 2)).toEqual({ allowed: true, kind: 'followup' });
    expect(nextReview(item({ reviewAttempts: 3, reviews: [review()] }), 2)).toMatchObject({ allowed: false });
  });

  it('can be configured lower', () => {
    expect(nextReview(item({ reviews: [review()] }), 0)).toMatchObject({ allowed: false });
  });

  it('runs the clutter gate once', () => {
    expect(clutterGateAvailable(item())).toBe(true);
    expect(clutterGateAvailable(item({ clutterGates: 1 }))).toBe(false);
  });
});

describe('thread handoff', () => {
  it('warns from turn 6 and hands off at turn 8', () => {
    const limits = factoryConfig().handoff;
    expect([0, 5, 6, 7, 8, 9].map((t) => handoffAdvice(t, limits))).toEqual(['continue', 'continue', 'warn', 'warn', 'handoff', 'handoff']);
  });
});
