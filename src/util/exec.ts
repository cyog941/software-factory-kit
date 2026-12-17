import spawn from 'cross-spawn';
import { spawn as nodeSpawn } from 'node:child_process';
import { redact } from './redact.js';

export interface ExecOptions {
  cwd?: string;
  /** Text written to the child's stdin. Stdin is closed immediately when omitted. */
  input?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** True when there is no such executable, or none this user may run. */
  notFound?: boolean;
  timedOut?: boolean;
}

/**
 * Every external process in the factory goes through this signature. Commands are always
 * argument arrays (never shell strings), and tests replace it with a fake.
 */
export type Exec = (command: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

/** Time a process gets to stop by itself, and to stop its own children, after a timeout. */
const GRACE_MS = 3000;

function killTree(pid: number | undefined, kill: () => void): void {
  if (pid !== undefined && process.platform === 'win32') {
    // Killing a .cmd shim leaves its children running, so end the whole tree.
    nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', kill);
    return;
  }
  kill();
}

export const realExec: Exec = (command, args, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: Omit<ExecResult, 'stdout' | 'stderr'> & { extra?: string }): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const { extra, ...rest } = result;
      const stderr = Buffer.concat(err).toString('utf8');
      resolve({ ...rest, stdout: Buffer.concat(out).toString('utf8'), stderr: extra ? `${stderr}${extra}` : stderr });
    };

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        // SIGTERM first: npm and similar wrappers pass it on to the processes they started.
        killTree(child.pid, () => child.kill('SIGTERM'));
        timer = setTimeout(() => {
          child.kill('SIGKILL');
          // A surviving grandchild may hold the pipes open, so do not wait for them to close.
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({ code: 124, timedOut: true, extra: '\nTimed out.' });
        }, GRACE_MS);
      }, options.timeoutMs);
    }

    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', (error: NodeJS.ErrnoException) => {
      // Linux reports EACCES for a missing command when PATH contains a folder it may not read.
      const notFound = error.code === 'ENOENT' || error.code === 'EACCES';
      finish({ code: 127, extra: error.message, ...(notFound ? { notFound } : {}) });
    });
    child.on('close', (code) => {
      finish(timedOut ? { code: 124, timedOut: true, extra: '\nTimed out.' } : { code: code ?? 1 });
    });
    // The child may exit before reading its input; that is reported through its exit code.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input ?? '');
  });

/** Last useful lines of a failed command, for error messages. Redacted before it is shortened. */
export function failureText(result: ExecResult): string {
  const text = redact(result.stderr.trim() || result.stdout.trim()).split(/\r?\n/).filter(Boolean);
  return text.slice(-3).join(' ').slice(0, 500) || `exit code ${result.code}`;
}
