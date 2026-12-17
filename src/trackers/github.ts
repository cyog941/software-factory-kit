import type { ItemState } from '../core/state.js';
import { FactoryError, messageOf } from '../util/errors.js';
import { failureText, type Exec } from '../util/exec.js';
import { requestJson } from './http.js';
import { STATE_TEXT, byPriority, type TrackerAdapter, type TrackerHealth, type WorkItem } from './types.js';

interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  html_url: string;
  labels: (string | { name?: string })[];
  pull_request?: unknown;
}

export interface GitHubOptions {
  repo: string;
  readyLabel: string;
  exec: Exec;
  fetch: typeof fetch;
  token?: string;
}

const PAGE = 100;
const ACTIVE = 'factory:active';
const REVIEW = 'factory:review';
const BLOCKED = 'factory:blocked';
const DONE = 'factory:done';

/**
 * GitHub Issues, driven by labels. Calls go through "gh api" when the GitHub CLI is signed in, and
 * through the REST API with GITHUB_TOKEN otherwise. Both transports use the same endpoints.
 */
export class GitHubIssuesAdapter implements TrackerAdapter {
  readonly name = 'github';
  private transport?: 'gh' | 'rest';

  constructor(private readonly options: GitHubOptions) {}

  private async pickTransport(): Promise<'gh' | 'rest'> {
    if (this.transport) return this.transport;
    const gh = await this.options.exec('gh', ['auth', 'status', '--hostname', 'github.com']);
    if (gh.code === 0) return (this.transport = 'gh');
    if (this.options.token) return (this.transport = 'rest');
    throw new FactoryError('GitHub is not connected. Run "gh auth login" or set GITHUB_TOKEN.');
  }

  private async api(method: string, path: string, body?: unknown): Promise<unknown> {
    if ((await this.pickTransport()) === 'rest') {
      return requestJson(this.options.fetch, 'GitHub', {
        method,
        url: `https://api.github.com/${path}`,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.options.token ?? ''}`,
          'User-Agent': 'software-factory',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        ...(body === undefined ? {} : { body }),
      });
    }
    const args = ['api', '--method', method, path, ...(body === undefined ? [] : ['--input', '-'])];
    const result = await this.options.exec('gh', args, body === undefined ? {} : { input: JSON.stringify(body) });
    if (result.code !== 0) throw new FactoryError(`GitHub ${method} ${path.split('?')[0]} failed: ${failureText(result)}`);
    return result.stdout.trim() === '' ? undefined : (JSON.parse(result.stdout) as unknown);
  }

  private issuePath(id: string, rest = ''): string {
    if (!/^\d+$/.test(id)) throw new FactoryError(`"${id}" is not a GitHub issue number.`);
    return `repos/${this.options.repo}/issues/${id}${rest}`;
  }

  private labels(issue: Issue): string[] {
    return issue.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? ''))).filter(Boolean);
  }

  private toItem(issue: Issue): WorkItem {
    const labels = this.labels(issue);
    const priority = Number(labels.map((l) => /^(?:priority:|p)([1-5])$/i.exec(l)?.[1]).find(Boolean) ?? 3);
    return { id: String(issue.number), title: issue.title, body: issue.body ?? '', labels, priority, url: issue.html_url };
  }

  private async issue(id: string): Promise<Issue> {
    return (await this.api('GET', this.issuePath(id))) as Issue;
  }

  /** Swaps the factory's own labels and leaves every other label alone. */
  private async setLabel(id: string, label: string): Promise<void> {
    const current = this.labels(await this.issue(id));
    const own = [this.options.readyLabel, ACTIVE, REVIEW, BLOCKED, DONE];
    if (!current.includes(label)) await this.api('POST', this.issuePath(id, '/labels'), { labels: [label] });
    for (const old of current.filter((l) => own.includes(l) && l !== label)) {
      await this.api('DELETE', this.issuePath(id, `/labels/${encodeURIComponent(old)}`));
    }
  }

  async check(online: boolean): Promise<TrackerHealth> {
    try {
      const via = (await this.pickTransport()) === 'gh' ? 'the gh CLI' : 'GITHUB_TOKEN';
      if (!online) return { ok: true, message: `${this.options.repo} through ${via} (not contacted)` };
      await this.api('GET', `repos/${this.options.repo}`);
      return { ok: true, message: `${this.options.repo} reachable through ${via}` };
    } catch (error) {
      return { ok: false, message: messageOf(error) };
    }
  }

  async listReady(): Promise<WorkItem[]> {
    const issues: Issue[] = [];
    for (let page = 1; ; page++) {
      const query = `labels=${encodeURIComponent(this.options.readyLabel)}&state=open&per_page=${PAGE}&page=${page}`;
      const batch = (await this.api('GET', `repos/${this.options.repo}/issues?${query}`)) as Issue[];
      issues.push(...batch);
      if (batch.length < PAGE) break;
    }
    // The issues endpoint also returns pull requests.
    return issues
      .filter((i) => !i.pull_request)
      .map((i) => this.toItem(i))
      .sort(byPriority);
  }

  async get(id: string): Promise<WorkItem | undefined> {
    return this.toItem(await this.issue(id));
  }

  async claim(id: string): Promise<boolean> {
    const issue = await this.issue(id);
    const labels = this.labels(issue);
    if (issue.state !== 'open' || labels.includes(ACTIVE)) return false;
    if (!labels.includes(this.options.readyLabel) && !labels.includes(BLOCKED)) return false;
    await this.setLabel(id, ACTIVE);
    return this.labels(await this.issue(id)).includes(ACTIVE);
  }

  async updateStatus(id: string, state: ItemState): Promise<void> {
    await this.setLabel(id, ['reviewing', 'visual_qa', 'ready_for_approval'].includes(state) ? REVIEW : ACTIVE);
    if (state === 'ready_for_approval') await this.comment(id, `Software Factory: ${STATE_TEXT[state]}.`);
  }

  async comment(id: string, body: string): Promise<void> {
    await this.api('POST', this.issuePath(id, '/comments'), { body });
  }

  async complete(id: string, summary: string): Promise<void> {
    await this.comment(id, `Software Factory: completed. ${summary}`);
    await this.setLabel(id, DONE);
    await this.api('PATCH', this.issuePath(id), { state: 'closed', state_reason: 'completed' });
  }

  async block(id: string, reason: string): Promise<void> {
    await this.comment(id, `Software Factory: blocked. ${reason}`);
    await this.setLabel(id, BLOCKED);
  }
}
