import path from 'node:path';
import type { FactoryConfig } from '../config/factory-schema.js';
import type { Context } from '../context.js';
import { detectGit } from '../detect/git.js';
import { FactoryError } from '../util/errors.js';
import { GitHubIssuesAdapter } from './github.js';
import { JiraAdapter } from './jira.js';
import { LinearAdapter } from './linear.js';
import { LocalSpecsAdapter } from './local.js';
import type { TrackerAdapter } from './types.js';

/** Credentials come from the environment only. They are never read from or written to a file. */
export async function createTracker(ctx: Context, root: string, config: FactoryConfig): Promise<TrackerAdapter> {
  const { provider, local, github, linear, jira } = config.tracker;
  switch (provider) {
    case 'local':
      return new LocalSpecsAdapter(path.resolve(root, local.path), ctx.now, root);
    case 'github': {
      const repo = github.repo ?? (await detectGit(ctx.exec, root)).githubRepo;
      if (!repo) throw new FactoryError('Set tracker.github.repo in factory.yaml: no GitHub remote was found.');
      const token = ctx.env.GITHUB_TOKEN ?? ctx.env.GH_TOKEN;
      return new GitHubIssuesAdapter({ repo, readyLabel: github.ready_label, exec: ctx.exec, fetch: ctx.fetch, ...(token ? { token } : {}) });
    }
    case 'linear':
      return new LinearAdapter({
        team: linear.team ?? '',
        readyLabel: linear.ready_label,
        states: linear.states,
        fetch: ctx.fetch,
        ...(ctx.env.LINEAR_API_KEY ? { apiKey: ctx.env.LINEAR_API_KEY } : {}),
      });
    case 'jira':
      return new JiraAdapter({
        readyLabel: jira.ready_label,
        states: jira.states,
        fetch: ctx.fetch,
        ...(jira.project ? { project: jira.project } : {}),
        ...(jira.jql ? { jql: jira.jql } : {}),
        ...(ctx.env.JIRA_BASE_URL ? { baseUrl: ctx.env.JIRA_BASE_URL } : {}),
        ...(ctx.env.JIRA_EMAIL ? { email: ctx.env.JIRA_EMAIL } : {}),
        ...(ctx.env.JIRA_API_TOKEN ? { apiToken: ctx.env.JIRA_API_TOKEN } : {}),
      });
  }
}
