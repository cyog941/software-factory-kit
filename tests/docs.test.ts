import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { runDemo } from '../src/commands/demo.js';
import { factorySchema } from '../src/config/factory-schema.js';
import { REQUIRED_SLOTS, TIERS } from '../src/config/models-schema.js';
import { createContext } from '../src/context.js';
import { packageRoot, preset, read } from './helpers/fakes.js';

const readme = read(packageRoot, 'README.md').replace(/\r\n/g, '\n');
const modelsDoc = read(packageRoot, 'docs', 'models.md').replace(/\r\n/g, '\n');
const asset = (name: string): string => path.join(packageRoot, 'assets', name);

describe('README', () => {
  it('shows the real output of the demo', async () => {
    const lines: string[] = [];
    await runDemo({ ...createContext(), out: { log: (m = '') => void lines.push(m), error: (m) => void lines.push(m) } });
    // Colors depend on the terminal, and commit hashes differ on every run.
    // eslint-disable-next-line no-control-regex
    const normalize = (text: string): string => text.replace(/\u001b\[\d+m/g, '').replace(/\b[0-9a-f]{7}\b/g, '<sha>').replace(/^\n+|\s+$/g, '');
    const shown = /```text\n( {2}SOFTWARE FACTORY[\s\S]*?)```/.exec(readme)?.[1];
    expect(normalize(shown ?? '')).toBe(normalize(lines.join('\n')));
  });
});

describe('docs/models.md', () => {
  it('shows the models of the current preset', () => {
    for (const slot of REQUIRED_SLOTS) {
      const cells = TIERS.map((tier) => {
        const route = preset.tiers[tier][slot]!;
        const models = route.candidates.map((c) => `${preset.models[c.model]!.name} (${c.effort ?? preset.models[c.model]!.defaultEffort})`);
        return models.join(' → ') + (route.humanReview ? ' + **you**' : '');
      });
      expect(modelsDoc).toContain(`| \`${slot}\` | ${cells.join(' | ')} |`);
    }
    expect(modelsDoc).toContain(`verified on ${preset.verifiedAt}`);
  });
});

describe('docs/configuration.md', () => {
  it('lists the real defaults', () => {
    const example = /```yaml\n(version: 1[\s\S]*?)```/.exec(read(packageRoot, 'docs', 'configuration.md').replace(/\r\n/g, '\n'))?.[1];
    const shown = factorySchema.parse(parse(example ?? ''));
    expect(shown).toEqual(factorySchema.parse({ version: 1, project: { name: 'my-app', stack: ['node', 'typescript'] } }));
  });
});

describe('artwork', () => {
  it.each(fs.readdirSync(path.join(packageRoot, 'assets')).filter((name) => name.endsWith('.svg')))('%s loads nothing from outside', (name) => {
    expect(read(asset(name)).replace('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|data:|@import|@font-face|<image|<script/i);
  });

  it('has a social preview in the size GitHub asks for', () => {
    const png = fs.readFileSync(asset('social-preview.png'));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 640]);
  });
});
