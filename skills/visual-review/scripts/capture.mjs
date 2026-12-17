#!/usr/bin/env node
/**
 * Captures every step of a user flow at several screen sizes and records what can be measured:
 * failed requests, console errors, sideways scrolling, small touch targets, unnamed controls.
 * The result is evidence for an independent reviewer. This script never decides that a screen is good.
 *
 * Self-contained on purpose: it needs Node.js 20 and the project's own Playwright, nothing else.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { URL, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `Capture a user flow as evidence for a visual review.

Usage:
  node capture.mjs --url http://localhost:3000 [--path /settings ...] [options]
  node capture.mjs --url http://localhost:3000 --flow flow.mjs [options]

Options:
  --url <url>             address of the running app (required)
  --path <path>           page to capture, repeatable (default: /)
  --flow <file>           ES module that drives the app, see references/flows.md
  --viewport <w>x<h>      screen size, repeatable (default: 1440x900 and 390x844)
  --out <dir>             output folder (default: .factory/visual/<commit>)
  --commit <sha>          stop unless this checkout is at that commit
  --browser <name>        chromium, firefox or webkit (default: chromium)
  --channel <name>        installed browser to use, for example chrome or msedge
  --storage-state <file>  Playwright session file for pages behind a login
  --timeout <ms>          limit for one action (default: 10000)
  --viewport-only         capture the visible area instead of the full page
  --allow-remote          permit an address that is not on this machine
  -h, --help              show this help

Writes one PNG per step and size, and capture.json with the commit, the steps and the measurements.

Exit codes: 0 captured, 1 a step failed, 2 wrong usage, 3 Playwright is not available.`;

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
        path: { type: 'string', multiple: true, default: ['/'] },
        flow: { type: 'string' },
        viewport: { type: 'string', multiple: true, default: ['1440x900', '390x844'] },
        out: { type: 'string' },
        commit: { type: 'string' },
        browser: { type: 'string', default: 'chromium' },
        channel: { type: 'string' },
        'storage-state': { type: 'string' },
        timeout: { type: 'string', default: '10000' },
        'viewport-only': { type: 'boolean', default: false },
        'allow-remote': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    throw new Stop(EXIT.usage, `${error.message}\nRun with --help to see the options.`);
  }
  if (values.help) return undefined;

  if (!values.url || !/^https?:\/\//.test(values.url)) throw new Stop(EXIT.usage, 'Give the address of the running app: --url http://localhost:3000');
  // A path can also be a complete address, such as //example.com, so check where each one really leads.
  for (const target of ['', ...values.path]) {
    if (!URL.canParse(target, values.url)) throw new Stop(EXIT.usage, `Not a valid address: ${target || values.url}`);
    const url = new URL(target, values.url);
    if (!/^https?:$/.test(url.protocol)) throw new Stop(EXIT.usage, `--path must lead to an http or https page, not "${target}"`);
    if (!isLocal(url) && !values['allow-remote']) {
      throw new Stop(EXIT.usage, `${url.hostname} is not this machine. Flows can write data. Add --allow-remote only for a test environment.`);
    }
  }
  if (!['chromium', 'firefox', 'webkit'].includes(values.browser)) throw new Stop(EXIT.usage, '--browser must be chromium, firefox or webkit');
  if (!/^[1-9]\d*$/.test(values.timeout)) throw new Stop(EXIT.usage, '--timeout must be a number of milliseconds');
  if (values.flow && !fs.existsSync(values.flow)) throw new Stop(EXIT.usage, `Flow not found: ${values.flow}`);
  const viewports = values.viewport.map((size) => {
    const match = /^([1-9]\d{1,4})x([1-9]\d{1,4})$/.exec(size);
    if (!match) throw new Stop(EXIT.usage, `--viewport must look like 1440x900, not "${size}"`);
    return { name: size, width: Number(match[1]), height: Number(match[2]) };
  });
  return { ...values, viewports, timeout: Number(values.timeout) };
}

/** The commit that is checked out here. Evidence without one cannot be matched to a candidate. */
function readRevision(expected) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let commit;
  let dirty;
  try {
    commit = git('rev-parse', 'HEAD');
    dirty = git('status', '--porcelain') !== '';
  } catch {
    if (expected) throw new Stop(EXIT.usage, 'This folder is not a git checkout, so --commit cannot be verified.');
    return { commit: null, dirty: null };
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
  throw new Stop(EXIT.unavailable, 'Playwright is not installed in this project.');
}

/** Runs inside the page. Measures what needs no judgment; every entry is a lead to look at. */
function measurePage() {
  const visible = (element) => {
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const describe = (element) => {
    const text = element.getAttribute('aria-label') || element.innerText || element.getAttribute('name') || element.id || '';
    return `<${element.tagName.toLowerCase()}> ${text.trim().replace(/\s+/g, ' ').slice(0, 60)}`.trim();
  };
  const named = (element) =>
    ['aria-label', 'aria-labelledby', 'title', 'alt'].some((a) => element.getAttribute(a)?.trim()) ||
    element.innerText?.trim() ||
    element.labels?.length > 0 ||
    (element.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(element.type)) ||
    element.querySelector('img[alt]:not([alt=""]), svg title, [aria-label]');
  const controls = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button]')].filter(visible);
  const small = (element) => {
    const { width, height } = element.getBoundingClientRect();
    // Links inside a sentence are exempt from the minimum target size.
    return (width < 24 || height < 24) && !(element.tagName === 'A' && getComputedStyle(element).display === 'inline');
  };
  const root = document.documentElement;
  const overflow = root.scrollWidth - root.clientWidth;
  return [
    ...(overflow > 1 ? [['sideways-scroll', `the page is ${overflow}px wider than the screen`]] : []),
    ...controls.filter(small).map((e) => ['small-target', `${describe(e)} is under 24x24px`]),
    ...controls.filter((e) => !named(e)).map((e) => ['unnamed-control', `${describe(e)} has no accessible name`]),
    ...[...document.images].filter((i) => !i.hasAttribute('alt')).map((i) => ['image-without-alt', i.src.slice(0, 120)]),
  ];
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'step';
const firstLine = (error) => String(error?.message ?? error).split('\n')[0];

async function captureViewport(browser, viewport, flow, options, report, refused) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    ...(options['storage-state'] ? { storageState: options['storage-state'] } : {}),
  });
  context.setDefaultTimeout(options.timeout);
  // The proxy refuses other machines. A page from one is a failed step, not just a missing part.
  let left;
  if (!options['allow-remote']) watchRequests(context, refused, (host) => (left ??= host));
  const page = await context.newPage();
  let current = 'before the first step';
  let number = 0;
  // The same defect shows on every step of a flow, so only its first appearance is recorded.
  const seen = new Set();
  const observe = (kind, detail) => {
    if (seen.has(`${kind} ${detail}`)) return;
    seen.add(`${kind} ${detail}`);
    report.observations.push({ viewport: viewport.name, step: current, kind, detail });
  };
  page.on('console', (message) => message.type() === 'error' && observe('console-error', message.text().slice(0, 300)));
  page.on('pageerror', (error) => observe('page-error', firstLine(error)));
  page.on('requestfailed', (request) => observe('request-failed', `${request.method()} ${request.url().split('?')[0]}`));
  page.on('response', (response) => response.status() >= 400 && observe('http-error', `${response.status()} ${response.url().split('?')[0]}`));

  const shoot = async (name) => {
    const file = `${viewport.name}-${String(++number).padStart(2, '0')}-${slug(name)}.png`;
    // As wide as the screen, as a person would see it. Sideways scrolling is measured separately.
    const area = options['viewport-only'] ? {} : { fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height: 1_000_000 } };
    await page.screenshot({ path: path.join(options.out, file), animations: 'disabled', ...area });
    report.shots.push({ viewport: viewport.name, step: name, file, path: new URL(page.url()).pathname });
  };
  const step = async (name, action) => {
    current = name;
    await action?.();
    if (left) throw new Error('left this machine');
    await shoot(name);
    for (const [kind, detail] of await page.evaluate(measurePage)) observe(kind, detail);
  };

  try {
    await flow({ page, step, url: options.url, viewport });
    if (left) throw new Error('left this machine');
    if (number === 0) throw new Error('The flow finished without calling step().');
  } catch (error) {
    const reason = left ? `The page went to ${left}, which is not this machine. Add --allow-remote only for a test environment.` : firstLine(error);
    report.failures.push({ viewport: viewport.name, step: current, error: reason });
    await shoot(`failed ${current}`).catch(() => undefined);
  } finally {
    await context.close();
  }
}

/** Without a flow, each path is one step. */
const visitPaths = (paths) => async ({ page, step, url }) => {
  for (const target of paths) {
    await step(target === '/' ? 'home' : target, () => page.goto(new URL(target, url).href, { waitUntil: 'load' }));
  }
};

/** Removes the captures of an earlier run, so old and new screens are never judged together. */
function clearEarlierRun(out) {
  try {
    const { shots } = JSON.parse(fs.readFileSync(path.join(out, 'capture.json'), 'utf8'));
    for (const { file } of shots) fs.rmSync(path.join(out, path.basename(file)), { force: true });
  } catch {
    // Nothing to clear.
  }
}

async function main() {
  const options = readOptions();
  if (!options) return console.log(HELP);
  const revision = readRevision(options.commit);
  options.out = path.resolve(options.out ?? path.join('.factory', 'visual', revision.commit?.slice(0, 12) ?? 'no-commit'));
  fs.mkdirSync(options.out, { recursive: true });
  clearEarlierRun(options.out);

  const report = {
    version: 1,
    status: 'evidence_missing',
    ...revision,
    url: options.url,
    flow: options.flow ?? null,
    viewports: options.viewports.map((v) => v.name),
    capturedAt: new Date().toISOString(),
    browser: null,
    shots: [],
    failures: [],
    observations: [],
  };
  const refused = new Set();
  const save = () => fs.writeFileSync(path.join(options.out, 'capture.json'), `${JSON.stringify(report, null, 2)}\n`);

  const proxy = options['allow-remote'] ? undefined : await startLocalProxy();
  let browser;
  try {
    const playwright = await loadPlaywright();
    const launch = { ...(options.channel ? { channel: options.channel } : {}), ...(proxy ? { proxy: { server: proxy.address } } : {}) };
    browser = await playwright[options.browser].launch(launch).catch((error) => {
      throw new Stop(EXIT.unavailable, `The browser did not start: ${firstLine(error)}`);
    });
  } catch (error) {
    proxy?.close();
    save();
    if (error.code !== EXIT.unavailable) throw error;
    throw new Stop(
      EXIT.unavailable,
      `${error.message}
No screen was captured, so there is nothing to judge yet. Either install it:
  npm install --save-dev playwright
  npx playwright install ${options.browser}
or capture these sizes by hand into ${options.out}: ${report.viewports.join(', ')}
Until then the visual review is BLOCKED (evidence missing), not passed.`,
    );
  }

  try {
    report.browser = `${options.browser} ${browser.version()}`;
    let flow = visitPaths(options.path);
    if (options.flow) {
      flow = (await import(pathToFileURL(path.resolve(options.flow)).href)).default;
      if (typeof flow !== 'function') throw new Stop(EXIT.usage, `${options.flow} must export a default function`);
    }
    for (const viewport of options.viewports) await captureViewport(browser, viewport, flow, options, report, refused);
    report.status = report.failures.length === 0 ? 'captured' : 'failed';
  } finally {
    // First, because an open proxy keeps this command running when a later step fails.
    proxy?.close();
    await browser.close().catch(() => undefined);
    save();
  }

  console.log(`${report.shots.length} captures of ${revision.commit?.slice(0, 12) ?? 'an unknown commit'} in ${options.out}`);
  if (revision.dirty) console.log('WARN The checkout has uncommitted changes, so these captures do not prove the commit.');
  if (refused.size > 0) console.log(`WARN Not loaded, because only this machine is allowed: ${[...refused].join(', ')}`);
  for (const o of report.observations) console.log(`  LOOK ${o.viewport} "${o.step}": ${o.kind}, ${o.detail}`);
  for (const f of report.failures) console.error(`  FAIL ${f.viewport} "${f.step}": ${f.error}`);
  if (report.failures.length > 0) process.exitCode = EXIT.failed;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Stop ? error.message : error);
  process.exitCode = error instanceof Stop ? error.code : EXIT.failed;
}
