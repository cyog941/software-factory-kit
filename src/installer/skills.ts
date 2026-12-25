import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HarnessId } from '../config/factory-schema.js';
import type { Context } from '../context.js';
import { HARNESS_DEFINITIONS } from '../detect/harnesses.js';
import { FactoryError } from '../util/errors.js';
import { isDirectory, isTaken, readIfExists, removeDir, writeFileAtomic } from '../util/fs.js';
import { packageVersion } from '../util/package.js';

export const SKILLS = [
  'software-factory', 'ship', 'gauntlet-mini', 'dessa', 'dessa-software', 'visual-review', 'demo-video', 'factory-retro',
] as const;
export type SkillName = (typeof SKILLS)[number];

export type InstallScope = 'project' | 'user';
export type LinkMethod = 'symlink' | 'junction' | 'copy';

export interface InstallOptions {
  harnesses: HarnessId[];
  scope: InstallScope;
  /** Project root; ignored for scope user. */
  root: string;
  /** Copy instead of linking. */
  copy?: boolean;
  /** Leave everything that exists as it is, also outdated copies of this package. */
  addOnly?: boolean;
  /** Report what would happen and write nothing. */
  dryRun?: boolean;
}

export interface SkillResult {
  skill: SkillName;
  path: string;
  status: 'installed' | 'updated' | 'unchanged' | 'kept' | 'conflict';
  method?: LinkMethod;
  detail?: string;
}

export interface InstallReport {
  harness: HarnessId;
  name: string;
  dirs: { dir: string; results: SkillResult[] }[];
  note?: string;
  /** The note is new or its text changes. */
  noteChanged?: boolean;
}

/** Marks a copied skill as ours and records its content, so local edits are never overwritten. */
const MANIFEST = '.software-factory.json';

/** One skill folder's content, ignoring the manifest. */
export function hashDir(dir: string): string {
  const hash = createHash('sha256');
  const files = (fs.readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => path.basename(f) !== MANIFEST && fs.statSync(path.join(dir, f)).isFile())
    .map((f) => f.split(path.sep).join('/'))
    .sort();
  for (const file of files) {
    hash.update(file).update('\0').update(fs.readFileSync(path.join(dir, file))).update('\0');
  }
  return hash.digest('hex');
}

export type Symlink = (target: string, linkPath: string, type: 'dir' | 'junction') => void;

function copySkill(source: string, target: string, version: string): void {
  fs.cpSync(source, target, { recursive: true });
  writeFileAtomic(path.join(target, MANIFEST), `${JSON.stringify({ version, sha256: hashDir(target) }, null, 2)}\n`);
}

/** Symbolic link first; then a junction on Windows, which needs no special rights; then a copy. */
export function linkDir(
  source: string,
  target: string,
  options: { platform: NodeJS.Platform; version: string; symlink?: Symlink },
): LinkMethod {
  const symlink = options.symlink ?? ((a, b, type) => fs.symlinkSync(a, b, type));
  try {
    symlink(source, target, 'dir');
    return 'symlink';
  } catch {
    // Creating symbolic links on Windows needs developer mode or elevated rights.
  }
  if (options.platform === 'win32') {
    try {
      symlink(source, target, 'junction');
      return 'junction';
    } catch {
      // Network drives do not support junctions.
    }
  }
  copySkill(source, target, options.version);
  return 'copy';
}

/** The npx cache is temporary, so links into it would break after the next cleanup. */
export const isTemporaryInstall = (packageRoot: string): boolean => packageRoot.split(/[\\/]/).includes('_npx');

const OUTDATED = 'from another version; run "sfactory install" to refresh it';

function installSkill(
  source: string,
  target: string,
  options: { copy: boolean; addOnly: boolean; dryRun: boolean; platform: NodeJS.Platform; version: string; symlink?: Symlink },
): Pick<SkillResult, 'status' | 'method' | 'detail'> {
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  let status: SkillResult['status'] = 'installed';

  if (existing?.isSymbolicLink()) {
    const destination = fs.existsSync(target) ? fs.realpathSync(target) : undefined;
    if (destination === fs.realpathSync(source) && !options.copy) return { status: 'unchanged' };
    // Replace dead links and links to another copy of this package. Anything else is the user's.
    const ours = destination === undefined || isOurSkillSource(destination, path.basename(source));
    if (!ours) return { status: 'conflict', detail: `already links to ${destination}` };
    if (options.addOnly) return { status: 'kept', detail: OUTDATED };
    if (!options.dryRun) fs.unlinkSync(target);
    status = 'updated';
  } else if (existing) {
    const manifest = readIfExists(path.join(target, MANIFEST));
    const recorded = manifest ? /"sha256":\s*"([0-9a-f]{64})"/.exec(manifest)?.[1] : undefined;
    if (!recorded) return { status: 'conflict', detail: 'a different skill with this name exists' };
    const current = hashDir(target);
    if (current !== recorded) return { status: 'conflict', detail: 'the installed copy was edited' };
    if (current === hashDir(source) && options.copy) return { status: 'unchanged' };
    if (options.addOnly) return { status: 'kept', detail: OUTDATED };
    if (!options.dryRun) removeDir(target);
    status = 'updated';
  }

  if (options.dryRun) return { status, method: options.copy ? 'copy' : 'symlink' };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (options.copy) {
    copySkill(source, target, options.version);
    return { status, method: 'copy' };
  }
  return { status, method: linkDir(source, target, options) };
}

/** True only for skills/<skill> inside a copy of this package, not inside a project that depends on it. */
function isOurSkillSource(dir: string, skill: string): boolean {
  const skills = path.dirname(dir);
  if (path.basename(dir) !== skill || path.basename(skills) !== 'skills') return false;
  try {
    const manifest = JSON.parse(readIfExists(path.join(path.dirname(skills), 'package.json')) ?? '') as { name?: unknown } | null;
    return manifest?.name === '@cyog941/software-factory';
  } catch {
    return false;
  }
}

export function installSkills(ctx: Context, options: InstallOptions & { symlink?: Symlink }): InstallReport[] {
  const base = options.scope === 'user' ? ctx.home : options.root;
  const sourceRoot = path.join(ctx.packageRoot, 'skills');
  for (const skill of SKILLS) {
    if (!isDirectory(path.join(sourceRoot, skill))) throw new FactoryError(`The package is incomplete: skills/${skill} is missing.`);
  }
  const settings = {
    copy: options.copy === true || isTemporaryInstall(ctx.packageRoot),
    addOnly: options.addOnly === true,
    dryRun: options.dryRun === true,
    platform: ctx.platform,
    version: packageVersion(ctx.packageRoot),
    ...(options.symlink ? { symlink: options.symlink } : {}),
  };

  // Several harnesses share .agents/skills. Install each folder once and report it for each.
  const done = new Map<string, SkillResult[]>();
  return [...new Set(options.harnesses)].map((id) => {
    const definition = HARNESS_DEFINITIONS[id];
    const dirs = definition.skillDirs.map((relative) => {
      const dir = path.join(base, ...relative.split('/'));
      let results = done.get(dir);
      if (!results) {
        results = SKILLS.map((skill) => {
          const target = path.join(dir, skill);
          return { skill, path: target, ...installSkill(path.join(sourceRoot, skill), target, settings) };
        });
        done.set(dir, results);
      }
      return { dir, results };
    });
    return { harness: id, name: definition.name, dirs, ...(id === 't3' ? writeT3Note(base, options) : {}) };
  });
}

function writeT3Note(base: string, { scope, addOnly, dryRun }: InstallOptions): Required<Pick<InstallReport, 'note' | 'noteChanged'>> {
  const file = scope === 'user' ? path.join(base, '.software-factory', 't3-code.md') : path.join(base, '.factory', 't3-code.md');
  const text = `# Software Factory in T3 Code

T3 Code runs Claude Code, Codex, Antigravity and other agents. The skills are installed in the
folders those agents read, so every thread in this project can use them.

To let the factory start threads by itself, set this in factory.yaml:

    harness:
      mode: t3

The factory then uses the \`t3\` command: one worktree and thread for each build, a separate thread
for each independent review. If your providers have custom names, map them by model family:

    harness:
      mode: t3
      t3_providers:
        anthropic: claudeAgent
        openai: codex
        google: antigravity
        deepseek: deepseek-harness
`;
  const noteChanged = !(addOnly && isTaken(file)) && readIfExists(file) !== text;
  if (noteChanged && !dryRun) writeFileAtomic(file, text);
  return { note: file, noteChanged };
}

/** Every path that a result adds: the files of a copy, or the link itself. */
export function addedPaths(ctx: Context, result: SkillResult): string[] {
  if (result.method !== 'copy') return [result.path];
  const source = path.join(ctx.packageRoot, 'skills', result.skill);
  const files = (fs.readdirSync(source, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(source, f)).isFile());
  return [...files.sort(), MANIFEST].map((f) => path.join(result.path, f));
}

/** Whether every skill is readable in a folder. Used by doctor. */
export function missingSkills(dir: string): SkillName[] {
  return SKILLS.filter((skill) => !fs.existsSync(path.join(dir, skill, 'SKILL.md')));
}
