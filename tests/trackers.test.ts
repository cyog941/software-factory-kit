import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Context } from '../src/context.js';
import { GitHubIssuesAdapter } from '../src/trackers/github.js';
import { createTracker } from '../src/trackers/index.js';
import { JiraAdapter, adfToText } from '../src/trackers/jira.js';
import { LinearAdapter } from '../src/trackers/linear.js';
import { LocalSpecsAdapter, parseSpec } from '../src/trackers/local.js';
import { NOW, exists, factoryConfig, fakeExec, fakeFetch, read, tempDir, testContext, write, type HttpCall } from './helpers/fakes.js';

describe('local specs', () => {
  const setup = (files: Record<string, string>) => {
    const dir = tempDir();
    write(dir, { 'inbox/.gitkeep': '', 'active/.gitkeep': '', 'completed/.gitkeep': '', 'blocked/.gitkeep': '', ...files });
    return { dir, tracker: new LocalSpecsAdapter(dir, () => NOW, dir) };
  };

  it('reads front matter, and works without it', () => {
    expect(parseSpec('---\r\ntitle: From meta\r\nid: X-1\r\npriority: 1\r\nlabels: [a]\r\nslot: ui-coder\r\n---\r\n# Heading\r\nBody', 'f.md').item).toEqual({
      id: 'X-1', title: 'From meta', body: '# Heading\r\nBody', labels: ['a', 'slot:ui-coder'], priority: 1,
    });
    expect(parseSpec('# Just a heading\n\nText', 'my-spec.md').item).toMatchObject({ id: 'my-spec', title: 'Just a heading', priority: 3 });
    expect(parseSpec('no heading', 'plain.md').item.title).toBe('plain');
    expect(() => parseSpec('---\na: [\n---\n', 'bad.md')).toThrow(/bad\.md: the front matter/);
  });

  it('lists ready specs by priority and skips drafts', async () => {
    const { tracker } = setup({
      'inbox/b.md': '---\npriority: 2\n---\n# B',
      'inbox/a.md': '# A',
      'inbox/urgent.md': '---\npriority: 1\n---\n# U',
      'inbox/draft.md': '---\nstatus: draft\n---\n# D',
      'inbox/README.md': '# Not work',
      'active/x.md': '# X',
    });
    expect((await tracker.listReady()).map((i) => i.id)).toEqual(['urgent', 'b', 'a']);
    expect((await tracker.check()).message).toContain('3 ready, 1 draft');
    expect(await tracker.claim('draft')).toBe(false);
  });

  it('moves a spec through the folders and keeps the original text', async () => {
    const { dir, tracker } = setup({ 'inbox/a.md': '# A\n\nBody\n' });
    expect(await tracker.claim('a')).toBe(true);
    expect(await tracker.claim('a')).toBe(false);
    await tracker.updateStatus('a', 'reviewing');
    await tracker.comment('a', 'Two\nlines');
    await tracker.block('a', 'needs a decision');
    expect(exists(dir, 'blocked', 'a.md')).toBe(true);
    expect(await tracker.claim('a')).toBe(true);
    await tracker.complete('a', 'Merged.');
    const text = read(dir, 'completed', 'a.md');
    expect(text.startsWith('# A\n\nBody\n\n## Factory log\n\n- 2026-12-17T12:00:00.000Z Status: in independent review.')).toBe(true);
    expect(text.match(/## Factory log/g)).toHaveLength(1);
    expect(text).toContain('Two\n  lines');
    // The log is not part of the request an agent sees.
    expect((await tracker.get('a'))?.body).toBe('# A\n\nBody');
  });

  it('refuses two specs with the same id', async () => {
    const { tracker } = setup({ 'inbox/a.md': '# A', 'completed/a.md': '# Old' });
    await expect(tracker.listReady()).rejects.toThrow(/share the id "a"/);
  });

  it('never follows a link out of the specs folder', async () => {
    const outside = tempDir();
    write(outside, { 'private.md': '# Private notes' });
    // A junction needs no special rights on Windows, and is a link everywhere.
    const link = (target: string, name: string): void => fs.symlinkSync(target, name, 'junction');

    const folder = tempDir();
    link(outside, path.join(folder, 'inbox'));
    await expect(new LocalSpecsAdapter(folder, () => NOW, folder).listReady()).rejects.toThrow(/inbox is a link/);

    const whole = path.join(tempDir(), 'specs');
    link(folder, whole);
    await expect(new LocalSpecsAdapter(whole, () => NOW, path.dirname(whole)).listReady()).rejects.toThrow(/specs is a link/);

    const entry = setup({ 'inbox/a.md': '# A' });
    link(outside, path.join(entry.dir, 'inbox', 'b.md'));
    await expect(entry.tracker.get('a')).rejects.toThrow(/b\.md is a link/);
  });

  it('never follows a link above a nested specs folder', async () => {
    const outside = tempDir();
    write(outside, { 'specs/inbox/private.md': '# Private notes', 'deep/specs/inbox/private.md': '# Private notes' });
    for (const [linked, specs] of [['team', 'team/specs'], ['docs/team', 'docs/team/deep/specs']] as const) {
      const root = tempDir();
      fs.mkdirSync(path.dirname(path.join(root, linked)), { recursive: true });
      fs.symlinkSync(outside, path.join(root, linked), 'junction');
      const tracker = await createTracker(testContext({ cwd: root }), root, factoryConfig({ tracker: { provider: 'local', local: { path: specs } } }));
      await expect(tracker.listReady()).rejects.toThrow(/team is a link/);
      await expect(tracker.get('private')).rejects.toThrow(/team is a link/);
      await expect(tracker.claim('private')).rejects.toThrow(/team is a link/);
      expect(exists(outside, 'specs', 'inbox', 'private.md')).toBe(true);
    }
  });

  it('never follows a link on the way to specs outside of the project', async () => {
    const outside = tempDir();
    write(outside, { 'specs/inbox/private.md': '# Private notes', 'deep/specs/inbox/private.md': '# Private notes' });
    for (const [linked, specs] of [['team', '../team/specs'], ['shared/team', '../shared/team/deep/specs'], ['team', 'absolute']] as const) {
      const parent = tempDir();
      const root = path.join(parent, 'project');
      fs.mkdirSync(root);
      fs.mkdirSync(path.dirname(path.join(parent, linked)), { recursive: true });
      fs.symlinkSync(outside, path.join(parent, linked), 'junction');
      const local = { path: specs === 'absolute' ? path.join(parent, 'team', 'specs') : specs };
      const tracker = await createTracker(testContext({ cwd: root }), root, factoryConfig({ tracker: { provider: 'local', local } }));
      await expect(tracker.listReady()).rejects.toThrow(/team is a link/);
      await expect(tracker.get('private')).rejects.toThrow(/team is a link/);
      await expect(tracker.claim('private')).rejects.toThrow(/team is a link/);
      expect(exists(outside, 'specs', 'inbox', 'private.md')).toBe(true);
    }
  });

  it('works in a project that is reached through a link, or with specs that were put elsewhere by name', async () => {
    const real = tempDir();
    write(real, { 'specs/inbox/a.md': '# A' });
    const alias = path.join(tempDir(), 'project');
    fs.symlinkSync(real, alias, 'junction');
    expect(await new LocalSpecsAdapter(path.join(alias, 'specs'), () => NOW, alias).listReady()).toHaveLength(1);
    expect(await new LocalSpecsAdapter(path.join(real, 'specs'), () => NOW, tempDir()).listReady()).toHaveLength(1);
    // Both the project and the specs are behind the same link, which is trusted for the project already.
    fs.mkdirSync(path.join(real, 'app'));
    expect(await new LocalSpecsAdapter(path.join(alias, 'specs'), () => NOW, path.join(alias, 'app')).listReady()).toHaveLength(1);
  });

  it('never reads a linked file', async (test) => {
    const { dir, tracker } = setup({ 'inbox/a.md': '# A' });
    const outside = tempDir();
    write(outside, { 'private.md': '# Private notes' });
    try {
      fs.symlinkSync(path.join(outside, 'private.md'), path.join(dir, 'inbox', 'b.md'), 'file');
    } catch {
      test.skip('this system does not let us create file links');
    }
    await expect(tracker.listReady()).rejects.toThrow(/b\.md is a link/);
  });

  it('refuses a folder that is named like a spec', async () => {
    const { dir, tracker } = setup({});
    fs.mkdirSync(path.join(dir, 'inbox', 'a.md'));
    await expect(tracker.listReady()).rejects.toThrow(/not a regular file/);
  });

  it('reports missing folders', async () => {
    expect(await new LocalSpecsAdapter(tempDir(), () => NOW, tempDir()).check()).toMatchObject({ ok: false });
    await expect(setup({}).tracker.complete('ghost', '')).rejects.toThrow(/no spec with the id "ghost"/);
  });
});

/** A tiny GitHub: one issue whose labels really change. */
function fakeGitHub(labels: string[] = ['factory:ready', 'bug', 'p1']) {
  const state = { labels: [...labels], state: 'open', comments: [] as string[] };
  const issue = () => ({ number: 7, title: 'Fix it', body: null, state: state.state, html_url: 'https://github.com/o/r/issues/7', labels: state.labels.map((name) => ({ name })) });
  const handle = (method: string, path: string, body: unknown): unknown => {
    if (path.startsWith('repos/o/r/issues?')) {
      return state.labels.includes('factory:ready') ? [issue(), { ...issue(), number: 8, pull_request: {} }] : [];
    }
    if (method === 'GET') return path === 'repos/o/r' ? { id: 1 } : issue();
    if (method === 'POST' && path.endsWith('/labels')) state.labels.push(...(body as { labels: string[] }).labels);
    else if (method === 'DELETE') state.labels = state.labels.filter((l) => l !== decodeURIComponent(path.split('/').pop()!));
    else if (method === 'POST') state.comments.push((body as { body: string }).body);
    else if (method === 'PATCH') state.state = (body as { state: string }).state;
    return {};
  };
  return { state, handle };
}

describe.each(['gh', 'rest'] as const)('GitHub Issues through %s', (transport) => {
  const setup = (labels?: string[]) => {
    const server = fakeGitHub(labels);
    const exec = fakeExec(({ args, options }) => {
      if (args[0] === 'auth') return { code: transport === 'gh' ? 0 : 1 };
      return { stdout: JSON.stringify(server.handle(args[2]!, args[3]!, options.input ? JSON.parse(options.input) : undefined)) };
    });
    const fetch = fakeFetch(({ method, url, body }) => server.handle(method, `${url.pathname.slice(1)}${url.search}`, body));
    const tracker = new GitHubIssuesAdapter({ repo: 'o/r', readyLabel: 'factory:ready', exec, fetch, token: 'test-token' });
    return { ...server, exec, fetch, tracker };
  };

  it('lists ready issues without pull requests', async () => {
    const { tracker, fetch, exec } = setup();
    expect(await tracker.listReady()).toEqual([
      { id: '7', title: 'Fix it', body: '', labels: ['factory:ready', 'bug', 'p1'], priority: 1, url: 'https://github.com/o/r/issues/7' },
    ]);
    if (transport === 'rest') expect(fetch.calls[0]!.headers.Authorization).toBe('Bearer test-token');
    else {
      expect(fetch.calls).toHaveLength(0);
      expect(JSON.stringify(exec.calls)).not.toContain('test-token');
    }
  });

  it('claims once, reports progress and closes', async () => {
    const { tracker, state } = setup();
    expect(await tracker.claim('7')).toBe(true);
    expect(state.labels).toEqual(['bug', 'p1', 'factory:active']);
    expect(await tracker.claim('7')).toBe(false);
    await tracker.updateStatus('7', 'reviewing');
    expect(state.labels).toContain('factory:review');
    await tracker.complete('7', 'Merged as abc.');
    expect(state).toMatchObject({ state: 'closed', labels: ['bug', 'p1', 'factory:done'] });
    expect(state.comments).toEqual(['Software Factory: completed. Merged as abc.']);
    expect(await tracker.claim('7')).toBe(false);
  });

  it('blocks with a reason and can be claimed again', async () => {
    const { tracker, state } = setup();
    await tracker.claim('7');
    await tracker.block('7', 'No access.');
    expect(state.labels).toEqual(['bug', 'p1', 'factory:blocked']);
    expect(state.comments[0]).toContain('blocked. No access.');
    expect(await tracker.claim('7')).toBe(true);
  });

  it('does not claim an issue nobody marked as ready', async () => {
    expect(await setup(['bug']).tracker.claim('7')).toBe(false);
  });

  it('checks access', async () => {
    expect(await setup().tracker.check(true)).toMatchObject({ ok: true });
    expect((await setup().tracker.check(false)).message).toContain('not contacted');
  });
});

describe('GitHub Issues errors', () => {
  it('explains how to connect', async () => {
    const tracker = new GitHubIssuesAdapter({ repo: 'o/r', readyLabel: 'x', exec: fakeExec({ code: 1 }), fetch: fakeFetch(() => ({})) });
    expect(await tracker.check(true)).toEqual({ ok: false, message: expect.stringContaining('gh auth login') as string });
  });

  it('rejects ids that are not issue numbers', async () => {
    const tracker = new GitHubIssuesAdapter({ repo: 'o/r', readyLabel: 'x', exec: fakeExec(), fetch: fakeFetch(() => ({})) });
    await expect(tracker.get('7/../../other')).rejects.toThrow(/not a GitHub issue number/);
  });

  it('reads every page', async () => {
    const issue = (number: number) => ({ number, title: 't', body: '', state: 'open', html_url: '', labels: [] });
    const fetch = fakeFetch(({ url }) => (url.searchParams.get('page') === '1' ? Array.from({ length: 100 }, (_, i) => issue(i + 1)) : [issue(101)]));
    const tracker = new GitHubIssuesAdapter({ repo: 'o/r', readyLabel: 'x', exec: fakeExec({ code: 1 }), fetch, token: 't' });
    expect(await tracker.listReady()).toHaveLength(101);
  });

  it('reports a server error without the token', async () => {
    const fetch = fakeFetch(() => new Response('{"message":"Bad credentials"}', { status: 401 }));
    const tracker = new GitHubIssuesAdapter({ repo: 'o/r', readyLabel: 'x', exec: fakeExec({ code: 1 }), fetch, token: 'very-private' });
    const { ok, message } = await tracker.check(true);
    expect(ok).toBe(false);
    expect(message).toContain('401');
    expect(message).not.toContain('very-private');
  });
});

describe('Linear', () => {
  const states = [
    { id: 's-done', name: 'Done', type: 'completed', position: 5 },
    { id: 's-rev', name: 'In Review', type: 'started', position: 3 },
    { id: 's-prog', name: 'In Progress', type: 'started', position: 2 },
    { id: 's-todo', name: 'Todo', type: 'unstarted', position: 1 },
  ];
  const setup = (extra: typeof states = [], apiKey: string | undefined = 'key') => {
    const all = [...states, ...extra];
    const issue = {
      id: 'uuid-1', identifier: 'ENG-1', title: 'Do it', description: 'Because', priority: 0, url: 'https://linear.app/x/ENG-1',
      state: { name: 'Todo', type: 'unstarted' }, labels: { nodes: [{ id: 'l1', name: 'factory:ready' }] },
    };
    const comments: string[] = [];
    const fetch = fakeFetch(({ body }: HttpCall) => {
      const { query, variables } = body as { query: string; variables: Record<string, string> };
      if (query.includes('workflowStates')) return { data: { workflowStates: { nodes: all } } };
      if (query.startsWith('query Ready')) {
        return variables.after
          ? { data: { issues: { nodes: [{ ...issue, identifier: 'ENG-2', priority: 1 }], pageInfo: { hasNextPage: false, endCursor: null } } } }
          : { data: { issues: { nodes: [issue], pageInfo: { hasNextPage: true, endCursor: 'next' } } } };
      }
      if (query.startsWith('query Issue')) return { data: { issue: structuredClone(issue) } };
      if (query.includes('issueUpdate')) {
        const target = all.find((s) => s.id === variables.stateId)!;
        issue.state = { name: target.name, type: target.type };
        return { data: { issueUpdate: { success: true } } };
      }
      if (query.includes('commentCreate')) {
        comments.push(variables.body!);
        return { data: { commentCreate: { success: true } } };
      }
      issue.labels.nodes = [];
      return { data: { issueRemoveLabel: { success: true } } };
    });
    const tracker = new LinearAdapter({ team: 'ENG', readyLabel: 'factory:ready', states: { review: 'In Review', blocked: 'Blocked' }, fetch, ...(apiKey ? { apiKey } : {}) });
    return { issue, comments, fetch, tracker };
  };

  it('lists ready issues across pages, urgent first', async () => {
    const { tracker, fetch } = setup();
    expect((await tracker.listReady()).map((i) => [i.id, i.priority])).toEqual([['ENG-2', 1], ['ENG-1', 5]]);
    expect(fetch.calls[0]!.headers.Authorization).toBe('key');
    expect((fetch.calls[0]!.body as { variables: unknown }).variables).toEqual({ team: 'ENG', label: 'factory:ready', after: null });
  });

  it('moves through the workflow', async () => {
    const { tracker, issue, comments } = setup();
    expect(await tracker.claim('ENG-1')).toBe(true);
    expect(issue.state.name).toBe('In Progress');
    expect(await tracker.claim('ENG-1')).toBe(false);
    await tracker.updateStatus('ENG-1', 'reviewing');
    expect(issue.state.name).toBe('In Review');
    await tracker.complete('ENG-1', 'Merged.');
    expect(issue.state.name).toBe('Done');
    expect(comments.at(-1)).toContain('completed. Merged.');
    expect(await tracker.claim('ENG-1')).toBe(false);
  });

  it('uses the Blocked state when the team has one, and can resume from it', async () => {
    const { tracker, issue } = setup([{ id: 's-block', name: 'Blocked', type: 'started', position: 0 }]);
    await tracker.claim('ENG-1');
    expect(issue.state.name).toBe('In Progress');
    await tracker.block('ENG-1', 'why');
    expect(issue.state.name).toBe('Blocked');
    expect(await tracker.claim('ENG-1')).toBe(true);
    expect(issue.state.name).toBe('In Progress');
  });

  it('removes the ready label when there is no Blocked state', async () => {
    const { tracker, issue } = setup();
    await tracker.block('ENG-1', 'why');
    expect(issue.labels.nodes).toEqual([]);
  });

  it('reports missing keys, refused requests and unknown teams', async () => {
    expect(await setup([], '').tracker.check(true)).toEqual({ ok: false, message: 'LINEAR_API_KEY is not set' });
    const failing = (reply: unknown) => new LinearAdapter({ team: 'ENG', readyLabel: 'x', states: { review: 'r', blocked: 'b' }, apiKey: 'k', fetch: fakeFetch(() => reply) });
    await expect(failing({ errors: [{ message: 'nope' }] }).listReady()).rejects.toThrow(/refused the request: nope/);
    expect(await failing({ data: { workflowStates: { nodes: [] } } }).check(true)).toMatchObject({ ok: false, message: expect.stringContaining('no team') as string });
    await expect(failing({ data: { issue: null } }).get('ENG-9')).rejects.toThrow(/no issue ENG-9/);
  });
});

describe('Jira', () => {
  const setup = (transitions = ['In Progress', 'In Review', 'Done'], overrides = {}) => {
    const categories: Record<string, string> = { 'To Do': 'new', Done: 'done' };
    const fields = {
      summary: 'Do it', labels: ['factory:ready'], priority: { name: 'High' },
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Because' }] }] },
      status: { name: 'To Do', statusCategory: { key: 'new' } },
    };
    const comments: unknown[] = [];
    const fetch = fakeFetch(({ method, url, body }) => {
      const path = url.pathname.replace('/rest/api/3/', '');
      if (path === 'myself') return { accountId: '1' };
      if (path === 'search/jql') {
        return (body as { nextPageToken?: string }).nextPageToken ? { issues: [{ key: 'KEY-2', fields: { ...fields, priority: { name: 'Highest' } } }] } : { issues: [{ key: 'KEY-1', fields }], nextPageToken: 'p2' };
      }
      if (path.endsWith('/comment')) return void comments.push(body);
      if (path.endsWith('/transitions')) {
        if (method === 'GET') return { transitions: transitions.map((name, i) => ({ id: String(i), to: { name } })) };
        const name = transitions[Number((body as { transition: { id: string } }).transition.id)]!;
        fields.status = { name, statusCategory: { key: categories[name] ?? 'indeterminate' } };
        return undefined;
      }
      if (method === 'PUT') {
        for (const change of (body as { update: { labels: { add?: string; remove?: string }[] } }).update.labels) {
          if (change.add) fields.labels.push(change.add);
          fields.labels = fields.labels.filter((l) => l !== change.remove);
        }
        return undefined;
      }
      return { key: 'KEY-1', fields: structuredClone(fields) };
    });
    const tracker = new JiraAdapter({
      project: 'KEY', readyLabel: 'factory:ready', states: { active: 'In Progress', review: 'In Review', done: 'Done', blocked: 'Blocked' },
      baseUrl: 'https://example.atlassian.net/', email: 'bot@example.invalid', apiToken: 'token', fetch, ...overrides,
    });
    return { fields, comments, fetch, tracker };
  };

  it('searches with JQL across pages', async () => {
    const { tracker, fetch } = setup();
    const items = await tracker.listReady();
    expect(items.map((i) => [i.id, i.priority])).toEqual([['KEY-2', 1], ['KEY-1', 2]]);
    expect(items[1]).toMatchObject({ body: 'Because', url: 'https://example.atlassian.net/browse/KEY-1' });
    expect(fetch.calls[0]!.url.href).toBe('https://example.atlassian.net/rest/api/3/search/jql');
    expect((fetch.calls[0]!.body as { jql: string }).jql).toBe('project = "KEY" AND labels = "factory:ready" AND statusCategory = "To Do" ORDER BY priority DESC, created ASC');
    expect(fetch.calls[0]!.headers.Authorization).toBe(`Basic ${Buffer.from('bot@example.invalid:token').toString('base64')}`);
  });

  it('uses a custom query as written', async () => {
    const { tracker, fetch } = setup(undefined, { jql: 'filter = 5' });
    await tracker.listReady();
    expect((fetch.calls[0]!.body as { jql: string }).jql).toBe('filter = 5');
  });

  it('moves through the workflow and comments', async () => {
    const { tracker, fields, comments } = setup();
    expect(await tracker.claim('KEY-1')).toBe(true);
    expect(await tracker.claim('KEY-1')).toBe(false);
    await tracker.updateStatus('KEY-1', 'ready_for_approval');
    expect(fields.status.name).toBe('In Review');
    await tracker.complete('KEY-1', 'Merged.');
    expect(fields.status.name).toBe('Done');
    expect(JSON.stringify(comments.at(-1))).toContain('completed. Merged.');
  });

  it('blocks with labels even without a Blocked status, and can resume', async () => {
    const { tracker, fields } = setup();
    await tracker.claim('KEY-1');
    await tracker.block('KEY-1', 'why');
    expect(fields.labels).toEqual(['factory:blocked']);
    expect(await tracker.claim('KEY-1')).toBe(true);
    expect(fields.labels).toEqual([]);
  });

  it('reports a transition the workflow does not offer', async () => {
    await expect(setup(['Done']).tracker.claim('KEY-1')).rejects.toThrow(/no transition from "To Do" to "In Progress"/);
  });

  it('checks credentials and refuses plain http', async () => {
    expect((await setup().tracker.check(true)).ok).toBe(true);
    expect(await setup(undefined, { email: undefined }).tracker.check(true)).toEqual({ ok: false, message: 'not set: JIRA_EMAIL' });
    const insecure = setup(undefined, { baseUrl: 'http://example.test' });
    expect(await insecure.tracker.check(true)).toMatchObject({ ok: false, message: expect.stringContaining('https') as string });
    expect(insecure.fetch.calls).toHaveLength(0);
  });

  it('turns documents into readable text', () => {
    const text = (value: string) => ({ type: 'text', text: value });
    const list = { type: 'bulletList', content: ['one', 'two'].map((t) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [text(t)] }] })) };
    expect(adfToText({ type: 'doc', content: [{ type: 'heading', content: [text('Goal')] }, list] }).trim()).toBe('## Goal\n\n- one\n- two');
    expect(adfToText(null)).toBe('');
  });
});

describe('choosing a tracker', () => {
  const make = (tracker: Record<string, unknown>, ctx: Partial<Context> = {}) => createTracker(testContext(ctx), tempDir(), factoryConfig({ tracker }));

  it('creates the configured adapter with credentials from the environment', async () => {
    expect((await make({ provider: 'local' })).name).toBe('local');
    expect((await make({ provider: 'github', github: { repo: 'o/r' } })).name).toBe('github');
    const linear = await make({ provider: 'linear', linear: { team: 'ENG' } }, { env: { LINEAR_API_KEY: 'k' } });
    expect((await linear.check(false)).ok).toBe(true);
    const jira = await make({ provider: 'jira', jira: { project: 'KEY' } }, { env: {} });
    expect((await jira.check(false)).message).toBe('not set: JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN');
  });

  it('finds the GitHub repository from the remote, or asks for it', async () => {
    const exec = fakeExec(({ args }) => ({ stdout: args.includes('get-url') ? 'git@github.com:o/r.git' : '/repo' }));
    expect((await (await make({ provider: 'github' }, { exec })).check(false)).message).toContain('o/r');
    await expect(make({ provider: 'github' }, { exec: fakeExec({ code: 1 }) })).rejects.toThrow(/tracker\.github\.repo/);
  });
});
