import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FactoryError } from './errors.js';

export function readIfExists(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Writes through a temporary file so an interrupted process never leaves half a file behind. */
export function writeFileAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, content, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temporary, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows reports a file briefly held by an indexer or virus scanner as EPERM/EBUSY.
      if (attempt < 10 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        sleep(20);
        continue;
      }
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  }
}

const sleep = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Far longer than any locked step. Only for a lock that names no process, because its owner died while writing it. */
const ABANDONED_MS = 10 * 60_000;

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Runs a short read-modify-write step that no other process may interleave with. The lock names its
 * owner. Only the owner removes it, or a waiting process once the owner is dead. A lock of a living
 * process is never taken, however old it is.
 */
export function withFileLock<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`;
  const token = `${process.pid} ${randomBytes(8).toString('hex')}`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + 15_000;
  while (!createLock(lock, token)) {
    removeAbandoned(lock);
    if (Date.now() > deadline) throw new FactoryError(`${lock} is held by process ${readLock(lock)?.split(' ')[0] || 'unknown'}. Try again. If that process is not a factory, delete the file.`);
    sleep(20);
  }
  try {
    return work();
  } finally {
    if (readLock(lock) === token) fs.rmSync(lock, { force: true, maxRetries: 10, retryDelay: 20 });
  }
}

/** Windows answers these while another process deletes or scans the file. */
const BUSY = ['EPERM', 'EBUSY', 'EACCES'];

function createLock(lock: string, token: string): boolean {
  try {
    fs.writeFileSync(lock, token, { flag: 'wx' });
    return true;
  } catch (error) {
    if (!['EEXIST', ...BUSY].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    return false;
  }
}

function readLock(lock: string): string | undefined {
  try {
    return readIfExists(lock);
  } catch (error) {
    if (BUSY.includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw error;
  }
}

/** True when no process can still hold the lock that has this content. */
function isAbandoned(file: string, owner: string): boolean {
  const pid = /^(\d+)\b/.exec(owner)?.[1];
  return pid === undefined ? isOld(file) : !isAlive(Number(pid));
}

function isOld(file: string): boolean {
  const since = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return since !== undefined && Date.now() - since > ABANDONED_MS;
}

function removeAbandoned(lock: string): void {
  const owner = readLock(lock);
  if (owner === undefined || !isAbandoned(lock, owner)) return;
  // One process at a time, and only if the lock is still the one that was judged. Otherwise two
  // waiting processes could both see a dead owner, and the slower one would remove the new lock.
  const guard = `${lock}.recover`;
  if (!createLock(guard, String(process.pid))) {
    const other = readLock(guard);
    if (other !== undefined && isAbandoned(guard, other)) fs.rmSync(guard, { force: true });
    return;
  }
  try {
    if (readLock(lock) === owner) fs.rmSync(lock, { force: true, maxRetries: 10, retryDelay: 20 });
  } finally {
    fs.rmSync(guard, { force: true, maxRetries: 10, retryDelay: 20 });
  }
}

const below = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/**
 * The first link on the way from a trusted folder to the target. The trusted folder and everything above
 * it may be links. For a target elsewhere, such as ../team/specs, the way starts at the folder that both
 * have in common, or at the root of its drive.
 */
export function firstLink(root: string, target: string): string | undefined {
  let start = root;
  while (!below(start, target)) start = path.dirname(start) === start ? path.parse(target).root : path.dirname(start);
  let current = start;
  for (const part of path.relative(start, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return current;
  }
  return undefined;
}

/** True when a file written to this path really ends up in the root, also through links. */
export function staysInside(root: string, file: string): boolean {
  if (!below(root, file)) return false;
  let folder = path.dirname(file);
  // lstat, so that a link to a missing folder counts as existing and fails below.
  while (!fs.lstatSync(folder, { throwIfNoEntry: false }) && folder !== root) folder = path.dirname(folder);
  try {
    return below(fs.realpathSync(root), fs.realpathSync(folder));
  } catch {
    return false;
  }
}

/** Also true for a dangling link, which a write would replace. */
export const isTaken = (target: string): boolean => fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined;

export function isDirectory(target: string): boolean {
  return fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

export function isFile(target: string): boolean {
  return fs.statSync(target, { throwIfNoEntry: false })?.isFile() ?? false;
}

export function removeDir(target: string): void {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
