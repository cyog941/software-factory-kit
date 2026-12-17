import pc from '../util/color.js';
import type { Context } from '../context.js';
import { UsageLedger, parsePlanSetting, type PlanBudget } from '../core/budget.js';
import { factoryPaths } from '../core/store.js';
import { FactoryError } from '../util/errors.js';
import { table } from '../util/ui.js';
import { loadProject } from './load.js';

export function renderBudget(plans: PlanBudget[], capPct: number): string {
  const rows = plans.map((p) => {
    const pace = p.capped ? pc.red('capped') : p.pace === 'ahead of pace' ? pc.yellow(p.pace) : p.pace;
    return [
      p.plan,
      p.usedPct === undefined ? 'not recorded' : `${Number(p.usedPct.toFixed(1))}%`,
      p.capped ? '0%' : `${p.dailyAllowance.toFixed(1)}%`,
      pace,
      p.resetsAt.toISOString().slice(0, 10),
      `${p.calls}${p.costUsd > 0 ? ` ($${p.costUsd.toFixed(2)})` : ''}`,
    ];
  });
  return `${table([['PLAN', 'USED', 'PER DAY', 'PACE', 'RESETS', 'CALLS'], ...rows])}\n  New work stops at ${capPct}%. "Per day" is what keeps a plan under that until it resets.`;
}

export async function runBudget(ctx: Context, options: { set?: string[]; json?: boolean } = {}): Promise<PlanBudget[]> {
  const { root, config } = await loadProject(ctx);
  const ledger = new UsageLedger(factoryPaths(root).usage, config.budget, ctx.now);
  const settings = (options.set ?? []).map(parsePlanSetting);
  for (const { plan } of settings) {
    if (!ledger.planNames().includes(plan)) {
      throw new FactoryError(`Unknown plan "${plan}". Known plans: ${ledger.planNames().join(', ') || 'none'}. Add it under budget.plans in factory.yaml.`);
    }
  }
  for (const { plan, usedPct } of settings) ledger.setUsed(plan, usedPct);

  const plans = ledger.planNames().map((plan) => ledger.status(plan));
  if (options.json) ctx.out.log(JSON.stringify(plans, null, 2));
  else {
    ctx.out.log(plans.length === 0 ? 'No plans are configured. Add them under budget.plans in factory.yaml.' : renderBudget(plans, config.budget.plan_usage_threshold * 100));
    if (plans.some((p) => p.usedPct === undefined)) ctx.out.log('  Record a plan\'s usage with: sfactory budget --set claude=45');
  }
  return plans;
}
