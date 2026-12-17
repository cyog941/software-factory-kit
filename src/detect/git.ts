import type { Exec } from '../util/exec.js';

export interface GitInfo {
  isRepo: boolean;
  root?: string;
  remoteUrl?: string;
  /** owner/name when the remote is hosted on GitHub. */
  githubRepo?: string;
  baseBranch: string;
}

export function parseGitHubRepo(remoteUrl: string): string | undefined {
  const match = /github\.com(?::\d+)?[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim());
  return match ? `${match[1]}/${match[2]}` : undefined;
}

export async function detectGit(exec: Exec, cwd: string): Promise<GitInfo> {
  const git = async (...args: string[]): Promise<string | undefined> => {
    const result = await exec('git', args, { cwd });
    return result.code === 0 ? result.stdout.trim() : undefined;
  };
  const root = await git('rev-parse', '--show-toplevel');
  if (!root) return { isRepo: false, baseBranch: 'main' };

  const remoteUrl = await git('remote', 'get-url', 'origin');
  const remoteHead = await git('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
  let baseBranch = remoteHead?.replace(/^origin\//, '');
  for (const candidate of ['main', 'master']) {
    if (baseBranch) break;
    if ((await git('rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`)) !== undefined) baseBranch = candidate;
  }
  // A repository without commits has no branch refs yet, only a symbolic HEAD.
  baseBranch ||= (await git('symbolic-ref', '--quiet', '--short', 'HEAD')) || 'main';
  const githubRepo = remoteUrl ? parseGitHubRepo(remoteUrl) : undefined;
  return { isRepo: true, root, baseBranch, ...(remoteUrl ? { remoteUrl } : {}), ...(githubRepo ? { githubRepo } : {}) };
}
