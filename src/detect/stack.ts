import fs from 'node:fs';
import path from 'node:path';
import { isDirectory, isFile, readIfExists } from '../util/fs.js';

export const STACKS = [
  'node', 'typescript', 'nextjs', 'python', 'go', 'rust',
  'expo', 'react-native', 'flutter', 'ios', 'android', 'cli', 'monorepo',
] as const;
export type StackTag = (typeof STACKS)[number];

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface StackInfo {
  tags: StackTag[];
  packageManager?: PackageManager;
  /** Commands that prepare a fresh checkout. */
  setup: string[][];
  /** Commands that must pass before review, taken from what the project already defines. */
  checks: Record<string, string[]>;
}

interface PackageJson {
  bin?: unknown;
  workspaces?: unknown;
  packageManager?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(root: string): PackageJson | undefined {
  const text = readIfExists(path.join(root, 'package.json'));
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as PackageJson;
  } catch {
    return {};
  }
}

function detectPackageManager(root: string, manifest: PackageJson): PackageManager {
  const declared = /^(npm|pnpm|yarn|bun)@/.exec(manifest.packageManager ?? '')?.[1];
  if (declared) return declared as PackageManager;
  if (isFile(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (isFile(path.join(root, 'yarn.lock'))) return 'yarn';
  if (isFile(path.join(root, 'bun.lockb')) || isFile(path.join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

function installCommand(root: string, manager: PackageManager): string[] {
  if (manager === 'npm') return isFile(path.join(root, 'package-lock.json')) ? ['npm', 'ci'] : ['npm', 'install'];
  return [manager, 'install', ...(manager === 'pnpm' || manager === 'bun' ? ['--frozen-lockfile'] : [])];
}

export function detectStack(root: string, platform: NodeJS.Platform = process.platform): StackInfo {
  const has = (...parts: string[]): boolean => isFile(path.join(root, ...parts));
  const tags = new Set<StackTag>();
  const checks: Record<string, string[]> = {};
  const setup: string[][] = [];
  let packageManager: PackageManager | undefined;
  const entries = fs.existsSync(root) ? fs.readdirSync(root) : [];

  const manifest = readPackageJson(root);
  if (manifest) {
    tags.add('node');
    const deps = { ...manifest.dependencies, ...manifest.devDependencies };
    if (has('tsconfig.json') || deps.typescript) tags.add('typescript');
    if (deps.next) tags.add('nextjs');
    if (deps.expo) tags.add('expo');
    if (deps['react-native']) tags.add('react-native');
    if (manifest.bin) tags.add('cli');
    if (manifest.workspaces) tags.add('monorepo');

    packageManager = detectPackageManager(root, manifest);
    if (Object.keys(deps).length > 0 || manifest.workspaces) setup.push(installCommand(root, packageManager));
    for (const name of ['typecheck', 'lint', 'test', 'build']) {
      const script = manifest.scripts?.[name];
      if (script && !script.includes('no test specified')) checks[name] = [packageManager, 'run', name];
    }
  }
  if (['pnpm-workspace.yaml', 'turbo.json', 'nx.json', 'lerna.json', 'go.work'].some((f) => has(f))) tags.add('monorepo');

  if (has('pyproject.toml') || has('requirements.txt') || has('setup.py') || has('Pipfile')) {
    tags.add('python');
    const pyproject = readIfExists(path.join(root, 'pyproject.toml')) ?? '';
    if (/^\[(project\.scripts|tool\.poetry\.scripts)\]/m.test(pyproject)) tags.add('cli');
    if (has('pytest.ini') || pyproject.includes('pytest') || isDirectory(path.join(root, 'tests'))) {
      checks['python-test'] = [platform === 'win32' ? 'python' : 'python3', '-m', 'pytest'];
    }
  }
  if (has('go.mod') || has('go.work')) {
    tags.add('go');
    if (isDirectory(path.join(root, 'cmd')) || has('main.go')) tags.add('cli');
    checks['go-test'] = ['go', 'test', './...'];
    checks['go-vet'] = ['go', 'vet', './...'];
  }
  const cargo = readIfExists(path.join(root, 'Cargo.toml'));
  if (cargo !== undefined) {
    tags.add('rust');
    if (/^\[workspace\]/m.test(cargo)) tags.add('monorepo');
    if (/^\[\[bin\]\]/m.test(cargo) || has('src', 'main.rs')) tags.add('cli');
    checks['cargo-test'] = ['cargo', 'test'];
  }
  if (has('pubspec.yaml')) {
    tags.add('flutter');
    checks['flutter-analyze'] = ['flutter', 'analyze'];
    if (isDirectory(path.join(root, 'test'))) checks['flutter-test'] = ['flutter', 'test'];
  }
  const inIos = isDirectory(path.join(root, 'ios')) ? fs.readdirSync(path.join(root, 'ios')) : [];
  if ([...entries, ...inIos].some((e) => /\.(xcodeproj|xcworkspace)$/.test(e))) tags.add('ios');
  if (
    ['build.gradle', 'build.gradle.kts'].some(
      (f) => /com\.android|android\s*\{/.test(readIfExists(path.join(root, f)) ?? '') || has('android', f) || has('app', f),
    )
  ) {
    tags.add('android');
  }

  return { tags: STACKS.filter((t) => tags.has(t)), setup, checks, ...(packageManager ? { packageManager } : {}) };
}
