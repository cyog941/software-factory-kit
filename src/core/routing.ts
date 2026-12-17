import type { FactoryConfig, HarnessId } from '../config/factory-schema.js';
import { JUDGE_SLOTS, PROVIDERS, type Effort, type ModelEntry, type ModelsConfig, type Provider, type Slot, type Tier } from '../config/models-schema.js';
import { HARNESS_DEFINITIONS } from '../detect/harnesses.js';

export interface ResolvedModel {
  slot: Slot;
  key: string;
  name: string;
  family: string;
  plan: string;
  provider: Provider;
  /** Identifier in the spelling this provider expects. */
  modelId: string;
  effort: Effort;
  humanReview: boolean;
}

export interface SkippedModel {
  model: string;
  reason: string;
}

export type Resolution = { ok: true; model: ResolvedModel; skipped: SkippedModel[] } | { ok: false; reason: string; skipped: SkippedModel[] };

export interface RouterOptions {
  models: ModelsConfig;
  tier: Tier;
  /** Providers the configured harnesses can start, in order of preference. */
  providers: readonly Provider[];
  isCapped: (plan: string) => boolean;
}

/** Which providers the configuration can reach. Skill-only mode reaches all: a person runs the agent. */
export function availableProviders(harness: FactoryConfig['harness']): Provider[] {
  if (harness.mode === 't3') return ['t3'];
  if (harness.mode === 'skill-only') return PROVIDERS.filter((p) => p !== 't3');
  return harness.enabled.filter((id: HarnessId) => id !== 't3').map((id) => HARNESS_DEFINITIONS[id].provider);
}

export class Router {
  constructor(private readonly options: RouterOptions) {}

  /** Candidates of the slot in order, then their fallbacks breadth-first, without repeats. */
  private chain(slot: Slot): { key: string; effort?: Effort }[] {
    const queue: { key: string; effort?: Effort }[] = (this.options.models.tiers[this.options.tier][slot]?.candidates ?? []).map(
      (c) => ({ key: c.model, ...(c.effort ? { effort: c.effort } : {}) }),
    );
    const seen = new Set<string>();
    const chain: typeof queue = [];
    for (let i = 0; i < queue.length; i++) {
      const entry = queue[i]!;
      if (seen.has(entry.key)) continue;
      seen.add(entry.key);
      chain.push(entry);
      for (const fallback of this.options.models.models[entry.key]?.fallbacks ?? []) {
        queue.push({ key: fallback, ...(entry.effort ? { effort: entry.effort } : {}) });
      }
    }
    return chain;
  }

  private skipReason(slot: Slot, model: ModelEntry, excluded: readonly string[]): string | undefined {
    if (!model.roles.includes(slot)) return `does not have the role ${slot}`;
    if (excluded.includes(model.family)) return `same family as an author (${model.family})`;
    if (!this.options.providers.some((p) => model.providers.includes(p))) return 'no configured harness can run it';
    if (this.options.isCapped(model.plan)) return `plan "${model.plan}" reached its usage cap`;
    return undefined;
  }

  /** All usable models for a slot, best first. */
  candidates(slot: Slot, authorFamilies: readonly string[] = []): { usable: ResolvedModel[]; skipped: SkippedModel[] } {
    const excluded = JUDGE_SLOTS.includes(slot) ? authorFamilies : [];
    const usable: ResolvedModel[] = [];
    const skipped: SkippedModel[] = [];
    for (const { key, effort } of this.chain(slot)) {
      const model = this.options.models.models[key];
      if (!model) continue;
      const reason = this.skipReason(slot, model, excluded);
      if (reason) {
        skipped.push({ model: key, reason });
        continue;
      }
      const provider = this.options.providers.find((p) => model.providers.includes(p))!;
      usable.push({
        slot,
        key,
        name: model.name,
        family: model.family,
        plan: model.plan,
        provider,
        modelId: model.providerIds?.[provider] ?? model.id,
        effort: effort && model.efforts.includes(effort) ? effort : model.defaultEffort,
        humanReview: this.options.models.tiers[this.options.tier][slot]?.humanReview ?? false,
      });
    }
    return { usable, skipped };
  }

  resolve(slot: Slot, authorFamilies: readonly string[] = []): Resolution {
    if (JUDGE_SLOTS.includes(slot) && authorFamilies.length === 0) {
      return { ok: false, reason: `Cannot choose a ${slot} before knowing which model family wrote the change.`, skipped: [] };
    }
    const { usable, skipped } = this.candidates(slot, authorFamilies);
    const [model] = usable;
    if (model) return { ok: true, model, skipped };
    return { ok: false, reason: `No eligible model for ${slot}.`, skipped };
  }

  /**
   * Picks a builder only if an independent reviewer would still be available afterwards, so work
   * never starts that nobody is allowed to review.
   */
  resolveBuilder(slot: Slot, existingAuthors: readonly string[] = []): Resolution & { reviewer?: ResolvedModel } {
    const { usable, skipped } = this.candidates(slot);
    for (const model of usable) {
      const reviewer = this.resolve('cross-family-reviewer', [...new Set([...existingAuthors, model.family])]);
      if (reviewer.ok) return { ok: true, model, skipped, reviewer: reviewer.model };
      skipped.push({ model: model.key, reason: 'no reviewer from another family would be available' });
    }
    return { ok: false, reason: `No eligible model for ${slot}${usable.length > 0 ? ' that leaves an independent reviewer' : ''}.`, skipped };
  }
}

export function describeModel(model: ResolvedModel): string {
  return `${model.name} (${model.family}, ${model.effort})`;
}

export function describeSkipped(skipped: SkippedModel[]): string {
  return skipped.map((s) => `${s.model}: ${s.reason}`).join('; ');
}
