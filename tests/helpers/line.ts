import path from 'node:path';
import type { FactoryConfig } from '../../src/config/factory-schema.js';
import type { Context } from '../../src/context.js';
import { Coordinator } from '../../src/core/coordinator.js';
import type { DispatchRequest, DispatchResult, HarnessAdapter, Role } from '../../src/harnesses/types.js';
import { LocalSpecsAdapter } from '../../src/trackers/local.js';
import { NOW, factoryConfig, git, preset, tempRepo, testContext, write, type TestContext } from './fakes.js';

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
    'visual-reviewer': (r) => verdict('PASS')(r),
  };
}

export const finding = (title = 'Duplicate record', category = 'duplicate-write') => ({ severity: 'major', title, evidence: 'expected 1, found 2', category });

/** A judge's answer about the commit that is really checked out. */
export const verdict = (decision: 'PASS' | 'REVISE' | 'BLOCKED', findings: unknown[] = decision === 'REVISE' ? [finding()] : []): Step => (request) => ({
  output: { verdict: decision, reviewed_sha: git(request.cwd, ['rev-parse', 'HEAD']), summary: `${decision}.`, findings },
});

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
  const tracker = new LocalSpecsAdapter(path.join(root, 'specs'), () => NOW);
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
