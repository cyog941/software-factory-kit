import type { ItemState } from '../core/state.js';
import { FactoryError, messageOf } from '../util/errors.js';
import { requestJson } from './http.js';
import { STATE_TEXT, byPriority, type TrackerAdapter, type TrackerHealth, type WorkItem } from './types.js';

export interface JiraOptions {
  project?: string;
  jql?: string;
  readyLabel: string;
  states: { active: string; review: string; done: string; blocked: string };
  baseUrl?: string;
  email?: string;
  apiToken?: string;
  fetch: typeof fetch;
}

interface AdfNode {
  type: string;
  text?: string;
  content?: AdfNode[];
}

interface JiraIssue {
  key: string;
  fields: {
    summary: string;
    description: AdfNode | string | null;
    labels: string[];
    priority: { name: string } | null;
    status: { name: string; statusCategory: { key: string } };
  };
}

const FIELDS = ['summary', 'description', 'labels', 'priority', 'status'];
const PRIORITIES: Record<string, number> = { highest: 1, high: 2, medium: 3, low: 4, lowest: 5 };
const BLOCKED_LABEL = 'factory:blocked';

/** Atlassian Document Format to readable Markdown-like text. */
export function adfToText(node: AdfNode | string | null | undefined): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(adfToText);
  switch (node.type) {
    case 'heading':
      return `## ${inner.join('')}\n\n`;
    case 'paragraph':
      return `${inner.join('')}\n\n`;
    case 'listItem':
      return `- ${inner.join('').trim()}\n`;
    case 'bulletList':
    case 'orderedList':
    case 'codeBlock':
      return `${inner.join('')}\n`;
    default:
      return inner.join('');
  }
}

const textToAdf = (text: string) => ({
  type: 'doc',
  version: 1,
  content: text
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })),
});

const jqlString = (value: string): string => `"${value.replace(/[\\"]/g, '\\$&')}"`;

/** Jira Cloud through REST v3. Which issues are ready is decided by a JQL query. */
export class JiraAdapter implements TrackerAdapter {
  readonly name = 'jira';

  constructor(private readonly options: JiraOptions) {}

  private missing(): string[] {
    const { baseUrl, email, apiToken } = this.options;
    return Object.entries({ JIRA_BASE_URL: baseUrl, JIRA_EMAIL: email, JIRA_API_TOKEN: apiToken })
      .filter(([, value]) => !value)
      .map(([name]) => name);
  }

  private site(): string {
    const missing = this.missing();
    if (missing.length > 0) throw new FactoryError(`Jira is not connected. Set ${missing.join(', ')}.`);
    const url = URL.canParse(this.options.baseUrl!) ? new URL(this.options.baseUrl!) : undefined;
    // Basic credentials must never travel over plain HTTP.
    if (url?.protocol !== 'https:') throw new FactoryError('JIRA_BASE_URL must be an https address, for example https://your-site.atlassian.net.');
    return url.href.replace(/\/+$/, '');
  }

  private async api(method: string, path: string, body?: unknown): Promise<unknown> {
    const credentials = Buffer.from(`${this.options.email}:${this.options.apiToken}`).toString('base64');
    return requestJson(this.options.fetch, 'Jira', {
      method,
      url: `${this.site()}/rest/api/3/${path}`,
      headers: { Authorization: `Basic ${credentials}` },
      ...(body === undefined ? {} : { body }),
    });
  }

  private get jql(): string {
    const { jql, project, readyLabel } = this.options;
    return (
      jql ??
      `project = ${jqlString(project ?? '')} AND labels = ${jqlString(readyLabel)} AND statusCategory = "To Do" ORDER BY priority DESC, created ASC`
    );
  }

  private async issue(id: string): Promise<JiraIssue> {
    return (await this.api('GET', `issue/${encodeURIComponent(id)}?fields=${FIELDS.join(',')}`)) as JiraIssue;
  }

  private toItem(issue: JiraIssue): WorkItem {
    return {
      id: issue.key,
      title: issue.fields.summary,
      body: adfToText(issue.fields.description).trim(),
      labels: issue.fields.labels,
      priority: PRIORITIES[issue.fields.priority?.name.toLowerCase() ?? ''] ?? 3,
      url: `${this.site()}/browse/${issue.key}`,
    };
  }

  /** Follows the workflow: only transitions Jira offers for this issue right now are possible. */
  private async moveTo(id: string, status: string): Promise<boolean> {
    const same = (name: string): boolean => name.toLowerCase() === status.toLowerCase();
    if (same((await this.issue(id)).fields.status.name)) return true;
    const path = `issue/${encodeURIComponent(id)}/transitions`;
    const { transitions } = (await this.api('GET', path)) as { transitions: { id: string; to: { name: string } }[] };
    const found = transitions.find((t) => same(t.to.name));
    if (!found) return false;
    await this.api('POST', path, { transition: { id: found.id } });
    return true;
  }

  private async changeLabels(id: string, changes: { add?: string; remove?: string }[]): Promise<void> {
    await this.api('PUT', `issue/${encodeURIComponent(id)}`, { update: { labels: changes } });
  }

  async check(online: boolean): Promise<TrackerHealth> {
    const missing = this.missing();
    if (missing.length > 0) return { ok: false, message: `not set: ${missing.join(', ')}` };
    try {
      const site = this.site();
      if (!online) return { ok: true, message: `${site}, credentials are set (not contacted)` };
      await this.api('GET', 'myself');
      return { ok: true, message: `${site} reachable` };
    } catch (error) {
      return { ok: false, message: messageOf(error) };
    }
  }

  async listReady(): Promise<WorkItem[]> {
    const items: WorkItem[] = [];
    let nextPageToken: string | undefined;
    do {
      const page = (await this.api('POST', 'search/jql', {
        jql: this.jql,
        fields: FIELDS,
        maxResults: 50,
        ...(nextPageToken ? { nextPageToken } : {}),
      })) as { issues: JiraIssue[]; nextPageToken?: string };
      items.push(...page.issues.map((i) => this.toItem(i)));
      nextPageToken = page.nextPageToken;
    } while (nextPageToken);
    return items.sort(byPriority);
  }

  async get(id: string): Promise<WorkItem | undefined> {
    return this.toItem(await this.issue(id));
  }

  async claim(id: string): Promise<boolean> {
    const { active, blocked } = this.options.states;
    const { status, labels } = (await this.issue(id)).fields;
    const wasBlocked = labels.includes(BLOCKED_LABEL) || status.name.toLowerCase() === blocked.toLowerCase();
    if (status.statusCategory.key !== 'new' && !wasBlocked) return false;
    if (!(await this.moveTo(id, active))) throw new FactoryError(`Jira offers no transition from "${status.name}" to "${active}" for ${id}.`);
    if (labels.includes(BLOCKED_LABEL)) await this.changeLabels(id, [{ remove: BLOCKED_LABEL }]);
    return (await this.issue(id)).fields.status.name.toLowerCase() === active.toLowerCase();
  }

  async updateStatus(id: string, state: ItemState): Promise<void> {
    const { active, review } = this.options.states;
    const inReview = ['reviewing', 'visual_qa', 'ready_for_approval'].includes(state);
    // Not every workflow has a review column; staying in the active one is fine.
    await this.moveTo(id, inReview ? review : active);
    if (state === 'ready_for_approval') await this.comment(id, `Software Factory: ${STATE_TEXT[state]}.`);
  }

  async comment(id: string, body: string): Promise<void> {
    await this.api('POST', `issue/${encodeURIComponent(id)}/comment`, { body: textToAdf(body) });
  }

  async complete(id: string, summary: string): Promise<void> {
    await this.comment(id, `Software Factory: completed. ${summary}`);
    const { done } = this.options.states;
    if (!(await this.moveTo(id, done))) throw new FactoryError(`Jira offers no transition to "${done}" for ${id}.`);
  }

  async block(id: string, reason: string): Promise<void> {
    await this.comment(id, `Software Factory: blocked. ${reason}`);
    await this.changeLabels(id, [{ add: BLOCKED_LABEL }, { remove: this.options.readyLabel }]);
    await this.moveTo(id, this.options.states.blocked);
  }
}
