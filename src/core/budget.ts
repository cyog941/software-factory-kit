import { z } from 'zod';
import { HARD_LIMITS, type FactoryConfig } from '../config/factory-schema.js';
import { FactoryError } from '../util/errors.js';
import { readIfExists, withFileLock, writeFileAtomic } from '../util/fs.js';
import type { FactoryItem } from './state.js';

const DAY_MS = 86_400_000;

const planUsageSchema = z.object({
  /** Share of the plan used in the current window, 0-100, as last recorded. */
  usedPct: z.number().min(0).max(1000).optional(),
  recordedAt: z.string().optional(),
  /** Start of the window the recorded percentage belongs to. */
  windowStart: z.string().optional(),
  calls: z.number().int().min(0).default(0),
  inputTokens: z.number().min(0).default(0),
  outputTokens: z.number().min(0).default(0),
  costUsd: z.number().min(0).default(0),
});
const usageSchema = z.object({ version: z.literal(1), plans: z.record(z.string(), planUsageSchema) });
export type PlanUsage = z.output<typeof planUsageSchema>;

export interface CallUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface PlanBudget {
  plan: string;
  /** Undefined when nobody has recorded usage for this window. Never guessed. */
  usedPct?: number;
  capped: boolean;
  resetsAt: Date;
  daysLeft: number;
  /** Percentage points per day that keep the plan under the cap until it resets. */
  dailyAllowance: number;
  pace: 'unknown' | 'on pace' | 'ahead of pace' | 'capped';
  calls: number;
  costUsd: number;
}

type BudgetConfig = FactoryConfig['budget'];

/**
 * Reads and writes .factory/usage.json. Another process may record usage at any time ("budget --set"
 * while a run is polling), so every answer comes from the file and every change is a locked update.
 */
export class UsageLedger {
  private plans: Record<string, PlanUsage> = {};

  constructor(
    private readonly file: string,
    private readonly config: BudgetConfig,
    private readonly now: () => Date,
  ) {
    this.refresh();
  }

  private refresh(): void {
    const { file } = this;
    const text = readIfExists(file);
    if (text === undefined) {
      this.plans = {};
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new FactoryError(`${file} is not valid JSON. Fix it, or delete it to start recording again.`);
    }
    const parsed = usageSchema.safeParse(data);
    if (!parsed.success) throw new FactoryError(`${file} has an unexpected format. Fix it, or delete it to start recording again.`);
    this.plans = parsed.data.plans;
  }

  planNames(): string[] {
    return [...new Set([...Object.keys(this.config.plans), ...Object.keys(this.plans)])].sort();
  }

  /** The current allowance window. Without an anchor it starts when usage was first recorded. */
  private window(plan: string): { start: Date; end: Date; days: number } {
    const { window_days: days, reset_anchor: anchor } = this.config.plans[plan] ?? { window_days: 7 };
    const length = days * DAY_MS;
    const now = this.now().getTime();
    const origin = anchor ? Date.parse(anchor) : Date.parse(this.plans[plan]?.windowStart ?? '') || now;
    const start = origin + Math.floor((now - origin) / length) * length;
    return { start: new Date(start), end: new Date(start + length), days };
  }

  status(plan: string): PlanBudget {
    this.refresh();
    const usage = this.plans[plan];
    const { start, end, days } = this.window(plan);
    // A percentage recorded before the current window says nothing about this one.
    const current = usage?.recordedAt !== undefined && Date.parse(usage.recordedAt) >= start.getTime();
    const usedPct = current ? usage.usedPct : undefined;
    const capPct = this.config.plan_usage_threshold * 100;
    const daysLeft = (end.getTime() - this.now().getTime()) / DAY_MS;
    const capped = usedPct !== undefined && usedPct >= capPct;
    const expected = capPct * (1 - daysLeft / days);
    return {
      plan,
      ...(usedPct === undefined ? {} : { usedPct }),
      capped,
      resetsAt: end,
      daysLeft,
      dailyAllowance: Math.max(0, capPct - (usedPct ?? 0)) / Math.max(daysLeft, 1),
      pace: usedPct === undefined ? 'unknown' : capped ? 'capped' : usedPct > expected + capPct / days ? 'ahead of pace' : 'on pace',
      calls: usage?.calls ?? 0,
      costUsd: usage?.costUsd ?? 0,
    };
  }

  isCapped(plan: string): boolean {
    return this.status(plan).capped;
  }

  setUsed(plan: string, usedPct: number): void {
    this.update(plan, (entry) => ({ ...entry, usedPct, recordedAt: this.now().toISOString(), windowStart: this.window(plan).start.toISOString() }));
  }

  recordCall(plan: string, usage: CallUsage = {}): void {
    this.update(plan, (entry) => ({
      ...entry,
      calls: entry.calls + 1,
      inputTokens: entry.inputTokens + (usage.inputTokens ?? 0),
      outputTokens: entry.outputTokens + (usage.outputTokens ?? 0),
      costUsd: entry.costUsd + (usage.costUsd ?? 0),
    }));
  }

  private update(plan: string, change: (entry: PlanUsage) => PlanUsage): void {
    withFileLock(this.file, () => {
      this.refresh();
      this.plans[plan] = change(this.plans[plan] ?? { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
      writeFileAtomic(this.file, `${JSON.stringify({ version: 1, plans: this.plans }, null, 2)}\n`);
    });
  }
}

/** Parses "claude=45" or "claude=45%". */
export function parsePlanSetting(value: string): { plan: string; usedPct: number } {
  const match = /^([\w.-]+)=(\d+(?:\.\d+)?)%?$/.exec(value.trim());
  const usedPct = Number(match?.[2]);
  if (!match?.[1] || usedPct > 100) throw new FactoryError(`"${value}" is not valid. Use plan=percent, for example claude=45.`);
  return { plan: match[1], usedPct };
}

export type ReviewAllowance = { allowed: true; kind: 'full' | 'followup' } | { allowed: false; reason: string };

/** Reviews that were answered, valid or not. An invalid answer costs as much as a valid one. */
export const reviewsUsed = (item: FactoryItem): number => Math.max(item.reviewAttempts ?? 0, item.reviews.length);

/** One full review, then the configured number of follow-ups (never more than two). */
export function nextReview(item: FactoryItem, followupLimit: number): ReviewAllowance {
  const used = reviewsUsed(item);
  if (used < HARD_LIMITS.fullReviews) return { allowed: true, kind: 'full' };
  const limit = Math.min(followupLimit, HARD_LIMITS.followupReviews);
  if (used < HARD_LIMITS.fullReviews + limit) return { allowed: true, kind: 'followup' };
  return { allowed: false, reason: `Review limit reached (1 full + ${limit} follow-up). Narrow the work into a new item.` };
}

export const clutterGateAvailable = (item: FactoryItem): boolean => item.clutterGates < HARD_LIMITS.clutterGates;

export type HandoffAdvice = 'continue' | 'warn' | 'handoff';

/** What to do before sending another turn to a thread that already has this many. */
export function handoffAdvice(turns: number, limits: FactoryConfig['handoff']): HandoffAdvice {
  if (turns >= limits.force_after_turns) return 'handoff';
  return turns >= limits.warn_after_turns ? 'warn' : 'continue';
}

