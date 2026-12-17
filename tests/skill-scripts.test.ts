import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exists, git, gitEnv, packageRoot, read, tempRepo, write } from './helpers/fakes.js';

const CAPTURE = path.join(packageRoot, 'skills/visual-review/scripts/capture.mjs');
const RECORD = path.join(packageRoot, 'skills/demo-video/scripts/record.mjs');
const URL = 'http://localhost:3000';

/** Behaves like the parts of Playwright that the scripts use, without a browser. */
const PLAYWRIGHT = `
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
let proxy;
let running;
/** What a browser does with its proxy. Without one, the request would go out to that machine. */
const viaProxy = (url) => new Promise((resolve, reject) => {
  const { hostname: host, port } = new URL(proxy.server);
  http.get({ host, port, path: url }, (answer) => {
    let text = '';
    answer.on('data', (part) => { text += part; }).on('end', () => resolve(text));
  }).on('error', () => reject(new Error('net::ERR_EMPTY_RESPONSE')));
});
const isRemote = (url) => !['localhost', '127.0.0.1'].includes(new URL(url).hostname);
const browser = {
  version: () => '1.0',
  // Like a real browser, it keeps the command running until it is closed.
  close: async () => {
    clearInterval(running);
    if (process.env.CLOSE_FAILS) throw new Error('the browser is gone');
  },
  newContext: async ({ viewport, recordVideo }) => ({
    setDefaultTimeout() {},
    addInitScript: async () => {},
    on(event, handler) { this[event] = handler; },
    close: async () => {},
    async newPage() {
      const handlers = {};
      let address = 'about:blank';
      const video = recordVideo && path.join(recordVideo.dir, 'raw.webm');
      if (video) { fs.mkdirSync(recordVideo.dir, { recursive: true }); fs.writeFileSync(video, 'webm'); }
      const request = (url, navigation) => this.request?.({ url: () => url, isNavigationRequest: () => navigation, frame: () => ({ parentFrame: () => null }) });
      const page = {
        mainFrame: () => page,
        on: (event, handler) => { handlers[event] = handler; },
        url: () => address,
        goto: async (to) => {
          // Each hop of a redirect is a request of its own. Nothing answers on local addresses here.
          for (const hop of (process.env.HOPS ?? to).split(' ')) {
            address = hop;
            request(hop, true);
            if (isRemote(hop) && proxy) await viaProxy(hop);
            if (isRemote(hop)) fs.appendFileSync('.factory/contacted.log', hop + '\\n');
          }
          if (process.env.ASSET) {
            request(process.env.ASSET, false);
            // A live connection that nobody closes, like a WebSocket.
            const { hostname: host, port } = new URL(proxy.server);
            http.request({ host, port, method: 'CONNECT', path: new URL(process.env.ASSET).host }).on('connect', (_answer, socket) => socket.unref()).on('error', () => undefined).end();
            await viaProxy(process.env.ASSET).then((text) => fs.writeFileSync('.factory/asset.txt', text), () => undefined);
          }
          handlers.framenavigated?.(page); handlers.pageerror?.(new Error('boom'));
        },
        close: async () => {},
        screenshot: async ({ path: file }) => fs.writeFileSync(file, 'png'),
        evaluate: async (fn) => (fn.name === 'measurePage' && viewport.width < 500 ? [['sideways-scroll', 'too wide']] : []),
        video: () => ({ path: async () => { if (process.env.NO_VIDEO) throw new Error('no video was written'); return video; } }),
      };
      this.page?.(page);
      return page;
    },
  }),
};
export const chromium = { launch: async (options) => { proxy = options.proxy; if (process.env.NO_BROWSER) throw new Error('no browser binary'); running = setInterval(() => {}, 1000); return browser; } };
`;
const INSTALLED = {
  'node_modules/playwright/package.json': '{"name":"playwright","version":"1.0.0","type":"module","exports":"./index.js"}',
  'node_modules/playwright/index.js': PLAYWRIGHT,
};
const FLOW = `export default async ({ page, step, url }) => {
  await step('Open it', () => page.goto(url));
  await step('Save it!', async () => {});
};`;
const BROKEN_FLOW = `export default async ({ page, step, url }) => {
  await step('Open it', () => page.goto(url));
  await step('Save it', async () => { throw new Error('Save is missing'); });
};`;

const project = (files: Record<string, string> = INSTALLED): string =>
  tempRepo({ 'package.json': '{"type":"module"}', '.gitignore': '.factory/\n', 'flow.mjs': FLOW, 'broken.mjs': BROKEN_FLOW, ...files });

function run(script: string, cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): { code: number | null; output: string } {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', timeout: 30_000, env: { ...gitEnv, ...env } });
  return { code: result.status, output: result.stdout + result.stderr };
}

/** Replaces ffmpeg inside the script. Each encoding produces a file of the next size. */
function fakeFfmpeg(root: string, sizes: number[]): NodeJS.ProcessEnv {
  write(root, {
    '.factory/ffmpeg.mjs': `import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const sizes = ${JSON.stringify(sizes)};
cp.spawnSync = (command, args) => {
  fs.appendFileSync('.factory/ffmpeg.log', args.join(' ') + '\\n');
  if (args.includes('-crf')) fs.writeFileSync(args.at(-1), Buffer.alloc(sizes.shift()));
  return { status: 0, stdout: '', stderr: '' };
};
syncBuiltinESMExports();`,
  });
  return { NODE_OPTIONS: `--import=${pathToFileURL(path.join(root, '.factory/ffmpeg.mjs')).href}` };
}

describe.each([
  ['capture.mjs', CAPTURE, ['--url', URL]],
  ['record.mjs', RECORD, ['--url', URL, '--flow', 'flow.mjs']],
])('%s', (_name, script, args) => {
  it('explains itself', () => {
    const { code, output } = run(script, packageRoot, ['--help']);
    expect(code).toBe(0);
    expect(output).toContain('Usage:');
    expect(output).toContain('Exit codes:');
  });

  it('rejects wrong usage', () => {
    const root = project();
    for (const wrong of [[], ['--nonsense'], [...args, '--commit', '0000000'], [...args, '--flow', 'missing.mjs']]) {
      expect(run(script, root, wrong).code, wrong.join(' ')).toBe(2);
    }
  });

  it('refuses other machines unless that is intended', () => {
    const root = project();
    const remote = args.map((a) => (a === URL ? 'https://app.example.com' : a));
    expect(run(script, root, remote)).toMatchObject({ code: 2, output: expect.stringContaining('--allow-remote') as string });
    expect(run(script, root, [...remote, '--allow-remote', '--ffmpeg=none'].filter((a) => script === RECORD || !a.startsWith('--ffmpeg'))).code).toBe(0);
  });

  it('ends when the browser cannot be closed', () => {
    expect(run(script, project(), [...args, ...(script === RECORD ? ['--ffmpeg=none'] : [])], { CLOSE_FAILS: '1' }).code).toBe(0);
  });

  it('explains what to do without Playwright or its browser', () => {
    const missing = run(script, project({}), args);
    expect(missing.code).toBe(3);
    expect(missing.output).toContain('npm install --save-dev playwright');
    const noBrowser = run(script, project(), args, { NO_BROWSER: '1' });
    expect(noBrowser.code).toBe(3);
    expect(noBrowser.output).toContain('no browser binary');
  });
});

describe('capture.mjs', () => {
  it('checks where every --path really leads before it opens anything', () => {
    const root = project();
    for (const target of ['https://app.example.com/pay', '//app.example.com/pay', String.raw`\\app.example.com`, 'file:///etc/hosts']) {
      const { code, output } = run(CAPTURE, root, ['--url', URL, '--path', target, '--out', '.factory/shots']);
      expect(code, target).toBe(2);
      expect(output).toMatch(/is not this machine|must lead to an http/);
    }
    expect(exists(root, '.factory/shots')).toBe(false);
    expect(run(CAPTURE, root, ['--url', URL, '--path', 'http://127.0.0.1:4000/ok', '--out', '.factory/shots']).code).toBe(0);
  });

  it('captures each step at each size and ties it to the commit', () => {
    const root = project();
    const sha = git(root, ['rev-parse', 'HEAD']);
    const { code, output } = run(CAPTURE, root, ['--url', URL, '--flow', 'flow.mjs', '--commit', sha.slice(0, 12)]);
    expect(code, output).toBe(0);
    const out = path.join(root, '.factory', 'visual', sha.slice(0, 12));
    const report = JSON.parse(read(out, 'capture.json')) as { shots: { file: string }[]; observations: { viewport: string; kind: string }[] };
    expect(report).toMatchObject({ status: 'captured', commit: sha, dirty: false, failures: [] });
    expect(report.shots.map((s) => s.file)).toEqual(['1440x900-01-open-it.png', '1440x900-02-save-it.png', '390x844-01-open-it.png', '390x844-02-save-it.png']);
    for (const { file } of report.shots) expect(exists(out, file)).toBe(true);
    // Once per size, although the page has the problem on every step.
    expect(report.observations.map((o) => `${o.viewport} ${o.kind}`)).toEqual(['1440x900 page-error', '390x844 page-error', '390x844 sideways-scroll']);
  });

  it('captures plain paths and replaces the captures of an earlier run', () => {
    const root = project();
    const args = ['--url', URL, '--viewport', '800x600', '--out', 'shots'];
    expect(run(CAPTURE, root, [...args, '--path', '/', '--path', '/pricing']).code).toBe(0);
    expect(fs.readdirSync(path.join(root, 'shots')).sort()).toEqual(['800x600-01-home.png', '800x600-02-pricing.png', 'capture.json']);
    const second = run(CAPTURE, root, args);
    expect(fs.readdirSync(path.join(root, 'shots')).sort()).toEqual(['800x600-01-home.png', 'capture.json']);
    // The first run left files in the checkout, so this one no longer proves the commit.
    expect(second.output).toContain('uncommitted changes');
  });

  it('reports a failing step', () => {
    const root = project();
    const { code, output } = run(CAPTURE, root, ['--url', URL, '--flow', 'broken.mjs', '--out', '.factory/shots']);
    expect(code).toBe(1);
    expect(output).toContain('Save is missing');
    expect(JSON.parse(read(root, '.factory/shots/capture.json'))).toMatchObject({ status: 'failed', failures: [{ step: 'Save it' }, { step: 'Save it' }] });
    expect(exists(root, '.factory/shots/1440x900-02-failed-save-it.png')).toBe(true);
  });

  it('marks missing evidence as missing', () => {
    const root = project({});
    run(CAPTURE, root, ['--url', URL, '--out', '.factory/shots']);
    expect(JSON.parse(read(root, '.factory/shots/capture.json'))).toMatchObject({ status: 'evidence_missing', shots: [] });
  });
});

describe.each([
  ['capture.mjs', CAPTURE, '.factory/out/capture.json'],
  ['record.mjs', RECORD, '.factory/out/walkthrough.json'],
])('%s and redirects', (_name, script, report) => {
  it('stops when a page leaves this machine', () => {
    const root = project();
    const args = ['--url', URL, '--flow', 'flow.mjs', '--out', '.factory/out'];
    write(root, { '.factory/.gitkeep': '' });
    const env = { HOPS: `${URL}/start https://app.example.com/login` };
    expect(run(script, root, args, env)).toMatchObject({ code: 1, output: expect.stringContaining('went to app.example.com') as string });
    expect(JSON.parse(read(root, report))).toMatchObject({ status: 'failed' });
    expect(exists(root, '.factory/contacted.log')).toBe(false);
    expect(run(script, root, [...args, '--allow-remote'], env).code).toBe(0);
    expect(read(root, '.factory/contacted.log')).toContain('app.example.com');
  });

  it('never contacts another machine, also when the redirects lead back here', () => {
    const root = project();
    write(root, { '.factory/.gitkeep': '' });
    const env = { HOPS: `${URL}/start http://sso.example.com/check ${URL}/done` };
    const { code, output } = run(script, root, ['--url', URL, '--flow', 'flow.mjs', '--out', '.factory/out'], env);
    expect(code).toBe(1);
    expect(output).toContain('went to sso.example.com');
    expect(exists(root, '.factory/contacted.log')).toBe(false);
  });

  it('refuses parts of a page from other machines, says so, and goes on', () => {
    const root = project();
    write(root, { '.factory/.gitkeep': '' });
    const { code, output } = run(script, root, ['--url', URL, '--flow', 'flow.mjs', '--out', '.factory/out'], { ASSET: 'http://cdn.example.com/font.woff' });
    expect(code, output).toBe(0);
    expect(output).toContain('only this machine is allowed: cdn.example.com');
    expect(exists(root, '.factory/asset.txt')).toBe(false);
  });

  it('passes requests to this machine on', async () => {
    const root = project();
    write(root, { '.factory/.gitkeep': '', 'server.mjs': "import http from 'node:http'; const s = http.createServer((q, r) => r.end('hello ' + q.url)).listen(0, '127.0.0.1', () => console.log(s.address().port));" });
    const server = spawn(process.execPath, [path.join(root, 'server.mjs')]);
    try {
      const port = await new Promise((resolve) => server.stdout.once('data', (data: Buffer) => resolve(data.toString().trim())));
      const { code, output } = run(script, root, ['--url', URL, '--flow', 'flow.mjs', '--out', '.factory/out'], { ASSET: `http://127.0.0.1:${String(port)}/a?b=1` });
      expect(code, output).toBe(0);
      expect(read(root, '.factory/asset.txt')).toBe('hello /a?b=1');
    } finally {
      server.kill();
      await once(server, 'exit');
    }
  });
});

describe('record.mjs', () => {
  const args = ['--url', URL, '--flow', 'flow.mjs', '--hold', '0', '--out', '.factory/video'];
  const manifest = (root: string): unknown => JSON.parse(read(root, '.factory/video/walkthrough.json'));

  it('produces a small MP4, a transcript and a checksum', () => {
    const root = project();
    const sha = git(root, ['rev-parse', 'HEAD']);
    const { code, output } = run(RECORD, root, [...args, '--max-mb', '0.001', '--title', 'Saving'], fakeFfmpeg(root, [5000, 900]));
    expect(code, output).toBe(0);
    expect(fs.readdirSync(path.join(root, '.factory/video')).sort()).toEqual(['01-open-it.png', '02-save-it.png', 'transcript.md', 'walkthrough.json', 'walkthrough.mp4']);
    const sha256 = createHash('sha256').update(Buffer.alloc(900)).digest('hex');
    expect(manifest(root)).toMatchObject({ status: 'recorded', commit: sha, dirty: false, video: 'walkthrough.mp4', bytes: 900, sha256 });
    expect(read(root, '.factory/video/transcript.md')).toMatch(/^# Saving\n[\s\S]*- 0:00 Open it \(01-open-it\.png\)\n- 0:00 Save it!/);
    // The second attempt fitted. The last call decodes the result.
    const calls = read(root, '.factory/ffmpeg.log').trim().split('\n');
    expect(calls.map((c) => /-crf (\d+)/.exec(c)?.[1])).toEqual(['23', '28', undefined]);
    expect(calls[0]).toContain(`comment=commit ${sha}`);
  });

  it('deletes nothing that it did not create', () => {
    const root = project();
    write(root, { '.factory/video/raw/holiday.webm': 'mine', '.factory/video/notes.txt': 'mine' });
    expect(run(RECORD, root, args, fakeFfmpeg(root, [900])).code).toBe(0);
    expect(run(RECORD, root, args, { NO_BROWSER: '1' }).code).toBe(3);
    expect(read(root, '.factory/video/raw/holiday.webm')).toBe('mine');
    expect(fs.readdirSync(path.join(root, '.factory/video')).sort()).toEqual(['notes.txt', 'raw']);
  });

  it('never overwrites the recording it converts', () => {
    const root = project();
    write(root, { '.factory/video/walkthrough.mp4': 'original' });
    const same = run(RECORD, root, ['--input', '.factory/video/walkthrough.mp4', '--out', '.factory/video'], fakeFfmpeg(root, [900]));
    expect(same).toMatchObject({ code: 2, output: expect.stringContaining('Choose another --out') as string });
    expect(read(root, '.factory/video/walkthrough.mp4')).toBe('original');
    // A link to the same folder is the same file.
    fs.symlinkSync(path.join(root, '.factory/video'), path.join(root, '.factory/alias'), 'junction');
    expect(run(RECORD, root, ['--input', '.factory/alias/walkthrough.mp4', '--out', '.factory/video']).code).toBe(2);
    expect(read(root, '.factory/video/walkthrough.mp4')).toBe('original');
  });

  it('leaves no half-finished video when ffmpeg fails', () => {
    const root = project({ ...INSTALLED, 'take.webm': 'take' });
    const env = fakeFfmpeg(root, [900]);
    write(root, { '.factory/ffmpeg.mjs': read(root, '.factory/ffmpeg.mjs').replace('status: 0', "status: args.includes('-crf') ? 1 : 0") });
    const { code, output } = run(RECORD, root, ['--input', 'take.webm', '--out', '.factory/video'], env);
    expect(code).toBe(0);
    expect(output).toContain('could not convert');
    expect(fs.readdirSync(path.join(root, '.factory/video')).sort()).toEqual(['transcript.md', 'walkthrough.json']);
    expect(read(root, 'take.webm')).toBe('take');
  });

  it('warns when the video stays too large', () => {
    const root = project();
    const { code, output } = run(RECORD, root, [...args, '--max-mb', '0.001'], fakeFfmpeg(root, [5000, 4000, 3000]));
    expect(code).toBe(0);
    expect(output).toContain('above the target');
  });

  it('keeps the recording when ffmpeg is missing', () => {
    const root = project();
    const { code, output } = run(RECORD, root, [...args, '--ffmpeg', 'no-such-ffmpeg']);
    expect(code).toBe(0);
    expect(output).toContain('ffmpeg was not found');
    expect(read(root, '.factory/video/walkthrough.webm')).toBe('webm');
    expect(manifest(root)).toMatchObject({ video: 'walkthrough.webm' });
  });

  it('never presents a failed run as a walkthrough', () => {
    const root = project();
    expect(run(RECORD, root, args, fakeFfmpeg(root, [900])).code).toBe(0);
    const failed = run(RECORD, root, args.map((a) => (a === 'flow.mjs' ? 'broken.mjs' : a)));
    expect(failed.code).toBe(1);
    expect(failed.output).toContain('Save is missing');
    expect(exists(root, '.factory/video/walkthrough.mp4')).toBe(false);
    expect(exists(root, '.factory/video/failed.webm')).toBe(true);
    expect(manifest(root)).toMatchObject({ status: 'failed', video: null, failure: { step: 'Save it' } });
  });

  it('ends, with nothing left open, when the video was not written', () => {
    const root = project();
    const { code, output } = run(RECORD, root, args, { NO_VIDEO: '1' });
    expect(output).toContain('no video was written');
    expect(code).toBe(1);
    expect(fs.readdirSync(path.join(root, '.factory/video')).filter((f) => f.startsWith('recording-'))).toEqual([]);
  });

  it('ends when it cannot create its working folder', () => {
    const root = project();
    write(root, {
      '.factory/full.mjs': `import fs from 'node:fs';
const make = fs.mkdtempSync;
fs.mkdtempSync = (prefix, ...rest) => {
  if (prefix.includes('recording-')) throw new Error('the disk is full');
  return make(prefix, ...rest);
};`,
    });
    const { code, output } = run(RECORD, root, args, { NODE_OPTIONS: `--import=${pathToFileURL(path.join(root, '.factory/full.mjs')).href}` });
    expect(output).toContain('the disk is full');
    expect(code).toBe(1);
  });

  it('removes the scenes of an earlier run', () => {
    const root = project();
    run(RECORD, root, args.map((a) => (a === 'flow.mjs' ? 'broken.mjs' : a)));
    write(root, { '.factory/one.mjs': "export default ({ step }) => step('Only this', async () => {});" });
    expect(run(RECORD, root, args.map((a) => (a === 'flow.mjs' ? '.factory/one.mjs' : a)), fakeFfmpeg(root, [900])).code).toBe(0);
    expect(fs.readdirSync(path.join(root, '.factory/video')).sort()).toEqual(['01-only-this.png', 'transcript.md', 'walkthrough.json', 'walkthrough.mp4']);
  });

  it('converts an existing recording without Playwright', () => {
    const root = project({ '.factory/take.mov': 'mov' });
    const { code, output } = run(RECORD, root, ['--input', '.factory/take.mov', '--out', '.factory/video'], fakeFfmpeg(root, [900]));
    expect(code, output).toBe(0);
    expect(manifest(root)).toMatchObject({ status: 'recorded', video: 'walkthrough.mp4', steps: [] });
    expect(exists(root, '.factory/take.mov')).toBe(true);
  });
});
