import type { Scorecard } from './retro.js';
import { scorecardRows } from './retro.js';
import { formatDuration, hoursToLand, repairsOf, speedMetrics, type SpeedMetric } from './speed.js';
import type { FactoryItem } from './state.js';

const RECENT = 20;

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const e = escapeHtml;
const day = (at: string): string => e(at.slice(0, 10));
const count = (value: number, noun: string): string => `${value} ${noun}${value === 1 ? '' : 's'}`;

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--text:#16202c;--muted:#5a6675;--line:#dde2e8;--good:#0b7a55;--bad:#b3401f;--bar:#d97706}
@media (prefers-color-scheme:dark){:root{--bg:#10151b;--card:#19212a;--text:#e8edf2;--muted:#9aa7b5;--line:#2c3743;--good:#4ade9f;--bad:#ff9a76;--bar:#f59e0b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:960px;margin:0 auto;padding:40px 20px 64px}
h1{font-size:28px;line-height:1.2;margin:0 0 4px}
h2{font-size:18px;margin:40px 0 12px}
p{margin:0}
.muted{color:var(--muted)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.tile,.panel{background:var(--card);border:1px solid var(--line);border-radius:10px}
.tile{padding:16px}
.tile dt{color:var(--muted);font-size:14px}
.tile dd{margin:0}
.value{font-size:24px;font-weight:650;font-variant-numeric:tabular-nums}
.better{color:var(--good)}.worse{color:var(--bad)}
.panel{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:15px}
th,td{padding:10px 14px;text-align:left;vertical-align:top;border-top:1px solid var(--line)}
thead th{border-top:0;color:var(--muted);font-weight:500;font-size:13px;white-space:nowrap}
tbody th{font-weight:500}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.id{overflow-wrap:anywhere;min-width:7em}
.bar{display:block;height:8px;margin-top:7px;border-radius:4px;background:var(--bar);min-width:2px}
.empty{padding:16px;color:var(--muted)}
ol{margin:0;padding:14px 14px 14px 38px}
li+li{margin-top:12px}
@media print{body{background:#fff}main{padding:0}}
`;

function tile({ name, current, previous, change, trend }: SpeedMetric): string {
  const note = change === 'n/a' ? 'no comparison yet' : `${change === 'no change' ? change : `${change} (${trend})`}`;
  return `<div class="tile"><dt>${e(name)}</dt><dd><div class="value">${e(current)}</div><div class="${trend}">${e(note)}</div><div class="muted">7 days before: ${e(previous)}</div></dd></div>`;
}

function table(head: [text: string, numeric?: boolean][], rows: string[], empty: string): string {
  if (rows.length === 0) return `<div class="panel empty">${e(empty)}</div>`;
  return `<div class="panel"><table><thead><tr>${head.map(([text, numeric]) => `<th scope="col"${numeric ? ' class="num"' : ''}>${e(text)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

const wasUnjudged = (item: FactoryItem): boolean => item.visual?.verdict === 'BLOCKED' || item.reviews.some((r) => r.verdict === 'BLOCKED');
const lastChange = (item: FactoryItem): string => item.history.at(-1)?.at ?? item.updatedAt;

/** One file without scripts or outside resources, so it can be mailed, attached or hosted anywhere. */
export function renderReport(input: { project: string; card: Scorecard; items: FactoryItem[] }): string {
  const { project, card, items } = input;
  const recent = [...items].sort((a, b) => lastChange(b).localeCompare(lastChange(a))).slice(0, RECENT);
  const runs = recent.map((item) => {
    const hours = hoursToLand(item);
    return `<tr><th scope="row" class="id">${e(item.id)}</th><td>${e(item.title)}</td><td>${e(item.state.replaceAll('_', ' '))}</td><td class="num">${repairsOf(item)}</td><td class="num">${e(formatDuration(hours))}</td><td class="num">${day(lastChange(item))}</td></tr>`;
  });

  const reviewed = items.filter((item) => item.reviews.length > 0);
  const buckets = [
    ['Passed the first time', reviewed.filter((i) => repairsOf(i) === 0 && !wasUnjudged(i)).length],
    ['Could not be judged', reviewed.filter((i) => repairsOf(i) === 0 && wasUnjudged(i)).length],
    ['One repair', reviewed.filter((i) => repairsOf(i) === 1).length],
    ['Two or more repairs', reviewed.filter((i) => repairsOf(i) > 1).length],
  ] as const;
  const repairs = reviewed.length === 0 ? [] : buckets.map(([name, size]) =>
    `<tr><th scope="row">${name}</th><td class="num">${size}</td><td style="width:50%"><span class="bar" style="width:${Math.round((size / reviewed.length) * 100)}%"></span></td></tr>`);
  const modes = card.failureModes.slice(0, 10).map((m) =>
    `<tr><th scope="row">${e(m.name)}</th><td class="num">${m.count}</td><td>${e(m.items.join(', '))}</td><td class="num">${day(m.lastSeen)}</td></tr>`);
  const proposals = card.proposals.map((p) => `<li><strong>${e(p.title)}</strong> <span class="muted">(${p.kind})</span><div class="muted">${e(p.evidence)}</div></li>`);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${e(project)}: factory report, ${day(card.until)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${e(project)}</h1>
<p class="muted">Factory report, ${day(card.until)}</p>

<h2>Speed, last 7 days</h2>
<dl class="tiles" style="margin:0">${speedMetrics(card.speed).map(tile).join('')}</dl>

<h2>Recommendations</h2>
<div class="panel">${proposals.length > 0 ? `<ol>${proposals.join('')}</ol>` : '<div class="empty">None. Nothing in this period justifies a change to the process.</div>'}</div>

<h2>Recent runs</h2>
${table([['Item'], ['Title'], ['State'], ['Repairs', true], ['Time to land', true], ['Last change', true]], runs, 'No runs yet.')}
${items.length > RECENT ? `<p class="muted">The latest ${RECENT} of ${count(items.length, 'run')}.</p>` : ''}

<h2>Repairs, all reviewed runs</h2>
${table([['Outcome'], ['Runs', true], ['Share']], repairs, 'No reviews yet.')}

<h2>What reviewers keep finding</h2>
${table([['Failure'], ['Findings', true], ['Items'], ['Last seen', true]], modes, 'Nothing recorded yet.')}

<h2>Stability, ${day(card.since)} to ${day(card.until)}</h2>
${table([['Metric'], ['Value']], scorecardRows(card).map(([name, value]) => `<tr><th scope="row">${e(name)}</th><td>${e(value)}</td></tr>`), '')}
</main>
</body>
</html>
`;
}
