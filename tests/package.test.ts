import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { realExec } from '../src/util/exec.js';
import { exists, gitEnv, packageRoot, read, tempDir, write } from './helpers/fakes.js';

interface Manifest {
  bin: Record<string, string>;
  files: string[];
  scripts: Record<string, string>;
}
const manifest = JSON.parse(read(packageRoot, 'package.json')) as Manifest;

describe('installing from GitHub', () => {
  it('builds in prepare, the only script that npm runs for a git dependency', () => {
    expect(manifest.scripts.prepare).toBe('npm run build');
    expect(manifest.scripts.prepack).toBeUndefined();
    expect(manifest.bin).toEqual({ sfactory: 'dist/cli.js' });
    for (const part of ['dist', 'skills', 'presets', 'templates']) expect(manifest.files).toContain(part);
    expect(read(packageRoot, '.gitignore')).toMatch(/^dist\/$/m);
  });

  it('turns a fresh checkout into a working command, without leftovers', async () => {
    const root = tempDir();
    for (const part of ['src', 'skills', 'presets', 'templates', 'package.json', 'tsconfig.json', 'tsconfig.build.json']) {
      fs.cpSync(path.join(packageRoot, part), path.join(root, part), { recursive: true });
    }
    write(root, { 'dist/leftover.js': '' });
    const modules = path.join(root, 'node_modules');
    fs.symlinkSync(path.join(packageRoot, 'node_modules'), modules, 'junction');
    try {
      const prepare = await realExec('npm', ['run', 'prepare'], { cwd: root, env: gitEnv });
      expect(prepare.code, prepare.stdout + prepare.stderr).toBe(0);
      expect(exists(root, 'dist', 'leftover.js')).toBe(false);
      expect(read(root, 'dist', 'cli.js').startsWith('#!/usr/bin/env node\n')).toBe(true);
      const help = spawnSync(process.execPath, [path.join(root, 'dist', 'cli.js'), '--help'], { cwd: root, encoding: 'utf8' });
      expect(help.stdout).toContain('Usage: sfactory');
    } finally {
      fs.unlinkSync(modules);
    }
  });
});
