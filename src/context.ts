import os from 'node:os';
import path from 'node:path';
import { realExec, type Exec } from './util/exec.js';
import { findPackageRoot } from './util/package.js';
import { consoleOutput, type Output } from './util/ui.js';
import { createWhich, type Which } from './util/which.js';

/** Everything the factory needs from the outside world, so tests can replace any part of it. */
export interface Context {
  cwd: string;
  home: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  packageRoot: string;
  exec: Exec;
  fetch: typeof fetch;
  which: Which;
  now: () => Date;
  out: Output;
  /** True when a person can answer questions in this terminal. */
  interactive: boolean;
}

export function createContext(overrides: Partial<Context> = {}): Context {
  const env = overrides.env ?? process.env;
  const home = overrides.home ?? os.homedir();
  const platform = overrides.platform ?? process.platform;
  return {
    cwd: process.cwd(),
    packageRoot: overrides.packageRoot ?? findPackageRoot(),
    exec: realExec,
    fetch: globalThis.fetch,
    // The T3 Code desktop app installs its CLI here without always adding it to PATH.
    which: createWhich(env, platform, [path.join(home, '.t3', 'bin')]),
    now: () => new Date(),
    out: consoleOutput,
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY && !env.CI),
    ...overrides,
    env,
    home,
    platform,
  };
}
