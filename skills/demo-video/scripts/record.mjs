#!/usr/bin/env node
/**
 * Records a walkthrough of one exact commit and turns it into a small MP4 for a pull request.
 * Drives the app with the same flow files as the visual-review skill's capture script.
 *
 * Self-contained on purpose: it needs Node.js 20, the project's own Playwright, and ffmpeg for MP4.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { URL, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `Record a walkthrough of the checked-out commit.

Usage:
  node record.mjs --url http://localhost:3000 --flow flow.mjs [options]
  node record.mjs --input recording.mov [options]

Options:
  --url <url>             address of the running app
  --flow <file>           ES module that drives the app; each step becomes a caption
  --input <file>          convert an existing recording (terminal, simulator) instead
  --title <text>          heading of the transcript
  --out <dir>             output folder (default: .factory/walkthrough/<commit>)
  --commit <sha>          stop unless this checkout is at that commit
  --size <w>x<h>          video size (default: 1280x720)
  --hold <ms>             pause after each step (default: 1800)
  --max-mb <n>            target size of the MP4 (default: 10)
  --channel <name>        installed browser to use, for example chrome or msedge
  --storage-state <file>  Playwright session file for pages behind a login
  --ffmpeg <path>         ffmpeg command (default: ffmpeg)
  --no-captions           do not draw step captions and the pointer on the page
  --allow-remote          permit an address that is not on this machine
  -h, --help              show this help

Writes walkthrough.mp4, transcript.md, one PNG per step, and walkthrough.json with the commit and
the checksum of the video. Without ffmpeg the recording stays a .webm file.

Exit codes: 0 recorded, 1 a step failed, 2 wrong usage, 3 Playwright is not available.`;

const EXIT = { failed: 1, usage: 2, unavailable: 3 };

class Stop extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const isLocal = (url) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');

/**
 * Every request of the browser goes through this small proxy, and only this machine is answered. The
 * check therefore happens before a connection exists, for pages, scripts, sockets and each hop of a
 * redirect. Playwright's own request routing does not see redirects.
 */
async function startLocalProxy() {
  const target = (address, defaultPort) => {
    const url = URL.canParse(address) ? new URL(address) : undefined;
    if (!url || !isLocal(url)) return undefined;
    // Not every system resolves names such as app.localhost.
    const host = url.hostname.endsWith('.localhost') ? 'localhost' : url.hostname.replace(/^\[|\]$/g, '');
    return { host, port: Number(url.port || defaultPort), path: url.pathname + url.search };
  };
  const server = http.createServer((request, response) => {
    const to = target(request.url, 80);
    if (!to) return request.destroy();
    const upstream = http.request({ ...to, method: request.method, headers: request.headers, agent: false }, (answer) => {
      response.writeHead(answer.statusCode, answer.statusMessage, answer.rawHeaders);
      answer.pipe(response);
    });
    upstream.on('error', () => response.destroy());
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });
  // https and WebSocket connections ask for a tunnel. Either end can stay open for as long as it likes.
  const sockets = new Set();
  server.on('connection', (socket) => sockets.add(socket));
  server.on('connect', (request, socket, head) => {
    const to = target(`https://${request.url}`, 443);
    socket.on('error', () => undefined);
    if (!to) return socket.destroy();
    const upstream = net.connect(to.port, to.host, () => {
      socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const close = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return { address: `http://127.0.0.1:${server.address().port}`, close };
}

/** Reports what the pages wanted from other machines. The browser's own background traffic is not listed. */
function watchRequests(context, refused, onLeave) {
  context.on('request', (request) => {
    if (!/^https?:/.test(request.url()) || isLocal(new URL(request.url()))) return;
    const { hostname } = new URL(request.url());
    refused.add(hostname);
    if (!request.isNavigationRequest()) return;
    try {
      if (request.frame().parentFrame()) return;
    } catch {
      // The frame does not exist yet, so this is a new page.
    }
    onLeave(hostname);
  });
}

function readOptions() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        url: { type: 'string' },
        flow: { type: 'string' },
        input: { type: 'string' },
        title: { type: 'string', default: 'Walkthrough' },
        out: { type: 'string' },
        commit: { type: 'string' },
        size: { type: 'string', default: '1280x720' },
        hold: { type: 'string', default: '1800' },
        'max-mb': { type: 'string', default: '10' },
        channel: { type: 'string' },
        'storage-state': { type: 'string' },
        ffmpeg: { type: 'string', default: 'ffmpeg' },
        'no-captions': { type: 'boolean', default: false },
        'allow-remote': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    throw new Stop(EXIT.usage, `${error.message}\nRun with --help to see the options.`);
  }
  if (values.help) return undefined;

  if (Boolean(values.input) === Boolean(values.url && values.flow)) throw new Stop(EXIT.usage, 'Give either --url with --flow, or --input.');
  for (const file of [values.flow, values.input].filter(Boolean)) {
    if (!fs.existsSync(file)) throw new Stop(EXIT.usage, `File not found: ${file}`);
  }
  if (values.url) {
    if (!/^https?:\/\//.test(values.url)) throw new Stop(EXIT.usage, '--url must start with http:// or https://');
    const address = new URL(values.url);
    if (!isLocal(address) && !values['allow-remote']) {
      throw new Stop(EXIT.usage, `${address.hostname} is not this machine. Flows can write data. Add --allow-remote only for a test environment.`);
    }
  }
  const size = /^([1-9]\d{2,3})x([1-9]\d{2,3})$/.exec(values.size);
  if (!size) throw new Stop(EXIT.usage, '--size must look like 1280x720');
  if (!/^\d+$/.test(values.hold)) throw new Stop(EXIT.usage, '--hold must be a number of milliseconds');
  if (!(Number(values['max-mb']) > 0)) throw new Stop(EXIT.usage, '--max-mb must be a number above 0');
  return { ...values, hold: Number(values.hold), maxBytes: Number(values['max-mb']) * 1_000_000, size: { width: Number(size[1]), height: Number(size[2]) } };
}

/** The commit that is checked out here. A video of some other version proves nothing. */
function readRevision(expected) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let commit;
  let dirty;
  try {
    commit = git('rev-parse', 'HEAD');
    dirty = git('status', '--porcelain') !== '';
  } catch {
    throw new Stop(EXIT.usage, 'This folder has no git commit, and a walkthrough must belong to one.');
  }
  if (expected && (expected.length < 7 || !commit.startsWith(expected.toLowerCase()))) {
    throw new Stop(EXIT.usage, `This checkout is at ${commit.slice(0, 12)}, not at ${expected}. Run from the candidate's worktree.`);
  }
  return { commit, dirty };
}

/** Finds Playwright in the project first: this file usually lives in a linked folder elsewhere. */
async function loadPlaywright() {
  const require = createRequire(path.join(process.cwd(), 'package.json'));
  for (const name of ['playwright', '@playwright/test', 'playwright-core']) {
    try {
      const loaded = await import(pathToFileURL(require.resolve(name)).href);
      return loaded.default ?? loaded;
    } catch {
      // Not installed under this name.
    }
  }
  throw new Error('Playwright is not installed in this project.');
}

/** Runs inside the page on every navigation: shows where the pointer is. */
function installPointer() {
  const dot = document.createElement('div');
  dot.setAttribute('aria-hidden', 'true');
  Object.assign(dot.style, {
    position: 'fixed', zIndex: '2147483647', width: '22px', height: '22px', margin: '-11px 0 0 -11px', borderRadius: '50%', left: '-50px',
    background: 'rgba(245,158,11,.45)', border: '2px solid #F59E0B', pointerEvents: 'none', transition: 'left .15s, top .15s',
  });
  document.addEventListener('mousemove', (event) => {
    if (!dot.isConnected) document.documentElement.append(dot);
    dot.style.left = `${event.clientX}px`;
    dot.style.top = `${event.clientY}px`;
  }, true);
}

/** Runs inside the page: names the step and the commit. The bar never receives clicks. */
function showCaption({ text, commit }) {
  let bar = document.getElementById('walkthrough-caption');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'walkthrough-caption';
    bar.setAttribute('aria-hidden', 'true');
    Object.assign(bar.style, {
      position: 'fixed', zIndex: '2147483646', left: '0', right: '0', bottom: '0', display: 'flex', justifyContent: 'space-between', gap: '24px',
      padding: '12px 20px', background: 'rgba(13,17,23,.88)', color: '#F5F1E8', font: '600 18px/1.4 system-ui, sans-serif', pointerEvents: 'none',
    });
    bar.append(document.createElement('span'), document.createElement('code'));
    document.documentElement.append(bar);
  }
  bar.children[0].textContent = text;
  bar.children[1].textContent = commit;
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'step';
const firstLine = (error) => String(error?.message ?? error).split('\n')[0];
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Plays the flow in a fresh browser and returns the raw recording. */
async function recordFlow(options, revision, report) {
  const proxy = options['allow-remote'] ? undefined : await startLocalProxy();
  // Whatever happens from here on, nothing may stay open: an open proxy or browser keeps this command running.
  const open = {};
  try {
    return await recordThrough(proxy, open, options, revision, report);
  } finally {
    proxy?.close();
    await open.browser?.close().catch(() => undefined);
    if (open.scratch) fs.rmSync(open.scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function recordThrough(proxy, open, options, revision, report) {
  let page;
  let context;
  // The proxy refuses other machines. A page from one is a failed step, not just a missing part.
  let left;
  const refused = new Set();
  // A folder of its own, because the output folder can hold files that are not ours to delete.
  open.scratch = fs.mkdtempSync(path.join(options.out, 'recording-'));
  try {
    const playwright = await loadPlaywright();
    open.browser = await playwright.chromium.launch({
      slowMo: 120,
      ...(options.channel ? { channel: options.channel } : {}),
      ...(proxy ? { proxy: { server: proxy.address } } : {}),
    });
    context = await open.browser.newContext({
      viewport: options.size,
      recordVideo: { dir: open.scratch, size: options.size },
      ...(options['storage-state'] ? { storageState: options['storage-state'] } : {}),
    });
    context.setDefaultTimeout(10_000);
    if (!options['no-captions']) await context.addInitScript(installPointer);
    if (proxy) watchRequests(context, refused, (host) => (left ??= host));
    page = await context.newPage();
  } catch (error) {
    throw new Stop(
      EXIT.unavailable,
      `${firstLine(error)}
Nothing was recorded. Either install the recorder:
  npm install --save-dev playwright
  npx playwright install chromium ffmpeg
or record the screen with any tool and convert that file with --input.`,
    );
  }

  const started = Date.now();
  let current = 'before the first step';
  const caption = async (text) => {
    if (!options['no-captions'] && page.url() !== 'about:blank') await page.evaluate(showCaption, { text, commit: revision.commit.slice(0, 7) });
  };
  const step = async (name, action) => {
    current = name;
    await caption(name);
    const at = (Date.now() - started) / 1000;
    await action?.();
    if (left) throw new Error('left this machine');
    // Once more, because the action may have opened another page.
    await caption(name);
    const file = `${String(report.steps.length + 1).padStart(2, '0')}-${slug(name)}.png`;
    await page.screenshot({ path: path.join(options.out, file) });
    report.steps.push({ at: clock(at), name, file });
    await wait(options.hold);
  };
  try {
    const flow = (await import(pathToFileURL(path.resolve(options.flow)).href)).default;
    if (typeof flow !== 'function') throw new Error(`${options.flow} must export a default function`);
    await flow({ page, step, url: options.url, viewport: { name: `${options.size.width}x${options.size.height}`, ...options.size } });
    if (left) throw new Error('left this machine');
    if (report.steps.length === 0) throw new Error('The flow finished without calling step().');
  } catch (error) {
    const reason = left ? `The page went to ${left}, which is not this machine. Add --allow-remote only for a test environment.` : firstLine(error);
    report.failure = { step: current, error: reason };
  }
  const video = page.video();
  await context.close();
  const raw = path.join(options.out, report.failure ? 'failed.webm' : 'walkthrough.webm');
  fs.renameSync(await video.path(), raw);
  if (refused.size > 0) console.log(`WARN Not loaded, because only this machine is allowed: ${[...refused].join(', ')}`);
  return raw;
}

/**
 * H.264 with a browser-friendly layout. Lowers the quality step by step until the file fits. Works
 * in a folder of its own, so walkthrough.mp4 appears only once it is complete and verified.
 */
function encode(input, options, revision) {
  const scratch = fs.mkdtempSync(path.join(options.out, 'encoding-'));
  try {
    return encodeIn(scratch, input, options, revision);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function encodeIn(scratch, input, options, revision) {
  const output = path.join(scratch, 'walkthrough.mp4');
  const ffmpeg = (args) => spawnSync(options.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], { encoding: 'utf8', windowsHide: true });
  for (const quality of ['23', '28', '33']) {
    const result = ffmpeg([
      '-y', '-i', input, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-r', '30', '-c:v', 'libx264', '-preset', 'slow', '-crf', quality,
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-metadata', `comment=commit ${revision.commit}`, output,
    ]);
    if (result.error) return { warning: `ffmpeg was not found (${options.ffmpeg}), so there is no MP4. Install it from https://ffmpeg.org and convert with --input.` };
    if (result.status !== 0) return { warning: `ffmpeg could not convert the recording: ${result.stderr.trim().split('\n').at(-1)}` };
    if (fs.statSync(output).size <= options.maxBytes) break;
  }
  // Decoding the whole file is the only proof that it plays.
  const check = ffmpeg(['-i', output, '-f', 'null', '-']);
  if (check.status !== 0 || check.stderr.trim()) return { warning: `The MP4 is damaged: ${check.stderr.trim().split('\n')[0]}` };
  const size = fs.statSync(output).size;
  const file = path.join(options.out, 'walkthrough.mp4');
  fs.renameSync(output, file);
  return { file, ...(size > options.maxBytes ? { warning: `The MP4 is ${(size / 1e6).toFixed(1)} MB, above the target of ${options['max-mb']} MB. Shorten the flow or lower --size.` } : {}) };
}

function transcript(options, revision, report) {
  return `# ${options.title}

Commit \`${revision.commit}\`${revision.dirty ? ' with uncommitted changes' : ''}, recorded ${report.recordedAt}.

${report.steps.map((s) => `- ${s.at} ${s.name} (${s.file})`).join('\n') || 'Converted from an existing recording. Describe the scenes here.'}
`;
}

/** True when both names lead to the same file, also through links or another spelling. */
function sameFile(a, b) {
  const [one, two] = [a, b].map((file) => fs.statSync(file, { bigint: true, throwIfNoEntry: false }));
  return Boolean(one && two && one.ino === two.ino && one.dev === two.dev);
}

/** An earlier video or scene must never look like the result of this run. */
function clearEarlierRun({ out, input }) {
  let scenes = [];
  try {
    scenes = JSON.parse(fs.readFileSync(path.join(out, 'walkthrough.json'), 'utf8')).steps.map((s) => path.basename(s.file));
  } catch {
    // No earlier run.
  }
  for (const file of ['walkthrough.mp4', 'walkthrough.webm', 'failed.webm', 'transcript.md', 'walkthrough.json', ...scenes]) {
    if (!input || !sameFile(input, path.join(out, file))) fs.rmSync(path.join(out, file), { force: true });
  }
}

async function main() {
  const options = readOptions();
  if (!options) return console.log(HELP);
  const revision = readRevision(options.commit);
  options.out = path.resolve(options.out ?? path.join('.factory', 'walkthrough', revision.commit.slice(0, 12)));
  fs.mkdirSync(options.out, { recursive: true });
  if (options.input && sameFile(options.input, path.join(options.out, 'walkthrough.mp4'))) {
    throw new Stop(EXIT.usage, '--input is the file that this command writes. Choose another --out, or rename the recording first.');
  }
  clearEarlierRun(options);

  const report = { version: 1, status: 'failed', ...revision, url: options.url ?? null, recordedAt: new Date().toISOString(), video: null, sha256: null, bytes: null, steps: [] };
  const save = () => fs.writeFileSync(path.join(options.out, 'walkthrough.json'), `${JSON.stringify(report, null, 2)}\n`);
  const recording = options.input ? path.resolve(options.input) : await recordFlow(options, revision, report);
  if (report.failure) {
    save();
    throw new Stop(EXIT.failed, `Step "${report.failure.step}" failed: ${report.failure.error}\nThis is not a walkthrough. See ${recording}`);
  }

  const { file, warning } = encode(recording, options, revision);
  const video = file ?? recording;
  if (file && !options.input) fs.rmSync(recording);
  Object.assign(report, {
    status: 'recorded',
    video: path.relative(options.out, video).split(path.sep).join('/'),
    sha256: createHash('sha256').update(fs.readFileSync(video)).digest('hex'),
    bytes: fs.statSync(video).size,
  });
  fs.writeFileSync(path.join(options.out, 'transcript.md'), transcript(options, revision, report));
  save();

  console.log(`Walkthrough of ${revision.commit.slice(0, 12)}: ${video} (${(report.bytes / 1e6).toFixed(2)} MB)`);
  if (warning) console.log(`WARN ${warning}`);
  if (revision.dirty) console.log('WARN The checkout has uncommitted changes, so this video does not prove the commit.');
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Stop ? error.message : error);
  process.exitCode = error instanceof Stop ? error.code : EXIT.failed;
}
