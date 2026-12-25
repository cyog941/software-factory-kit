import { describe, expect, it } from 'vitest';
import { runRetro } from '../src/commands/retro.js';
import { runStatus } from '../src/commands/status.js';
import { buildScorecard, renderRetro } from '../src/core/retro.js';
import { renderReport } from '../src/core/report.js';
import { formatDuration, hoursToLand, measureSpeed, speedMetrics } from '../src/core/speed.js';
import type { FactoryItem } from '../src/core/state.js';
import { Store } from '../src/core/store.js';
import { NOW, item, read, exists, review, tempRepo, testContext } from './helpers/fakes.js';

const at = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const DAY = 24;

/** An item that started and ended this many hours ago. */
const run = (id: string, started: number, ended: number, repairs = 0, overrides: Partial<FactoryItem> = {}): FactoryItem =>
  item({
    id,
    state: 'completed',
    createdAt: at(started + 100),
    updatedAt: at(ended),
    history: [{ from: 'queued', to: 'planning', at: at(started) }, { from: 'ready_for_approval', to: 'completed', at: at(ended) }],
    reviews: [...Array.from({ length: repairs }, () => review({ verdict: 'REVISE', at: at(ended) })), review({ at: at(ended) })],
    ...overrides,
  });
const blocked = (id: string, ended: number, overrides: Partial<FactoryItem> = {}): FactoryItem =>
  run(id, ended + 1, ended, 0, { state: 'blocked', history: [{ from: 'reviewing', to: 'blocked', at: at(ended) }], reviews: [review({ verdict: 'REVISE' })], ...overrides });

const week = [
  run('a', 12, 10),
  run('b', 30, 24, 1),
  run('c', 60, 50, 2),
  blocked('d', 20),
  // Before this week.
  run('e', 9 * DAY + 20, 9 * DAY),
  run('f', 10 * DAY + 4, 10 * DAY, 1),
  // Older than both, still running, and blocked before any review.
  run('g', 20 * DAY, 19 * DAY),
  item({ id: 'h', state: 'building', reviews: [review({ verdict: 'REVISE' })] }),
  blocked('i', 5, { reviews: [] }),
];

describe('speed week over week', () => {
  it('compares both weeks', () => {
    const speed = measureSpeed(week, NOW);
    expect(speed.current).toEqual({
      since: at(7 * DAY), until: NOW.toISOString(), shipped: 3, medianHours: 6, averageHours: 6, reviewedRuns: 4, repairedRuns: 3, repairShare: 0.75,
    });
    expect(speed.previous).toMatchObject({ shipped: 2, medianHours: 12, averageHours: 12, reviewedRuns: 2, repairedRuns: 1, repairShare: 0.5 });
    expect(speedMetrics(speed)).toEqual([
      { name: 'Shipped', current: '3', previous: '2', change: '+1', trend: 'better' },
      { name: 'Time to land (median)', current: '6.0 hours', previous: '12.0 hours', change: '-6.0 hours', trend: 'better' },
      { name: 'Time to land (average)', current: '6.0 hours', previous: '12.0 hours', change: '-6.0 hours', trend: 'better' },
      { name: 'Runs that needed a repair', current: '75% (3 of 4)', previous: '50% (1 of 2)', change: '+25 points', trend: 'worse' },
    ]);
  });

  it('tells the median from the average', () => {
    expect(measureSpeed([run('a', 2, 1), run('b', 3, 1), run('c', 31, 1)], NOW).current).toMatchObject({ medianHours: 2, averageHours: 11 });
  });

  it('has no numbers without history', () => {
    const speed = measureSpeed([], NOW);
    expect(speed.current).toEqual({ since: at(7 * DAY), until: NOW.toISOString(), shipped: 0, reviewedRuns: 0, repairedRuns: 0 });
    expect(speedMetrics(speed).map((m) => [m.current, m.previous, m.change])).toEqual([['0', '0', 'no change'], ['n/a', 'n/a', 'n/a'], ['n/a', 'n/a', 'n/a'], ['n/a', 'n/a', 'n/a']]);
  });

  it('does not invent a change after a single week', () => {
    const metrics = speedMetrics(measureSpeed([run('a', 12, 10)], NOW));
    expect(metrics.map((m) => m.change)).toEqual(['+1', 'n/a', 'n/a', 'n/a']);
    expect(metrics.map((m) => m.current)).toEqual(['1', '2.0 hours', '2.0 hours', '0% (0 of 1)']);
  });

  it('counts the boundary once', () => {
    const speed = measureSpeed([run('a', 7 * DAY + 1, 7 * DAY), run('b', 14 * DAY + 1, 14 * DAY), run('c', 1, 0)], NOW);
    expect([speed.current.shipped, speed.previous.shipped]).toEqual([2, 1]);
  });

  it('counts a repair after a visual review', () => {
    const visual = run('a', 12, 10);
    visual.history.splice(1, 0, { from: 'visual_qa', to: 'building', at: at(11) });
    expect(measureSpeed([visual], NOW).current.repairShare).toBe(1);
  });

  it('survives damaged and missing dates', () => {
    expect(hoursToLand(run('a', 5, 10))).toBe(0);
    expect(hoursToLand(run('a', 5, 1, 0, { history: [{ from: 'queued', to: 'planning', at: 'broken' }, { from: 'ready_for_approval', to: 'completed', at: at(1) }] }))).toBeUndefined();
    expect(hoursToLand(run('a', 5, 1, 0, { history: [], createdAt: at(4) }))).toBe(3);
    expect(JSON.stringify(speedMetrics(measureSpeed([run('a', 5, 1, 0, { history: [], createdAt: 'x', updatedAt: 'y' })], NOW)))).not.toContain('NaN');
  });

  it('writes durations people can read', () => {
    expect([undefined, 0, 0.2, 0.999, 1.25, 72].map(formatDuration)).toEqual(['n/a', '0 min', '12 min', '1.0 hours', '1.3 hours', '3.0 days']);
  });
});

describe('where the speed is shown', () => {
  const project = (items: FactoryItem[]) => {
    const root = tempRepo({ 'factory.yaml': 'version: 1\nproject: { name: "Tom & <Jerry>" }\n' });
    const store = new Store(root);
    items.forEach((i) => store.put(i));
    return { root, ctx: testContext({ cwd: root }) };
  };

  it('is in status and retro, as text and as JSON', async () => {
    const { root, ctx } = project(week);
    await runStatus(ctx);
    expect(ctx.text()).toMatch(/LAST 7 DAYS\s+7 DAYS BEFORE\s+CHANGE\n\s+Shipped\s+3\s+2\s+\+1/);
    ctx.lines.length = 0;
    await runStatus(ctx, { json: true });
    expect(JSON.parse(ctx.text())).toMatchObject({ speed: { current: { shipped: 3 }, previous: { shipped: 2 } } });
    ctx.lines.length = 0;
    await runRetro(ctx);
    expect(ctx.text()).toMatch(/Runs that needed a repair\s+75% \(3 of 4\)\s+50% \(1 of 2\)\s+\+25 points/);
    expect(read(root, '.factory', 'retros', '2026-12-17.md')).toContain('| Shipped | 3 | 2 | +1 |');
  });

  it('writes the report where it is asked to', async () => {
    const { root, ctx } = project(week);
    await runRetro(ctx);
    expect(exists(root, '.factory', 'retros', '2026-12-17.html')).toBe(false);
    await runRetro(ctx, { html: true });
    expect(exists(root, '.factory', 'retros', '2026-12-17.html')).toBe(true);
    await runRetro(ctx, { html: 'out/week.html' });
    expect(read(root, 'out', 'week.html')).toContain('Tom &amp; &lt;Jerry&gt;');
    expect(ctx.text()).toContain('week.html');
    await expect(runRetro(ctx, { html: '.' })).rejects.toThrow(/is a folder/);
  });

  it('keeps credentials and local paths out of the report', async () => {
    const { root, ctx } = project([]);
    const store = new Store(root);
    for (const id of ['x', 'y']) store.put(blocked(id, 3, { title: `Use --password hunter22 for ${id}`, blockedReason: `failed in ${root} and ${root.replaceAll('\\', '/')}/src` }));
    await runRetro(ctx, { html: 'week.html' });
    const page = read(root, 'week.html');
    expect(page).toContain('Narrow the specs that end up blocked');
    expect(page).not.toContain('hunter22');
    expect(page).not.toContain(root);
    expect(page).not.toContain(root.replaceAll('\\', '/'));
  });

  it.each(['', '/', 'C:\\', 'C:/'])('leaves the text alone when the home folder is %j', async (home) => {
    const title = 'Choose a / b on C:\\ or C:/ today';
    const { root, ctx } = project([run('a', 12, 10, 0, { title })]);
    await runRetro({ ...ctx, home }, { html: 'week.html' });
    const page = read(root, 'week.html');
    expect(page).toContain(title);
    expect(page).not.toContain('[redacted]');
  });
});

describe('report', () => {
  const card = (items: FactoryItem[]) => buildScorecard({ commits: [], items, since: new Date(at(7 * DAY)), until: NOW, maxProposals: 3 });
  const attack = '</td><script>alert("x")</script><img src=x onerror=\'a\'>';

  it('stands alone: no scripts, no requests', () => {
    const html = renderReport({ project: 'x', card: card(week), items: week });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).not.toMatch(/<script|<link|<img|<iframe|https?:|url\(|@import|\bsrc=/i);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).not.toMatch(/NaN|undefined|\[object/);
  });

  it('shows speed, runs, repairs and recommendations', () => {
    const items = [...week, item({ id: 'old', state: 'building', updatedAt: at(100) })];
    const html = renderReport({ project: 'x', card: card(items), items });
    for (const text of ['+1 (better)', '-6.0 hours (better)', '75% (3 of 4)', '+25 points (worse)', 'Finish or delete', 'One repair', 'Two or more repairs']) expect(html).toContain(text);
    expect(html).toContain('<th scope="row" class="id">b</th><td>Add a thing</td><td>completed</td><td class="num">1</td><td class="num">6.0 hours</td>');
    expect(html.indexOf('class="id">h<')).toBeLessThan(html.indexOf('class="id">g<'));
  });

  it('does not count a run that a reviewer could not judge as passed', () => {
    const items = [
      run('a', 12, 10),
      blocked('b', 5, { reviews: [review({ verdict: 'BLOCKED' })] }),
      run('c', 12, 10, 0, { reviews: [review({ verdict: 'BLOCKED' }), review()] }),
      run('d', 12, 10, 1, { reviews: [review({ verdict: 'BLOCKED' }), review({ verdict: 'REVISE' }), review()] }),
      blocked('e', 5, { reviews: [review()], visual: { sha: 'a'.repeat(40), verdict: 'BLOCKED', summary: 'x' } }),
    ];
    const html = renderReport({ project: 'x', card: card(items), items });
    const size = (name: string): string | undefined => new RegExp(`>${name}</th><td class="num">(\\d+)<`).exec(html)?.[1];
    expect(['Passed the first time', 'Could not be judged', 'One repair', 'Two or more repairs'].map(size)).toEqual(['1', '3', '1', '0']);
  });

  it('escapes everything that people and agents wrote', () => {
    const finding = { severity: 'blocker' as const, title: attack, evidence: attack, category: undefined, file: undefined, line: undefined, fix: undefined };
    const items = ['1', '2'].map((n) => blocked(`${attack}${n}`, 3, { title: attack, blockedReason: attack, reviews: [review({ verdict: 'REVISE', findings: [finding], at: at(3) })] }));
    const html = renderReport({ project: attack, card: card(items), items });
    expect(html).not.toMatch(/<script|<img/i);
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&lt;img src=x onerror=&#39;a&#39;&gt;');
  });

  it('is calm without history', () => {
    const html = renderReport({ project: 'x', card: card([]), items: [] });
    for (const text of ['n/a', 'no comparison yet', 'No runs yet.', 'No reviews yet.', 'Nothing recorded yet.', 'None. Nothing in this period']) expect(html).toContain(text);
    expect(html).not.toMatch(/NaN|undefined/);
    expect(renderRetro(card([]))).toContain('| Time to land (median) | n/a | n/a | n/a |');
  });

  it('lists the latest runs only', () => {
    const many = Array.from({ length: 25 }, (_, i) => run(`run-${i}`, i + 2, i + 1));
    const html = renderReport({ project: 'x', card: card(many), items: many });
    expect(html.match(/class="id">/g)).toHaveLength(20);
    expect(html).toContain('The latest 20 of 25 runs.');
    expect(html).not.toContain('run-24');
  });
});
