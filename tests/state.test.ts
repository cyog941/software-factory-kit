import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mayBuild, mayMergeAlone, mayPublish, mayRunContinuously } from '../src/core/autonomy.js';
import { classifyChange, classifyRequest } from '../src/core/classify.js';
import { scanClutter } from '../src/core/clutter.js';
import { ITEM_STATES, InvalidTransitionError, canTransition, evidenceMatches, transition, type FactoryItem } from '../src/core/state.js';
import { Store, safeName } from '../src/core/store.js';
import { parseVerdict } from '../src/core/verdict.js';
import { NOW, SHA_A, SHA_B, item, review, tempDir, write } from './helpers/fakes.js';

const passed = { sha: SHA_A, results: [{ name: 'test', command: ['t'], passed: true, durationMs: 1 }] };
const reviewed = (overrides: Partial<FactoryItem> = {}): FactoryItem =>
  item({ state: 'reviewing', headSha: SHA_A, authorFamilies: ['anthropic'], reviews: [review()], checks: passed, ...overrides });

describe('state machine', () => {
  it('walks the whole line and records history', () => {
    const work = item();
    transition(work, 'planning', NOW);
    transition(work, 'building', NOW);
    Object.assign(work, { headSha: SHA_A, authorFamilies: ['anthropic'], checks: passed });
    transition(work, 'reviewing', NOW);
    work.reviews.push(review());
    transition(work, 'visual_qa', NOW);
    work.visual = { sha: SHA_A, verdict: 'PASS', summary: 'fine' };
    transition(work, 'ready_for_approval', NOW);
    transition(work, 'completed', NOW);
    expect(work.history.map((h) => h.to)).toEqual(['planning', 'building', 'reviewing', 'visual_qa', 'ready_for_approval', 'completed']);
  });

  it('allows exactly the documented transitions', () => {
    const allowed = ITEM_STATES.flatMap((from) => ITEM_STATES.filter((to) => canTransition(from, to)).map((to) => `${from}>${to}`));
    expect(allowed).toEqual([
      'queued>planning', 'queued>blocked',
      'planning>building', 'planning>blocked',
      'building>reviewing', 'building>blocked',
      'reviewing>building', 'reviewing>visual_qa', 'reviewing>ready_for_approval', 'reviewing>blocked',
      'visual_qa>building', 'visual_qa>ready_for_approval', 'visual_qa>blocked',
      'ready_for_approval>building', 'ready_for_approval>completed', 'ready_for_approval>blocked',
      'blocked>queued', 'blocked>planning', 'blocked>building', 'blocked>reviewing', 'blocked>visual_qa',
    ]);
  });

  it('rejects skipping review', () => {
    expect(() => transition(item({ state: 'building', headSha: SHA_A }), 'ready_for_approval', NOW)).toThrow(InvalidTransitionError);
    expect(() => transition(item(), 'completed', NOW)).toThrow(InvalidTransitionError);
    expect(() => transition(item({ state: 'building' }), 'reviewing', NOW)).toThrow(/no candidate commit/);
  });

  it.each<[string, Partial<FactoryItem>]>([
    ['the review rejected it', { reviews: [review({ verdict: 'REVISE' })] }],
    ['the review is for another commit', { reviews: [review({ sha: SHA_B })] }],
    ['the reviewer shares a family with an author', { authorFamilies: ['anthropic', 'google'] }],
    ['a check failed', { checks: { sha: SHA_A, results: [{ ...passed.results[0]!, passed: false }] } }],
    ['the checks ran on another commit', { checks: { ...passed, sha: SHA_B } }],
    ['the visual verdict is for another commit', { visual: { sha: SHA_B, verdict: 'PASS', summary: '' } }],
    ['the visual review rejected it', { visual: { sha: SHA_A, verdict: 'REVISE', summary: '' } }],
    ['the visual judge shares a family with an author', { visual: { sha: SHA_A, verdict: 'PASS', summary: '', family: 'anthropic' } }],
    ['there is no review', { reviews: [] }],
  ])('never reaches approval when %s', (_why, overrides) => {
    expect(() => transition(reviewed(overrides), 'ready_for_approval', NOW)).toThrow(InvalidTransitionError);
  });

  it('treats evidence as stale once the branch moves', () => {
    expect(evidenceMatches(reviewed(), SHA_A)).toBe(true);
    expect(evidenceMatches(reviewed(), SHA_B)).toBe(false);
    expect(evidenceMatches(reviewed(), undefined)).toBe(false);
  });

  it('remembers why and where an item was blocked, and clears it on resume', () => {
    const work = item({ state: 'building', waiting: 'x' });
    transition(work, 'blocked', NOW, 'tests keep failing');
    expect(work).toMatchObject({ blockedReason: 'tests keep failing', blockedFrom: 'building' });
    expect(work.waiting).toBeUndefined();
    transition(work, 'building', NOW);
    expect(work.blockedReason).toBeUndefined();
  });
});

describe('autonomy', () => {
  it('unlocks abilities level by level', () => {
    expect([0, 1, 2, 3, 4].map(mayBuild)).toEqual([false, true, true, true, true]);
    expect([0, 1, 2, 3, 4].map(mayPublish)).toEqual([false, false, true, true, true]);
    expect([0, 1, 2, 3, 4].map(mayRunContinuously)).toEqual([false, false, false, true, true]);
  });

  it('merges alone only what the level allows', () => {
    const alone = (risk: 'green' | 'yellow' | 'red', humanReview = false): boolean[] => [0, 1, 2, 3, 4].map((l) => mayMergeAlone(l, { risk, humanReview }));
    expect(alone('green')).toEqual([false, false, false, true, true]);
    expect(alone('yellow')).toEqual([false, false, false, false, true]);
    expect(alone('red')).toEqual([false, false, false, false, false]);
    expect(alone('green', true)).toEqual([false, false, false, false, false]);
  });
});

describe('classification', () => {
  const request = (title: string, body = '', labels: string[] = []) => classifyRequest({ title, body, labels });

  it.each([
    ['Fix password reset', 'high-stakes-coder', 'red'],
    ['Add a migration for orders', 'high-stakes-coder', 'red'],
    ['Redesign the settings page', 'ui-architect', 'yellow'],
    ['Align the save button', 'ui-coder', 'yellow'],
    ['Rename Foo to Bar everywhere', 'bulk-coder', 'yellow'],
    ['Parse ISO dates in the importer', 'general-coder', 'yellow'],
  ])('routes "%s" to %s', (title, slot, risk) => {
    expect(request(title)).toMatchObject({ slot, risk });
  });

  it('reads sensitive work in the description too', () => {
    expect(request('Small cleanup', 'Touches the billing totals.').risk).toBe('red');
  });

  it('honors a slot label, without lowering the risk and without accepting judge slots', () => {
    expect(request('Fix login', '', ['slot:bulk-coder'])).toMatchObject({ slot: 'bulk-coder', risk: 'red' });
    expect(request('Parse dates', '', ['slot:cross-family-reviewer']).slot).toBe('general-coder');
  });

  it('raises the risk from the files that changed', () => {
    expect(classifyChange(['src/auth/session.ts'], 3, 'yellow').risk).toBe('red');
    expect(classifyChange(['db/001.sql'], 3, 'yellow').risk).toBe('red');
    expect(classifyChange(['.github/workflows/ci.yml'], 3, 'yellow').risk).toBe('red');
    expect(classifyChange(['factory.yaml'], 1, 'yellow').risk).toBe('red');
    expect(classifyChange(['docs/guide.md'], 300, 'yellow').risk).toBe('green');
    expect(classifyChange(['src/a.ts'], 20, 'yellow').risk).toBe('green');
    expect(classifyChange(['src/a.ts'], 200, 'yellow').risk).toBe('yellow');
    expect(classifyChange(['package.json'], 2, 'yellow').risk).toBe('yellow');
    expect(classifyChange(['docs/guide.md'], 1, 'red').risk).toBe('red');
  });

  it('finds user interface changes by file', () => {
    expect(classifyChange(['src/App.tsx'], 10, 'yellow').uiChange).toBe(true);
    expect(classifyChange(['src/app.ts'], 10, 'yellow').uiChange).toBe(false);
  });
});

describe('clutter gate', () => {
  const diff = (file: string, ...lines: string[]): string => `+++ b/${file}\n@@ -0,0 +10,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;

  it('finds leftovers with their location', () => {
    const { findings } = scanClutter(`${diff('src/a.ts', 'const a = 1;', 'debugger;')}\n${diff('src/a.test.ts', "it.only('x', () => {})")}`, ['src/a.ts', 'debug.log', '.env'], 3);
    expect(findings.map((f) => [f.title, f.file, f.line])).toEqual([
      ['Stray file', 'debug.log', undefined],
      ['Stray file', '.env', undefined],
      ['Debugger statement', 'src/a.ts', 11],
      ['Focused test hides the rest of the suite', 'src/a.test.ts', 10],
    ]);
  });

  it('stays quiet about normal code and only notes the rest', () => {
    const report = scanClutter(diff('src/a.ts', 'queue.only(1)', '// TODO: later'), ['src/a.ts', '.env.example'], 500);
    expect(report.findings).toEqual([]);
    expect(report.notes).toEqual(['1 new TODO or FIXME comment', '500 changed lines (over 400 is hard to review)']);
  });
});

describe('verdicts', () => {
  const pass = { verdict: 'PASS', reviewed_sha: SHA_A, summary: 'ok', findings: [] };
  const finding = { severity: 'blocker', title: 'Bug', evidence: 'ran it', file: null, line: null, fix: null, category: null };

  it('reads structured output and JSON at the end of a reply', () => {
    expect(parseVerdict(pass, '')?.verdict).toBe('PASS');
    expect(parseVerdict(undefined, `I checked {this} first.\n\`\`\`json\n${JSON.stringify(pass, null, 2)}\n\`\`\``)?.verdict).toBe('PASS');
  });

  it('prefers the last verdict in a reply', () => {
    const text = `${JSON.stringify(pass)} on reflection ${JSON.stringify({ ...pass, verdict: 'BLOCKED' })}`;
    expect(parseVerdict(undefined, text)?.verdict).toBe('BLOCKED');
  });

  it('never reads approval into an unclear answer', () => {
    for (const text of ['PASS', 'Looks good to me!', '{"verdict":"PASS"}', '{"verdict":"pass","reviewed_sha":"x"}', '']) {
      expect(parseVerdict(undefined, text)).toBeUndefined();
    }
  });

  it('turns PASS with a serious finding into REVISE', () => {
    expect(parseVerdict({ ...pass, findings: [finding] }, '')?.verdict).toBe('REVISE');
    expect(parseVerdict({ ...pass, findings: [{ ...finding, severity: 'minor' }] }, '')?.verdict).toBe('PASS');
  });
});

describe('store', () => {
  it('saves and reloads items', () => {
    const root = tempDir();
    const store = new Store(root);
    store.put(item({ id: 'a' }));
    store.setPendingSync([{ id: 'a', op: 'comment', value: 'hi' }]);
    const again = new Store(root);
    expect(again.get('a')?.title).toBe('Add a thing');
    expect(again.pendingSync).toHaveLength(1);
    expect(again.get('constructor')).toBeUndefined();
    expect(fs.readdirSync(store.paths.dir)).toEqual(['state.json']);
  });

  it('refuses damaged or unknown state instead of starting over', () => {
    const root = tempDir();
    write(root, { '.factory/state.json': '{ nope' });
    expect(() => new Store(root)).toThrow(/not valid JSON/);
    write(root, { '.factory/state.json': '{"version":9,"items":{}}' });
    expect(() => new Store(root)).toThrow(/unknown version/);
    write(root, { '.factory/state.json': JSON.stringify({ version: 1, items: { a: { ...item(), state: 'flying' } } }) });
    expect(() => new Store(root)).toThrow(/unknown state "flying"/);
  });

  it('allows one coordinator and recovers from a crashed one', () => {
    const root = tempDir();
    const store = new Store(root);
    const release = store.lock();
    expect(() => new Store(root).lock()).toThrow(/active in this project/);
    release();
    write(root, { '.factory/run.lock': '999999999' });
    store.lock()();
    expect(fs.existsSync(store.paths.lock)).toBe(false);
  });

  it('builds safe, distinct names from ids', () => {
    expect(safeName('fix-login-2')).toBe('fix-login-2');
    expect(safeName('ENG-12')).toMatch(/^ENG-12--[0-9a-f]{10}$/);
    expect(safeName('../../etc/passwd')).toMatch(/^etc-passwd--[0-9a-f]{10}$/);
    expect(safeName('日本')).toMatch(/^item--[0-9a-f]{10}$/);
  });

  it('keeps ids apart that a file system could take for the same name', () => {
    const digested = safeName('ENG-1');
    const ids = ['ENG-1', 'eng-1', 'Eng-1', 'a/b', 'a b', 'a-b', 'a--b', 'con', 'CON', digested, digested.toLowerCase(), 'x'.repeat(61), 'x'.repeat(62)];
    expect(new Set(ids.map((id) => safeName(id).toLowerCase())).size).toBe(ids.length);
    for (const id of ids) expect(safeName(id)).not.toMatch(/^(con|nul|aux|prn|com\d|lpt\d)$|[. ]$/i);
  });
});
