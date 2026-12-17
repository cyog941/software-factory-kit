import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { SLOTS } from '../src/config/models-schema.js';
import { SKILLS } from '../src/installer/skills.js';
import { createProgram } from '../src/program.js';
import { packageRoot, preset, read, testContext } from './helpers/fakes.js';

const skillsDir = path.join(packageRoot, 'skills');
const filesIn = (dir: string): string[] =>
  (fs.readdirSync(path.join(packageRoot, dir), { recursive: true }) as string[])
    .map((f) => path.join(packageRoot, dir, f))
    .filter((f) => fs.statSync(f).isFile());
const name = (file: string): string => path.relative(packageRoot, file).split(path.sep).join('/');
const skillFiles = filesIn('skills');
const documents = skillFiles.filter((f) => f.endsWith('.md'));
const scripts = skillFiles.filter((f) => /\.m?js$/.test(f));
/** Everything people read: the skills, the guides and the community files. */
const published = [
  ...documents,
  ...fs.readdirSync(packageRoot).filter((f) => f.endsWith('.md')).map((f) => path.join(packageRoot, f)),
  ...['docs', '.github'].flatMap(filesIn).filter((f) => f.endsWith('.md')),
];

/**
 * Names that must never appear in this public repository: people, companies, internal products and
 * database references. They are stored as hashes, so that this list does not publish them.
 */
const PRIVATE_TERMS = new Set([
  '5ec5db5bb3cbf909',
  'b0fe7bc4d3a24183',
  'e3fd6808d5101305',
  'bf26136766e35ea3',
  '4a13dca277784cf2',
  '48926a8032be4fed',
  '8d8d38512f5880b5',
  '4f95616e754c73dd',
  '2002c7ba9824245c',
  'f76db40040513a9e',
  'c7f6d322bc205f26',
  '68f113470a16543f',
  'e1268915d80d1ad3',
  '5fce9515359f4d35',
  'b778e3af02998dd4',
  'b8afad5735249b6b',
  '49faaade493be8b6',
  '324ca5355e9d7d5f',
  'd70077b84fb73976',
  '136d903a805ea3bc',
  '58b4537b616e6572',
  '92ffd2f729fae5b6',
  'd138e4e2606d9c58',
]);

function privateTerms(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words
    .flatMap((word, i) => [word, `${word} ${words[i + 1] ?? ''}`])
    .filter((term) => PRIVATE_TERMS.has(createHash('sha256').update(term).digest('hex').slice(0, 16)));
}

const PRIVATE_PATTERNS: [string, RegExp][] = [
  ['a personal Windows path', /\b[a-z]:[\\/]+users[\\/]/i],
  ['a personal macOS path', /\/users\/(?!you\b)[a-z]/i],
  ['an internal ticket id or product name', /\bM[A]X(-\d+)?\b/],
  ['a secret', /\b(sk-[\w-]{16,}|gh[opsu]_\w{20,}|github_pat_\w+|lin_a[p]i_\w+|xox[abp]-\S+|AKIA[A-Z0-9]{12,}|eyJ[\w-]{20,}\.)/],
];

describe('every bundled skill', () => {
  it('is one of the eight installed skills', () => {
    expect(fs.readdirSync(skillsDir).sort()).toEqual([...SKILLS].sort());
  });

  it.each(SKILLS)('%s has valid front matter that says when to use it', (skill) => {
    const text = read(skillsDir, skill, 'SKILL.md');
    const [, header = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n')) ?? [];
    const meta = parse(header) as { name: string; description: string };
    expect(Object.keys(meta)).toEqual(['name', 'description']);
    expect(meta.name).toBe(skill);
    expect(meta.description).toMatch(/^Use when /);
    expect(meta.description.length).toBeGreaterThan(60);
    expect(meta.description.length).toBeLessThanOrEqual(1024);
    expect(body.trim().startsWith('# ')).toBe(true);
    // Every agent that loads a skill pays for its length. Depth belongs in references/.
    expect(body.split(/\s+/).length, 'words in SKILL.md').toBeLessThanOrEqual(1000);
  });

  it.each(SKILLS)('%s keeps its depth in references that SKILL.md links to', (skill) => {
    const references = documents.filter((f) => name(f).startsWith(`skills/${skill}/references/`));
    expect(references.length).toBeGreaterThan(0);
    for (const file of references) expect(read(skillsDir, skill, 'SKILL.md')).toContain(`(references/${path.basename(file)}`);
  });
});

describe('skill content', () => {
  it('names capability slots, never models', () => {
    const ids = Object.values(preset.models).flatMap((m) => [m.id, m.name]);
    for (const file of skillFiles) {
      const text = read(file);
      for (const id of ids) expect(text.toLowerCase().includes(id.toLowerCase()), `${name(file)} names ${id}`).toBe(false);
      expect(/\b(opus|sonnet|haiku|fable|gemini|grok|llama|qwen|mistral|gpt-?\d|o[1-9]-(mini|pro))\b/i.exec(text)?.[0], name(file)).toBeUndefined();
    }
  });

  it('only names slots that exist', () => {
    const slots = new Set<string>(SLOTS);
    for (const file of documents) {
      for (const [, word] of read(file).matchAll(/`([a-z]+(?:-[a-z]+)*-(?:coder|reviewer|architect|qa))`/g)) expect(slots.has(word!), `${name(file)}: ${word}`).toBe(true);
    }
  });

  it('has no broken links or anchors', () => {
    const slug = (heading: string): string => heading.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-');
    for (const file of published) {
      // Links inside code blocks are examples.
      const text = read(file).replace(/^ *```[\s\S]*?^ *```/gm, '');
      for (const [, link] of text.matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) {
        const [target = '', anchor] = link!.split('#');
        const resolved = target ? path.resolve(path.dirname(file), target) : file;
        expect(fs.existsSync(resolved), `${name(file)} links to ${link}`).toBe(true);
        if (!anchor) continue;
        const headings = [...read(resolved).matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1]!));
        expect(headings, `${name(file)} links to ${link}`).toContain(anchor);
      }
    }
  });

  it('only shows sfactory commands and options that exist', () => {
    const program = createProgram(testContext());
    for (const file of published) {
      for (const [usage] of read(file).matchAll(/(?<=[`\n]\s*)sfactory [a-z][^`\n#]*/g)) {
        const [, command, ...args] = usage.trim().split(/\s+/);
        const known = program.commands.find((c) => c.name() === command);
        expect(known, `${name(file)}: ${usage}`).toBeDefined();
        for (const option of args.filter((a) => a.startsWith('--'))) {
          expect(known!.options.map((o) => o.long), `${name(file)}: ${usage}`).toContain(option.split('=')[0]);
        }
      }
    }
  });
});

describe('privacy', () => {
  it('recognizes private terms', () => {
    // A harmless stand-in proves that the matching works without naming a real term.
    const hash = createHash('sha256').update('example term').digest('hex').slice(0, 16);
    PRIVATE_TERMS.add(hash);
    expect(privateTerms('An Example-Term, twice: example_term')).toHaveLength(2);
    PRIVATE_TERMS.delete(hash);
    expect(privateTerms('an example term')).toEqual([]);
  });

  it('finds none in the repository', () => {
    const root = fs.readdirSync(packageRoot).filter((f) => f !== 'package-lock.json' && f !== '.git').map((f) => path.join(packageRoot, f)).filter((f) => fs.statSync(f).isFile());
    const files = [...root, ...['skills', 'src', 'templates', 'presets', 'tests', 'docs', 'assets', 'scripts', '.github'].flatMap(filesIn)].filter((f) => !f.endsWith('.png'));
    for (const file of files) {
      const text = read(file);
      expect(privateTerms(text).length, `${name(file)} contains a private term`).toBe(0);
      for (const [label, pattern] of PRIVATE_PATTERNS) expect(pattern.exec(text)?.[0], `${name(file)} contains ${label}`).toBeUndefined();
    }
  });
});

describe('scripts', () => {
  it('exist for the two skills that need them', () => {
    expect(scripts.map(name).sort()).toEqual(['skills/demo-video/scripts/record.mjs', 'skills/visual-review/scripts/capture.mjs']);
  });

  it.each(scripts.map(name))('%s parses', (script) => {
    execFileSync(process.execPath, ['--check', path.join(packageRoot, script)]);
  });
});
