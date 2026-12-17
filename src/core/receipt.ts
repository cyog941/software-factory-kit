import type { FactoryItem } from './state.js';
import { plural } from '../util/ui.js';

const short = (sha?: string): string => (sha ? `\`${sha.slice(0, 12)}\`` : 'none');

/** The human-readable record of one item: what was built, who said no, and what proves it works. */
export function renderReceipt(item: FactoryItem): string {
  const lines = [
    `# Receipt: ${item.title}`,
    '',
    `| | |`,
    `|---|---|`,
    `| Item | ${item.url ? `[${item.id}](${item.url})` : item.id} |`,
    `| State | ${item.state} |`,
    `| Risk | ${item.risk}${item.humanReview ? ' (needs a person)' : ''} |`,
    `| Branch | ${item.branch ? `\`${item.branch}\`` : 'none'} |`,
    `| Candidate | ${short(item.headSha)} (base ${short(item.baseSha)}) |`,
    `| Size | ${plural(item.changedLines ?? 0, 'line')} in ${plural(item.changedFiles?.length ?? 0, 'file')} |`,
    `| Written by | ${item.authorFamilies.join(', ') || 'nobody yet'} |`,
    `| Agent calls | ${item.modelCalls} |`,
    ...(item.pr ? [`| Pull request | ${item.pr.url} |`] : []),
    ...(item.approval ? [`| Approved by | ${item.approval.by}, ${item.approval.at} |`] : []),
    ...(item.mergeSha ? [`| Merged as | ${short(item.mergeSha)} |`] : []),
    '',
    '## Checks',
    '',
    ...(item.checks?.results.length
      ? item.checks.results.map((c) => `- ${c.passed ? 'PASS' : 'FAIL'} \`${c.command.join(' ')}\` on ${short(item.checks?.sha)}`)
      : ['No automated checks are configured.']),
    '',
    '## Reviews',
    '',
    ...(item.reviews.length === 0 ? ['None yet.'] : []),
    ...item.reviews.flatMap((r, i) => [
      `${i + 1}. **${r.verdict}** (${r.kind}) by ${r.model}, family ${r.family}, on ${short(r.sha)}. ${r.summary}`,
      ...r.findings.map((f) => `   - [${f.severity}] ${f.title}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}: ${f.evidence}`),
    ]),
    ...(item.visual ? ['', '## Visual review', '', `**${item.visual.verdict}** on ${short(item.visual.sha)}. ${item.visual.summary}`] : []),
    ...(item.blockedReason ? ['', '## Blocked', '', item.blockedReason] : []),
    '',
    '## History',
    '',
    ...item.history.map((h) => `- ${h.at} ${h.from} → ${h.to}${h.reason ? `: ${h.reason}` : ''}`),
    '',
    '## Undo',
    '',
    item.mergeSha ? `Run \`git revert -m 1 ${item.mergeSha}\`.` : 'Nothing is merged. Delete the branch to discard the work.',
    '',
  ];
  return lines.join('\n');
}
