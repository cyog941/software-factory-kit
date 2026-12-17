import { z } from 'zod';

/** Abstract capability slots. Skills and code refer to these, never to model names. */
export const SLOTS = [
  'bulk-coder',
  'general-coder',
  'high-stakes-coder',
  'ui-coder',
  'ui-architect',
  'cross-family-reviewer',
  'architect',
  'visual-qa',
  'overseer',
] as const;
export type Slot = (typeof SLOTS)[number];
export const REQUIRED_SLOTS = SLOTS.filter((slot) => slot !== 'overseer');

/** Slots that judge work. They may never be filled by a family that authored the candidate. */
export const JUDGE_SLOTS: readonly Slot[] = ['cross-family-reviewer', 'visual-qa', 'overseer'];

export const PROVIDERS = ['claude-code', 'codex', 'antigravity', 'deepseek', 'cursor', 't3'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export const TIERS = ['bootstrap', 'pro', 'full'] as const;
export type Tier = (typeof TIERS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');

export const modelEntrySchema = z.strictObject({
  /** Exact identifier passed to the provider. */
  id: z.string().min(1),
  name: z.string().min(1),
  family: z.string().min(1),
  /** The subscription or account whose usage this model consumes. */
  plan: z.string().min(1),
  providers: z.array(z.enum(PROVIDERS)).min(1),
  /** Only for providers that spell this model's identifier differently. */
  providerIds: z.partialRecord(z.enum(PROVIDERS), z.string().min(1)).optional(),
  roles: z.array(z.enum(SLOTS)).min(1),
  modalities: z.array(z.enum(['text', 'image', 'video', 'audio'])).min(1),
  efforts: z.array(z.enum(EFFORTS)).min(1),
  defaultEffort: z.enum(EFFORTS),
  verifiedAt: isoDate,
  fallbacks: z.array(z.string()).default([]),
});
export type ModelEntry = z.infer<typeof modelEntrySchema>;

const routeSchema = z.strictObject({
  candidates: z.array(z.strictObject({ model: z.string(), effort: z.enum(EFFORTS).optional() })).min(1),
  /** Work from this slot always needs a person's approval, at every autonomy level. */
  humanReview: z.boolean().default(false),
});

const tierSchema = z
  .partialRecord(z.enum(SLOTS), routeSchema)
  .superRefine((tier, ctx) => {
    for (const slot of REQUIRED_SLOTS) {
      if (!tier[slot]) ctx.addIssue({ code: 'custom', path: [slot], message: `missing route for slot "${slot}"` });
    }
  });

export const modelsSchema = z
  .strictObject({
    version: z.literal(1),
    preset: z.string().min(1),
    verifiedAt: isoDate,
    models: z.record(z.string(), modelEntrySchema),
    tiers: z.strictObject({ bootstrap: tierSchema, pro: tierSchema, full: tierSchema }),
  })
  .superRefine((config, ctx) => {
    for (const [key, model] of Object.entries(config.models)) {
      if (!model.efforts.includes(model.defaultEffort)) {
        ctx.addIssue({ code: 'custom', path: ['models', key, 'defaultEffort'], message: `"${model.defaultEffort}" is not in this model's efforts` });
      }
      model.fallbacks.forEach((fallback, i) => {
        if (!config.models[fallback] || fallback === key) {
          ctx.addIssue({ code: 'custom', path: ['models', key, 'fallbacks', i], message: `unknown fallback model "${fallback}"` });
        }
      });
    }
    for (const tier of TIERS) {
      for (const slot of SLOTS) {
        config.tiers[tier][slot]?.candidates.forEach((candidate, i) => {
          const path = ['tiers', tier, slot, 'candidates', i];
          const model = config.models[candidate.model];
          if (!model) {
            ctx.addIssue({ code: 'custom', path, message: `unknown model "${candidate.model}"` });
            return;
          }
          if (!model.roles.includes(slot)) {
            ctx.addIssue({ code: 'custom', path, message: `"${candidate.model}" does not list the role "${slot}"` });
          }
          if (candidate.effort && !model.efforts.includes(candidate.effort)) {
            ctx.addIssue({ code: 'custom', path, message: `"${candidate.model}" does not allow effort "${candidate.effort}"` });
          }
        });
      }
    }
  });
export type ModelsConfig = z.infer<typeof modelsSchema>;

/** presets/models/current.yaml: names the recommended dated preset. */
export const currentPresetSchema = z.strictObject({
  version: z.literal(1),
  preset: z.string().regex(/^\d{4}-\d{2}$/, 'use YYYY-MM'),
  file: z.string().regex(/^[\w.-]+\.yaml$/, 'use a file name in the same folder'),
});
