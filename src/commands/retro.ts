import path from 'node:path';
import type { Context } from '../context.js';
import { Git } from '../core/git.js';
import { LOG_ARGS, buildScorecard, parseLog, parseSince, renderFailureModes, renderRetro, repairTarget, scorecardRows, type Scorecard } from '../core/retro.js';
import { Store } from '../core/store.js';
import { readIfExists, writeFileAtomic } from '../util/fs.js';
import { table } from '../util/ui.js';
import { loadProject } from './load.js';

export async function runRetro(ctx: Context, options: { since?: string; json?: boolean } = {}): Promise<Scorecard> {
  const { root, isRepo, config } = await loadProject(ctx);
  const until = ctx.now();
  const since = parseSince(options.since ?? '7d', until);
  const git = new Git(ctx.exec, root);
  const base = `refs/heads/${config.project.base_branch}`;
  const hasHistory = isRepo && (await git.revision(base)) !== undefined;
  const commits = hasHistory ? parseLog(await git.run([...LOG_ARGS, `--since=${since.toISOString()}`, base])) : [];

  const targetDates = new Map<string, Date>();
  for (const target of commits.map(repairTarget)) {
    if (!target || commits.some((c) => c.sha.startsWith(target))) continue;
    const date = await git.try(['show', '--no-patch', '--format=%cI', target]);
    if (date) targetDates.set(target, new Date(date));
  }

  const store = new Store(root);
  const card = buildScorecard({ commits, items: store.items(), targetDates, since, until, maxProposals: config.learning.max_proposals });
  const file = path.join(store.paths.retros, `${until.toISOString().slice(0, 10)}.md`);
  writeFileAtomic(file, renderRetro(card));
  writeFileAtomic(store.paths.failureModes, renderFailureModes(card.failureModes, readIfExists(store.paths.failureModes)));

  if (options.json) {
    ctx.out.log(JSON.stringify(card, null, 2));
    return card;
  }
  ctx.out.log(`Factory retrospective, ${card.since.slice(0, 10)} to ${card.until.slice(0, 10)}\n`);
  ctx.out.log(table(scorecardRows(card)));
  ctx.out.log('\nProposals');
  if (card.proposals.length === 0) ctx.out.log('  None. Nothing in this period justifies a change to the process.');
  card.proposals.forEach((p, i) => ctx.out.log(`  ${i + 1}. ${p.title} (${p.kind})\n     ${p.evidence}`));
  ctx.out.log(`\nSaved to ${file}`);
  return card;
}
