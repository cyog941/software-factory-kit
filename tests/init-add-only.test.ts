import fs from 'node:fs';
import path from 'node:path';
import prompts from 'prompts';
import { describe, expect, it } from 'vitest';
import { npxCommand, runInit } from '../src/commands/init.js';
import { loadFactoryConfig } from '../src/config/load.js';
import type { Context } from '../src/context.js';
import { createProgram } from '../src/program.js';
import { exists, fakeExec, git, packageRoot, read, tempDir, tempRepo, testContext, write } from './helpers/fakes.js';

const commands = (...names: string[]) => (command: string) => (names.includes(command) ? `/bin/${command}` : undefined);

/** Every file and link below a folder with its content. Git's own data does not count. */
function snapshot(root: string, dir = ''): Record<string, string> {
  return Object.assign({}, ...fs.readdirSync(path.join(root, dir), { withFileTypes: true }).filter((e) => e.name !== '.git').map((e) => {
    const file = dir ? `${dir}/${e.name}` : e.name;
    if (e.isSymbolicLink()) return { [file]: `link to ${fs.readlinkSync(path.join(root, file))}` };
    return e.isDirectory() ? snapshot(root, file) : { [file]: read(root, file) };
  })) as Record<string, string>;
}

/** A copy of the package in the place where npx unpacks it, from where skills are copied, not linked. */
function npxPackage(): string {
  const pkg = path.join(tempDir(), '_npx', 'pkg');
  for (const part of ['skills', 'presets', 'templates', 'package.json']) fs.cpSync(path.join(packageRoot, part), path.join(pkg, part), { recursive: true });
  return pkg;
}

const EXISTING = {
  'package.json': '{"name":"x","scripts":{"test":"node --test"}}\n',
  'AGENTS.md': '# My rules\r\n\r\nKeep these.\r\n',
  'FACTORY.md': 'My own manual\n',
  'models.yaml': '',
  '.gitignore': 'node_modules/',
  'specs/inbox/mine.md': '# Mine\n',
  'specs/blocked/.gitkeep': 'not empty\n',
  '.claude/skills/ship/SKILL.md': 'my own ship\n',
  '.claude/settings.json': '{}\n',
};

const setup = (ctx: Partial<Context> = {}) => {
  const root = tempRepo({ ...EXISTING, 'models.yaml': read(packageRoot, 'presets', 'models', '2026-12.yaml') });
  return { root, before: snapshot(root), ctx: testContext({ cwd: root, which: commands('claude', 'codex', 't3'), packageRoot: npxPackage(), ...ctx }) };
};

describe('init only adds', () => {
  it('leaves every existing file exactly as it was, and says so', async () => {
    const { root, before, ctx } = setup();
    const { written, kept } = await runInit(ctx, { yes: true });
    const after = snapshot(root);
    expect(after).toMatchObject(before);
    expect(Object.keys(after).filter((f) => !(f in before)).sort()).toEqual([...written].sort());
    expect(kept).toEqual(expect.arrayContaining(['models.yaml', 'FACTORY.md', 'AGENTS.md', '.gitignore', 'specs/blocked/.gitkeep', '.claude/skills/ship']));
    for (const file of ['models.yaml', 'FACTORY.md', 'AGENTS.md', '.gitignore']) expect(ctx.text()).toContain(`skipped  ${file} (exists, not changed)`);
    expect(ctx.text()).toContain('sfactory install');
    expect(git(root, ['check-ignore', '.factory/state.json'])).toBe('.factory/state.json');
  });

  it('adds nothing the second time', async () => {
    const { root, ctx } = setup();
    await runInit(ctx, { yes: true });
    const first = snapshot(root);
    expect((await runInit(ctx, { yes: true })).written).toEqual([]);
    expect(snapshot(root)).toEqual(first);
  });

  it('keeps an outdated copy of a skill, a dead link and an old note', async () => {
    const { root, ctx } = setup();
    await runInit(ctx, { yes: true });
    fs.appendFileSync(path.join(ctx.packageRoot, 'skills', 'dessa', 'SKILL.md'), '\nNew version\n');
    write(root, { '.factory/t3-code.md': 'old note' });
    fs.rmSync(path.join(root, '.claude', 'skills', 'demo-video'), { recursive: true });
    fs.symlinkSync(path.join(root, 'gone'), path.join(root, '.claude', 'skills', 'demo-video'), 'junction');
    const before = snapshot(root);
    ctx.lines.length = 0;
    const { written, kept } = await runInit(ctx, { yes: true });
    expect(written).toEqual([]);
    expect(kept).toEqual(expect.arrayContaining(['.claude/skills/dessa', '.claude/skills/demo-video']));
    expect(snapshot(root)).toEqual(before);
    expect(ctx.text()).toContain('run "sfactory install" to refresh it');
  });

  it('replaces only what --force names', async () => {
    const { root, before, ctx } = setup();
    await runInit(ctx, { yes: true, force: true });
    expect(read(root, 'FACTORY.md')).not.toBe(before['FACTORY.md']);
    expect(read(root, 'AGENTS.md').startsWith(before['AGENTS.md']!)).toBe(true);
    expect(read(root, '.gitignore')).toBe('node_modules/\n# Software Factory runtime state\n.factory/\n');
    expect(snapshot(root)).toMatchObject({ 'specs/inbox/mine.md': '# Mine\n', 'specs/blocked/.gitkeep': 'not empty\n', '.claude/skills/ship/SKILL.md': 'my own ship\n' });
  });
});

describe('init --plan', () => {
  it('writes nothing, and lists exactly what --yes then adds', async () => {
    const { root, before, ctx } = setup();
    await createProgram(ctx).parseAsync(['node', 'sfactory', 'init', '--plan']);
    expect(snapshot(root)).toEqual(before);
    const listed = (word: string): string[] => ctx.lines.flatMap((line) => new RegExp(`^ {2}${word} +(\\S+)$`).exec(line)?.[1] ?? []);
    const added = listed('add');
    const skipped = listed('skip');
    expect(added).toEqual(expect.arrayContaining(['factory.yaml', 'specs/inbox/.gitkeep', '.factory/.gitignore', '.claude/skills/dessa/SKILL.md', '.factory/t3-code.md']));
    expect(skipped).toEqual(expect.arrayContaining(['AGENTS.md', 'FACTORY.md', 'models.yaml', '.gitignore', '.claude/skills/ship']));
    expect(ctx.text()).toContain('Nothing was written');

    await runInit(ctx, { yes: true });
    expect(Object.keys(snapshot(root)).filter((f) => !(f in before)).sort()).toEqual(added.sort());
  });

  it('shows links, and what --force would replace', async () => {
    const { root, before, ctx } = setup({ packageRoot });
    await runInit(ctx, { plan: true, force: true });
    expect(ctx.text()).toMatch(/^ {2}link +\.claude\/skills\/dessa$/m);
    expect(ctx.text()).toMatch(/^ {2}replace +FACTORY\.md$/m);
    expect(ctx.text()).toMatch(/^ {2}skip +\.claude\/skills\/ship$/m);
    expect(snapshot(root)).toEqual(before);
  });

  it('lists an existing T3 Code note as skipped, and as replaced only when --force changes it', async () => {
    const { root, ctx } = setup();
    const note = '.factory/t3-code.md';
    const plan = async (force: boolean) => {
      ctx.lines.length = 0;
      const { written, kept } = await runInit(ctx, { plan: true, force });
      const line = ctx.lines.filter((l) => l.endsWith(` ${note}`)).map((l) => l.trim().split(/\s+/)[0]);
      return { written: written.includes(note), kept: kept.includes(note), line };
    };
    const skipped = { written: false, kept: true, line: ['skip'] };
    await runInit(ctx, { yes: true });
    expect(await plan(false)).toEqual(skipped);
    expect(await plan(true)).toEqual(skipped);
    write(root, { [note]: 'old note' });
    expect(await plan(false)).toEqual(skipped);
    expect(await plan(true)).toEqual({ written: true, kept: false, line: ['replace'] });
    expect(read(root, note)).toBe('old note');
  });

  it('asks nothing, also at a terminal', async () => {
    const root = tempRepo();
    prompts.inject([new Error('asked')]);
    await runInit(testContext({ cwd: root, interactive: true }), { plan: true });
    await runInit(testContext({ cwd: root, interactive: true }), { yes: true });
    expect(exists(root, 'factory.yaml')).toBe(true);
    prompts.inject([]);
  });
});

describe('defaults', () => {
  const tracker = async (signedIn: boolean, files: Record<string, string> = {}, which = commands('gh')) => {
    const root = tempRepo({ 'README.md': 'x', ...files });
    git(root, ['remote', 'add', 'origin', 'https://github.com/o/r.git']);
    const real = testContext().exec;
    const gh = fakeExec({ code: signedIn ? 0 : 1 });
    const ctx = testContext({ cwd: root, which, exec: (c, args, options = {}) => (c === '/bin/gh' ? gh : real)(c, args, options) });
    await runInit(ctx, { yes: true });
    return loadFactoryConfig(root).tracker;
  };

  it('uses GitHub issues only when they work without further setup', async () => {
    expect(await tracker(true)).toMatchObject({ provider: 'github', github: { repo: 'o/r' } });
    expect((await tracker(false)).provider).toBe('local');
    expect((await tracker(true, {}, () => undefined)).provider).toBe('local');
    expect((await tracker(true, { 'specs/inbox/a.md': '# A\n' })).provider).toBe('local');
  });

  it('names a command that works with the npm in use', () => {
    expect(npxCommand({})).toBe('npx --yes github:cyog941/software-factory-kit');
    expect(npxCommand({ npm_config_user_agent: 'npm/11.8.0 node/v24.13.1' })).not.toContain('--allow-git');
    expect(npxCommand({ npm_config_user_agent: 'npm/12.2.3 node/v24.15.0' })).toContain('--allow-git=all');
  });
});
