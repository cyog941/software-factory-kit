import { describe, expect, it } from 'vitest';
import { runRetro } from '../src/commands/retro.js';
import {
  buildScorecard, failureModes, formatHours, parseLog, parseSince, renderFailureModes, renderRetro, scorecardRows, type Commit, type Scorecard,
} from '../src/core/retro.js';
import type { FactoryItem, ItemState } from '../src/core/state.js';
import type { Finding } from '../src/core/verdict.js';
import { NOW, git, item, read, review, tempRepo, testContext, write } from './helpers/fakes.js';

const since = parseSince('7d', NOW);
const hoursAgo = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000);
let n = 0;
const commit = (subject: string, overrides: Partial<Commit> = {}): Commit => ({
  sha: String(++n).padStart(40, '0'), at: hoursAgo(10), parents: ['a'.repeat(40)], subject, body: '', changedLines: 10, ...overrides,
});
const card = (commits: Commit[], items: FactoryItem[] = [], maxProposals = 3, targetDates = new Map<string, Date>()): Scorecard =>
  buildScorecard({ commits, items, since, until: NOW, maxProposals, targetDates });
const finding = (category: string, severity: Finding['severity'] = 'blocker'): Finding => ({
  severity, title: 'Data is lost', evidence: 'expected 1, found 0', category, file: undefined, line: undefined, fix: undefined,
});
const ended = (state: ItemState, at: string): Partial<FactoryItem> => ({ state, history: [{ from: 'building', to: state, at }] });

describe('period', () => {
  it('reads durations and dates', () => {
    expect(since.toISOString()).toBe('2026-12-10T12:00:00.000Z');
    expect(parseSince('48h', NOW).toISOString()).toBe('2026-12-15T12:00:00.000Z');
    expect(parseSince('2w', NOW).toISOString()).toBe('2026-12-03T12:00:00.000Z');
    expect(parseSince('2026-12-01', NOW).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(() => parseSince('soon', NOW)).toThrow(/not a period/);
  });
});

describe('git history', () => {
  it('parses a log and ignores generated files', () => {
    const stats = '\n\n10\t5\tsrc/a.ts\n-\t-\timage.png\n900\t2\tpackage-lock.json\n';
    const entry = ['\x1eabc', '2026-12-16T00:00:00Z', 'p1 p2', 'Merge x', 'Body\nline', stats].join('\x1f');
    expect(parseLog(`${entry}\n`)).toEqual([
      { sha: 'abc', at: new Date('2026-12-16T00:00:00Z'), parents: ['p1', 'p2'], subject: 'Merge x', body: 'Body\nline', changedLines: 15 },
    ]);
    expect(parseLog('')).toEqual([]);
  });
});

describe('scorecard', () => {
  it('calculates break rate, recovery time and oversized changes', () => {
    const broken = commit('feat: a (#1)', { at: hoursAgo(30) });
    const older = 'f'.repeat(40);
    const result = card(
      [
        broken,
        commit('feat: b (#2)', { changedLines: 450 }),
        commit('feat: c (#3)', { changedLines: 400 }),
        commit('Merge branch x', { parents: ['a', 'b'] }),
        commit('chore: not a pull request'),
        commit('Revert "feat: a" (#4)', { at: hoursAgo(26), body: `This reverts commit ${broken.sha}.` }),
        commit('hotfix: totals (#5)', { at: hoursAgo(20), body: `Fixes-Forward: ${older}` }),
        commit('fix: an ordinary bug'),
      ],
      [],
      3,
      new Map([[older, hoursAgo(220)]]),
    );
    expect(result).toMatchObject({ mergedPrs: 6, reverts: 1, fixForwards: 1, breakRate: 0.5, oversizedPrs: 1, largestPr: 450 });
    // Median of 4 and 200 hours.
    expect(result.recoveryHours).toBe(102);
  });

  it('says unknown instead of inventing a zero', () => {
    const empty = card([]);
    expect(empty.breakRate).toBeUndefined();
    expect(empty.recoveryHours).toBeUndefined();
    expect(empty.firstPassRate).toBeUndefined();
    expect(empty.proposals).toEqual([]);
    expect(Object.fromEntries(scorecardRows(empty))).toMatchObject({
      'Break rate': 'unknown (0 reverted, 0 fixed forward)',
      'Recovery time (median)': 'unknown',
    });
    expect(card([commit('feat: a (#1)')]).breakRate).toBe(0);
    expect([formatHours(1.25), formatHours(72)]).toEqual(['1.3 hours', '3.0 days']);
  });

  it('counts items and first reviews inside the period', () => {
    const at = hoursAgo(5).toISOString();
    const old = hoursAgo(400).toISOString();
    const result = card([], [
      item({ id: 'a', ...ended('completed', at), reviews: [review({ at, verdict: 'REVISE' }), review({ at })] }),
      item({ id: 'b', ...ended('completed', at), reviews: [review({ at })] }),
      item({ id: 'c', ...ended('completed', old), reviews: [review({ at: old })] }),
    ]);
    expect(result).toMatchObject({ itemsCompleted: 2, itemsBlocked: 0, reviews: 3, firstPassRate: 0.5 });
  });

  it('proposes at most three things: tests first, never a new rule', () => {
    const at = hoursAgo(5).toISOString();
    const items = ['a', 'b'].map((id) =>
      item({
        id,
        ...ended('blocked', at),
        blockedReason: 'stuck',
        updatedAt: hoursAgo(100).toISOString(),
        reviews: [review({ at, verdict: 'REVISE', findings: [finding('data-loss')] })],
      }),
    );
    const commits = [commit('feat: a (#1)', { changedLines: 900 }), commit('Revert "x" (#2)')];
    const { proposals } = card(commits, items, 9);
    expect(proposals.map((p) => p.kind)).toEqual(['regression test', 'regression test', 'deletion']);
    expect(proposals[1]!.title).toContain('"data-loss"');
    expect(card(commits, items, 1).proposals).toHaveLength(1);
    expect(renderRetro(card(commits, items))).toContain('1. **Cover the change that was reverted or hot-fixed** (regression test)');
  });
});

describe('failure modes', () => {
  const items = [
    item({ id: 'a', reviews: [review({ verdict: 'REVISE', findings: [finding('Data Loss'), finding('x', 'minor')] })] }),
    item({ id: 'b', reviews: [review({ verdict: 'REVISE', findings: [finding('data-loss')] }), review({ findings: [finding('ignored')] })] }),
  ];

  it('groups serious findings from rejected reviews', () => {
    expect(failureModes(items)).toEqual([
      { name: 'data-loss', count: 2, items: ['a', 'b'], lastSeen: NOW.toISOString(), evidence: 'Data is lost: expected 1, found 0' },
    ]);
  });

  it('refreshes the table and keeps notes', () => {
    const first = renderFailureModes(failureModes(items));
    expect(first).toContain('| data-loss | 2 | a, b | 2026-12-17 |');
    const edited = first.replace('## Notes', '## Notes\n\nCovered by saves.test.ts');
    const second = renderFailureModes([], edited);
    expect(second).toContain('Covered by saves.test.ts');
    expect(second).not.toContain('data-loss');
    expect(renderFailureModes([], 'My old notes')).toContain('My old notes');
  });
});

describe('sfactory retro', () => {
  it('reads real history', async () => {
    const root = tempRepo({ 'factory.yaml': 'version: 1\nproject: { name: x }\n' });
    const at = (hours: number) => ({ GIT_AUTHOR_DATE: hoursAgo(hours).toISOString(), GIT_COMMITTER_DATE: hoursAgo(hours).toISOString() });
    const merge = (name: string, lines: number, hours: number): string => {
      git(root, ['checkout', '--quiet', '-b', name]);
      write(root, { [`${name}.txt`]: 'line\n'.repeat(lines) });
      git(root, ['add', '--all']);
      git(root, ['commit', '--quiet', '--message', `feat: ${name}`], at(hours));
      git(root, ['checkout', '--quiet', 'main']);
      git(root, ['merge', '--quiet', '--no-ff', '--message', `Merge ${name}`, name], at(hours));
      return git(root, ['rev-parse', 'HEAD']);
    };
    git(root, ['commit', '--quiet', '--amend', '--no-edit'], at(400));
    const bad = merge('bad', 5, 20);
    merge('big', 500, 15);
    git(root, ['revert', '--no-edit', '--mainline', '1', bad], at(14));

    const ctx = testContext({ cwd: root });
    const result = await runRetro(ctx);
    expect(result).toMatchObject({ mergedPrs: 2, reverts: 1, breakRate: 0.5, recoveryHours: 6, oversizedPrs: 1, largestPr: 500 });
    expect(read(root, '.factory', 'retros', '2026-12-17.md')).toContain('| Break rate | 50% (1 reverted, 0 fixed forward) |');
    expect(read(root, '.factory', 'failure-modes.md')).toContain('# Failure modes');
    ctx.lines.length = 0;
    await runRetro(ctx, { since: '1h', json: true });
    expect(JSON.parse(ctx.text())).toMatchObject({ mergedPrs: 0, proposals: [] });
  });
});
