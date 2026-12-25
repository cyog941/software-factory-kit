import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectChecks, runDoctor, type DoctorCheck } from '../src/commands/doctor.js';
import { collectReadiness, proofOf, type ReadinessCheck } from '../src/core/readiness.js';
import { git, factoryConfig, packageRoot, preset, read, tempDir, tempRepo, testContext, write } from './helpers/fakes.js';

const presetText = read(packageRoot, 'presets', 'models', `${preset.preset}.yaml`);
const PACKAGE = `{
  "name": "x",
  "scripts": {
    "lint": "eslint .",
    "test": "node --test"
  }
}
`;
const WORKFLOW = `name: CI
on:
  push:
    branches: [main]
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: |
          npm ci
          npm run lint
      - run: npm test
      - run: npx sfactory doctor --ci
`;
const FACTORY = `version: 1
project: { name: x }
checks:
  required:
    lint: [npm, run, lint]
    test: [npm, run, test]
`;
const healthy = {
  'package.json': PACKAGE,
  '.github/workflows/ci.yml': WORKFLOW,
  'factory.yaml': FACTORY,
  'models.yaml': presetText,
  'AGENTS.md': '# Agents\n\nRun `npm test`. The gates are in `factory.yaml`.\n',
  '.gitignore': 'node_modules/\n.factory/\n',
};

const doctor = async (files: Record<string, string>) => {
  const root = tempRepo({ ...healthy, ...files });
  const ctx = testContext({ cwd: root });
  const checks = Object.fromEntries((await collectChecks(ctx, { ci: true })).map((c) => [c.name, c])) as Record<string, DoctorCheck>;
  return { root, ctx, checks, code: await runDoctor(ctx, { ci: true }) };
};

const required = { required: { test: ['npm', 'run', 'test'] } };
const readiness = async (files: Record<string, string>, checks: unknown = required): Promise<Record<string, ReadinessCheck>> => {
  const root = tempRepo({ 'package.json': PACKAGE, ...files });
  const found = await collectReadiness({ root, exec: testContext().exec, config: factoryConfig({ checks }), gap: 'FAIL' });
  return Object.fromEntries(found.map((c) => [c.name, c]));
};
const workflow = (steps: string, on = 'pull_request', job = ''): Record<string, string> => ({
  '.github/workflows/ci.yml': `on: ${on}\njobs:\n  test:\n    runs-on: ubuntu-latest\n${job}    steps:\n${steps}\n`,
});

describe('doctor --ci', () => {
  it('passes on a healthy repository and names the exact lines', async () => {
    const { checks, code, ctx } = await doctor({});
    expect(Object.values(checks).filter((c) => c.status !== 'PASS')).toEqual([]);
    expect(code).toBe(0);
    expect(checks['factory.yaml']!.proof).toEqual(['factory.yaml:1']);
    expect(checks['project checks']!.proof).toEqual(['factory.yaml:5', 'package.json:4', 'factory.yaml:6', 'package.json:5']);
    expect(checks.CI!.proof).toEqual(['.github/workflows/ci.yml:5']);
    expect(checks['CI runs the checks']!.proof).toEqual(['.github/workflows/ci.yml:13', '.github/workflows/ci.yml:14']);
    expect(checks['drift guard']!.proof).toEqual(['.github/workflows/ci.yml:15']);
    expect(checks['AGENTS.md']!.proof).toEqual(['AGENTS.md:3', 'package.json:5']);
    expect(checks['runtime state']!.proof).toEqual(['.gitignore:2']);
    expect(ctx.text()).toContain('[.github/workflows/ci.yml:13, .github/workflows/ci.yml:14]');
  });

  it('passes on this repository', async () => {
    const ctx = testContext({ cwd: packageRoot });
    expect(await runDoctor(ctx, { ci: true, json: true })).toBe(0);
    const { checks } = JSON.parse(ctx.text()) as { checks: DoctorCheck[] };
    expect(checks.filter((c) => c.status !== 'PASS')).toEqual([]);
    for (const proof of checks.flatMap((c) => c.proof ?? [])) {
      const [, file = '', line = ''] = /^(.*):(\d+)$/.exec(proof) ?? [];
      expect(read(packageRoot, file).split('\n').length, proof).toBeGreaterThanOrEqual(Number(line));
    }
  });

  it.each<[string, Record<string, string>, string, RegExp]>([
    ['a check lost its script', { 'package.json': PACKAGE.replace('"lint"', '"style"') }, 'project checks', /factory\.yaml:5 runs "npm run lint".*no "lint" script/],
    ['a check became empty', { 'package.json': PACKAGE.replace('node --test', 'echo ok') }, 'project checks', /package\.json:5 checks nothing/],
    ['CI stopped running a check', { '.github/workflows/ci.yml': WORKFLOW.replace('      - run: npm test\n', '') }, 'CI runs the checks', /never enforced.*test \(npm run test\)/],
    ['CI only mentions a check', { '.github/workflows/ci.yml': WORKFLOW.replace('run: npm test', 'name: npm test\n        run: echo "npm test" # npm test') }, 'CI runs the checks', /test/],
    ['CI left pull requests alone', { '.github/workflows/ci.yml': WORKFLOW.replace('  pull_request:\n', '') }, 'CI', /no workflow runs commands on pull requests/],
    ['the workflow is damaged', { '.github/workflows/ci.yml': 'on: [pull_request\njobs: {' }, 'CI', /not valid YAML/],
    ['AGENTS.md names a missing script', { 'AGENTS.md': 'Use `npm run verify` and `factory.yaml`.\n' }, 'AGENTS.md', /AGENTS\.md:1 says "npm run verify"/],
    ['AGENTS.md is only prose', { 'AGENTS.md': 'We always run every test, and CI blocks bad changes.\n' }, 'AGENTS.md', /names no command or file/],
    ['AGENTS.md links nowhere', { 'AGENTS.md': 'See `factory.yaml` and [rules](docs/rules.md).\n' }, 'AGENTS.md', /docs\/rules\.md, which does not exist/],
    ['the factory section is cut off', { 'AGENTS.md': '`factory.yaml`\n<!-- software-factory:start -->\n' }, 'AGENTS.md', /markers/],
    ['a hook calls a missing script', { '.husky/pre-commit': '#!/bin/sh\nnpm run format\n' }, 'git hooks', /\.husky\/pre-commit:2 runs "npm run format"/],
    ['the configuration is damaged', { 'factory.yaml': 'version: 2\n' }, 'factory.yaml', /version/],
    ['the models file is damaged', { 'models.yaml': 'preset: 1\n' }, 'models.yaml', /not valid/],
  ])('fails when %s', async (_what, files, name, message) => {
    const { checks, code } = await doctor(files);
    expect(checks[name]).toMatchObject({ status: 'FAIL', message: expect.stringMatching(message) as string });
    expect(code).toBe(1);
  });

  it('fails when a required file is gone or runtime state is committed', async () => {
    const { root, ctx } = await doctor({});
    for (const file of ['factory.yaml', 'models.yaml', 'AGENTS.md', '.github/workflows/ci.yml', 'package.json']) {
      const text = read(root, file);
      fs.rmSync(path.join(root, file));
      expect(await runDoctor(ctx, { ci: true }), file).toBe(1);
      write(root, { [file]: text });
    }
    expect(await runDoctor(ctx, { ci: true })).toBe(0);
    write(root, { '.factory/state.json': '{}' });
    git(root, ['add', '--force', '.factory/state.json']);
    ctx.lines.length = 0;
    expect(await runDoctor(ctx, { ci: true })).toBe(1);
    expect(ctx.text()).toContain('.factory/state.json is committed');
  });

  it('finds the line in a file outside the project', () => {
    const outside = tempDir();
    write(outside, { 'models.yaml': '# Shared\n\npreset: x\n' });
    const file = path.join(outside, 'models.yaml');
    expect(proofOf(tempDir(), file, 'preset')).toBe(`${file}:3`);
  });

  it('only warns about gaps while a person is setting up', async () => {
    const ctx = testContext({ cwd: tempRepo({ 'package.json': PACKAGE }) });
    const checks = await collectChecks(ctx);
    expect(checks.filter((c) => c.status === 'FAIL')).toEqual([]);
    expect(checks.find((c) => c.name === 'CI')).toMatchObject({ status: 'WARN' });
  });
});

describe('what counts as enforced', () => {
  const status = async (files: Record<string, string>, checks?: unknown) => (await readiness(files, checks))['CI runs the checks']?.status;

  it.each<[string, string]>([
    ['a failure that is swallowed', '      - run: npm test || true'],
    ['a pipe that hides the exit code', '      - run: npm test | tee log'],
    ['a step that may fail', '      - run: npm test\n        continue-on-error: true'],
    ['a step that never runs', '      - run: npm test\n        if: false'],
    ['another folder', '      - run: npm test\n        working-directory: web'],
    ['another workspace', '      - run: npm run test --workspace web'],
    ['another workspace, with options for its script', '      - run: npm test --workspace web -- --bail'],
    ['a comment', '      - run: |\n          # npm test\n          npm ci'],
  ])('does not accept %s', async (_what, steps) => {
    expect(await status(workflow(`      - run: npm ci\n${steps}`))).toBe('FAIL');
  });

  it('does not accept a job that is switched off', async () => {
    expect((await readiness(workflow('      - run: npm test', 'pull_request', '    if: false\n'))).CI!.status).toBe('FAIL');
  });

  it.each<[string, string]>([
    ['a chain', '      - run: npm ci && CI=1 npm run test -- --bail'],
    ['options for the script itself', '      - run: npm test -- --filter unit'],
    ['an explicit exit', '      - run: npm test || exit 1'],
    ['a folded script', '      - run: >\n          npm\n          test'],
    ['the command of the script', '      - run: node --test'],
  ])('accepts %s', async (_what, steps) => {
    expect(await status(workflow(steps))).toBe('PASS');
  });

  it('follows package scripts and reusable workflows', async () => {
    const scripts = '{"scripts":{"verify":"npm run lint && npm test","lint":"eslint .","test":"node --test"}}';
    expect(await status({ ...workflow('      - run: npm run verify'), 'package.json': scripts })).toBe('PASS');
    const reused = await readiness({
      '.github/workflows/ci.yml': 'on: [pull_request]\njobs:\n  all:\n    uses: ./.github/workflows/reused.yml\n',
      '.github/workflows/reused.yml': 'on: workflow_call\njobs:\n  test:\n    steps:\n      - run: npm test\n',
    });
    expect(reused.CI!.proof).toEqual(['.github/workflows/ci.yml:1']);
    expect(reused['CI runs the checks']!.proof).toEqual(['.github/workflows/reused.yml:5']);
  });

  it('skips a folder that is named like a workflow', async () => {
    const folder = { '.github/workflows/old.yml/readme.txt': 'x' };
    expect(await status({ ...workflow('      - run: npm test'), ...folder })).toBe('PASS');
    expect((await readiness(folder)).CI!.message).toContain('no workflow found');
  });

  it('knows other stacks and other pipelines', async () => {
    const go = { required: { 'go-test': ['go', 'test', './...'] } };
    expect(await status({ '.gitlab-ci.yml': 'test:\n  script:\n    - go test ./... -race\n' }, go)).toBe('PASS');
    expect((await readiness({ '.gitlab-ci.yml': 'test:\n  allow_failure: true\n  script:\n    - go test ./...\n' }, go)).CI!.status).toBe('FAIL');
  });

  it('warns when CI does not guard the setup itself', async () => {
    expect((await readiness(workflow('      - run: npm test')))['drift guard']!.status).toBe('WARN');
  });
});

describe('git hooks', () => {
  it('names the lines of hooks that work', async () => {
    const checks = await readiness({
      '.husky/pre-commit': '#!/bin/sh\n. "$(dirname "$0")/_/husky.sh"\n\nnpm run lint\n',
      'lefthook.yml': 'pre-push:\n  commands:\n    test:\n      run: npm test\n',
      '.pre-commit-config.yaml': 'repos:\n  - repo: local\n    hooks:\n      - id: check\n',
    });
    expect(checks['git hooks']).toMatchObject({ status: 'PASS', proof: ['.husky/pre-commit:4', 'lefthook.yml:4', '.pre-commit-config.yaml:4'] });
  });

  it('needs hooks or CI', async () => {
    expect((await readiness({}))['git hooks']!.status).toBe('FAIL');
    expect((await readiness({ ...workflow('      - run: npm test'), '.husky/pre-commit': '#!/bin/sh\n' }))['git hooks']!.message).toContain('runs nothing');
  });
});

describe('runtime state', () => {
  it('warns when nothing ignores it, or a later rule brings it back', async () => {
    expect((await readiness({}))['runtime state']!.status).toBe('WARN');
    expect((await readiness({ '.gitignore': '.factory/*\n!.factory/state.json\n' }))['runtime state']!.status).toBe('WARN');
  });
});
