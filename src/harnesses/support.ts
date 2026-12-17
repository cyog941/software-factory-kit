import { createHash } from 'node:crypto';
import path from 'node:path';
import { isFile, writeFileAtomic } from '../util/fs.js';

/** Writes a JSON Schema once under .factory/ and returns its path. */
export function schemaFile(repoRoot: string, schema: Record<string, unknown>): string {
  const text = `${JSON.stringify(schema, null, 2)}\n`;
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
  const file = path.join(repoRoot, '.factory', 'schemas', `${hash}.json`);
  if (!isFile(file)) writeFileAtomic(file, text);
  return file;
}

export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
export const asNumber = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);
