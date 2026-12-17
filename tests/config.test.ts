import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { factorySchema } from '../src/config/factory-schema.js';
import { ConfigError, loadCurrentPreset, loadFactoryConfig, loadModelsConfig, parseYaml } from '../src/config/load.js';
import { TIERS, modelsSchema, type ModelsConfig } from '../src/config/models-schema.js';
import { factoryConfig, packageRoot, preset, tempDir, write } from './helpers/fakes.js';

const base = { version: 1, project: { name: 'sample' } };
const problems = (value: unknown): string => {
  const result = factorySchema.safeParse(value);
  return result.success ? '' : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
};

describe('factory.yaml', () => {
  it('fills safe defaults', () => {
    const config = factoryConfig();
    expect(config.autonomy.level).toBe(1);
    expect(config.budget.plan_usage_threshold).toBe(0.8);
    expect(config.review.followup_reviews).toBe(2);
    expect(config.handoff).toEqual({ warn_after_turns: 6, force_after_turns: 8 });
    expect(config.tracker.provider).toBe('local');
    expect(config.harness.mode).toBe('skill-only');
  });

  it('cannot loosen the hard limits', () => {
    expect(problems({ ...base, budget: { plan_usage_threshold: 0.95 } })).toContain('the cap cannot exceed 0.80');
    expect(problems({ ...base, review: { followup_reviews: 3 } })).toContain('at most 2');
    expect(problems({ ...base, learning: { max_proposals: 4 } })).toContain('learning.max_proposals');
    expect(problems({ ...base, autonomy: { level: 5 } })).toContain('autonomy.level');
  });

  it('rejects unknown keys, so a typo never silently disables a setting', () => {
    expect(problems({ ...base, autonmy: { level: 0 } })).toContain('autonmy');
  });

  it('requires the key each tracker needs', () => {
    expect(problems({ ...base, tracker: { provider: 'linear' } })).toContain('tracker.linear.team');
    expect(problems({ ...base, tracker: { provider: 'jira' } })).toContain('tracker.jira.project');
    expect(problems({ ...base, tracker: { provider: 'jira', jira: { jql: 'project = X' } } })).toBe('');
  });

  it('only accepts commands as argument arrays', () => {
    expect(problems({ ...base, checks: { required: { test: 'npm test && rm -rf /' } } })).toContain('checks.required.test');
  });

  it('rejects a handoff limit below its warning', () => {
    expect(problems({ ...base, handoff: { warn_after_turns: 8, force_after_turns: 6 } })).toContain('force_after_turns');
  });
});

describe('loading files', () => {
  it('reports every problem with its path', () => {
    expect(() => parseYaml(factorySchema, 'version: 2\nproject: {}\n', 'factory.yaml')).toThrow(ConfigError);
    try {
      parseYaml(factorySchema, 'version: 2\nproject: {}\n', 'factory.yaml');
    } catch (error) {
      expect((error as ConfigError).problems.join()).toMatch(/version.*project\.name/s);
    }
  });

  it('reports broken YAML and missing files in plain words', () => {
    expect(() => parseYaml(factorySchema, 'a: [1', 'factory.yaml')).toThrow(/factory\.yaml is not valid/);
    expect(() => loadFactoryConfig(tempDir())).toThrow(/sfactory init/);
  });

  it('reads files saved with a byte order mark', () => {
    const root = tempDir();
    write(root, { 'factory.yaml': '﻿version: 1\nproject: { name: x }\n' });
    expect(loadFactoryConfig(root).project.name).toBe('x');
  });

  it('loads the models file named in factory.yaml', () => {
    const root = tempDir();
    write(root, { 'custom.yaml': stringify(preset) });
    expect(loadModelsConfig(root, factoryConfig({ models: { file: 'custom.yaml' } })).preset).toBe('2026-12');
  });
});

describe('model preset', () => {
  const change = (edit: (config: ModelsConfig) => void): string => {
    const copy = structuredClone(preset);
    edit(copy);
    const result = modelsSchema.safeParse(copy);
    return result.success ? '' : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
  };

  it('current.yaml points at a valid dated preset', () => {
    const current = loadCurrentPreset(packageRoot);
    expect(current.name).toBe('2026-12');
    expect(current.text).toContain('DATED RECOMMENDATIONS');
    expect(fs.existsSync(path.join(packageRoot, 'presets', 'models', '2026-12.yaml'))).toBe(true);
  });

  it('contains exactly the verified models', () => {
    expect(Object.keys(preset.models).sort()).toEqual([
      'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'deepseek-v4-flash',
      'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon', 'gpt-6.3-astra',
    ]);
    for (const [key, model] of Object.entries(preset.models)) {
      expect(model.id).toBe(key);
      expect(model.verifiedAt).toBe('2026-12-17');
    }
  });

  it('keeps the effort and role restrictions', () => {
    expect(preset.models['claude-fable-5-2']!.efforts).not.toContain('max');
    expect(preset.models['gpt-6.3-astra']!.efforts).toEqual(['medium', 'high']);
    expect(preset.models['deepseek-v4-flash']!.efforts).toEqual(['high', 'max']);
    expect(preset.models['gemini-4-hydrogen']!.roles).toEqual(['bulk-coder']);
  });

  it('offers reviewers from at least two families in every tier', () => {
    for (const tier of TIERS) {
      const families = preset.tiers[tier]['cross-family-reviewer']!.candidates.map((c) => preset.models[c.model]!.family);
      expect(new Set(families).size).toBeGreaterThanOrEqual(2);
    }
  });

  it('requires a person for high-stakes work in the bootstrap tier', () => {
    expect(preset.tiers.bootstrap['high-stakes-coder']!.humanReview).toBe(true);
    expect(preset.tiers.bootstrap['ui-architect']!.humanReview).toBe(true);
  });

  it('rejects inconsistent files', () => {
    expect(change((c) => delete c.tiers.pro.architect)).toContain('missing route for slot "architect"');
    expect(change((c) => (c.tiers.pro.architect!.candidates[0]!.model = 'nope'))).toContain('unknown model "nope"');
    expect(change((c) => (c.tiers.full['high-stakes-coder']!.candidates[0]!.effort = 'max'))).toContain('does not allow effort "max"');
    expect(change((c) => (c.tiers.pro['cross-family-reviewer']!.candidates[0]!.model = 'gemini-4-hydrogen'))).toContain('does not list the role');
    expect(change((c) => c.models['gemini-4-neon']!.fallbacks.push('ghost'))).toContain('unknown fallback model "ghost"');
    expect(change((c) => (c.models['gpt-6.3-astra']!.defaultEffort = 'low'))).toContain('defaultEffort');
  });

  it('keeps model names out of the code and skills', () => {
    const names = Object.keys(preset.models);
    const files = ['src', 'skills', 'templates'].flatMap((dir) =>
      (fs.readdirSync(path.join(packageRoot, dir), { recursive: true }) as string[]).map((f) => path.join(packageRoot, dir, f)).filter((f) => fs.statSync(f).isFile()),
    );
    expect(files.length).toBeGreaterThan(30);
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const name of names) expect(text.includes(name), `${file} names ${name}`).toBe(false);
    }
  });

  it('is plain YAML that other tools can read', () => {
    expect((parse(loadCurrentPreset(packageRoot).text) as ModelsConfig).version).toBe(1);
  });
});
