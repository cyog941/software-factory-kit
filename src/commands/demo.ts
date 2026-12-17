import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pc from '../util/color.js';
import { factorySchema } from '../config/factory-schema.js';
import { REQUIRED_SLOTS, TIERS, modelsSchema, type ModelsConfig } from '../config/models-schema.js';
import type { Context } from '../context.js';
import { Coordinator } from '../core/coordinator.js';
import { Git } from '../core/git.js';
import type { FactoryItem } from '../core/state.js';
import type { DispatchRequest, DispatchResult, HarnessAdapter } from '../harnesses/types.js';
import { LocalSpecsAdapter, SPEC_FOLDERS } from '../trackers/local.js';
import { FactoryError } from '../util/errors.js';
import type { Exec } from '../util/exec.js';
import { removeDir } from '../util/fs.js';

const ITEM = 'retry-failed-save';

const SPEC = `---
title: Retry a failed save
priority: 1
---

# Retry a failed save

## Outcome

Saving a form survives a dropped connection.

## Acceptance

- A failed request is retried.
- The caller receives the saved record.
- Retrying creates exactly one record.
`;

/** The starting project: a tiny server that can store a record and then lose the response. */
const PROJECT: Record<string, string> = {
  'package.json': '{\n  "name": "first-line",\n  "private": true,\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n',
  '.gitignore': '.factory/\n',
  'server.js': `/** Stores records. With loseFirstResponse, the first record is stored but the answer never arrives. */
export function createServer({ loseFirstResponse = false } = {}) {
  const records = [];
  let lose = loseFirstResponse;
  return {
    records,
    async post(record) {
      const known = record.requestId && records.find((r) => r.requestId === record.requestId);
      if (!known) records.push(record);
      if (lose) {
        lose = false;
        throw new Error('connection lost');
      }
      return known || record;
    },
  };
}
`,
};

/** First attempt. It retries, it looks right, its tests pass, and it has a real bug. */
const FIRST_BUILD: Record<string, string> = {
  'save-form.js': `export async function saveForm(server, values, retries = 2) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await server.post({ ...values });
    } catch (error) {
      if (attempt >= retries) throw error;
    }
  }
}
`,
  'save-form.test.js': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveForm } from './save-form.js';
import { createServer } from './server.js';

test('saves a form', async () => {
  const server = createServer();
  await saveForm(server, { name: 'Ada' });
  assert.equal(server.records.length, 1);
});

test('retries after a lost connection', async () => {
  const server = createServer({ loseFirstResponse: true });
  const saved = await saveForm(server, { name: 'Ada' });
  assert.equal(saved.name, 'Ada');
});
`,
};

const REGRESSION_TEST = `
test('a retry never creates a second record', async () => {
  const server = createServer({ loseFirstResponse: true });
  await saveForm(server, { name: 'Ada' });
  assert.equal(server.records.length, 1);
});
`;

const REPAIR: Record<string, string> = {
  'save-form.js': `import { randomUUID } from 'node:crypto';

export async function saveForm(server, values, retries = 2) {
  // One id for all attempts, so the server recognizes a retry of a save it already stored.
  const requestId = randomUUID();
  for (let attempt = 0; ; attempt++) {
    try {
      return await server.post({ ...values, requestId });
    } catch (error) {
      if (attempt >= retries) throw error;
    }
  }
}
`,
  'save-form.test.js': FIRST_BUILD['save-form.test.js']! + REGRESSION_TEST,
};

/** The reviewer's own test. It lives outside the checkout and targets what the builder skipped. */
const probe = (checkout: string): string => {
  const url = (file: string): string => JSON.stringify(pathToFileURL(path.join(checkout, file)).href);
  return `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveForm } from ${url('save-form.js')};
import { createServer } from ${url('server.js')};

test('two different saves create two records', async () => {
  const server = createServer();
  await saveForm(server, { name: 'Ada' });
  await saveForm(server, { name: 'Ada' });
  assert.equal(server.records.length, 2);
});

test('a lost response creates exactly one record', async () => {
  const server = createServer({ loseFirstResponse: true });
  await saveForm(server, { name: 'Ada' });
  assert.equal(server.records.length, 1);
});
`;
};

export interface TestCount {
  passed: number;
  failed: number;
}

/** Reads the summary of "node --test --test-reporter=tap". */
export function readTap(stdout: string): TestCount & { actual?: string; expected?: string } {
  const count = (name: string): number => Number(new RegExp(`^# ${name} (\\d+)`, 'm').exec(stdout)?.[1] ?? 0);
  const value = (name: string): string | undefined => new RegExp(`^\\s+${name}: (.+)$`, 'm').exec(stdout)?.[1]?.trim();
  const actual = value('actual');
  const expected = value('expected');
  return { passed: count('pass'), failed: count('fail'), ...(actual ? { actual } : {}), ...(expected ? { expected } : {}) };
}

const TEST_COMMAND = ['node', '--test', '--test-reporter=tap'];

/** Plays the agents. Their texts are scripted; every commit, test run and verdict input is real. */
class ScriptedHarness implements HarnessAdapter {
  readonly mode = 'standalone';
  readonly managesWorktrees = false;
  readonly probes: TestCount[] = [];
  private builds = 0;

  constructor(
    private readonly exec: Exec,
    private readonly reviewerDir: string,
  ) {}

  async detect() {
    return { ok: true, message: 'scripted agents' };
  }

  installSkills() {
    return [];
  }

  async dispatch(request: DispatchRequest): Promise<DispatchResult> {
    if (request.role === 'architect') {
      return { status: 'completed', reply: 'Add saveForm(server, values) with a bounded retry. Test the normal save and a dropped connection.' };
    }
    return request.role === 'builder' ? this.build(request) : this.review(request);
  }

  private async build({ cwd }: DispatchRequest): Promise<DispatchResult> {
    const first = this.builds++ === 0;
    for (const [file, content] of Object.entries(first ? FIRST_BUILD : REPAIR)) fs.writeFileSync(path.join(cwd, file), content);
    const git = new Git(this.exec, cwd);
    await git.commitAll(cwd, first ? 'feat: retry a failed save' : 'fix: reuse one request id across retries');
    return { status: 'completed', reply: 'Committed.' };
  }

  private async review({ cwd }: DispatchRequest): Promise<DispatchResult> {
    const file = path.join(this.reviewerDir, 'probe.test.mjs');
    fs.writeFileSync(file, probe(cwd));
    const sha = await new Git(this.exec, cwd).head(cwd);
    const run = await this.exec(TEST_COMMAND[0]!, [...TEST_COMMAND.slice(1), file], { cwd: this.reviewerDir });
    const result = readTap(run.stdout);
    this.probes.push({ passed: result.passed, failed: result.failed });
    // The verdict follows from the test run. Nothing here knows which attempt this is.
    const rejected = run.code !== 0;
    const line = fs.readFileSync(path.join(cwd, 'save-form.js'), 'utf8').split('\n').findIndex((l) => l.includes('server.post')) + 1;
    return {
      status: 'completed',
      reply: '',
      output: {
        verdict: rejected ? 'REVISE' : 'PASS',
        reviewed_sha: sha,
        summary: rejected ? 'Retrying can store the same form twice.' : 'A lost response is retried and stored exactly once.',
        findings: rejected
          ? [
              {
                severity: 'blocker',
                title: 'A lost response creates a duplicate record',
                evidence: `one save with one lost response: expected ${result.expected ?? '?'} stored record, found ${result.actual ?? '?'}`,
                file: 'save-form.js',
                line,
                fix: 'send the same request id with every attempt',
                category: 'duplicate-on-retry',
              },
            ]
          : [],
      },
    };
  }
}

/** Two made-up families, so the demo obeys the same independence rule as real work. */
function scriptedModels(): ModelsConfig {
  const model = (name: string, family: string, roles: string[]) => ({
    id: name, name, family, plan: 'none', providers: ['claude-code'], roles, modalities: ['text'], efforts: ['medium'], defaultEffort: 'medium', verifiedAt: '2026-12-17',
  });
  const judges = ['cross-family-reviewer', 'visual-qa'];
  const route = (slot: string) => [slot, { candidates: [{ model: judges.includes(slot) ? 'scripted-reviewer' : 'scripted-builder' }] }];
  const tier = Object.fromEntries(REQUIRED_SLOTS.map(route)) as Record<string, unknown>;
  return modelsSchema.parse({
    version: 1,
    preset: 'demo',
    verifiedAt: '2026-12-17',
    models: {
      'scripted-builder': model('scripted-builder', 'north', REQUIRED_SLOTS.filter((s) => !judges.includes(s))),
      'scripted-reviewer': model('scripted-reviewer', 'south', judges),
    },
    tiers: Object.fromEntries(TIERS.map((t) => [t, tier])),
  });
}

/** Environment for the temporary repository: none of the user's git settings, hooks or identity. */
function isolatedEnv(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(GIT_.*|NODE_OPTIONS|NODE_TEST_CONTEXT|NODE_V8_COVERAGE)$/i.test(key)));
  const pathKey = Object.keys(clean).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const gitConfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitConfig, '[user]\n\tname = Factory Demo\n\temail = demo@example.invalid\n[core]\n\tautocrlf = false\n\tlongpaths = true\n[commit]\n\tgpgsign = false\n');
  return {
    ...clean,
    // Use the Node.js that runs the demo, whatever else is installed.
    [pathKey]: `${path.dirname(process.execPath)}${path.delimiter}${clean[pathKey] ?? ''}`,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
  };
}

export interface DemoResult {
  item: FactoryItem;
  commits: { sha: string; subject: string }[];
  builds: TestCount[];
  probes: TestCount[];
  /** Temporary folder, present only when it was kept. */
  dir?: string;
}

export async function runDemo(ctx: Context, options: { keep?: boolean } = {}): Promise<DemoResult> {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sfactory-demo-')));
  const repo = path.join(dir, 'project');
  const reviewerDir = path.join(dir, 'reviewer');
  try {
    fs.mkdirSync(reviewerDir, { recursive: true });
    const env = isolatedEnv(ctx.env, dir);
    const builds: TestCount[] = [];
    const exec: Exec = async (command, args, execOptions) => {
      const result = await ctx.exec(command, args, { ...execOptions, env });
      if (command === TEST_COMMAND[0] && execOptions?.cwd !== reviewerDir) {
        const { passed, failed } = readTap(result.stdout);
        builds.push({ passed, failed });
      }
      return result;
    };

    ctx.out.log(pc.bold('\n  SOFTWARE FACTORY · YOUR FIRST LINE'));
    ctx.out.log(pc.dim('  Scripted agents, no API keys. The git commits, worktree and test runs are real.\n'));

    for (const [file, content] of Object.entries(PROJECT)) {
      fs.mkdirSync(repo, { recursive: true });
      fs.writeFileSync(path.join(repo, file), content);
    }
    for (const folder of SPEC_FOLDERS) fs.mkdirSync(path.join(repo, 'specs', folder), { recursive: true });
    fs.writeFileSync(path.join(repo, 'specs', 'inbox', `${ITEM}.md`), SPEC);
    const git = new Git(exec, repo);
    await git.run(['init', '--quiet', '--initial-branch=main']);
    await git.commitAll(repo, 'chore: starting point');

    const harness = new ScriptedHarness(exec, reviewerDir);
    const log: string[] = [];
    const coordinator = new Coordinator({
      ctx: { ...ctx, cwd: repo, env, exec, out: { log: (m = '') => void log.push(m), error: (m) => void log.push(m) } },
      root: repo,
      config: factorySchema.parse({
        version: 1,
        project: { name: 'first-line' },
        harness: { mode: 'standalone', enabled: ['claude'] },
        autonomy: { level: 1 },
        checks: { required: { test: TEST_COMMAND } },
        visual: { enabled: false },
      }),
      models: scriptedModels(),
      tracker: new LocalSpecsAdapter(path.join(repo, 'specs'), ctx.now, repo),
      harness,
    });
    const [item] = await coordinator.run({ once: true });
    if (!item || item.state !== 'ready_for_approval' || item.reviews.map((r) => r.verdict).join() !== 'REVISE,PASS') {
      throw new FactoryError(`The demo did not finish as expected.\n${log.join('\n')}`);
    }
    const history = await git.run(['log', '--reverse', '--format=%H%x09%s', `${item.baseSha}..${item.headSha}`]);
    const commits = history.split('\n').map((l) => ({ sha: l.split('\t')[0]!, subject: l.split('\t')[1]! }));

    const result: DemoResult = { item, commits, builds, probes: harness.probes, ...(options.keep ? { dir } : {}) };
    ctx.out.log(renderDemo(result));
    if (options.keep) ctx.out.log(`\n  Kept for you to explore: ${repo}`);
    return result;
  } finally {
    if (!options.keep) removeDir(dir);
  }
}

function renderDemo({ item, commits, builds, probes }: DemoResult): string {
  const tests = ({ passed, failed }: TestCount): string => {
    const text = `${passed} passed, ${failed} failed`;
    return failed > 0 ? pc.red(text) : pc.green(text);
  };
  const short = (sha = ''): string => pc.cyan(sha.slice(0, 7));
  const step = (name: string, headline: string, lines: string[]): string =>
    [`  ${pc.bold(name.padEnd(8))}  ${headline}`, ...lines.map((l) => `            ${l}`)].join('\n');
  const [rejected, accepted] = item.reviews;
  const finding = rejected!.findings[0]!;
  const by = (model: string, family: string): string => `${model}, family "${family}"`;
  const author = item.authorFamilies[0]!;

  return [
    step('PLAN', item.title, ['3 acceptance checks, isolated worktree, branch ' + item.branch!]),
    step('BUILD', `${short(commits[0]!.sha)} ${commits[0]!.subject}`, [by('scripted-builder', author), `project tests   ${tests(builds[0]!)}`]),
    step('REVIEW', pc.bgRed(pc.white(pc.bold(' AI SAID NO '))), [
      `${by(rejected!.model, rejected!.family)}, on ${short(rejected!.sha)}`,
      `its own tests   ${tests(probes[0]!)}`,
      `${pc.red(finding.severity)}: ${finding.title} (${finding.file}:${finding.line})`,
      finding.evidence,
    ]),
    step('FIX', `${short(commits[1]!.sha)} ${commits[1]!.subject}`, [
      by('scripted-builder', author),
      `project tests   ${tests(builds[1]!)} (the finding is now a regression test)`,
    ]),
    step('REVIEW', pc.green(pc.bold('PASS')), [`${by(accepted!.model, accepted!.family)}, on ${short(accepted!.sha)}`, `its own tests   ${tests(probes[1]!)}`]),
    step('READY', pc.yellow('ready_for_approval'), [
      `reviews ${item.reviews.length} of 3, agent calls ${item.modelCalls} of 12, ${item.changedLines} changed lines`,
      'Nothing was merged. That decision is yours.',
    ]),
    pc.dim('\n  Try it on your own project: sfactory init'),
  ].join('\n\n');
}
