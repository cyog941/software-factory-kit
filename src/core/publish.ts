import { FactoryError } from '../util/errors.js';
import { failureText, type Exec, type ExecResult } from '../util/exec.js';
import { asString, parseJsonObject } from '../harnesses/support.js';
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

  /** Pushes exactly the reviewed commit (never forced) and opens the pull request once. */
  async publish(item: FactoryItem, base: string, body: string): Promise<{ number: number; url: string }> {
    const branch = item.branch!;
    await this.git.run(['push', 'origin', `${item.headSha}:refs/heads/${branch}`]);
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

  private async view(number: number): Promise<{ merged: boolean; mergeSha: string; head?: string; base?: string } | undefined> {
    const result = await this.gh(['pr', 'view', String(number), '--json', 'state,mergeCommit,headRefOid,baseRefName']);
    const data = result.code === 0 ? parseJsonObject(result.stdout) : undefined;
    if (!data) return undefined;
    const head = asString(data.headRefOid);
    const base = asString(data.baseRefName);
    const mergeSha = asString((data.mergeCommit as { oid?: unknown } | null | undefined)?.oid) ?? 'unknown';
    return { merged: data.state === 'MERGED', mergeSha, ...(head ? { head } : {}), ...(base ? { base } : {}) };
  }

  /** Undefined while the pull request is open. A merge of anything but the reviewed commit is a problem. */
  async mergeResult(number: number, sha: string, base: string): Promise<{ mergeSha: string } | { problem: string } | undefined> {
    const pr = await this.view(number);
    if (!pr?.merged) return undefined;
    if (pr.head === sha && pr.base === base) return { mergeSha: pr.mergeSha };
    return {
      problem: `Pull request ${number} was merged with commit ${pr.head?.slice(0, 12) ?? 'unknown'} into ${pr.base ?? 'an unknown branch'}, but the review covers commit ${sha.slice(0, 12)} for ${base}. Review what was added in a new item.`,
    };
  }

  /** Merges only the reviewed commit into the intended branch, then confirms exactly that. */
  async merge(number: number, sha: string, base: string): Promise<string> {
    const target = (await this.view(number))?.base;
    if (target !== base) throw new FactoryError(`Pull request ${number} targets ${target ?? 'an unknown branch'}, not ${base}. Nothing was merged.`);
    const result = await this.gh(['pr', 'merge', String(number), '--merge', '--match-head-commit', sha]);
    if (result.code !== 0) throw new FactoryError(`Could not merge pull request ${number}: ${failureText(result)}`);
    const merged = await this.mergeResult(number, sha, base);
    if (!merged) throw new FactoryError(`GitHub accepted the merge of pull request ${number} but has not confirmed it yet. Run again to check.`);
    if ('problem' in merged) throw new FactoryError(merged.problem);
    return merged.mergeSha;
  }
}
