import { FactoryError } from '../util/errors.js';
import { failureText, type Exec, type ExecResult } from '../util/exec.js';
import { parseJsonObject } from '../harnesses/support.js';
import type { Git } from './git.js';
import type { FactoryItem } from './state.js';

export type PrChecks = 'passed' | 'pending' | 'failed' | 'none';

/** The release role: the only code that pushes a branch, opens a pull request or merges one. */
export class Publisher {
  constructor(
    private readonly exec: Exec,
    private readonly git: Git,
  ) {}

  private gh(args: string[], input?: string): Promise<ExecResult> {
    return this.exec('gh', args, { cwd: this.git.root, ...(input === undefined ? {} : { input }) });
  }

  async hasRemote(): Promise<boolean> {
    return (await this.git.try(['remote', 'get-url', 'origin'])) !== undefined;
  }

  /** Pushes the branch (never forced) and opens the pull request once. */
  async publish(item: FactoryItem, base: string, body: string): Promise<{ number: number; url: string }> {
    const branch = item.branch!;
    await this.git.run(['push', '--set-upstream', 'origin', branch]);
    if (item.pr) return item.pr;
    const result = await this.gh(['pr', 'create', '--base', base, '--head', branch, '--title', item.title, '--body-file', '-'], body);
    if (result.code !== 0) throw new FactoryError(`Could not open a pull request: ${failureText(result)}`);
    const match = /https:\/\/\S+\/pull\/(\d+)/.exec(result.stdout);
    if (!match) throw new FactoryError('gh did not return the address of the new pull request.');
    return { number: Number(match[1]), url: match[0] };
  }

  async checks(number: number): Promise<PrChecks> {
    const result = await this.gh(['pr', 'checks', String(number)]);
    if (result.code === 0) return 'passed';
    if (result.code === 8) return 'pending';
    return /no (required )?checks reported/i.test(result.stderr) ? 'none' : 'failed';
  }

  /** Merge commit of the pull request, or undefined while it is open. */
  async mergedSha(number: number): Promise<string | undefined> {
    const result = await this.gh(['pr', 'view', String(number), '--json', 'state,mergeCommit']);
    const data = result.code === 0 ? parseJsonObject(result.stdout) : undefined;
    if (data?.state !== 'MERGED') return undefined;
    return (data.mergeCommit as { oid?: string } | null)?.oid ?? 'unknown';
  }

  /** Merges only if the pull request still points at the reviewed commit, then confirms it. */
  async merge(number: number, sha: string): Promise<string> {
    const result = await this.gh(['pr', 'merge', String(number), '--merge', '--match-head-commit', sha]);
    if (result.code !== 0) throw new FactoryError(`Could not merge pull request ${number}: ${failureText(result)}`);
    const merged = await this.mergedSha(number);
    if (!merged) throw new FactoryError(`GitHub accepted the merge of pull request ${number} but has not confirmed it yet. Run again to check.`);
    return merged;
  }
}
