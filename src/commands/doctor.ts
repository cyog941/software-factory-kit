import path from 'node:path';
import fs from 'node:fs';
import { FACTORY_FILE, loadCurrentPreset, loadFactoryConfig, loadModelsConfig, parseYaml } from '../config/load.js';
import { factorySchema, type FactoryConfig } from '../config/factory-schema.js';
import type { Context } from '../context.js';
import { UsageLedger } from '../core/budget.js';
import { Router, availableProviders, describeModel } from '../core/routing.js';
import { collectReadiness, proofOf } from '../core/readiness.js';
import { Store, factoryPaths } from '../core/store.js';
import { detectGit, type GitInfo } from '../detect/git.js';
import { HARNESS_DEFINITIONS, detectHarnesses } from '../detect/harnesses.js';
import { createHarness } from '../harnesses/index.js';
import { SKILLS, missingSkills } from '../installer/skills.js';
import { createTracker } from '../trackers/index.js';
import { messageOf } from '../util/errors.js';
import { isFile } from '../util/fs.js';
import { badge, plural, table, type CheckStatus } from '../util/ui.js';
import { render } from './init.js';

export interface DoctorCheck {
  name: string;
  status: CheckStatus;
  message: string;
  /** "file:line" of what the verdict is based on. */
  proof?: string[];
}

type Verdict = [status: CheckStatus, message: string, proof?: string[]];

export interface DoctorOptions {
  json?: boolean;
  /** Contact the tracker. */
  online?: boolean;
  /** Check what is in the repository, and fail on gaps. Skips agents and accounts, which a build machine does not have. */
  ci?: boolean;
}

export async function collectChecks(ctx: Context, options: DoctorOptions = {}): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const add = (name: string, status: CheckStatus, message: string, proof: string[] = []): void => void checks.push({ name, status, message, ...(proof.length > 0 ? { proof } : {}) });
  const attempt = async (name: string, work: () => Promise<Verdict> | Verdict, onError: CheckStatus = 'FAIL'): Promise<void> => {
    try {
      add(name, ...(await work()));
    } catch (error) {
      add(name, onError, messageOf(error));
    }
  };
  const version = async (command: string, args = ['--version']): Promise<string | undefined> => {
    const result = await ctx.exec(ctx.which(command) ?? command, args, { timeoutMs: 20_000 });
    return result.code === 0 ? (result.stdout || result.stderr).split('\n')[0]!.trim() : undefined;
  };

  // The basics
  const major = Number(process.versions.node.split('.')[0]);
  add('node', major >= 20 ? 'PASS' : 'FAIL', `v${process.versions.node}${major >= 20 ? '' : ' (20 or newer is required)'}`);
  const gitVersion = await version('git');
  add('git', gitVersion ? 'PASS' : 'FAIL', gitVersion ?? 'not found; install it from https://git-scm.com');
  await attempt('model preset', () => {
    const preset = loadCurrentPreset(ctx.packageRoot);
    return ['PASS', `${preset.name}, verified ${preset.config.verifiedAt}`];
  });
  await attempt('bundled skills', () => {
    const missing = missingSkills(path.join(ctx.packageRoot, 'skills'));
    return missing.length === 0 ? ['PASS', `${SKILLS.length} skills`] : ['FAIL', `missing from the package: ${missing.join(', ')}`];
  });
  if (options.ci) {
    await attempt('templates', () => {
      const text = fs.readFileSync(path.join(ctx.packageRoot, 'templates', 'factory.yaml'), 'utf8');
      const sample = { name: '"sample"', baseBranch: 'main', stack: '[]', tracker: 'local', trackerOptions: '', harnessMode: 'skill-only', harnesses: '[]', tier: 'bootstrap', autonomy: '1', setup: '[]', checks: '{}' };
      parseYaml(factorySchema, render(text, sample), 'templates/factory.yaml');
      return ['PASS', 'factory.yaml template is valid'];
    });
  }

  // The project
  const git: GitInfo = gitVersion ? await detectGit(ctx.exec, ctx.cwd) : { isRepo: false, baseBranch: 'main' };
  const root = path.resolve(git.root ?? ctx.cwd);
  const initialized = isFile(path.join(root, FACTORY_FILE));
  const gap: CheckStatus = options.ci ? 'FAIL' : 'WARN';
  let config: FactoryConfig | undefined;
  if (!initialized) {
    add('factory.yaml', gap, 'not found; run "sfactory init" to set up this project');
  } else {
    await attempt('factory.yaml', () => {
      config = loadFactoryConfig(root);
      return ['PASS', `valid (${config.tracker.provider} tracker, ${config.harness.mode} mode, autonomy ${config.autonomy.level})`, [proofOf(root, FACTORY_FILE, 'version')]];
    });
  }
  if (!git.isRepo) add('repository', initialized ? 'FAIL' : gap, 'not a git repository');
  else if (!options.ci) {
    const base = config?.project.base_branch ?? git.baseBranch;
    const exists = (await ctx.exec('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${base}`], { cwd: root })).code === 0;
    add('repository', exists ? 'PASS' : 'WARN', exists ? `base branch ${base}` : `base branch ${base} has no local commits yet`);
  }

  if (config && options.ci) {
    const current = config;
    await attempt(current.models.file, () => {
      const models = loadModelsConfig(root, current);
      return ['PASS', `valid (preset ${models.preset})`, [proofOf(root, current.models.file, 'preset')]];
    });
  }
  if (git.isRepo) for (const check of await collectReadiness({ root, exec: ctx.exec, config, gap })) add(check.name, check.status, check.message, check.proof);
  if (options.ci) return checks;

  // Tools
  const gh = await version('gh');
  const needsGh = config?.tracker.provider === 'github' || (config !== undefined && config.autonomy.level >= 2);
  add('gh', gh || !needsGh ? 'PASS' : 'WARN', gh ?? (needsGh ? 'not found; needed for pull requests' : 'not found, and not needed with these settings'));

  if (config) await checkProject(ctx, root, config, options, { add, attempt, version });
  else {
    const found = detectHarnesses(ctx.which, ctx.home).filter((h) => h.installed);
    add('agents', found.length > 0 ? 'PASS' : 'WARN', found.length > 0 ? found.map((h) => h.name).join(', ') : 'none found; the factory can still print prompts for any agent');
  }
  return checks;
}

interface Report {
  add(name: string, status: CheckStatus, message: string): void;
  attempt(name: string, work: () => Promise<Verdict> | Verdict, onError?: CheckStatus): Promise<void>;
  version(command: string, args?: string[]): Promise<string | undefined>;
}

async function checkProject(ctx: Context, root: string, config: FactoryConfig, options: DoctorOptions, report: Report): Promise<void> {
  await report.attempt(config.models.file, () => {
    const models = loadModelsConfig(root, config);
    const usage = new UsageLedger(factoryPaths(root).usage, config.budget, ctx.now);
    const router = new Router({ models, tier: config.models.tier, providers: availableProviders(config.harness), isCapped: (p) => usage.isCapped(p) });
    const route = router.resolveBuilder('general-coder');
    report.add(
      'independent review',
      route.ok ? 'PASS' : 'WARN',
      route.ok && route.reviewer
        ? `${describeModel(route.model)} builds, ${describeModel(route.reviewer)} reviews`
        : `${route.ok ? '' : route.reason} Enable a harness from a second model family.`,
    );
    return ['PASS', `valid (preset ${models.preset}, verified ${models.verifiedAt}, tier ${config.models.tier})`, [proofOf(root, config.models.file, 'preset')]];
  });
  await report.attempt('saved state', () => {
    const store = new Store(root);
    const pending = store.pendingSync.length;
    return pending > 0 ? ['WARN', `${pending} tracker update(s) are waiting`] : ['PASS', plural(store.items().length, 'item')];
  });
  await report.attempt('tracker', async () => {
    const health = await (await createTracker(ctx, root, config)).check(options.online === true);
    return [health.ok ? 'PASS' : 'FAIL', `${config.tracker.provider}: ${health.message}`];
  });
  await report.attempt('harness', async () => {
    const health = await createHarness(ctx, config).detect();
    return [health.ok ? 'PASS' : 'FAIL', `${config.harness.mode}: ${health.message}`];
  });
  if (config.harness.mode !== 't3') {
    const t3 = ctx.which('t3');
    report.add('t3', 'PASS', t3 ? 'found (optional; set harness.mode: t3 to use it)' : 'not found (optional)');
  }

  for (const id of config.harness.enabled) {
    const { name, skillDirs } = HARNESS_DEFINITIONS[id];
    const gaps = skillDirs.filter((dir) => [root, ctx.home].every((base) => missingSkills(path.join(base, ...dir.split('/'))).length > 0));
    report.add(`skills: ${name}`, gaps.length === 0 ? 'PASS' : 'WARN', gaps.length === 0 ? skillDirs.join(', ') : `incomplete in ${gaps.join(', ')}; run "sfactory install --harness ${id}"`);
  }

  if (config.visual.enabled !== false) {
    const playwright =
      isFile(path.join(root, 'node_modules', 'playwright', 'package.json')) ||
      isFile(path.join(root, 'node_modules', '@playwright', 'test', 'package.json')) ||
      ctx.which('playwright') !== undefined;
    report.add('playwright', playwright ? 'PASS' : 'WARN', playwright ? 'found' : 'not found; visual reviews need it (npm install --save-dev playwright)');
    if (config.visual.video !== 'never') {
      const ffmpeg = await report.version('ffmpeg', ['-version']);
      report.add('ffmpeg', ffmpeg ? 'PASS' : 'WARN', ffmpeg?.slice(0, 60) ?? 'not found; walkthrough videos need it');
    }
  }
}

const SHOWN = 4;
const shownProof = (proof: string[] = []): string =>
  proof.length === 0 ? '' : ` [${proof.slice(0, SHOWN).join(', ')}${proof.length > SHOWN ? `, +${proof.length - SHOWN} more` : ''}]`;

/** Returns the process exit code: 1 when something required is broken, 0 otherwise. */
export async function runDoctor(ctx: Context, options: DoctorOptions = {}): Promise<number> {
  const checks = await collectChecks(ctx, options);
  const count = (status: CheckStatus): number => checks.filter((c) => c.status === status).length;
  const ok = count('FAIL') === 0;
  if (options.json) {
    ctx.out.log(JSON.stringify({ ok, checks }, null, 2));
  } else {
    ctx.out.log('Software Factory doctor\n');
    ctx.out.log(table(checks.map((c) => [badge(c.status), c.name, `${c.message.replace(/\n\s*/g, '; ')}${shownProof(c.proof)}`])));
    ctx.out.log(`\n${count('PASS')} passed, ${plural(count('WARN'), 'warning')}, ${count('FAIL')} failed. ${ok ? 'Ready.' : 'Fix the failed checks first.'}`);
  }
  return ok ? 0 : 1;
}
