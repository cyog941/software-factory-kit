import path from 'node:path';
import type { FactoryConfig } from '../../src/config/factory-schema.js';
import type { Context } from '../../src/context.js';
import { Coordinator } from '../../src/core/coordinator.js';
import type { DispatchRequest, DispatchResult, HarnessAdapter, Role } from '../../src/harnesses/types.js';
import { LocalSpecsAdapter } from '../../src/trackers/local.js';
import { NOW, factoryConfig, git, png, preset, tempRepo, testContext, write, type TestContext } from './fakes.js';

export type Step = (request: DispatchRequest) => Partial<DispatchResult>;

/** A builder that writes these files and leaves them uncommitted, as many agents do. */
export const builds = (files: Record<string, string>, answer: Partial<DispatchResult> = {}): Step => ({ cwd }) => {
  write(cwd, files);
  return answer;
};

/** A harness whose agents follow a script. Without one, builders write a file and judges say PASS. */
export class FakeHarness implements HarnessAdapter {
  mode: HarnessAdapter['mode'] = 'standalone';
  managesWorktrees = false;
  readonly calls: DispatchRequest[] = [];
  readonly steps: Partial<Record<Role, Step[]>> = {};
  private builds = 0;

  detect = async () => ({ ok: true, message: 'fake' });
  installSkills = () => [];

  roles(): Role[] {
    return this.calls.map((c) => c.role);
  }

  async dispatch(request: DispatchRequest): Promise<DispatchResult> {
    this.calls.push(request);
    const step = this.steps[request.role]?.shift() ?? this.defaults[request.role];
    return { status: 'completed', reply: 'ok', ...step(request) };
  }

  private defaults: Record<Role, Step> = {
    architect: () => ({ reply: '1. Do the work.' }),
    builder: (r) => builds({ 'work.txt': `version ${++this.builds}\n` })(r),
    reviewer: (r) => verdict('PASS')(r),
    'visual-reviewer': (r) => {
      captures(r);
      return verdict('PASS')(r);
    },
  };
}

export const finding = (title = 'Duplicate record', category = 'duplicate-write') => ({ severity: 'major', title, evidence: 'expected 1, found 2', category });

/** A judge's answer about the commit that is really checked out. */
export const verdict = (decision: 'PASS' | 'REVISE' | 'BLOCKED', findings: unknown[] = decision === 'REVISE' ? [finding()] : []): Step => (request) => ({
  output: { verdict: decision, reviewed_sha: git(request.cwd, ['rev-parse', 'HEAD']), summary: `${decision}.`, findings },
});

/** Leaves the evidence that the capture script would write, in the folder that the prompt names. */
export function captures(request: DispatchRequest, overrides: Record<string, unknown> = {}, skipFile = false): void {
  const dir = /--out "([^"]+)"/.exec(request.prompt)![1]!;
  const shots = ['1440x900', '390x844'].map((viewport) => ({ viewport, step: 'Home', file: `${viewport}-01-home.png` }));
  const manifest = { version: 1, status: 'captured', commit: git(request.cwd, ['rev-parse', 'HEAD']), dirty: false, shots, failures: [], ...overrides };
  write(dir, { 'capture.json': JSON.stringify(manifest), ...(skipFile ? {} : Object.fromEntries(shots.map((s) => [s.file, png(...(s.viewport.split('x').map(Number) as [number, number]))]))) });
}

export interface FakePr {
  state: 'OPEN' | 'MERGED';
  headRefOid: string;
  baseRefName: string;
  mergeCommit: { oid: string } | null;
  /** Exit code and message of "gh pr checks". */
  checks: { code: number; stderr: string };
  calls: string[][];
  /** Body sent to "gh pr create". */
  body?: string;
}

/** A GitHub with one pull request. Pushing moves its head, as the real one does. */
export function fakePr(overrides: Partial<FakePr> = {}): { pr: FakePr; exec: (ctx: TestContext) => Context['exec'] } {
  const pr: FakePr = { state: 'OPEN', headRefOid: '', baseRefName: 'main', mergeCommit: null, checks: { code: 0, stderr: '' }, calls: [], ...overrides };
  const exec = ({ exec: real }: TestContext): Context['exec'] => async (command, args, options) => {
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (command === 'git' && args[0] === 'push') {
      pr.calls.push([...args]);
      pr.headRefOid = args.at(-1)!.split(':')[0]!;
      return ok();
    }
    if (command !== 'gh') return real(command, args, options);
    pr.calls.push([...args]);
    if (args[1] === 'create') {
      pr.body = options?.input;
      return ok('https://github.com/o/r/pull/5\n');
    }
    if (args[1] === 'checks') return { ...ok(), ...pr.checks };
    if (args[1] === 'merge') Object.assign(pr, { state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } });
    const { state, headRefOid, baseRefName, mergeCommit } = pr;
    return ok(JSON.stringify({ state, headRefOid, baseRefName, mergeCommit }));
  };
  return { pr, exec };
}

export interface Line {
  root: string;
  ctx: TestContext;
  harness: FakeHarness;
  tracker: LocalSpecsAdapter;
  /** A new coordinator, as after a restart. */
  coordinator: (overrides?: Record<string, unknown>) => Coordinator;
}

const node = (code: string): string[] => [process.execPath, '-e', code];
export const CHECKS: FactoryConfig['checks']['required'] = { test: node("require('fs').accessSync('work.txt')") };

export function line(options: { specs?: Record<string, string>; config?: Record<string, unknown>; exec?: (ctx: TestContext) => Context['exec'] } = {}): Line {
  const root = tempRepo({ 'README.md': '# Sample\n', '.gitignore': 'specs/\n' });
  write(root, Object.fromEntries(['inbox', 'active', 'completed', 'blocked'].map((f) => [`specs/${f}/.gitkeep`, ''])));
  for (const [id, text] of Object.entries(options.specs ?? { a: '# Add a thing\n\nMake it work.\n' })) write(root, { [`specs/inbox/${id}.md`]: text });
  const ctx = testContext({ cwd: root });
  if (options.exec) ctx.exec = options.exec(ctx);
  const harness = new FakeHarness();
  const tracker = new LocalSpecsAdapter(path.join(root, 'specs'), () => NOW, root);
  const coordinator = (overrides: Record<string, unknown> = {}): Coordinator =>
    new Coordinator({
      ctx,
      root,
      config: factoryConfig({
        harness: { mode: 'standalone', enabled: ['claude', 'codex', 'antigravity'] },
        models: { tier: 'pro' },
        checks: { required: CHECKS },
        ...options.config,
        ...overrides,
      }),
      models: preset,
      tracker,
      harness,
    });
  return { root, ctx, harness, tracker, coordinator };
}
