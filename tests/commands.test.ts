import fs from 'node:fs';
import path from 'node:path';
import prompts from 'prompts';
import { describe, expect, it } from 'vitest';
import { runBudget } from '../src/commands/budget.js';
import { collectChecks, runDoctor, type DoctorCheck } from '../src/commands/doctor.js';
import { chooseMode, redactUrl, render, runInit, type InitOptions } from '../src/commands/init.js';
import { runRun } from '../src/commands/run.js';
import { runStatus } from '../src/commands/status.js';
import { loadFactoryConfig, loadModelsConfig } from '../src/config/load.js';
import type { Context } from '../src/context.js';
import { Store } from '../src/core/store.js';
import { detectHarnesses } from '../src/detect/harnesses.js';
import { createProgram } from '../src/program.js';
import { exists, fakeExec, git, item, preset, read, tempDir, tempRepo, testContext, write } from './helpers/fakes.js';

const commands = (...names: string[]) => (command: string) => (names.includes(command) ? `/bin/${command}` : undefined);

async function project(options: InitOptions = {}, ctx: Partial<Context> = {}) {
  const root = tempRepo({ 'package.json': '{"name":"x","scripts":{"test":"node --test"}}\n' });
  const context = testContext({ cwd: root, which: commands('claude', 'codex'), ...ctx });
  await runInit(context, { yes: true, ...options });
  context.lines.length = 0;
  return { root, ctx: context };
}

describe('init --yes', () => {
  it('writes a complete, valid setup', async () => {
    const root = tempRepo({ 'package.json': '{"name":"x","scripts":{"test":"node --test"}}\n' });
    const ctx = testContext({ cwd: root, which: commands('claude', 'codex') });
    await runInit(ctx, { yes: true });

    const config = loadFactoryConfig(root);
    expect(config).toMatchObject({
      project: { name: path.basename(root), base_branch: 'main', stack: ['node'] },
      tracker: { provider: 'local' },
      harness: { mode: 'standalone', enabled: ['claude', 'codex'] },
      models: { tier: 'bootstrap' },
      autonomy: { level: 1 },
      checks: { required: { test: ['npm', 'run', 'test'] } },
    });
    expect(loadModelsConfig(root, config).preset).toBe(preset.preset);
    expect(read(root, 'FACTORY.md')).toContain('`npm run test`');
    expect(read(root, 'FACTORY.md')).not.toContain('{{');
    expect(read(root, '.gitignore')).toBe('# Software Factory runtime state\n.factory/\n');
    for (const folder of ['inbox', 'active', 'completed', 'blocked']) expect(exists(root, 'specs', folder)).toBe(true);
    expect(exists(root, '.claude', 'skills', 'software-factory', 'SKILL.md')).toBe(true);
    expect(read(root, 'AGENTS.md')).toContain('FACTORY.md');

    // The example spec is a draft, so the first run builds nothing by surprise.
    await runRun(ctx, { dryRun: true });
    expect(ctx.text()).toContain('Nothing is ready');
  });

  it('keeps edited files unless forced', async () => {
    const { root, ctx } = await project();
    fs.appendFileSync(path.join(root, 'factory.yaml'), '# my note\n');
    fs.rmSync(path.join(root, 'specs', 'inbox', 'example-form-retry.md'));
    const again = await runInit(ctx, { yes: true });
    expect(again.written).toEqual([]);
    expect(again.kept).toEqual(expect.arrayContaining(['factory.yaml', 'models.yaml', 'FACTORY.md']));
    expect(read(root, 'factory.yaml')).toContain('# my note');
    await runInit(ctx, { yes: true, force: true });
    expect(read(root, 'factory.yaml')).not.toContain('# my note');
    expect(exists(root, 'specs', 'inbox', 'example-form-retry.md')).toBe(false);
  });

  it('describes and serves the configuration it keeps, not the options of this call', async () => {
    const { root, ctx } = await project({ tracker: 'linear', trackerProject: 'ENG', tier: 'pro', autonomy: 2, harnesses: ['codex'] });
    fs.rmSync(path.join(root, 'FACTORY.md'));
    fs.rmSync(path.join(root, 'models.yaml'));
    fs.rmSync(path.join(root, '.agents'), { recursive: true, force: true });
    fs.rmSync(path.join(root, '.codex'), { recursive: true, force: true });
    write(root, { 'factory.yaml': read(root, 'factory.yaml').replace('file: models.yaml', 'file: config/models.yaml') });

    const again = await runInit(ctx, { yes: true, tracker: 'github', trackerProject: 'o/r', tier: 'full', autonomy: 4 });
    const manual = read(root, 'FACTORY.md');
    expect(manual).toContain('Linear issues with the label');
    expect(manual).not.toContain('GitHub issues');
    expect(manual).toContain('Assisted');
    expect(again.kept).toContain('factory.yaml');
    expect(exists(root, 'models.yaml')).toBe(false);
    expect(loadModelsConfig(root, loadFactoryConfig(root)).preset).toBe(preset.preset);
    // The agents that the configuration names, not the ones that happen to be detected.
    expect(exists(root, '.codex', 'skills', 'ship', 'SKILL.md') || exists(root, '.agents', 'skills', 'ship', 'SKILL.md')).toBe(true);
    expect(exists(root, '.claude', 'skills')).toBe(false);
  });

  it.each([
    ['an absolute path', (out: string) => ({ models: { file: path.join(out, 'models.yaml') } })],
    ['a path to the parent folder', () => ({ models: { file: '../models.yaml' } })],
    ['specs elsewhere', (out: string) => ({ tracker: { provider: 'local', local: { path: path.join(out, 'specs') } } })],
    ['a linked folder', () => ({ models: { file: 'linked/config/models.yaml' } })],
    ['specs in a linked folder', () => ({ tracker: { provider: 'local', local: { path: 'linked/specs' } } })],
  ])('writes nothing outside the project for %s, unless that is allowed', async (_what, settings) => {
    const parent = tempDir();
    const outside = path.join(parent, 'outside');
    const root = path.join(parent, 'project');
    fs.mkdirSync(outside);
    fs.mkdirSync(root);
    fs.symlinkSync(outside, path.join(root, 'linked'), 'junction');
    write(root, { 'factory.yaml': JSON.stringify({ version: 1, project: { name: 'x' }, ...settings(outside) }) });
    const ctx = testContext({ cwd: root });
    await expect(runInit(ctx, { yes: true })).rejects.toThrow(/leads out of the project.*--allow-external/);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(parent).sort()).toEqual(['outside', 'project']);
    expect(fs.readdirSync(root).sort()).toEqual(['factory.yaml', 'linked']);
    await createProgram(ctx).parseAsync(['node', 'sfactory', 'init', '--yes', '--allow-external']);
    expect(fs.readdirSync(outside).length + fs.readdirSync(parent).length).toBeGreaterThan(2);
  });

  it('adds no example to specs that already exist outside the project', async () => {
    const specs = path.join(tempDir(), 'specs');
    fs.mkdirSync(specs);
    // On Windows this form counts as another drive, so the path stays absolute.
    const settings = { tracker: { provider: 'local', local: { path: path.toNamespacedPath(specs) } } };
    const root = tempRepo({ 'factory.yaml': JSON.stringify({ version: 1, project: { name: 'x' }, ...settings }) });
    const { written } = await runInit(testContext({ cwd: root }), { plan: true, allowExternal: true });
    expect(written.filter((file) => file.endsWith('example-form-retry.md'))).toEqual([]);
    expect(written.filter((file) => file.endsWith('inbox/.gitkeep'))).toHaveLength(1);
  });

  it('does not install skills through a link that leaves the project', async () => {
    const root = tempRepo();
    const outside = tempDir();
    fs.symlinkSync(outside, path.join(root, '.claude'), 'junction');
    await expect(runInit(testContext({ cwd: root }), { yes: true, harnesses: ['claude'] })).rejects.toThrow(/leads out of the project/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('writes nothing when the configuration it would keep is damaged', async () => {
    const root = tempRepo({ 'factory.yaml': 'version: 1\nnonsense: true\n' });
    await expect(runInit(testContext({ cwd: root }), { yes: true })).rejects.toThrow(/factory\.yaml/);
    expect(git(root, ['status', '--porcelain'])).toBe('');
  });

  it('configures each tracker', async () => {
    const linear = await project({ tracker: 'linear', trackerProject: 'ENG', tier: 'full', autonomy: 3, harnesses: ['t3'] }, { which: commands('t3') });
    expect(loadFactoryConfig(linear.root)).toMatchObject({
      tracker: { provider: 'linear', linear: { team: 'ENG' } },
      harness: { mode: 't3' },
      models: { tier: 'full' },
      autonomy: { level: 3 },
    });
    const jira = await project({ tracker: 'jira', trackerProject: 'KEY' }, { which: () => undefined });
    expect(loadFactoryConfig(jira.root)).toMatchObject({
      tracker: { provider: 'jira', jira: { project: 'KEY' } },
      harness: { mode: 'skill-only', enabled: [] },
    });
    const github = await project({ tracker: 'github', trackerProject: 'o/r' });
    expect(loadFactoryConfig(github.root).tracker).toMatchObject({ provider: 'github', github: { repo: 'o/r' } });
  });

  it('writes nothing when an option is missing or invalid', async () => {
    const root = tempRepo();
    const ctx = testContext({ cwd: root });
    await expect(runInit(ctx, { yes: true, tracker: 'linear' })).rejects.toThrow(/--tracker-project KEY/);
    await expect(runInit(ctx, { yes: true, tracker: 'github', trackerProject: 'not a repo' })).rejects.toThrow(/factory\.yaml/);
    expect(git(root, ['status', '--porcelain'])).toBe('');
  });

  it('works outside a repository and with unusual folder names', async () => {
    const root = path.join(tempDir(), process.platform === 'win32' ? "it's {odd} #1" : 'my "odd": {name} #1');
    fs.mkdirSync(root);
    const ctx = testContext({ cwd: root });
    await runInit(ctx, { yes: true });
    expect(loadFactoryConfig(root).project.name).toBe(path.basename(root));
    await expect(runRun(ctx)).rejects.toThrow(/needs a git repository/);
  });

  it('asks when a person is there', async () => {
    const root = tempRepo();
    prompts.inject(['linear', 'ENG', ['claude'], 'pro', 2]);
    await runInit(testContext({ cwd: root, interactive: true }));
    expect(loadFactoryConfig(root)).toMatchObject({
      tracker: { provider: 'linear', linear: { team: 'ENG' } },
      harness: { enabled: ['claude'] },
      models: { tier: 'pro' },
      autonomy: { level: 2 },
    });
  });

  it('never prints a token from the remote address', async () => {
    expect(redactUrl('https://user:secret@github.com/o/r.git')).toBe('https://github.com/o/r.git');
    const root = tempRepo();
    git(root, ['remote', 'add', 'origin', 'https://user:hidden-value@github.com/o/r.git']);
    const ctx = testContext({ cwd: root });
    await runInit(ctx, { yes: true });
    expect(ctx.text()).not.toContain('hidden-value');
  });

  it('chooses a mode that can really run', () => {
    const detected = (...names: string[]) => detectHarnesses(commands(...names), tempDir());
    expect(chooseMode(['t3', 'claude'], detected('t3', 'claude'))).toBe('t3');
    expect(chooseMode(['t3', 'claude'], detected('claude'))).toBe('standalone');
    expect(chooseMode(['claude'], detected())).toBe('skill-only');
    expect(() => render('{{missing}}', {})).toThrow(/has no value/);
  });
});

describe('doctor', () => {
  const byName = async (ctx: Context, options = {}): Promise<Record<string, DoctorCheck>> =>
    Object.fromEntries((await collectChecks(ctx, options)).map((c) => [c.name, c]));

  it('reports a healthy project', async () => {
    const { ctx } = await project();
    const checks = await byName(ctx);
    const required = [
      'node', 'git', 'model preset', 'bundled skills', 'factory.yaml', 'models.yaml', 'repository', 'saved state',
      'tracker', 'harness', 'independent review', 'skills: Claude Code', 'AGENTS.md', 'project checks',
    ];
    for (const name of required) expect(checks[name], name).toMatchObject({ status: 'PASS' });
    expect(await runDoctor(ctx)).toBe(0);
    expect(ctx.text()).toMatch(/0 failed\. Ready\./);
  });

  it('only warns about optional tools', async () => {
    const { ctx } = await project();
    expect((await byName(ctx)).playwright!.status).toBe('WARN');
  });

  it('fails on a broken configuration', async () => {
    const { root, ctx } = await project();
    write(root, { 'factory.yaml': 'version: 1\nautonomy: { level: 9 }\n' });
    expect(await runDoctor(ctx, { json: true })).toBe(1);
    const report = JSON.parse(ctx.text()) as { ok: boolean; checks: DoctorCheck[] };
    expect(report.ok).toBe(false);
    const broken = report.checks.find((c) => c.name === 'factory.yaml')!;
    expect(broken.status).toBe('FAIL');
    expect(broken.message).toContain('autonomy.level');
  });

  it('fails when the agents or the tracker cannot work', async () => {
    const { ctx } = await project({ tracker: 'linear', trackerProject: 'ENG' });
    ctx.which = commands('claude');
    const checks = await byName(ctx);
    expect(checks.tracker).toMatchObject({ status: 'FAIL', message: 'linear: LINEAR_API_KEY is not set' });
    expect(checks.harness).toMatchObject({ status: 'FAIL', message: 'standalone: command not found: codex' });
  });

  it('warns when no second model family can review', async () => {
    const { ctx } = await project({ harnesses: ['claude'] });
    const check = (await byName(ctx))['independent review']!;
    expect(check.status).toBe('WARN');
    expect(check.message).toContain('second model family');
  });

  it('is calm in a folder without a factory', async () => {
    const ctx = testContext({ cwd: tempDir() });
    expect(await runDoctor(ctx)).toBe(0);
    expect(ctx.text()).toContain('run "sfactory init"');
  });

  it('checks no agents and no accounts with --ci', async () => {
    const { ctx } = await project({ tracker: 'linear', trackerProject: 'ENG' });
    const checks = await byName(ctx, { ci: true });
    expect(Object.keys(checks)).toEqual([
      'node', 'git', 'model preset', 'bundled skills', 'templates', 'factory.yaml', 'models.yaml',
      'project checks', 'CI', 'git hooks', 'AGENTS.md', 'runtime state',
    ]);
    expect(checks.CI).toMatchObject({ status: 'FAIL' });
  });

  it('fails with --ci in a folder without a factory', async () => {
    const ctx = testContext({ cwd: tempDir() });
    const checks = await byName(ctx, { ci: true });
    expect(checks['factory.yaml']).toMatchObject({ status: 'FAIL' });
    expect(await runDoctor(ctx, { ci: true })).toBe(1);
  });

  it('fails without git', async () => {
    const ctx = testContext({ cwd: tempDir(), exec: fakeExec(() => undefined) });
    expect((await byName(ctx)).git).toMatchObject({ status: 'FAIL' });
    expect(await runDoctor(ctx)).toBe(1);
  });
});

describe('status and budget', () => {
  it('shows the queue, the items and the budget', async () => {
    const { root, ctx } = await project();
    write(root, { 'specs/inbox/next.md': '# Next thing\n' });
    new Store(root).put(item({ id: 'one', state: 'blocked', blockedReason: 'No access\nmore', thread: { turns: 9, family: 'anthropic' } }));
    await runBudget(ctx, { set: ['claude=85', 'codex=20%'] });
    ctx.lines.length = 0;
    await runStatus(ctx);
    expect(ctx.text()).toMatch(/next\s+Next thing/);
    expect(ctx.text()).toMatch(/one\s+blocked\s+0\/3\s+0\/12\s+9 \(hand off\)\s+Add a thing\s+No access\n/);
    expect(ctx.text()).toMatch(/claude\s+85%\s+0%\s+capped/);

    ctx.lines.length = 0;
    await runStatus(ctx, { json: true });
    expect(JSON.parse(ctx.text())).toMatchObject({ queue: [{ id: 'next' }], items: [{ id: 'one' }], pendingSync: [] });
  });

  it('still shows saved items when the tracker is unreachable', async () => {
    const { root, ctx } = await project({ tracker: 'linear', trackerProject: 'ENG' });
    new Store(root).put(item());
    await runStatus(ctx);
    expect(ctx.text()).toContain('WARN');
    expect(ctx.text()).toContain('spec-1');
  });

  it('rejects unknown plans before saving anything', async () => {
    const { root, ctx } = await project();
    await expect(runBudget(ctx, { set: ['claude=10', 'other=5'] })).rejects.toThrow(/Unknown plan "other"/);
    expect(exists(root, '.factory', 'usage.json')).toBe(false);
    expect((await runBudget(ctx, { json: true })).map((p) => p.plan)).toEqual(['antigravity', 'claude', 'codex', 'deepseek']);
  });

  it('explains how to start in an empty folder', async () => {
    await expect(runStatus(testContext({ cwd: tempDir() }))).rejects.toThrow(/sfactory init/);
  });
});

describe('run', () => {
  it('shows a dry run', async () => {
    const { root, ctx } = await project();
    write(root, { 'specs/inbox/next.md': '# Next thing\n' });
    expect(await runRun(ctx, { dryRun: true })).toEqual([]);
    expect(ctx.text()).toContain('Dry run: 1 item');
    expect(ctx.text()).toMatch(/builder\s+\S+.*\n\s+reviewer\s+\S+/);
    expect(exists(root, 'specs', 'inbox', 'next.md')).toBe(true);
  });

  it('accepts an approval only from a person at a terminal', async () => {
    const { root, ctx } = await project();
    new Store(root).put(item({ state: 'ready_for_approval' }));
    await expect(runRun(ctx, { approve: true })).rejects.toThrow(/Name the item/);
    await expect(runRun(ctx, { approve: true, item: 'ghost' })).rejects.toThrow(/no item "ghost"/);
    await expect(runRun(ctx, { approve: true, item: 'spec-1' })).rejects.toThrow(/person at a terminal/);
    prompts.inject([false]);
    await expect(runRun({ ...ctx, interactive: true }, { approve: true, item: 'spec-1' })).rejects.toThrow(/Not approved/);
  });
});
