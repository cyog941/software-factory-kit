import fs from 'node:fs';
import path from 'node:path';
import prompts, { type PromptObject } from 'prompts';
import { stringify } from 'yaml';
import { FACTORY_FILE, loadCurrentPreset, loadFactoryConfig, loadModelsConfig, parseYaml } from '../config/load.js';
import { TRACKERS, factorySchema, type FactoryConfig, type HarnessId, type HarnessMode, type TrackerName } from '../config/factory-schema.js';
import type { Tier } from '../config/models-schema.js';
import type { Context } from '../context.js';
import { AUTONOMY_LEVELS, describeAutonomy } from '../core/autonomy.js';
import { detectGit } from '../detect/git.js';
import { HARNESS_DEFINITIONS, detectHarnesses, type DetectedHarness } from '../detect/harnesses.js';
import { detectStack } from '../detect/stack.js';
import { inspectSnippet } from '../installer/agents-md.js';
import { addedPaths, installSkills, isTemporaryInstall } from '../installer/skills.js';
import { SPEC_FOLDERS } from '../trackers/local.js';
import { FactoryError } from '../util/errors.js';
import { isTaken, readIfExists, staysInside, writeFileAtomic } from '../util/fs.js';
import { plural } from '../util/ui.js';
import { runInstall } from './install.js';

export interface InitOptions {
  yes?: boolean;
  /** List what would be added and write nothing. */
  plan?: boolean;
  /** Replace existing factory files. Without it, init only ever adds. */
  force?: boolean;
  /** Permits files outside the project, for example a shared models file. */
  allowExternal?: boolean;
  tracker?: TrackerName;
  /** Linear team key, Jira project key or GitHub owner/name. */
  trackerProject?: string;
  harnesses?: HarnessId[];
  tier?: Tier;
  autonomy?: number;
}

interface Answers {
  tracker: TrackerName;
  trackerProject: string;
  harnesses: HarnessId[];
  tier: Tier;
  autonomy: number;
}

export interface InitResult {
  root: string;
  /** With plan: what would be written. */
  written: string[];
  /** Existing files that were not touched. */
  kept: string[];
}

function describeTracker({ provider, local, github, linear, jira }: FactoryConfig['tracker']): string {
  switch (provider) {
    case 'local':
      return `Markdown specs in \`${local.path.replace(/[\\/]+$/, '')}/inbox/\``;
    case 'github':
      return `GitHub issues with the label \`${github.ready_label}\``;
    case 'linear':
      return `Linear issues with the label \`${linear.ready_label}\``;
    case 'jira':
      return jira.jql ? 'Jira issues that match the query in `factory.yaml`' : `Jira issues with the label \`${jira.ready_label}\``;
  }
}

/** T3 Code wins when its command works; otherwise agents with a command run headlessly. */
export function chooseMode(selected: HarnessId[], detected: DetectedHarness[]): HarnessMode {
  const runnable = new Set(detected.filter((h) => h.command).map((h) => h.id));
  if (selected.includes('t3') && runnable.has('t3')) return 't3';
  return selected.some((id) => id !== 't3' && runnable.has(id)) ? 'standalone' : 'skill-only';
}

async function ask(defaults: Answers, detected: DetectedHarness[], options: InitOptions): Promise<Answers> {
  const questions: PromptObject[] = [
    {
      type: options.tracker ? null : 'select',
      name: 'tracker',
      message: 'Where should work come from?',
      choices: [
        { title: 'Local specs folder', description: 'Markdown files, no account needed', value: 'local' },
        { title: 'GitHub Issues', value: 'github' },
        { title: 'Linear', value: 'linear' },
        { title: 'Jira', value: 'jira' },
      ],
      initial: TRACKERS.indexOf(defaults.tracker),
    },
    {
      type: (_prev, values) => {
        const tracker = (options.tracker ?? (values as Partial<Answers>).tracker) as TrackerName;
        return options.trackerProject || (tracker !== 'linear' && tracker !== 'jira') ? null : 'text';
      },
      name: 'trackerProject',
      message: 'Team or project key (for example ENG)',
      validate: (value: string) => value.trim() !== '' || 'The key is required',
    },
    {
      type: options.harnesses ? null : 'multiselect',
      name: 'harnesses',
      message: 'Which agents do you use?',
      instructions: false,
      hint: 'Space to select, Enter to confirm',
      choices: detected.map((h) => ({ title: h.name, value: h.id, selected: h.installed })),
    },
    {
      type: options.tier ? null : 'select',
      name: 'tier',
      message: 'Budget tier?',
      choices: [
        { title: 'Bootstrap', description: 'One developer, two model families', value: 'bootstrap' },
        { title: 'Pro', description: 'Active developer or small team', value: 'pro' },
        { title: 'Full', description: 'Continuous delivery, three or more families', value: 'full' },
      ],
      initial: 0,
    },
    {
      type: options.autonomy === undefined ? 'select' : null,
      name: 'autonomy',
      message: 'How much may it do alone?',
      choices: AUTONOMY_LEVELS.map((l) => ({ title: `${l.level} ${l.name}`, description: l.summary, value: l.level })),
      initial: 1,
    },
  ];
  const answers = (await prompts(questions, {
    onCancel: () => {
      throw new FactoryError('Cancelled. Nothing was written.');
    },
  })) as Partial<Answers>;
  return { ...defaults, ...answers };
}

/** Fills {{name}} placeholders. An unknown one is a packaging mistake, so it fails loudly. */
export function render(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`Template placeholder {{${key}}} has no value.`);
    return value;
  });
}

/** One-line YAML, which is also valid inside the commented template. */
const inline = (value: unknown): string => stringify(value, { collectionStyle: 'flow', lineWidth: 0, defaultStringType: 'PLAIN' }).trim();

/** GitHub issues when they work right away, else the specs folder, which always does. */
async function detectTracker(ctx: Context, root: string, githubRepo: string | undefined): Promise<TrackerName> {
  const gh = ctx.which('gh');
  if (!githubRepo || !gh || fs.existsSync(path.join(root, 'specs', 'inbox'))) return 'local';
  return (await ctx.exec(gh, ['auth', 'status', '--hostname', 'github.com'], { cwd: root, timeoutMs: 20_000 })).code === 0 ? 'github' : 'local';
}

export async function runInit(ctx: Context, options: InitOptions = {}): Promise<InitResult> {
  const git = await detectGit(ctx.exec, ctx.cwd);
  const root = path.resolve(git.root ?? ctx.cwd);
  const stack = detectStack(root, ctx.platform);
  const detected = detectHarnesses(ctx.which, ctx.home);
  const preset = loadCurrentPreset(ctx.packageRoot);

  // Re-running init on a configured project only fills gaps, so there is nothing to ask.
  const configured = isTaken(path.join(root, FACTORY_FILE)) && !options.force;
  // Read first: a damaged configuration stops init before it writes anything.
  const retained = configured ? loadFactoryConfig(root) : undefined;
  const tracker = options.tracker ?? retained?.tracker.provider ?? (await detectTracker(ctx, root, git.githubRepo));

  ctx.out.log(`${options.plan ? 'Plan for' : 'Setting up'} a software factory in ${root}`);
  ctx.out.log(`  Stack: ${stack.tags.join(', ') || 'not recognized'}`);
  ctx.out.log(`  Git: ${git.isRepo ? `base branch ${git.baseBranch}${git.remoteUrl ? `, remote ${redactUrl(git.remoteUrl)}` : ', no remote'}` : 'not a repository yet'}`);
  ctx.out.log(`  Agents: ${detected.filter((h) => h.installed).map((h) => h.name).join(', ') || 'none found'}`);
  ctx.out.log(`  Tracker: ${retained?.tracker.provider ?? tracker}`);

  const defaults: Answers = {
    tracker,
    trackerProject: options.trackerProject ?? (tracker === 'github' ? (git.githubRepo ?? '') : ''),
    harnesses: options.harnesses ?? detected.filter((h) => h.installed).map((h) => h.id),
    tier: options.tier ?? 'bootstrap',
    autonomy: options.autonomy ?? 1,
  };
  const answers = options.yes || options.plan || configured || !ctx.interactive ? defaults : await ask(defaults, detected, options);
  if (answers.tracker === 'github' && !answers.trackerProject) answers.trackerProject = git.githubRepo ?? '';
  if (!configured && (answers.tracker === 'linear' || answers.tracker === 'jira') && !answers.trackerProject) {
    throw new FactoryError(`${answers.tracker} needs a ${answers.tracker === 'linear' ? 'team' : 'project'} key. Add --tracker-project KEY.`);
  }

  const mode = chooseMode(answers.harnesses, detected);
  const trackerOptions =
    answers.tracker === 'local' ? '  local: { path: specs }\n'
    : answers.tracker === 'github' ? (answers.trackerProject ? `  github: ${inline({ repo: answers.trackerProject })}\n` : '')
    : `  ${answers.tracker}: ${inline(answers.tracker === 'linear' ? { team: answers.trackerProject } : { project: answers.trackerProject })}\n`;
  const name = path.basename(root);
  const template = (file: string, values: Record<string, string>): string =>
    render(fs.readFileSync(path.join(ctx.packageRoot, 'templates', file), 'utf8').replace(/\r\n/g, '\n'), values);

  const factoryYaml = template('factory.yaml', {
    name: JSON.stringify(name),
    baseBranch: JSON.stringify(git.baseBranch),
    stack: inline(stack.tags),
    tracker: answers.tracker,
    trackerOptions,
    harnessMode: mode,
    harnesses: inline(answers.harnesses),
    tier: answers.tier,
    autonomy: String(answers.autonomy),
    setup: inline(stack.setup),
    checks: inline(stack.checks),
  });
  // Validates flags such as --tracker-project before anything is written. From here on, only the
  // configuration that is really in use counts: the one that was kept, or else the new one.
  const config = retained ?? parseYaml(factorySchema, factoryYaml, FACTORY_FILE);

  const keepsModels = !options.force && fs.existsSync(path.resolve(root, config.models.file));
  const models = keepsModels ? loadModelsConfig(root, config) : preset.config;

  const autonomy = describeAutonomy(config.autonomy.level);
  const files: Record<string, string> = {
    [FACTORY_FILE]: factoryYaml,
    [config.models.file]: preset.text,
    'FACTORY.md': template('FACTORY.md', {
      name: config.project.name,
      baseBranch: config.project.base_branch,
      stackText: config.project.stack.join(', ') || 'not recognized',
      trackerText: describeTracker(config.tracker),
      autonomy: String(config.autonomy.level),
      autonomyText: `${autonomy.name}: ${autonomy.summary}`,
      checksText:
        Object.values(config.checks.required).map((c) => `- \`${c.join(' ')}\``).join('\n') ||
        '- None found. Add commands under `checks.required` in `factory.yaml`. Until then every change needs a person.',
    }),
  };
  // The example only appears with the folder itself, so deleting it is permanent.
  const specs = path.relative(root, path.resolve(root, config.tracker.local.path)).split(path.sep).join('/') || '.';
  const firstSpecs = !fs.existsSync(path.resolve(root, specs));
  const keepers = SPEC_FOLDERS.map((folder) => `${specs}/${folder}/.gitkeep`);
  const harnesses = options.harnesses ?? config.harness.enabled;
  if (!options.allowExternal) {
    // A path in a kept configuration, or a linked folder, can lead out of the project.
    const skills = harnesses.flatMap((id) => HARNESS_DEFINITIONS[id].skillDirs).map((dir) => `${dir}/skill`);
    const missing = [...Object.keys(files), ...keepers].filter((file) => options.force || !isTaken(path.resolve(root, file)));
    const outside = [...missing, ...skills, '.factory/state.json'].find((file) => !staysInside(root, path.resolve(root, file)));
    if (outside) {
      throw new FactoryError(`${path.resolve(root, path.dirname(outside))} leads out of the project, so nothing was written. Change the path, or add --allow-external if that is intended.`);
    }
  }
  const agents = readIfExists(path.join(root, 'AGENTS.md'));
  const ignored = readIfExists(path.join(root, '.gitignore'));
  const ignores = /^\/?\.factory\/?\s*$/m.test(ignored ?? '');
  const extendsIgnore = !ignores && (!isTaken(path.join(root, '.gitignore')) || options.force === true);
  const reports = installSkills(ctx, { harnesses, scope: 'project', root, addOnly: !options.force, dryRun: true });
  const skills = [...new Map(reports.flatMap((r) => r.dirs.flatMap((d) => d.results)).map((s) => [s.path, s])).values()];
  const inProject = (file: string): string => path.relative(root, file).split(path.sep).join('/');

  const additions: [file: string, content: string][] = [
    ...keepers.map((file): [string, string] => [file, '']),
    ...(firstSpecs ? [[`${specs}/inbox/example-form-retry.md`, template('example-spec.md', {})] as [string, string]] : []),
    ...(ignores || extendsIgnore ? [] : [['.factory/.gitignore', '*\n'] as [string, string]]),
  ];
  const taken = (file: string): boolean => isTaken(path.resolve(root, file));
  const writes = [
    ...Object.entries(files).filter(([file]) => options.force || !taken(file)),
    ...additions.filter(([file]) => !taken(file)),
    ...(extendsIgnore ? [['.gitignore', `${ignored ?? ''}${!ignored || ignored.endsWith('\n') ? '' : '\n'}# Software Factory runtime state\n.factory/\n`] as const] : []),
  ];
  const changesAgents = agents === undefined ? !taken('AGENTS.md') : options.force === true && inspectSnippet(agents) !== 'current';
  const notes = (changed: boolean): string[] => reports.flatMap((r) => (r.note && r.noteChanged === changed ? [inProject(r.note)] : []));
  const written = [
    ...writes.map(([file]) => file),
    ...(changesAgents ? ['AGENTS.md'] : []),
    ...skills.filter((s) => s.method).flatMap((s) => addedPaths(ctx, s)).map(inProject),
    ...notes(true),
  ];
  const kept = [
    ...[...Object.keys(files), ...additions.map(([file]) => file), '.gitignore', 'AGENTS.md'].filter((file) => taken(file) && !written.includes(file)),
    ...skills.filter((s) => !s.method).map((s) => inProject(s.path)),
    ...notes(false),
  ];
  const replaced = new Set(written.filter(taken));

  if (options.plan) {
    const added = written.filter((file) => !replaced.has(file));
    ctx.out.log(`\nWould add ${plural(added.length, 'file')}`);
    const links = new Set(skills.filter((s) => s.method && s.method !== 'copy').map((s) => inProject(s.path)));
    for (const file of added) ctx.out.log(`  ${links.has(file) ? 'link' : 'add '}     ${file}`);
    if (replaced.size > 0) ctx.out.log(`\nWould change ${plural(replaced.size, 'existing file')}, because of --force`);
    for (const file of replaced) ctx.out.log(`  replace  ${file}`);
    ctx.out.log(`\nWould keep ${plural(kept.length, 'existing file')} as they are`);
    for (const file of kept) ctx.out.log(`  skip     ${file}`);
    ctx.out.log('\nNothing was written. Run the same command with --yes instead of --plan to do this.');
    return { root, written, kept };
  }

  for (const [file, content] of writes) {
    writeFileAtomic(path.resolve(root, file), content);
    if (!file.endsWith('.gitkeep')) ctx.out.log(`  wrote    ${file}`);
  }
  for (const file of kept.filter((f) => !f.endsWith('.gitkeep') && !skills.some((s) => inProject(s.path) === f))) ctx.out.log(`  skipped  ${file} (exists, not changed)`);
  ctx.out.log('');
  await runInstall({ ...ctx, cwd: root }, { harnesses, addOnly: !options.force });
  if (kept.includes('AGENTS.md') && inspectSnippet(agents ?? '') !== 'current') ctx.out.log('  To add the factory section to your AGENTS.md: sfactory install');
  if (writes.some(([file]) => file === '.factory/.gitignore')) ctx.out.log('  To ignore .factory/ for everyone: add it to your .gitignore');

  const command = isTemporaryInstall(ctx.packageRoot) ? npxCommand(ctx.env) : 'sfactory';
  ctx.out.log(`
Ready. Models are pinned to preset ${models.preset}; agents run in ${config.harness.mode} mode.
Next:
  1. ${command} doctor
     Check the setup.
  2. ${command} demo
     Watch a full line, no API keys needed.
  3. ${command} run --once
     Take work through the line, after you ${config.tracker.provider === 'local' ? `add a spec to ${specs}/inbox` : 'mark an issue as ready'}.`);
  return { root, written, kept };
}

/** Remote addresses can contain a token; never print it. */
export const redactUrl = (url: string): string => url.replace(/\/\/[^/@]+@/, '//');

/** npm 12 and later refuse packages from git unless the command allows them. */
export function npxCommand(env: NodeJS.ProcessEnv): string {
  const major = Number(/^npm\/(\d+)/.exec(env.npm_config_user_agent ?? '')?.[1] ?? 0);
  return `npx --yes ${major >= 12 ? '--allow-git=all ' : ''}github:cyog941/software-factory-kit`;
}
