import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { readIfExists } from '../util/fs.js';
import { pngSize } from '../util/png.js';

/** The part of capture.json (written by the visual-review skill) that a PASS depends on. */
const manifestSchema = z.object({
  status: z.string(),
  commit: z.string().nullable(),
  dirty: z.boolean().nullable(),
  shots: z.array(z.object({ viewport: z.string(), file: z.string().min(1) })),
  failures: z.array(z.unknown()),
});

/** Says what is missing from the captures of a commit, or returns undefined when they are complete. */
export function captureProblem(dir: string, sha: string, viewports: readonly string[]): string | undefined {
  const text = readIfExists(path.join(dir, 'capture.json'));
  if (text === undefined) return 'there is no capture.json';
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return 'capture.json is not valid JSON';
  }
  const parsed = manifestSchema.safeParse(data);
  if (!parsed.success) return 'capture.json has an unexpected format';
  const { status, commit, dirty, shots, failures } = parsed.data;
  if (status !== 'captured' || failures.length > 0) return `the capture did not succeed (${status}, ${failures.length} failed)`;
  if (commit !== sha) return `the captures show commit ${commit?.slice(0, 12) ?? 'unknown'}, not ${sha.slice(0, 12)}`;
  if (dirty !== false) return 'the captures were taken from a checkout with uncommitted changes';
  const missing = viewports.filter((size) => !shots.some((s) => s.viewport === size));
  if (missing.length > 0 || shots.length === 0) return `no capture at ${missing.join(' and ') || 'any size'}`;
  const files = new Set<string>();
  for (const { file, viewport } of shots) {
    const stat = path.basename(file) === file ? fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false }) : undefined;
    if (!stat?.isFile() || stat.size === 0) return `the capture ${file} is missing or empty`;
    if (files.size === files.add(file.toLowerCase()).size) return `the capture ${file} is listed twice`;
    const size = pngSize(fs.readFileSync(path.join(dir, file)));
    if (!size) return `${file} is not a readable PNG`;
    // A full page is as wide as the screen and at least as high.
    const [width, height] = viewport.split('x').map(Number);
    if (size.width !== width || size.height < height!) return `${file} is ${size.width}x${size.height}, which does not match ${viewport}`;
  }
  return undefined;
}
