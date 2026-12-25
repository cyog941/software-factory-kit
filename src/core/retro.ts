import { FactoryError } from '../util/errors.js';
import { OVERSIZED_LINES } from './clutter.js';
import { measureSpeed, median, speedMetrics, type Speed } from './speed.js';
import type { FactoryItem } from './state.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** "7d", "48h", "2w" or an ISO date. */
export function parseSince(value: string, now: Date): Date {
  const match = /^(\d+)([hdw])$/.exec(value.trim());
  if (match) {
    const unit = { h: HOUR_MS, d: DAY_MS, w: 7 * DAY_MS }[match[2] as 'h' | 'd' | 'w'];
    return new Date(now.getTime() - Number(match[1]) * unit);
  }
  const date = Date.parse(value);
  if (Number.isNaN(date)) throw new FactoryError(`"${value}" is not a period. Use 7d, 48h, 2w or a date such as 2026-12-01.`);
  return new Date(date);
}

export interface Commit {
  sha: string;
  at: Date;
  parents: string[];
  subject: string;
  body: string;
  changedLines: number;
}

/** Arguments for a first-parent log, where each merged pull request is one entry with its full diff. */
export const LOG_ARGS = ['log', '--first-parent', '-m', '--numstat', '--format=%x1e%H%x1f%cI%x1f%P%x1f%s%x1f%b%x1f'];

const GENERATED = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock)$/;

export function parseLog(output: string): Commit[] {
  return output.split('\x1e').slice(1).map((entry) => {
    const [sha = '', at = '', parents = '', subject = '', body = '', stats = ''] = entry.split('\x1f');
    const changedLines = stats
      .split('\n')
      .map((line) => line.split('\t'))
      .filter((cols) => cols.length >= 3 && !GENERATED.test(cols[2]!.trim()))
      .reduce((sum, [added, removed]) => sum + (Number(added) || 0) + (Number(removed) || 0), 0);
    return { sha, at: new Date(at), parents: parents.split(' ').filter(Boolean), subject, body: body.trim(), changedLines };
  });
}

const isPullRequest = (c: Commit): boolean => c.parents.length > 1 || /\(#\d+\)$/.test(c.subject);
const textOf = (c: Commit): string => `${c.subject}\n${c.body}`;
const isRevert = (c: Commit): boolean => /^(Revert "|revert(\(.+\))?!?:)/m.test(textOf(c)) || /^This reverts commit [0-9a-f]{7,}/m.test(c.body);
const isFixForward = (c: Commit): boolean => /^(hotfix|fix[- ]forward)\b/im.test(textOf(c));
/** The commit a repair undoes or corrects, when the message names it. */
export const repairTarget = (c: Commit): string | undefined =>
  /^This reverts commit ([0-9a-f]{7,40})/m.exec(c.body)?.[1] ?? /^Fixes-Forward: ([0-9a-f]{7,40})/im.exec(c.body)?.[1];

export interface FailureMode {
  name: string;
  count: number;
  items: string[];
  lastSeen: string;
  evidence: string;
}

/** What reviewers keep finding, grouped by category. Minor findings are not failures. */
export function failureModes(items: FactoryItem[]): FailureMode[] {
  const modes = new Map<string, FailureMode>();
  for (const item of items) {
    for (const review of item.reviews.filter((r) => r.verdict === 'REVISE')) {
      for (const finding of review.findings.filter((f) => f.severity !== 'minor')) {
        const name = (finding.category ?? finding.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
        const mode = modes.get(name) ?? { name, count: 0, items: [], lastSeen: '', evidence: '' };
        mode.count++;
        if (!mode.items.includes(item.id)) mode.items.push(item.id);
        if (review.at >= mode.lastSeen) {
          mode.lastSeen = review.at;
          mode.evidence = `${finding.title}: ${finding.evidence}`;
        }
        modes.set(name, mode);
      }
    }
  }
  return [...modes.values()].sort((a, b) => b.items.length - a.items.length || b.count - a.count || a.name.localeCompare(b.name));
}

export interface Proposal {
  kind: 'regression test' | 'deletion' | 'simplification';
  title: string;
  evidence: string;
}

export interface Scorecard {
  since: string;
  until: string;
  mergedPrs: number;
  reverts: number;
  fixForwards: number;
  /** Repairs per delivered change. Undefined without a delivered change: no data is not zero. */
  breakRate?: number;
  /** Median hours from a broken change to its repair, for repairs that name the change. */
  recoveryHours?: number;
  oversizedPrs: number;
  largestPr: number;
  itemsCompleted: number;
  itemsBlocked: number;
  reviews: number;
  /** Share of items whose first review passed. */
  firstPassRate?: number;
  /** Always the last seven days against the seven before, whatever the period is. */
  speed: Speed;
  failureModes: FailureMode[];
  proposals: Proposal[];
}

export function buildScorecard(input: {
  commits: Commit[];
  items: FactoryItem[];
  /** Dates of repaired commits that are older than the period. */
  targetDates?: Map<string, Date>;
  since: Date;
  until: Date;
  maxProposals: number;
}): Scorecard {
  const { commits, items, targetDates, since, until } = input;
  const inPeriod = (at: string): boolean => Date.parse(at) >= since.getTime() && Date.parse(at) <= until.getTime();

  const prs = commits.filter(isPullRequest);
  const reverts = commits.filter(isRevert);
  const fixForwards = commits.filter((c) => !isRevert(c) && isFixForward(c));
  const repairs = [...reverts, ...fixForwards];
  // A revert is a repair, not another delivered change.
  const delivered = prs.filter((c) => !repairs.includes(c));
  const recoveries = repairs.flatMap((repair) => {
    const target = repairTarget(repair);
    const broken = target && (commits.find((c) => c.sha.startsWith(target))?.at ?? targetDates?.get(target));
    return broken ? [(repair.at.getTime() - broken.getTime()) / HOUR_MS] : [];
  });
  const oversized = delivered.filter((c) => c.changedLines > OVERSIZED_LINES);

  const reviews = items.flatMap((i) => i.reviews).filter((r) => inPeriod(r.at));
  const firstReviews = items.flatMap((i) => i.reviews.slice(0, 1)).filter((r) => inPeriod(r.at));
  const entered = (state: FactoryItem['state']): FactoryItem[] => items.filter((i) => i.state === state && inPeriod(i.history.at(-1)?.at ?? i.updatedAt));
  const blocked = entered('blocked');
  const modes = failureModes(items);
  const recoveryHours = median(recoveries);

  const card: Omit<Scorecard, 'proposals'> = {
    since: since.toISOString(),
    until: until.toISOString(),
    mergedPrs: prs.length,
    reverts: reverts.length,
    fixForwards: fixForwards.length,
    ...(delivered.length > 0 ? { breakRate: repairs.length / delivered.length } : {}),
    ...(recoveryHours === undefined ? {} : { recoveryHours }),
    oversizedPrs: oversized.length,
    largestPr: Math.max(0, ...delivered.map((c) => c.changedLines)),
    itemsCompleted: entered('completed').length,
    itemsBlocked: blocked.length,
    reviews: reviews.length,
    ...(firstReviews.length > 0 ? { firstPassRate: firstReviews.filter((r) => r.verdict === 'PASS').length / firstReviews.length } : {}),
    speed: measureSpeed(items, until),
    failureModes: modes,
  };

  // Ordered by how much they protect users. Tests and deletions come before anything else, and a
  // new written rule is never proposed.
  const proposals: Proposal[] = [];
  if (repairs.length > 0) {
    proposals.push({
      kind: 'regression test',
      title: `Cover the ${repairs.length === 1 ? 'change that was' : `${repairs.length} changes that were`} reverted or hot-fixed`,
      evidence: repairs.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`).join('; '),
    });
  }
  for (const mode of modes.filter((m) => m.items.length >= 2 && inPeriod(m.lastSeen))) {
    proposals.push({
      kind: 'regression test',
      title: `Catch "${mode.name}" with an automated check instead of a review`,
      evidence: `${mode.count} findings in ${mode.items.join(', ')}. Latest: ${mode.evidence}`,
    });
  }
  const stale = items.filter((i) => !['completed', 'queued'].includes(i.state) && until.getTime() - Date.parse(i.updatedAt) > 2 * DAY_MS);
  if (stale.length > 0) {
    proposals.push({
      kind: 'deletion',
      title: `Finish or delete ${stale.length} item${stale.length === 1 ? '' : 's'} untouched for more than 48 hours`,
      evidence: stale.map((i) => `${i.id} (${i.state})`).join(', '),
    });
  }
  if (oversized.length > 0) {
    proposals.push({
      kind: 'simplification',
      title: `Split specs so changes stay under ${OVERSIZED_LINES} lines`,
      evidence: `${oversized.length} of ${delivered.length} merged changes were larger: ${oversized.map((c) => `${c.sha.slice(0, 7)} (${c.changedLines})`).join(', ')}`,
    });
  }
  if (blocked.length >= 2) {
    proposals.push({
      kind: 'simplification',
      title: 'Narrow the specs that end up blocked',
      evidence: blocked.map((i) => `${i.id}: ${(i.blockedReason ?? '').split('\n')[0]}`).join('; '),
    });
  }
  return { ...card, proposals: proposals.slice(0, Math.min(3, input.maxProposals)) };
}

const percent = (value: number | undefined): string => (value === undefined ? 'unknown' : `${Math.round(value * 100)}%`);

export function formatHours(hours: number | undefined): string {
  if (hours === undefined) return 'unknown';
  return hours < 48 ? `${hours.toFixed(1)} hours` : `${(hours / 24).toFixed(1)} days`;
}

export function scorecardRows(card: Scorecard): [string, string][] {
  return [
    ['Merged pull requests', String(card.mergedPrs)],
    ['Break rate', `${percent(card.breakRate)} (${card.reverts} reverted, ${card.fixForwards} fixed forward)`],
    ['Recovery time (median)', formatHours(card.recoveryHours)],
    [`Oversized changes (over ${OVERSIZED_LINES} lines)`, `${card.oversizedPrs}${card.largestPr > 0 ? ` (largest ${card.largestPr})` : ''}`],
    ['Items completed / blocked', `${card.itemsCompleted} / ${card.itemsBlocked}`],
    ['First review passed', `${percent(card.firstPassRate)} (${card.reviews} reviews)`],
    ['Deployment frequency', 'unknown (no deployment data is connected)'],
  ];
}

export function renderRetro(card: Scorecard): string {
  const proposals = card.proposals.map((p, i) => `${i + 1}. **${p.title}** (${p.kind})\n   Evidence: ${p.evidence}`);
  const modes = card.failureModes.slice(0, 5).map((m) => `- ${m.name}: ${m.count} finding(s) in ${m.items.join(', ')}`);
  return `# Factory retrospective, ${card.until.slice(0, 10)}

Period: ${card.since.slice(0, 10)} to ${card.until.slice(0, 10)}. "Unknown" means there is no data; it does not mean zero.

## Speed

| Metric | Last 7 days | 7 days before | Change |
|---|---|---|---|
${speedMetrics(card.speed).map((m) => `| ${m.name} | ${m.current} | ${m.previous} | ${m.change} |`).join('\n')}

## Stability

| Metric | Value |
|---|---|
${scorecardRows(card).map(([k, v]) => `| ${k} | ${v} |`).join('\n')}

## What reviewers keep finding

${modes.join('\n') || 'Nothing recorded yet.'}

## Proposals

${proposals.join('\n') || 'None. Nothing in this period justifies a change to the process.'}

Before adding anything, ask in this order: is it needed, can it be deleted, can it be simpler, can it
be faster, and only then, can it be automated.
`;
}

const START = '<!-- generated:start -->';
const END = '<!-- generated:end -->';

/** Refreshes the generated table and keeps everything people wrote around it. */
export function renderFailureModes(modes: FailureMode[], current?: string): string {
  const cell = (text: string): string => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 200);
  const rows = modes.map((m) => `| ${cell(m.name)} | ${m.count} | ${cell(m.items.join(', '))} | ${m.lastSeen.slice(0, 10)} | ${cell(m.evidence)} |`);
  const block = `${START}
| Failure | Findings | Items | Last seen | Latest evidence |
|---|---|---|---|---|
${rows.join('\n') || '| none yet | | | | |'}
${END}`;
  if (current?.includes(START) && current.includes(END)) {
    return current.slice(0, current.indexOf(START)) + block + current.slice(current.indexOf(END) + END.length);
  }
  return `# Failure modes

"sfactory retro" updates the table. Notes outside of it are kept.

${block}

## Notes

${current?.trim() ?? 'Write down how each failure is prevented now, ideally as the name of a test.'}
`;
}
