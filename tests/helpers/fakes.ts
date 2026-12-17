import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach } from 'vitest';
import { loadCurrentPreset } from '../../src/config/load.js';
import { factorySchema, type FactoryConfig } from '../../src/config/factory-schema.js';
import { createContext, type Context } from '../../src/context.js';
import { createItem, type FactoryItem } from '../../src/core/state.js';
import type { Exec, ExecOptions, ExecResult } from '../../src/util/exec.js';
import { findPackageRoot } from '../../src/util/package.js';

export const packageRoot = findPackageRoot();
export const preset = loadCurrentPreset(packageRoot).config;
export const NOW = new Date('2026-12-17T12:00:00.000Z');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

export function tempDir(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sfactory-test-')));
  dirs.push(dir);
  return dir;
}

/** The checksum of PNG, bit by bit as in its specification. */
function checksum(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}

export function pngChunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const chunk = Buffer.concat([Buffer.alloc(4), Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  chunk.writeUInt32BE(data.length);
  chunk.writeUInt32BE(checksum(chunk.subarray(4, -4)), data.length + 8);
  return chunk;
}

export function pngHeader(width: number, height: number, ...format: number[]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set(format.length > 0 ? format : [1], 8);
  return pngChunk('IHDR', header);
}

export const pngFile = (...chunks: Buffer[]): Buffer => Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), ...chunks]);

/** An empty black and white picture of this size. */
export const png = (width: number, height: number): Buffer =>
  pngFile(pngHeader(width, height), pngChunk('IDAT', deflateSync(Buffer.alloc((Math.ceil(width / 8) + 1) * height))), pngChunk('IEND'));

export function write(root: string, files: Record<string, string | Buffer>): void {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

export const read = (...parts: string[]): string => fs.readFileSync(path.join(...parts), 'utf8');
export const exists = (...parts: string[]): boolean => fs.existsSync(path.join(...parts));

/** Git without the developer's own settings, hooks, signing or identity. */
export const gitEnv: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: path.join(packageRoot, 'tests', 'helpers', 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
};

export function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  return execFileSync('git', args, { cwd, env: { ...gitEnv, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function tempRepo(files: Record<string, string> = { 'README.md': '# Sample\n' }): string {
  const root = tempDir();
  git(root, ['init', '--quiet', '--initial-branch=main']);
  write(root, files);
  git(root, ['add', '--all']);
  git(root, ['commit', '--quiet', '--message', 'chore: start']);
  return root;
}

export interface Call {
  command: string;
  args: string[];
  options: ExecOptions;
}

type Reply = Partial<ExecResult> | ((call: Call) => Partial<ExecResult> | undefined);

/** Records every call. Replies come from the handler; anything it ignores "is not installed". */
export function fakeExec(reply: Reply = { code: 0 }): Exec & { calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (command, args, options = {}) => {
    const call = { command, args: [...args], options };
    calls.push(call);
    const result = typeof reply === 'function' ? reply(call) : reply;
    if (!result) return { code: 127, stdout: '', stderr: 'not found', notFound: true };
    return { code: 0, stdout: '', stderr: '', ...result };
  };
  return Object.assign(exec, { calls });
}

export interface HttpCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

/** A fetch that never touches the network. */
export function fakeFetch(reply: (call: HttpCall) => unknown): typeof fetch & { calls: HttpCall[] } {
  const calls: HttpCall[] = [];
  const fetcher = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const call: HttpCall = {
      method: init.method ?? 'GET',
      url: new URL(input),
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const result = reply(call);
    if (result instanceof Response) return result;
    return result === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(result), { status: 200 });
  };
  return Object.assign(fetcher, { calls });
}

export interface TestContext extends Context {
  lines: string[];
  text(): string;
}

export function testContext(overrides: Partial<Context> = {}): TestContext {
  const lines: string[] = [];
  const base = createContext({
    home: overrides.home ?? path.join(os.tmpdir(), 'sfactory-no-home'),
    env: gitEnv,
    which: () => undefined,
    fetch: fakeFetch(() => {
      throw new Error('The network is off in tests.');
    }),
    now: () => NOW,
    interactive: false,
    out: { log: (m = '') => void lines.push(m), error: (m) => void lines.push(m) },
    ...overrides,
  });
  // Real processes started by tests (git, node) also run without the developer's settings.
  const exec = overrides.exec ?? ((command, args, options = {}) => base.exec(command, args, { env: gitEnv, ...options }));
  return { ...base, exec, lines, text: () => lines.join('\n') };
}

export function factoryConfig(overrides: Record<string, unknown> = {}): FactoryConfig {
  return factorySchema.parse({ version: 1, project: { name: 'sample' }, ...overrides });
}

export function item(overrides: Partial<FactoryItem> = {}): FactoryItem {
  return {
    ...createItem({ id: 'spec-1', title: 'Add a thing', labels: [], priority: 3, slot: 'general-coder', risk: 'yellow', uiChange: false, humanReview: false }, NOW),
    ...overrides,
  };
}

export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);

export function review(overrides: Partial<FactoryItem['reviews'][number]> = {}): FactoryItem['reviews'][number] {
  return { kind: 'full', model: 'gemini-4-neon', family: 'google', verdict: 'PASS', sha: SHA_A, summary: 'ok', findings: [], at: NOW.toISOString(), ...overrides };
}
