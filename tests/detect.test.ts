import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectGit, parseGitHubRepo } from '../src/detect/git.js';
import { detectHarnesses } from '../src/detect/harnesses.js';
import { detectStack } from '../src/detect/stack.js';
import { createWhich } from '../src/util/which.js';
import { git, tempDir, tempRepo, testContext, write } from './helpers/fakes.js';

const stack = (files: Record<string, string>, platform: NodeJS.Platform = 'linux') => {
  const root = tempDir();
  write(root, files);
  return detectStack(root, platform);
};

describe('stack', () => {
  it('reads a Next.js project', () => {
    const manifest = { dependencies: { next: '15' }, devDependencies: { typescript: '5' }, scripts: { test: 'vitest', lint: 'eslint', dev: 'next dev' } };
    expect(stack({ 'package.json': JSON.stringify(manifest), 'pnpm-lock.yaml': '' })).toEqual({
      tags: ['node', 'typescript', 'nextjs'],
      packageManager: 'pnpm',
      setup: [['pnpm', 'install', '--frozen-lockfile']],
      checks: { lint: ['pnpm', 'run', 'lint'], test: ['pnpm', 'run', 'test'] },
    });
  });

  it.each<[string, Record<string, string>, string[]]>([
    ['Expo', { 'package.json': '{"dependencies":{"expo":"1","react-native":"1"}}' }, ['node', 'expo', 'react-native']],
    ['a command line tool', { 'package.json': '{"bin":"x.js"}' }, ['node', 'cli']],
    ['a monorepo', { 'package.json': '{"workspaces":["a"]}', 'turbo.json': '{}' }, ['node', 'monorepo']],
    ['Python', { 'pyproject.toml': '[project.scripts]\n' }, ['python', 'cli']],
    ['Go', { 'go.mod': '', 'main.go': '' }, ['go', 'cli']],
    ['Rust', { 'Cargo.toml': '[workspace]\n', 'src/main.rs': '' }, ['rust', 'cli', 'monorepo']],
    ['Flutter', { 'pubspec.yaml': '' }, ['flutter']],
    ['iOS', { 'App.xcodeproj/project.pbxproj': '' }, ['ios']],
    ['Android', { 'app/build.gradle.kts': '' }, ['android']],
    ['an empty folder', {}, []],
    ['a broken manifest', { 'package.json': '{' }, ['node']],
  ])('recognizes %s', (_name, files, tags) => {
    expect(stack(files).tags).toEqual(tags);
  });

  it('only proposes checks that exist', () => {
    expect(stack({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }).checks).toEqual({});
    expect(stack({ 'requirements.txt': '', 'tests/test_a.py': '' }, 'win32').checks).toEqual({ 'python-test': ['python', '-m', 'pytest'] });
    expect(stack({ 'requirements.txt': '', 'pytest.ini': '' }).checks).toEqual({ 'python-test': ['python3', '-m', 'pytest'] });
  });
});

describe('git', () => {
  it.each([
    ['git@github.com:o/r.git', 'o/r'],
    ['https://github.com/o/r.name', 'o/r.name'],
    ['ssh://git@github.com:22/o/r.git', 'o/r'],
    ['https://gitlab.com/o/r.git', undefined],
  ])('reads %s', (url, repo) => {
    expect(parseGitHubRepo(url)).toBe(repo);
  });

  it('describes a repository', async () => {
    const root = tempRepo();
    git(root, ['remote', 'add', 'origin', 'https://github.com/o/r.git']);
    const { exec } = testContext();
    expect(await detectGit(exec, root)).toMatchObject({ isRepo: true, baseBranch: 'main', githubRepo: 'o/r' });
    git(root, ['branch', '--move', 'trunk']);
    expect((await detectGit(exec, root)).baseBranch).toBe('trunk');
    expect(await detectGit(exec, tempDir())).toEqual({ isRepo: false, baseBranch: 'main' });
  });
});

describe('agents', () => {
  it('finds commands and traces in the home folder', () => {
    const home = tempDir();
    write(home, { '.codex/config.toml': '' });
    const found = detectHarnesses((c) => (c === 'agy' ? '/bin/agy' : undefined), home).filter((h) => h.installed);
    expect(found).toEqual([
      { id: 'codex', name: 'Codex', installed: true },
      { id: 'antigravity', name: 'Antigravity', installed: true, command: '/bin/agy' },
    ]);
  });

  it('searches PATH, and extra folders after it', () => {
    const dir = tempDir();
    const extra = tempDir();
    const name = process.platform === 'win32' ? 'tool.cmd' : 'tool';
    write(extra, { [name]: '' });
    fs.chmodSync(path.join(extra, name), 0o755);
    const env = { PATH: dir, PATHEXT: '.EXE;.CMD' };
    expect(createWhich(env, process.platform, [extra])('tool')?.toLowerCase()).toBe(path.join(extra, name).toLowerCase());
    expect(createWhich(env, process.platform)('tool')).toBeUndefined();
  });
});
