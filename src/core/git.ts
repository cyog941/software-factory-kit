import fs from 'node:fs';
import path from 'node:path';
import { FactoryError } from '../util/errors.js';
import { failureText, type Exec } from '../util/exec.js';
import { removeDir } from '../util/fs.js';

export interface WorktreeEntry {
  path: string;
  branch?: string;
}

/** The git operations the factory needs. None of them force-push, reset or delete branches. */
export class Git {
  constructor(
    private readonly exec: Exec,
    readonly root: string,
  ) {}

  async run(args: string[], cwd = this.root): Promise<string> {
    const result = await this.exec('git', args, { cwd });
    if (result.code !== 0) throw new FactoryError(`git ${args[0]} failed: ${failureText(result)}`);
    return result.stdout.trim();
  }

  async try(args: string[], cwd = this.root): Promise<string | undefined> {
    const result = await this.exec('git', args, { cwd });
    return result.code === 0 ? result.stdout.trim() : undefined;
  }

  head(cwd = this.root): Promise<string> {
    return this.run(['rev-parse', 'HEAD'], cwd);
  }

  revision(ref: string): Promise<string | undefined> {
    return this.try(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  }

  isClean(cwd: string): Promise<boolean> {
    return this.run(['status', '--porcelain'], cwd).then((out) => out === '');
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    return (await this.try(['merge-base', '--is-ancestor', ancestor, descendant])) !== undefined;
  }

  /** Commits whatever an agent left uncommitted, so the candidate is always a real revision. */
  async commitAll(cwd: string, message: string): Promise<boolean> {
    if (await this.isClean(cwd)) return false;
    await this.run(['add', '--all'], cwd);
    await this.run(['commit', '--message', message], cwd);
    return true;
  }

  async changes(base: string, head: string): Promise<{ files: string[]; lines: number }> {
    const out = await this.run(['diff', '--numstat', '--no-renames', `${base}...${head}`]);
    const rows = out.split('\n').filter(Boolean).map((line) => line.split('\t'));
    return {
      files: rows.map((r) => r.slice(2).join('\t')),
      // Binary files report "-" instead of a count.
      lines: rows.reduce((sum, [added, removed]) => sum + (Number(added) || 0) + (Number(removed) || 0), 0),
    };
  }

  async worktrees(): Promise<WorktreeEntry[]> {
    const out = await this.run(['worktree', 'list', '--porcelain']);
    return out.split(/\r?\n\r?\n/).flatMap((block) => {
      const dir = /^worktree (.+)$/m.exec(block)?.[1];
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
      return dir ? [{ path: path.normalize(dir.trim()), ...(branch ? { branch: branch.trim() } : {}) }] : [];
    });
  }

  async findWorktree(branch: string): Promise<string | undefined> {
    return (await this.worktrees()).find((w) => w.branch === branch)?.path;
  }

  /**
   * Keeps .factory/ invisible to git in every worktree without touching tracked files: prompts and
   * worktrees must never end up in a commit even if .gitignore was not updated.
   */
  async excludeFactoryDir(): Promise<void> {
    const file = path.resolve(this.root, await this.run(['rev-parse', '--git-path', 'info/exclude']));
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (/^\/?\.factory\/?$/m.test(current)) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${current === '' || current.endsWith('\n') ? '' : '\n'}.factory/\n`);
  }

  /** Creates (or finds) the isolated checkout of a branch. */
  async addWorktree(dir: string, branch: string, base: string): Promise<string> {
    await this.excludeFactoryDir();
    const existing = await this.findWorktree(branch);
    if (existing && fs.existsSync(existing)) return existing;
    await this.run(['worktree', 'prune']);
    if (fs.existsSync(dir)) throw new FactoryError(`${dir} already exists and is not the worktree of ${branch}. Move it away and retry.`);
    const known = await this.revision(`refs/heads/${branch}`);
    await this.run(['worktree', 'add', ...(known ? [dir, branch] : ['-b', branch, dir, base])]);
    return dir;
  }

  /** Removes a checkout only if it holds no uncommitted work. The branch always stays. */
  async removeWorktree(dir: string): Promise<boolean> {
    return (await this.try(['worktree', 'remove', dir])) !== undefined;
  }

  /**
   * Merges a branch into base with a merge commit. The merge happens in a temporary checkout and
   * base only moves after it (and the optional verification) succeeded, so a conflict or a failed
   * check never disturbs the user's working copy.
   */
  async merge(options: {
    base: string;
    sha: string;
    message: string;
    scratch: string;
    verify?: (cwd: string) => Promise<string | undefined>;
  }): Promise<string> {
    const { base, sha, message, scratch, verify } = options;
    const baseSha = await this.revision(`refs/heads/${base}`);
    if (!baseSha) throw new FactoryError(`Branch ${base} does not exist.`);
    const checkout = await this.findWorktree(base);
    await this.run(['worktree', 'prune']);
    await this.run(['worktree', 'add', '--detach', scratch, baseSha]);
    try {
      const merged = await this.exec('git', ['merge', '--no-ff', '--message', message, sha], { cwd: scratch });
      if (merged.code !== 0) throw new FactoryError(`Merging into ${base} failed: ${failureText(merged)}. Rebuild the item on the current ${base}.`);
      const problem = await verify?.(scratch);
      if (problem) throw new FactoryError(problem);
      const mergeSha = await this.head(scratch);
      if (checkout) await this.run(['merge', '--ff-only', mergeSha], checkout);
      else await this.run(['update-ref', `refs/heads/${base}`, mergeSha, baseSha]);
      return mergeSha;
    } finally {
      await this.try(['worktree', 'remove', '--force', scratch]);
      if (fs.existsSync(scratch)) removeDir(scratch);
      await this.try(['worktree', 'prune']);
    }
  }
}
