import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHarnessList, runInstall } from '../src/commands/install.js';
import { upsertAgentsSnippet } from '../src/installer/agents-md.js';
import { SKILLS, hashDir, installSkills, isTemporaryInstall, linkDir, missingSkills, type InstallReport } from '../src/installer/skills.js';
import { exists, packageRoot, read, tempDir, testContext, write } from './helpers/fakes.js';

const statuses = (reports: InstallReport[]) => [...new Set(reports.flatMap((r) => r.dirs.flatMap((d) => d.results.map((s) => s.status))))];
const refuse = () => {
  throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
};

describe('links', () => {
  const setup = () => {
    const root = tempDir();
    write(root, { 'source/SKILL.md': 'hello', 'source/references/more.md': 'more' });
    return { source: path.join(root, 'source'), target: path.join(root, 'target') };
  };

  it('links so that updates arrive by themselves', () => {
    const { source, target } = setup();
    // Windows without developer mode really does refuse symbolic links, so both outcomes are right.
    expect(['symlink', 'junction']).toContain(linkDir(source, target, { platform: process.platform, version: '1' }));
    fs.writeFileSync(path.join(source, 'SKILL.md'), 'changed');
    expect(read(target, 'SKILL.md')).toBe('changed');
  });

  it('falls back to a junction on Windows, and to a copy when nothing else works', () => {
    const { source, target } = setup();
    const types: string[] = [];
    const symlink = (_a: string, _b: string, type: string) => {
      types.push(type);
      if (type === 'dir') refuse();
    };
    expect(linkDir(source, target, { platform: 'win32', version: '1', symlink })).toBe('junction');
    expect(types).toEqual(['dir', 'junction']);
    expect(linkDir(source, target, { platform: 'linux', version: '1', symlink })).toBe('copy');
    expect(read(target, 'references', 'more.md')).toBe('more');
  });

  it('copies on Windows when junctions fail too', () => {
    const { source, target } = setup();
    expect(linkDir(source, target, { platform: 'win32', version: '1.2.3', symlink: refuse })).toBe('copy');
    expect(JSON.parse(read(target, '.software-factory.json'))).toEqual({ version: '1.2.3', sha256: hashDir(source) });
  });
});

describe('installing skills', () => {
  it('installs all skills, and a second run changes nothing', () => {
    const root = tempDir();
    const ctx = testContext();
    const install = () => installSkills(ctx, { harnesses: ['claude', 'codex', 'antigravity', 'dsh', 'cursor'], scope: 'project', root });
    expect(statuses(install())).toEqual(['installed']);
    for (const dir of ['.claude', '.codex', '.agents', '.gemini/config', '.dsh', '.cursor']) {
      expect(missingSkills(path.join(root, dir, 'skills'))).toEqual([]);
    }
    expect(statuses(install())).toEqual(['unchanged']);
  });

  it('installs a shared folder once', () => {
    const root = tempDir();
    const reports = installSkills(testContext(), { harnesses: ['codex', 'antigravity', 'codex'], scope: 'project', root, copy: true });
    expect(reports.map((r) => r.harness)).toEqual(['codex', 'antigravity']);
    expect(statuses(reports)).toEqual(['installed']);
  });

  it('uses the home folder for user scope', () => {
    const home = tempDir();
    const root = tempDir();
    const [report] = installSkills(testContext({ home }), { harnesses: ['t3'], scope: 'user', root, copy: true });
    expect(exists(home, '.claude', 'skills', 'software-factory', 'SKILL.md')).toBe(true);
    expect(report!.note).toBe(path.join(home, '.software-factory', 't3-code.md'));
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('never replaces a skill it does not own', () => {
    const root = tempDir();
    write(root, {
      '.claude/skills/ship/SKILL.md': 'my own',
      '.claude/skills/dessa/SKILL.md': 'x',
      '.claude/skills/dessa/.software-factory.json': '{ broken',
    });
    const [report] = installSkills(testContext(), { harnesses: ['claude'], scope: 'project', root, copy: true });
    const conflicts = report!.dirs[0]!.results.filter((r) => r.status === 'conflict').map((r) => r.skill);
    expect(conflicts).toEqual(['ship', 'dessa']);
    expect(read(root, '.claude', 'skills', 'ship', 'SKILL.md')).toBe('my own');
  });

  it('refreshes its own copies but keeps edited ones', () => {
    const root = tempDir();
    const pkg = tempDir();
    fs.cpSync(path.join(packageRoot, 'skills'), path.join(pkg, 'skills'), { recursive: true });
    fs.copyFileSync(path.join(packageRoot, 'package.json'), path.join(pkg, 'package.json'));
    const install = () => installSkills(testContext({ packageRoot: pkg }), { harnesses: ['claude'], scope: 'project', root, copy: true })[0]!.dirs[0]!.results;
    install();
    fs.appendFileSync(path.join(pkg, 'skills', 'ship', 'SKILL.md'), '\nNew version\n');
    fs.appendFileSync(path.join(root, '.claude', 'skills', 'dessa', 'SKILL.md'), '\nMy edit\n');
    const result = Object.fromEntries(install().map((r) => [r.skill, r.status]));
    expect(result).toMatchObject({ ship: 'updated', dessa: 'conflict', 'visual-review': 'unchanged' });
    expect(read(root, '.claude', 'skills', 'ship', 'SKILL.md')).toContain('New version');
    expect(read(root, '.claude', 'skills', 'dessa', 'SKILL.md')).toContain('My edit');
  });

  it('repairs a dead link and leaves foreign links alone', () => {
    const root = tempDir();
    const skills = path.join(root, '.claude', 'skills');
    write(root, { 'gone/SKILL.md': '', 'mine/SKILL.md': '' });
    fs.mkdirSync(skills, { recursive: true });
    fs.symlinkSync(path.join(root, 'gone'), path.join(skills, 'ship'), 'junction');
    fs.symlinkSync(path.join(root, 'mine'), path.join(skills, 'dessa'), 'junction');
    fs.rmSync(path.join(root, 'gone'), { recursive: true });
    const results = installSkills(testContext(), { harnesses: ['claude'], scope: 'project', root })[0]!.dirs[0]!.results;
    expect(results.find((r) => r.skill === 'ship')).toMatchObject({ status: 'updated' });
    expect(results.find((r) => r.skill === 'dessa')).toMatchObject({ status: 'conflict', detail: expect.stringContaining('already links to') as string });
  });

  it('replaces links to another copy of this package, and nothing that only mentions it', () => {
    const root = tempDir();
    const skills = path.join(root, '.claude', 'skills');
    const ours = '{"name":"@cyog941/software-factory"}';
    write(root, {
      'old/package.json': ours, 'old/skills/ship/SKILL.md': '',
      // A project that depends on the package, and a skill of another name inside the package.
      'app/package.json': '{"name":"app","devDependencies":{"@cyog941/software-factory":"1.0.0"}}', 'app/skills/dessa/SKILL.md': '',
      'old/skills/my-own/SKILL.md': '',
      'broken/package.json': `{ "name": "@cyog941/software-factory"`, 'broken/skills/demo-video/SKILL.md': '',
    });
    fs.mkdirSync(skills, { recursive: true });
    const link = (target: string, name: string): void => fs.symlinkSync(path.join(root, target), path.join(skills, name), 'junction');
    link('old/skills/ship', 'ship');
    link('app/skills/dessa', 'dessa');
    link('old/skills/my-own', 'visual-review');
    link('broken/skills/demo-video', 'demo-video');
    const results = installSkills(testContext(), { harnesses: ['claude'], scope: 'project', root })[0]!.dirs[0]!.results;
    const status = Object.fromEntries(results.map((r) => [r.skill, r.status]));
    expect(status).toMatchObject({ ship: 'updated', dessa: 'conflict', 'visual-review': 'conflict', 'demo-video': 'conflict' });
    expect(fs.realpathSync(path.join(skills, 'dessa'))).toBe(fs.realpathSync(path.join(root, 'app/skills/dessa')));
  });

  it('copies when it runs from the temporary npx folder', () => {
    expect(isTemporaryInstall('/home/x/.npm/_npx/abc/node_modules/pkg')).toBe(true);
    expect(isTemporaryInstall('D:\\cache\\_npx\\abc\\node_modules\\pkg')).toBe(true);
    expect(isTemporaryInstall(packageRoot)).toBe(false);
  });

  it('ships every skill with a name and a description', () => {
    expect(SKILLS).toHaveLength(8);
    for (const skill of SKILLS) expect(read(packageRoot, 'skills', skill, 'SKILL.md')).toMatch(new RegExp(`^---\\r?\\nname: ${skill}\\r?\\ndescription: .{20,}`));
  });
});

describe('AGENTS.md', () => {
  it('is created, then left alone', () => {
    const root = tempDir();
    expect(upsertAgentsSnippet(root)).toBe('created');
    expect(upsertAgentsSnippet(root)).toBe('unchanged');
  });

  it('keeps existing text and line endings', () => {
    const root = tempDir();
    write(root, { 'AGENTS.md': '# Mine\r\n\r\nRules.\r\n' });
    expect(upsertAgentsSnippet(root)).toBe('added');
    const text = read(root, 'AGENTS.md');
    expect(text.startsWith('# Mine\r\n\r\nRules.\r\n\r\n<!-- software-factory:start -->\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(upsertAgentsSnippet(root)).toBe('unchanged');
  });

  it('refreshes only its own section', () => {
    const root = tempDir();
    write(root, { 'AGENTS.md': 'Before\n<!-- software-factory:start -->\nold\n<!-- software-factory:end -->\nAfter\n' });
    expect(upsertAgentsSnippet(root)).toBe('updated');
    const text = read(root, 'AGENTS.md');
    expect(text).toMatch(/^Before\n<!-- software-factory:start -->/);
    expect(text.endsWith('<!-- software-factory:end -->\nAfter\n')).toBe(true);
    expect(text).not.toContain('\nold\n');
  });
});

describe('sfactory install', () => {
  it('understands common names', () => {
    expect(parseHarnessList('claude-code, AGY,t3')).toEqual(['claude', 'antigravity', 't3']);
    expect(() => parseHarnessList('claude,emacs')).toThrow(/Unknown harness "emacs"/);
  });

  it('installs for detected agents and reports conflicts', async () => {
    const root = tempDir();
    write(root, { '.claude/skills/ship/SKILL.md': 'my own' });
    const ctx = testContext({ cwd: root, which: (c) => (c === 'claude' ? '/bin/claude' : undefined) });
    await runInstall(ctx);
    expect(ctx.text()).toMatch(/WARN\s+Claude Code/);
    expect(ctx.text()).toContain('a different skill with this name exists');
    expect(ctx.text()).toContain('AGENTS.md created');
    expect(exists(root, '.codex')).toBe(false);
  });

  it('says so when there is nothing to install for', async () => {
    const ctx = testContext({ cwd: tempDir() });
    await runInstall(ctx);
    expect(ctx.text()).toContain('No harness was detected');
  });

  it('installs for every agent, and touches no project file in user scope', async () => {
    const home = tempDir();
    const root = tempDir();
    expect(await runInstall(testContext({ cwd: root, home }), { all: true, scope: 'user', copy: true })).toHaveLength(6);
    expect(fs.readdirSync(root)).toEqual([]);
  });
});
