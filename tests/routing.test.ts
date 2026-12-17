import { describe, expect, it } from 'vitest';
import { PROVIDERS, type Provider, type Tier } from '../src/config/models-schema.js';
import { Router, availableProviders } from '../src/core/routing.js';
import { factoryConfig, preset } from './helpers/fakes.js';

const router = (tier: Tier = 'bootstrap', capped: string[] = [], providers: Provider[] = ['claude-code', 'codex', 'antigravity', 'deepseek']): Router =>
  new Router({ models: preset, tier, providers, isCapped: (plan) => capped.includes(plan) });

describe('cross-family review', () => {
  it('never picks a reviewer from an author family, in any tier or combination', () => {
    const families = ['anthropic', 'openai', 'google', 'deepseek'];
    for (const tier of ['bootstrap', 'pro', 'full'] as const) {
      for (let mask = 1; mask < 1 << families.length; mask++) {
        const authors = families.filter((_, i) => mask & (1 << i));
        for (const slot of ['cross-family-reviewer', 'visual-qa'] as const) {
          const result = router(tier).resolve(slot, authors);
          if (result.ok) expect(authors).not.toContain(result.model.family);
          else expect(result.skipped.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('refuses to choose a judge before the author is known', () => {
    const result = router().resolve('cross-family-reviewer');
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('which model family wrote') as string });
  });

  it('falls back to the next family when the first choice wrote the code', () => {
    expect(router('pro').resolve('cross-family-reviewer', ['google'])).toMatchObject({ ok: true, model: { key: 'gpt-6.3-astra' } });
  });

  it('does not let a low-cost model judge just because nobody else is free', () => {
    const result = router('bootstrap').resolve('cross-family-reviewer', ['anthropic', 'openai', 'google', 'deepseek']);
    expect(result.ok).toBe(false);
    for (const tier of ['bootstrap', 'pro', 'full'] as const) {
      expect(router(tier).candidates('cross-family-reviewer', ['x']).usable.map((m) => m.key)).not.toContain('gemini-4-hydrogen');
    }
  });

  it('does not exclude families from building slots', () => {
    expect(router().resolve('general-coder', ['anthropic'])).toMatchObject({ ok: true, model: { family: 'anthropic' } });
  });
});

describe('candidates and fallbacks', () => {
  it.each([
    ['bootstrap', 'bulk-coder', 'deepseek-v4-flash', 'high'],
    ['bootstrap', 'general-coder', 'claude-sonnet-5-5', 'medium'],
    ['pro', 'general-coder', 'claude-opus-5-5', 'medium'],
    ['pro', 'high-stakes-coder', 'gpt-6.3-astra', 'high'],
    ['full', 'high-stakes-coder', 'claude-fable-5-2', 'high'],
    ['full', 'architect', 'gemini-4-neon', 'xhigh'],
    ['full', 'visual-qa', 'gemini-4-carbon', 'high'],
  ] as const)('%s %s starts with %s at %s effort', (tier, slot, key, effort) => {
    expect(router(tier).candidates(slot, ['nobody']).usable[0]).toMatchObject({ key, effort });
  });

  it('skips plans at the cap and says why', () => {
    const result = router('pro', ['claude']).resolve('general-coder');
    expect(result).toMatchObject({ ok: true, model: { key: 'gemini-4-neon' } });
    expect(result.skipped).toContainEqual({ model: 'claude-opus-5-5', reason: 'plan "claude" reached its usage cap' });
  });

  it('follows model fallbacks after the listed candidates, with an allowed effort', () => {
    const result = router('bootstrap', ['claude', 'antigravity']).resolve('general-coder');
    expect(result).toMatchObject({ ok: true, model: { key: 'gpt-6.3-astra', effort: 'medium' } });
    // The candidate asks for xhigh, which the fallback does not allow.
    expect(router('full', ['antigravity']).resolve('architect')).toMatchObject({ ok: true, model: { key: 'gpt-6.3-astra', effort: 'high' } });
  });

  it('fails honestly when nothing is left', () => {
    const result = router('bootstrap', [], []).resolve('general-coder');
    expect(result.ok).toBe(false);
    expect(result.skipped.every((s) => s.reason === 'no configured harness can run it' || s.reason.startsWith('does not have'))).toBe(true);
  });

  it('carries the human review requirement of the slot', () => {
    expect(router('bootstrap').resolve('high-stakes-coder')).toMatchObject({ ok: true, model: { humanReview: true } });
    expect(router('pro').resolve('high-stakes-coder')).toMatchObject({ ok: true, model: { humanReview: false } });
  });

  it('uses the identifier a provider expects', () => {
    expect(router('bootstrap', [], ['t3']).resolve('bulk-coder')).toMatchObject({ ok: true, model: { provider: 't3', modelId: '["deepseek-official","deepseek-v4-flash"]' } });
    expect(router('bootstrap').resolve('bulk-coder')).toMatchObject({ ok: true, model: { provider: 'deepseek', modelId: 'deepseek-v4-flash' } });
  });
});

describe('choosing a builder', () => {
  it('keeps an independent reviewer in reserve', () => {
    const result = router('bootstrap').resolveBuilder('general-coder');
    expect(result).toMatchObject({ ok: true, model: { family: 'anthropic' }, reviewer: { family: 'google' } });
  });

  it('does not start work nobody could review', () => {
    const onlyClaude = router('bootstrap', [], ['claude-code']).resolveBuilder('general-coder');
    expect(onlyClaude.ok).toBe(false);
    expect(onlyClaude.skipped).toContainEqual({ model: 'claude-sonnet-5-5', reason: 'no reviewer from another family would be available' });
  });

  it('counts families that already worked on the item', () => {
    const result = router('bootstrap').resolveBuilder('general-coder', ['google']);
    expect(result).toMatchObject({ ok: true, reviewer: { family: expect.not.stringMatching(/google|anthropic/) as string } });
  });
});

describe('available providers', () => {
  it('follows the harness mode', () => {
    expect(availableProviders(factoryConfig({ harness: { mode: 't3', enabled: ['t3', 'claude'] } }).harness)).toEqual(['t3']);
    expect(availableProviders(factoryConfig({ harness: { mode: 'standalone', enabled: ['claude', 't3', 'dsh'] } }).harness)).toEqual(['claude-code', 'deepseek']);
    expect(availableProviders(factoryConfig().harness)).toEqual(PROVIDERS.filter((p) => p !== 't3'));
  });
});
