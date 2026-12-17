import { z } from 'zod';
import { TIERS } from './models-schema.js';

export const TRACKERS = ['local', 'github', 'linear', 'jira'] as const;
export type TrackerName = (typeof TRACKERS)[number];

export const HARNESSES = ['claude', 'codex', 'antigravity', 'dsh', 'cursor', 't3'] as const;
export type HarnessId = (typeof HARNESSES)[number];
export const HARNESS_MODES = ['t3', 'standalone', 'skill-only'] as const;
export type HarnessMode = (typeof HARNESS_MODES)[number];

/** Hard ceilings. Configuration can tighten them and can never loosen them. */
export const HARD_LIMITS = { planUsage: 0.8, fullReviews: 1, followupReviews: 2, clutterGates: 1 } as const;

/** Commands are argument arrays. Nothing in the factory is ever passed through a shell. */
const command = z.array(z.string().min(1)).min(1);
const commandMap = z.record(z.string(), command);

const readyLabel = z.string().min(1).default('factory:ready');

export const factorySchema = z.strictObject({
  version: z.literal(1),
  project: z.strictObject({
    name: z.string().min(1),
    base_branch: z.string().min(1).default('main'),
    stack: z.array(z.string()).default([]),
  }),
  tracker: z
    .strictObject({
      provider: z.enum(TRACKERS).default('local'),
      /** 0 = process the queue, then exit. Above 0, levels 3 and 4 keep polling at this interval. */
      poll_seconds: z.number().int().min(0).default(0),
      local: z.strictObject({ path: z.string().min(1).default('specs') }).prefault({}),
      github: z
        .strictObject({
          repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'use owner/name').optional(),
          ready_label: readyLabel,
        })
        .prefault({}),
      linear: z
        .strictObject({
          team: z.string().min(1).optional(),
          ready_label: readyLabel,
          states: z
            .strictObject({ review: z.string().default('In Review'), blocked: z.string().default('Blocked') })
            .prefault({}),
        })
        .prefault({}),
      jira: z
        .strictObject({
          project: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'use the project key').optional(),
          ready_label: readyLabel,
          /** Replaces the generated query entirely. */
          jql: z.string().min(1).optional(),
          states: z
            .strictObject({
              active: z.string().default('In Progress'),
              review: z.string().default('In Review'),
              done: z.string().default('Done'),
              blocked: z.string().default('Blocked'),
            })
            .prefault({}),
        })
        .prefault({}),
    })
    .prefault({})
    .superRefine((tracker, ctx) => {
      if (tracker.provider === 'linear' && !tracker.linear.team) {
        ctx.addIssue({ code: 'custom', path: ['linear', 'team'], message: 'set the Linear team key, for example ENG' });
      }
      if (tracker.provider === 'jira' && !tracker.jira.project && !tracker.jira.jql) {
        ctx.addIssue({ code: 'custom', path: ['jira', 'project'], message: 'set the Jira project key (or a jql query)' });
      }
    }),
  harness: z
    .strictObject({
      mode: z.enum(HARNESS_MODES).default('skill-only'),
      enabled: z.array(z.enum(HARNESSES)).default([]),
      timeout_minutes: z.number().positive().max(24 * 60).default(45),
      /** T3 Code provider instance per model family. Only needed when yours are named differently. */
      t3_providers: z.record(z.string(), z.string().min(1)).default({}),
      /** Extra CLI arguments appended to every dispatch of a standalone harness. */
      extra_args: z.partialRecord(z.enum(HARNESSES), z.array(z.string())).default({}),
    })
    .prefault({}),
  models: z
    .strictObject({ file: z.string().min(1).default('models.yaml'), tier: z.enum(TIERS).default('bootstrap') })
    .prefault({}),
  autonomy: z.strictObject({ level: z.number().int().min(0).max(4).default(1) }).prefault({}),
  budget: z
    .strictObject({
      plan_usage_threshold: z.number().gt(0).max(HARD_LIMITS.planUsage, 'the cap cannot exceed 0.80').default(HARD_LIMITS.planUsage),
      max_model_calls: z.number().int().min(2).default(12),
      plans: z
        .record(
          z.string(),
          z.strictObject({
            window_days: z.number().positive().default(7),
            /** Any past or future reset moment; later windows are calculated from it. */
            reset_anchor: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'use an ISO date').optional(),
          }),
        )
        .default({}),
    })
    .prefault({}),
  review: z
    .strictObject({
      followup_reviews: z
        .number()
        .int()
        .min(0)
        .max(HARD_LIMITS.followupReviews, 'at most 2 follow-up reviews per item')
        .default(HARD_LIMITS.followupReviews),
    })
    .prefault({}),
  handoff: z
    .strictObject({
      warn_after_turns: z.number().int().min(1).default(6),
      force_after_turns: z.number().int().min(1).default(8),
    })
    .prefault({})
    .refine((h) => h.force_after_turns >= h.warn_after_turns, 'force_after_turns must not be below warn_after_turns'),
  checks: z
    .strictObject({
      /** Run once in each new worktree, for example ["npm", "ci"]. */
      setup: z.array(command).default([]),
      /** Must all pass on the exact candidate revision before review. */
      required: commandMap.default({}),
      /** Merge a pull request alone only after its checks passed. Set to false only without any CI. */
      require_pr_checks: z.boolean().default(true),
      timeout_minutes: z.number().positive().default(15),
    })
    .prefault({}),
  visual: z
    .strictObject({
      enabled: z.union([z.literal('auto'), z.boolean()]).default('auto'),
      video: z.enum(['never', 'major', 'always']).default('major'),
      /** Sizes that the captures must cover before a visual PASS counts. */
      viewports: z.array(z.string().regex(/^[1-9]\d{1,4}x[1-9]\d{1,4}$/, 'use a size such as 1440x900')).min(1).default(['1440x900', '390x844']),
    })
    .prefault({}),
  learning: z.strictObject({ max_proposals: z.number().int().min(0).max(3).default(3) }).prefault({}),
});
export type FactoryConfig = z.infer<typeof factorySchema>;
