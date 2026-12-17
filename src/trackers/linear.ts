import type { ItemState } from '../core/state.js';
import { FactoryError, messageOf } from '../util/errors.js';
import { requestJson } from './http.js';
import { STATE_TEXT, byPriority, type TrackerAdapter, type TrackerHealth, type WorkItem } from './types.js';

export interface LinearOptions {
  team: string;
  readyLabel: string;
  states: { review: string; blocked: string };
  apiKey?: string;
  fetch: typeof fetch;
}

interface WorkflowState {
  id: string;
  name: string;
  type: string;
  position: number;
}

interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  priority: number;
  url: string;
  state: { name: string; type: string };
  labels: { nodes: { id: string; name: string }[] };
}

interface IssuePage {
  issues: { nodes: LinearIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
}

const ISSUE_FIELDS = 'id identifier title description priority url state { name type } labels { nodes { id name } }';
const CLOSED = ['completed', 'canceled'];

/** Linear through its GraphQL API. Ready items carry the ready label and have not been started. */
export class LinearAdapter implements TrackerAdapter {
  readonly name = 'linear';
  private states?: WorkflowState[];

  constructor(private readonly options: LinearOptions) {}

  private async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    if (!this.options.apiKey) throw new FactoryError('Linear is not connected. Set LINEAR_API_KEY.');
    const response = (await requestJson(this.options.fetch, 'Linear', {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      headers: { Authorization: this.options.apiKey },
      body: { query, variables },
    })) as { data?: T; errors?: { message: string }[] };
    if (response.errors?.length || !response.data) {
      throw new FactoryError(`Linear refused the request: ${response.errors?.map((e) => e.message).join('; ') ?? 'no data'}`);
    }
    return response.data;
  }

  private async mutate(name: string, query: string, variables: Record<string, unknown>): Promise<void> {
    const data = await this.query<Record<string, { success: boolean }>>(query, variables);
    if (!data[name]?.success) throw new FactoryError(`Linear did not confirm ${name}.`);
  }

  private async issue(id: string): Promise<LinearIssue> {
    const { issue } = await this.query<{ issue: LinearIssue | null }>(`query Issue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`, { id });
    if (!issue) throw new FactoryError(`Linear has no issue ${id}.`);
    return issue;
  }

  private async workflowStates(): Promise<WorkflowState[]> {
    if (!this.states) {
      const { workflowStates } = await this.query<{ workflowStates: { nodes: WorkflowState[] } }>(
        'query States($team: String!) { workflowStates(first: 100, filter: { team: { key: { eq: $team } } }) { nodes { id name type position } } }',
        { team: this.options.team },
      );
      this.states = workflowStates.nodes.sort((a, b) => a.position - b.position);
    }
    return this.states;
  }

  /** Moves to the state with this name, or else to the first state of this type. */
  private async moveTo(issue: LinearIssue, match: { name?: string; type?: string }): Promise<boolean> {
    const states = await this.workflowStates();
    const target =
      states.find((s) => match.name !== undefined && s.name.toLowerCase() === match.name.toLowerCase()) ??
      states.find((s) => match.type !== undefined && s.type === match.type);
    if (!target) return false;
    if (issue.state.name === target.name) return true;
    await this.mutate(
      'issueUpdate',
      'mutation Move($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }',
      { id: issue.id, stateId: target.id },
    );
    return true;
  }

  private toItem(issue: LinearIssue): WorkItem {
    return {
      id: issue.identifier,
      title: issue.title,
      body: issue.description ?? '',
      labels: issue.labels.nodes.map((l) => l.name),
      // Linear: 0 is "no priority", 1 urgent ... 4 low.
      priority: issue.priority === 0 ? 5 : issue.priority,
      url: issue.url,
    };
  }

  async check(online: boolean): Promise<TrackerHealth> {
    if (!this.options.apiKey) return { ok: false, message: 'LINEAR_API_KEY is not set' };
    if (!online) return { ok: true, message: `team ${this.options.team}, LINEAR_API_KEY is set (not contacted)` };
    try {
      const states = await this.workflowStates();
      return states.length > 0
        ? { ok: true, message: `team ${this.options.team} reachable` }
        : { ok: false, message: `no team with the key ${this.options.team} is visible to this API key` };
    } catch (error) {
      return { ok: false, message: messageOf(error) };
    }
  }

  async listReady(): Promise<WorkItem[]> {
    const items: WorkItem[] = [];
    let after: string | null = null;
    do {
      const data: IssuePage = await this.query<IssuePage>(
        `query Ready($team: String!, $label: String!, $after: String) {
          issues(first: 50, after: $after, filter: {
            team: { key: { eq: $team } }
            labels: { name: { eq: $label } }
            state: { type: { in: ["triage", "backlog", "unstarted"] } }
          }) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } }
        }`,
        { team: this.options.team, label: this.options.readyLabel, after },
      );
      items.push(...data.issues.nodes.map((i) => this.toItem(i)));
      after = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
    } while (after);
    return items.sort(byPriority);
  }

  async get(id: string): Promise<WorkItem | undefined> {
    return this.toItem(await this.issue(id));
  }

  async claim(id: string): Promise<boolean> {
    const issue = await this.issue(id);
    const blocked = issue.state.name.toLowerCase() === this.options.states.blocked.toLowerCase();
    if (CLOSED.includes(issue.state.type) || (issue.state.type === 'started' && !blocked)) return false;
    // "Blocked" is often a started state itself, so pick the first started state that is not it.
    const start = (await this.workflowStates()).find((s) => s.type === 'started' && s.name.toLowerCase() !== this.options.states.blocked.toLowerCase());
    if (!start) throw new FactoryError(`Team ${this.options.team} has no "started" workflow state.`);
    await this.moveTo(issue, { name: start.name });
    return (await this.issue(id)).state.name === start.name;
  }

  async updateStatus(id: string, state: ItemState): Promise<void> {
    const review = ['reviewing', 'visual_qa', 'ready_for_approval'].includes(state);
    await this.moveTo(await this.issue(id), { ...(review ? { name: this.options.states.review } : {}), type: 'started' });
    if (state === 'ready_for_approval') await this.comment(id, `Software Factory: ${STATE_TEXT[state]}.`);
  }

  async comment(id: string, body: string): Promise<void> {
    const issue = await this.issue(id);
    await this.mutate(
      'commentCreate',
      'mutation Comment($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }',
      { issueId: issue.id, body },
    );
  }

  async complete(id: string, summary: string): Promise<void> {
    await this.comment(id, `Software Factory: completed. ${summary}`);
    if (!(await this.moveTo(await this.issue(id), { type: 'completed' }))) {
      throw new FactoryError(`Team ${this.options.team} has no "completed" workflow state.`);
    }
  }

  async block(id: string, reason: string): Promise<void> {
    await this.comment(id, `Software Factory: blocked. ${reason}`);
    const issue = await this.issue(id);
    if (await this.moveTo(issue, { name: this.options.states.blocked })) return;
    // Without a Blocked state, taking the ready label away keeps the item out of the queue.
    const label = issue.labels.nodes.find((l) => l.name === this.options.readyLabel);
    if (label) {
      await this.mutate(
        'issueRemoveLabel',
        'mutation Unlabel($id: String!, $labelId: String!) { issueRemoveLabel(id: $id, labelId: $labelId) { success } }',
        { id: issue.id, labelId: label.id },
      );
    }
  }
}
