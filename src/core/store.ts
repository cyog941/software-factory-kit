import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FactoryError } from '../util/errors.js';
import { readIfExists, writeFileAtomic } from '../util/fs.js';
import { ITEM_STATES, type FactoryItem } from './state.js';

/** A tracker update that could not be confirmed and must be retried. */
export interface PendingSync {
  id: string;
  op: 'status' | 'comment' | 'complete' | 'block';
  value: string;
}

interface StateFile {
  version: 1;
  items: Record<string, FactoryItem>;
  pendingSync: PendingSync[];
}

/** An id that is safe as a folder and branch name. A changed id gets a hash so two never collide. */
export function safeName(id: string): string {
  const clean = id.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return clean === id ? id : `${clean || 'item'}-${createHash('sha256').update(id).digest('hex').slice(0, 6)}`;
}

/** Paths inside .factory/. Everything in there is local runtime state and stays out of git. */
export function factoryPaths(root: string) {
  const dir = path.join(root, '.factory');
  return {
    dir,
    state: path.join(dir, 'state.json'),
    usage: path.join(dir, 'usage.json'),
    lock: path.join(dir, 'run.lock'),
    receipts: path.join(dir, 'receipts'),
    worktrees: path.join(dir, 'worktrees'),
    retros: path.join(dir, 'retros'),
    failureModes: path.join(dir, 'failure-modes.md'),
    artifacts: (id: string): string => path.join(dir, 'artifacts', safeName(id)),
  };
}

export class Store {
  readonly paths: ReturnType<typeof factoryPaths>;
  private data: StateFile = { version: 1, items: {}, pendingSync: [] };

  constructor(root: string) {
    this.paths = factoryPaths(root);
    this.reload();
  }

  reload(): void {
    const text = readIfExists(this.paths.state);
    if (text === undefined) return;
    let data: Partial<StateFile>;
    try {
      data = JSON.parse(text) as Partial<StateFile>;
    } catch {
      throw new FactoryError(`${this.paths.state} is not valid JSON. Restore it from a backup or move it aside.`);
    }
    if (data.version !== 1 || typeof data.items !== 'object' || data.items === null) {
      throw new FactoryError(`${this.paths.state} was written by an unknown version.`);
    }
    const broken = Object.values(data.items).find((item) => !ITEM_STATES.includes(item.state));
    if (broken) throw new FactoryError(`${this.paths.state} has an unknown state "${String(broken.state)}" for item ${broken.id}.`);
    this.data = { version: 1, items: data.items, pendingSync: data.pendingSync ?? [] };
  }

  items(): FactoryItem[] {
    return Object.values(this.data.items);
  }

  get(id: string): FactoryItem | undefined {
    return Object.hasOwn(this.data.items, id) ? this.data.items[id] : undefined;
  }

  put(item: FactoryItem): void {
    this.data.items[item.id] = item;
    this.save();
  }

  get pendingSync(): readonly PendingSync[] {
    return this.data.pendingSync;
  }

  setPendingSync(pending: PendingSync[]): void {
    this.data.pendingSync = pending;
    this.save();
  }

  save(): void {
    writeFileAtomic(this.paths.state, `${JSON.stringify(this.data, null, 2)}\n`);
  }

  writeArtifact(id: string, name: string, content: string): string {
    const file = path.join(this.paths.artifacts(id), name);
    writeFileAtomic(file, content);
    return file;
  }

  readArtifact(id: string, name: string): string | undefined {
    return readIfExists(path.join(this.paths.artifacts(id), name));
  }

  /** Allows one running coordinator per project. Returns the function that releases the lock. */
  lock(): () => void {
    fs.mkdirSync(this.paths.dir, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.writeFileSync(this.paths.lock, String(process.pid), { flag: 'wx' });
        return () => fs.rmSync(this.paths.lock, { force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const pid = Number(readIfExists(this.paths.lock));
        if (isAlive(pid)) throw new FactoryError(`Another "sfactory run" is active in this project (process ${pid}).`);
        fs.rmSync(this.paths.lock, { force: true });
      }
    }
    throw new FactoryError('Could not lock .factory/. Try again.');
  }
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
