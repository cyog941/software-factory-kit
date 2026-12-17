import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readTap, runDemo } from '../src/commands/demo.js';
import { exists, git, read, testContext } from './helpers/fakes.js';

describe('sfactory demo', () => {
  it('runs the complete line: build, an independent NO, a fix, then waits for a person', async () => {
    const ctx = testContext();
    const { item, commits, builds, probes, dir } = await runDemo(ctx, { keep: true });
    try {
      expect(item.history.map((h) => h.to)).toEqual(['planning', 'building', 'reviewing', 'building', 'reviewing', 'ready_for_approval']);
      expect(item.reviews.map((r) => r.verdict)).toEqual(['REVISE', 'PASS']);
      expect(item.reviews.every((r) => !item.authorFamilies.includes(r.family))).toBe(true);
      expect(item.approval).toBeUndefined();

      // The first build passed its own tests and still had a bug that only the reviewer found.
      expect(builds).toEqual([{ passed: 2, failed: 0 }, { passed: 3, failed: 0 }]);
      expect(probes).toEqual([{ passed: 1, failed: 1 }, { passed: 2, failed: 0 }]);
      expect(item.reviews[0]!.findings[0]!.evidence).toContain('expected 1 stored record, found 2');

      // Real commits, on a real branch, and main is untouched.
      const repo = path.join(dir!, 'project');
      expect(commits).toHaveLength(2);
      expect(git(repo, ['rev-parse', item.branch!])).toBe(commits[1]!.sha);
      expect(item.reviews.map((r) => r.sha)).toEqual(commits.map((c) => c.sha));
      expect(git(repo, ['log', '--format=%s', 'main'])).toBe('chore: starting point');
      expect(exists(repo, 'save-form.js')).toBe(false);
      expect(read(item.worktree!, 'save-form.test.js')).toContain('a retry never creates a second record');
    } finally {
      fs.rmSync(dir!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
    for (const text of ['AI SAID NO', 'PASS', 'ready_for_approval', 'Nothing was merged']) expect(ctx.text()).toContain(text);
  });

  it('cleans up after itself', async () => {
    const dirs = () => fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith('sfactory-demo-'));
    const before = dirs();
    expect((await runDemo(testContext())).dir).toBeUndefined();
    expect(dirs().filter((d) => !before.includes(d))).toEqual([]);
  });

  it('reads test summaries', () => {
    expect(readTap('  expected: 1\n  actual: 2\n# pass 3\n# fail 1\n')).toEqual({ passed: 3, failed: 1, expected: '1', actual: '2' });
    expect(readTap('')).toEqual({ passed: 0, failed: 0 });
  });
});
