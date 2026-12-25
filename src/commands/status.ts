import pc from '../util/color.js';
import type { Context } from '../context.js';
import { UsageLedger, handoffAdvice, reviewsUsed } from '../core/budget.js';
import { measureSpeed, speedRows } from '../core/speed.js';
import { ITEM_STATES, type FactoryItem, type ItemState } from '../core/state.js';
import { Store } from '../core/store.js';
import { createTracker } from '../trackers/index.js';
import { messageOf } from '../util/errors.js';
import { table } from '../util/ui.js';
import { renderBudget } from './budget.js';
import { loadProject } from './load.js';

const COLORS: Partial<Record<ItemState, (text: string) => string>> = { blocked: pc.red, ready_for_approval: pc.yellow, completed: pc.green };

function detail(item: FactoryItem): string {
  if (item.state === 'blocked') return (item.blockedReason ?? '').split('\n')[0]!.slice(0, 100);
  if (item.waiting) return item.waiting.split('\n')[0]!.slice(0, 100);
  return item.pr?.url ?? item.branch ?? '';
}

export async function runStatus(ctx: Context, options: { json?: boolean } = {}): Promise<FactoryItem[]> {
  const { root, config } = await loadProject(ctx);
  const store = new Store(root);
  const items = store.items().sort((a, b) => ITEM_STATES.indexOf(a.state) - ITEM_STATES.indexOf(b.state) || a.priority - b.priority);
  const ledger = new UsageLedger(store.paths.usage, config.budget, ctx.now);
  const plans = ledger.planNames().map((plan) => ledger.status(plan));

  let queue: { id: string; title: string }[] = [];
  let queueError: string | undefined;
  try {
    const tracker = await createTracker(ctx, root, config);
    queue = (await tracker.listReady()).filter((w) => !store.get(w.id)).map(({ id, title }) => ({ id, title }));
  } catch (error) {
    queueError = messageOf(error);
  }

  const speed = measureSpeed(items, ctx.now());
  if (options.json) {
    ctx.out.log(JSON.stringify({ queue, ...(queueError ? { queueError } : {}), items, speed, budget: plans, pendingSync: store.pendingSync }, null, 2));
    return items;
  }
  ctx.out.log(`Queue (${config.tracker.provider})`);
  if (queueError) ctx.out.log(`  WARN ${queueError}`);
  else ctx.out.log(queue.length === 0 ? '  empty' : table(queue.map((q) => [q.id, q.title])));
  ctx.out.log('\nItems');
  if (items.length === 0) ctx.out.log('  none yet');
  else {
    ctx.out.log(
      table([
        ['ID', 'STATE', 'REVIEWS', 'CALLS', 'TURNS', 'TITLE', 'NOTE'],
        ...items.map((i) => {
          const turns = i.thread?.turns ?? 0;
          return [
            i.id,
            (COLORS[i.state] ?? String)(i.state),
            `${reviewsUsed(i)}/${1 + config.review.followup_reviews}`,
            `${i.modelCalls}/${config.budget.max_model_calls}`,
            handoffAdvice(turns, config.handoff) === 'continue' ? String(turns) : pc.yellow(`${turns} (hand off)`),
            i.title.slice(0, 50),
            detail(i),
          ];
        }),
      ]),
    );
  }
  if (store.pendingSync.length > 0) ctx.out.log(`\nWARN ${store.pendingSync.length} tracker update(s) are waiting to be sent.`);
  ctx.out.log('\nSpeed');
  ctx.out.log(table(speedRows(speed)));
  ctx.out.log('\nBudget');
  ctx.out.log(plans.length === 0 ? '  no plans configured' : renderBudget(plans, config.budget.plan_usage_threshold * 100));
  return items;
}
