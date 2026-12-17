import fs from 'node:fs';
import path from 'node:path';
import { isMap, parseDocument } from 'yaml';
import type { ItemState } from '../core/state.js';
import { FactoryError } from '../util/errors.js';
import { firstLink, isDirectory, isFile, readIfExists, writeFileAtomic } from '../util/fs.js';
import { STATE_TEXT, byPriority, type TrackerAdapter, type TrackerHealth, type WorkItem } from './types.js';

export const SPEC_FOLDERS = ['inbox', 'active', 'completed', 'blocked'] as const;
type SpecFolder = (typeof SPEC_FOLDERS)[number];

interface SpecFile {
  folder: SpecFolder;
  file: string;
  item: WorkItem;
  draft: boolean;
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/;
const LOG_HEADING = '## Factory log';

/** Reads a Markdown spec. Front matter is optional; the title falls back to the first heading. */
export function parseSpec(text: string, fileName: string): { item: WorkItem; draft: boolean } {
  const match = FRONT_MATTER.exec(text);
  const body = (match ? text.slice(match[0].length) : text).split(`\n${LOG_HEADING}`)[0]!.trim();
  let meta: Record<string, unknown> = {};
  if (match) {
    const document = parseDocument(match[1]!);
    if (document.errors.length > 0) throw new FactoryError(`${fileName}: the front matter is not valid YAML.`);
    if (isMap(document.contents)) meta = document.toJS() as Record<string, unknown>;
  }
  const word = (value: unknown): string | undefined =>
    typeof value === 'string' || typeof value === 'number' ? String(value).trim() || undefined : undefined;
  const id = word(meta.id) ?? path.basename(fileName, path.extname(fileName));
  const priority = Number(meta.priority);
  const labels = (Array.isArray(meta.labels) ? (meta.labels as unknown[]) : []).map(word).filter((l): l is string => l !== undefined);
  const slot = word(meta.slot);
  return {
    draft: word(meta.status) === 'draft',
    item: {
      id,
      title: word(meta.title) ?? /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? id,
      body,
      labels: slot ? [...labels, `slot:${slot}`] : labels,
      priority: priority >= 1 && priority <= 5 ? priority : 3,
    },
  };
}

/** Work as Markdown files: specs/inbox → active → completed or blocked. No account needed. */
export class LocalSpecsAdapter implements TrackerAdapter {
  readonly name = 'local';

  constructor(
    private readonly dir: string,
    private readonly now: () => Date,
    /** The trusted project folder. Everything between it and the specs must be real. */
    private readonly root: string,
  ) {}

  /**
   * Specs often arrive with a pull or a pull request. A link on the way to them could lead to any file
   * on this machine, and its content would be sent to an agent, so only real files and folders count.
   */
  private refuseLink(target: string): void {
    const link = firstLink(this.root, target);
    if (link) throw new FactoryError(`${link} is a link. Specs must be regular files in regular folders. Replace it with the file itself, or name the real folder in tracker.local.path.`);
  }

  private specs(folders: readonly SpecFolder[] = SPEC_FOLDERS): SpecFile[] {
    this.refuseLink(this.dir);
    const specs = folders.flatMap((folder) => {
      const dir = path.join(this.dir, folder);
      this.refuseLink(dir);
      if (!isDirectory(dir)) return [];
      return fs
        .readdirSync(dir)
        .filter((name) => name.toLowerCase().endsWith('.md') && name.toLowerCase() !== 'readme.md')
        .sort()
        .map((name) => {
          const file = path.join(dir, name);
          this.refuseLink(file);
          if (!isFile(file)) throw new FactoryError(`${file} is not a regular file. Remove or rename it.`);
          return { folder, file, ...parseSpec(readIfExists(file) ?? '', name) };
        });
    });
    const ids = new Map<string, string>();
    for (const spec of specs) {
      const other = ids.get(spec.item.id);
      if (other) throw new FactoryError(`Two specs share the id "${spec.item.id}": ${other} and ${spec.file}. Rename one.`);
      ids.set(spec.item.id, spec.file);
    }
    return specs;
  }

  private find(id: string): SpecFile | undefined {
    return this.specs().find((s) => s.item.id === id);
  }

  private require(id: string): SpecFile {
    const spec = this.find(id);
    if (!spec) throw new FactoryError(`There is no spec with the id "${id}" in ${this.dir}.`);
    return spec;
  }

  private move(spec: SpecFile, folder: SpecFolder): void {
    if (spec.folder === folder) return;
    const target = path.join(this.dir, folder, path.basename(spec.file));
    if (fs.existsSync(target)) throw new FactoryError(`${target} already exists. Rename one of the two specs.`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(spec.file, target);
    spec.file = target;
    spec.folder = folder;
  }

  private log(spec: SpecFile, message: string): void {
    const text = readIfExists(spec.file) ?? '';
    const heading = text.includes(`\n${LOG_HEADING}`) ? '' : `\n${LOG_HEADING}\n\n`;
    const entry = message.trim().replace(/\r?\n/g, '\n  ');
    writeFileAtomic(spec.file, `${text.trimEnd()}\n${heading}- ${this.now().toISOString()} ${entry}\n`);
  }

  async check(): Promise<TrackerHealth> {
    const missing = SPEC_FOLDERS.filter((folder) => !isDirectory(path.join(this.dir, folder)));
    if (missing.length > 0) return { ok: false, message: `missing folders in ${this.dir}: ${missing.join(', ')}` };
    const specs = this.specs(['inbox']);
    const ready = specs.filter((s) => !s.draft).length;
    return { ok: true, message: `specs folder found (${ready} ready, ${specs.length - ready} draft)` };
  }

  async listReady(): Promise<WorkItem[]> {
    this.specs(); // Reports duplicate ids across folders before any work starts.
    return this.specs(['inbox'])
      .filter((s) => !s.draft)
      .map((s) => s.item)
      .sort(byPriority);
  }

  async get(id: string): Promise<WorkItem | undefined> {
    return this.find(id)?.item;
  }

  async claim(id: string): Promise<boolean> {
    const spec = this.find(id);
    if (!spec || spec.draft || (spec.folder !== 'inbox' && spec.folder !== 'blocked')) return false;
    try {
      this.move(spec, 'active');
      return true;
    } catch (error) {
      // Renaming is atomic: whoever moved the file first owns it.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  async updateStatus(id: string, state: ItemState): Promise<void> {
    const spec = this.require(id);
    if (state === 'planning' || state === 'building') this.move(spec, 'active');
    this.log(spec, `Status: ${STATE_TEXT[state]}.`);
  }

  async comment(id: string, body: string): Promise<void> {
    this.log(this.require(id), body);
  }

  async complete(id: string, summary: string): Promise<void> {
    const spec = this.require(id);
    this.move(spec, 'completed');
    this.log(spec, `Completed. ${summary}`);
  }

  async block(id: string, reason: string): Promise<void> {
    const spec = this.require(id);
    this.move(spec, 'blocked');
    this.log(spec, `Blocked. ${reason}`);
  }
}
