import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Git } from '../src/core/git.js';
import { exists, git, read, tempRepo, testContext, write } from './helpers/fakes.js';

const setup = () => {
  const root = tempRepo({ 'a.txt': 'one\n' });
  return { root, repo: new Git(testContext().exec, root), dir: path.join(root, '.factory', 'worktrees', 'x') };
};

/** A branch with one commit that changes a.txt. */
async function branch({ repo, dir }: ReturnType<typeof setup>, text = 'two\n'): Promise<string> {
  await repo.addWorktree(dir, 'factory/x', 'main');
  write(dir, { 'a.txt': text });
  expect(await repo.commitAll(dir, 'feat: change')).toBe(true);
  return repo.head(dir);
}

describe('worktrees', () => {
  it('creates an isolated checkout once, invisible to the main one', async () => {
    const s = setup();
    expect(await s.repo.addWorktree(s.dir, 'factory/x', 'main')).toBe(s.dir);
    expect(await s.repo.addWorktree(s.dir, 'factory/x', 'main')).toBe(s.dir);
    expect(git(s.root, ['status', '--porcelain'])).toBe('');
    expect(read(s.root, '.git', 'info', 'exclude').match(/\.factory\//g)).toHaveLength(1);
    write(s.dir, { '.factory/prompts/builder.md': 'secret plan' });
    expect(await s.repo.isClean(s.dir)).toBe(true);
    expect(await s.repo.commitAll(s.dir, 'nothing')).toBe(false);
  });

  it('refuses a folder that is not its own', async () => {
    const s = setup();
    write(s.dir, { 'file.txt': 'mine' });
    await expect(s.repo.addWorktree(s.dir, 'factory/x', 'main')).rejects.toThrow(/already exists/);
    expect(read(s.dir, 'file.txt')).toBe('mine');
  });

  it('keeps a checkout with uncommitted work', async () => {
    const s = setup();
    await branch(s);
    write(s.dir, { 'a.txt': 'unsaved\n' });
    expect(await s.repo.removeWorktree(s.dir)).toBe(false);
    git(s.dir, ['checkout', '--', 'a.txt']);
    expect(await s.repo.removeWorktree(s.dir)).toBe(true);
    expect(await s.repo.revision('refs/heads/factory/x')).toBeTruthy();
  });

  it('measures a change', async () => {
    const s = setup();
    const sha = await branch(s);
    expect(await s.repo.changes('main', sha)).toEqual({ files: ['a.txt'], lines: 2 });
    expect(await s.repo.isAncestor('main', sha)).toBe(true);
    expect(await s.repo.isAncestor(sha, 'main')).toBe(false);
  });
});

describe('merging', () => {
  const options = (s: ReturnType<typeof setup>, sha: string) => ({ base: 'main', sha, message: 'Merge x', scratch: path.join(s.root, '.factory', 'merge') });

  it('updates the checked-out base branch with a merge commit', async () => {
    const s = setup();
    const sha = await branch(s);
    const merge = await s.repo.merge(options(s, sha));
    expect(git(s.root, ['rev-parse', 'main'])).toBe(merge);
    expect(git(s.root, ['rev-parse', 'main^2'])).toBe(sha);
    expect(read(s.root, 'a.txt')).toBe('two\n');
    expect(exists(s.root, '.factory', 'merge')).toBe(false);
  });

  it('works when the base branch is not checked out', async () => {
    const s = setup();
    const sha = await branch(s);
    git(s.root, ['checkout', '--quiet', '-b', 'other']);
    const merge = await s.repo.merge(options(s, sha));
    expect(git(s.root, ['rev-parse', 'main'])).toBe(merge);
    expect(read(s.root, 'a.txt')).toBe('one\n');
  });

  it('changes nothing on a conflict, a failed check or unsaved local work', async () => {
    const s = setup();
    const sha = await branch(s);
    const before = git(s.root, ['rev-parse', 'main']);
    await expect(s.repo.merge({ ...options(s, sha), verify: async () => 'tests fail' })).rejects.toThrow('tests fail');
    write(s.root, { 'a.txt': 'unsaved\n' });
    await expect(s.repo.merge(options(s, sha))).rejects.toThrow(/git merge failed/);
    expect(read(s.root, 'a.txt')).toBe('unsaved\n');
    expect(git(s.root, ['rev-parse', 'main'])).toBe(before);

    git(s.root, ['commit', '--quiet', '--all', '--message', 'fix: conflicting']);
    await expect(s.repo.merge(options(s, sha))).rejects.toThrow(/Merging into main failed/);
    expect(exists(s.root, '.factory', 'merge')).toBe(false);
    expect(git(s.root, ['status', '--porcelain'])).toBe('');
  });
});
