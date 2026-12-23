import type { Finding } from './verdict.js';

export const OVERSIZED_LINES = 400;
export const APPROVAL_LINES = 800;

const STRAY_FILE = /(^|\/)(\.DS_Store|Thumbs\.db|npm-debug\.log|\.env(\.(?!example|sample|template)[\w.-]+)?)$|\.(orig|rej|tmp|bak|swp|log)$|(^|\/)node_modules\//;
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.\w+$/;

const LINE_RULES: { pattern: RegExp; title: string; applies?: (file: string) => boolean }[] = [
  { pattern: /^(<{7}|>{7}) /, title: 'Merge conflict marker' },
  { pattern: /^\s*debugger;?\s*$/, title: 'Debugger statement' },
  { pattern: /\b(describe|it|test|suite)\.only\(/, title: 'Focused test hides the rest of the suite', applies: (f) => TEST_FILE.test(f) },
];

export interface ClutterReport {
  /** Leftovers that must go before approval. */
  findings: Finding[];
  /** Observations for the person approving. */
  notes: string[];
}

/** The clutter gate: a free, deterministic scan of the added lines. It runs once per item. */
export function scanClutter(diff: string, files: string[], changedLines: number): ClutterReport {
  const findings: Finding[] = files
    .filter((f) => STRAY_FILE.test(f))
    .map((file) => ({ severity: 'major', title: 'Stray file', evidence: `${file} is part of the change`, file, line: undefined, fix: 'Remove it from the branch.', category: 'clutter' }));
  const notes: string[] = [];
  let todos = 0;
  let file = '';
  let line = 0;
  for (const text of diff.split(/\r?\n/)) {
    if (text.startsWith('+++ ')) {
      file = text.replace(/^\+\+\+ (b\/)?/, '');
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!text.startsWith('+')) continue;
    const added = text.slice(1);
    for (const rule of LINE_RULES) {
      if (rule.pattern.test(added) && (rule.applies?.(file) ?? true)) {
        findings.push({ severity: 'major', title: rule.title, evidence: added.trim().slice(0, 120), file, line, fix: 'Remove it.', category: 'clutter' });
      }
    }
    if (/\b(TODO|FIXME|XXX)\b/.test(added)) todos++;
    line++;
  }
  if (todos > 0) notes.push(`${todos} new TODO or FIXME comment${todos === 1 ? '' : 's'}`);
  if (changedLines > APPROVAL_LINES) notes.push(`${changedLines} changed lines (over ${APPROVAL_LINES} needs approval to stay one change, unless it is all tests)`);
  else if (changedLines > OVERSIZED_LINES) notes.push(`${changedLines} changed lines (over ${OVERSIZED_LINES}: say why it is not split)`);
  return { findings, notes };
}
