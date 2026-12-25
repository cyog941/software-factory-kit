import path from 'node:path';
import type { Context } from '../context.js';
import { Git } from '../core/git.js';
import { LOG_ARGS, buildScorecard, parseLog, parseSince, renderFailureModes, renderRetro, repairTarget, scorecardRows, type Scorecard } from '../core/retro.js';
import { renderReport } from '../core/report.js';
import { speedRows } from '../core/speed.js';
import { Store } from '../core/store.js';
import { FactoryError } from '../util/errors.js';
import { isDirectory, readIfExists, writeFileAtomic } from '../util/fs.js';
import { redactAll } from '../util/redact.js';
import { table } from '../util/ui.js';
import { loadProject } from './load.js';

export interface RetroOptions {
  since?: string;
  json?: boolean;
  /** Also write a page to share: to this file, or next to the saved retro when true. */
  html?: string | boolean;
}

export async function runRetro(ctx: Context, options: RetroOptions = {}): Promise<Scorecard> {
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

  const page = typeof options.html === 'string' ? path.resolve(ctx.cwd, options.html) : undefined;
  if (page && isDirectory(page)) throw new FactoryError(`${page} is a folder. Name a file, for example report.html.`);

  const store = new Store(root);
  const card = buildScorecard({ commits, items: store.items(), targetDates, since, until, maxProposals: config.learning.max_proposals });
  const report = page ?? path.join(store.paths.retros, `${until.toISOString().slice(0, 10)}.html`);
  if (options.html) {
    // A page for others must not show credentials, nor where things are on this machine.
    const places = [root, ctx.home].filter((dir) => !/^([a-z]:)?[\\/]*$/i.test(dir)).flatMap((dir) => [dir, dir.replaceAll('\\', '/')]);
    const [shared, items] = redactAll([card, store.items()] as const, ctx.env, places);
    writeFileAtomic(report, renderReport({ project: config.project.name, card: shared, items }));
  }
  const file = path.join(store.paths.retros, `${until.toISOString().slice(0, 10)}.md`);
  writeFileAtomic(file, renderRetro(card));
  writeFileAtomic(store.paths.failureModes, renderFailureModes(card.failureModes, readIfExists(store.paths.failureModes)));

  if (options.json) {
    ctx.out.log(JSON.stringify(card, null, 2));
    return card;
  }
  ctx.out.log(`Factory retrospective, ${card.since.slice(0, 10)} to ${card.until.slice(0, 10)}\n`);
  ctx.out.log(table(speedRows(card.speed)));
  ctx.out.log('');
  ctx.out.log(table(scorecardRows(card)));
  ctx.out.log('\nProposals');
  if (card.proposals.length === 0) ctx.out.log('  None. Nothing in this period justifies a change to the process.');
  card.proposals.forEach((p, i) => ctx.out.log(`  ${i + 1}. ${p.title} (${p.kind})\n     ${p.evidence}`));
  ctx.out.log(`\nSaved to ${file}`);
  if (options.html) ctx.out.log(`Report to share: ${report}`);
  return card;
}
