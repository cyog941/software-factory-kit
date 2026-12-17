import prompts from 'prompts';
import type { Context } from '../context.js';
import type { FactoryItem } from '../core/state.js';
import { FactoryError } from '../util/errors.js';
import { plural } from '../util/ui.js';
import { createCoordinator } from './load.js';

export interface RunOptions {
  once?: boolean;
  dryRun?: boolean;
  item?: string;
  approve?: boolean;
}

export async function runRun(ctx: Context, options: RunOptions = {}): Promise<FactoryItem[]> {
  const coordinator = await createCoordinator(ctx);

  if (options.dryRun) {
    const plans = await coordinator.preview(options.item);
    ctx.out.log(plans.length === 0 ? 'Nothing is ready. Add a spec to the inbox or mark an issue as ready.' : `Dry run: ${plural(plans.length, 'item')}. No agent is started and nothing is changed.`);
    for (const plan of options.once ? plans.slice(0, 1) : plans) {
      ctx.out.log(`
${plan.id}: ${plan.title}
  state     ${plan.state}
  slot      ${plan.slot} (${plan.risk} risk)
  builder   ${plan.builder}
  reviewer  ${plan.reviewer}
  then      ${plan.outcome}`);
    }
    return [];
  }

  if (options.approve) {
    if (!options.item) throw new FactoryError('Name the item to approve: sfactory run --item <id> --approve');
    return [await approve(ctx, coordinator, options.item)];
  }

  const items = await coordinator.run({ ...(options.once ? { once: true } : {}), ...(options.item ? { item: options.item } : {}) });
  ctx.out.log(items.length === 0 ? 'Nothing is ready. Add a spec to the inbox or mark an issue as ready.' : `\nWorked on ${plural(items.length, 'item')}. See "sfactory status".`);
  return items;
}

/** Approval is a decision by a person, so it is only possible at a terminal. */
async function approve(ctx: Context, coordinator: Awaited<ReturnType<typeof createCoordinator>>, id: string): Promise<FactoryItem> {
  const item = coordinator.store.get(id);
  if (!item) throw new FactoryError(`There is no item "${id}". See "sfactory status".`);
  if (!ctx.interactive) throw new FactoryError('Approval needs a person at a terminal. Agents and scripts cannot approve work.');
  const review = item.reviews.at(-1);
  // Approval covers the commit shown here, whatever the saved state says after the question.
  const shown = item.headSha ?? 'none';
  ctx.out.log(`${item.id}: ${item.title}
  commit    ${shown}
  size      ${plural(item.changedLines ?? 0, 'line')} in ${plural(item.changedFiles?.length ?? 0, 'file')}
  risk      ${item.risk}
  review    ${review ? `${review.verdict} by ${review.model} (${review.family}). ${review.summary}` : 'none'}
  visual    ${item.visual ? `${item.visual.verdict}. ${item.visual.summary}` : 'not needed'}`);
  const answer = (await prompts({ type: 'confirm', name: 'ok', message: 'Approve this commit and merge it?', initial: false })) as { ok?: boolean };
  if (!answer.ok) throw new FactoryError('Not approved. Nothing was changed.');
  const who = (await ctx.exec('git', ['config', 'user.name'], { cwd: ctx.cwd })).stdout.trim();
  return coordinator.approve(id, who || 'a person at the terminal', shown);
}
