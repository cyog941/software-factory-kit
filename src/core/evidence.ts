import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { z } from 'zod';
import { readIfExists } from '../util/fs.js';

/** The part of capture.json (written by the visual-review skill) that a PASS depends on. */
const manifestSchema = z.object({
  status: z.string(),
  commit: z.string().nullable(),
  dirty: z.boolean().nullable(),
  shots: z.array(z.object({ viewport: z.string(), file: z.string().min(1) })),
  failures: z.array(z.unknown()),
});

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Samples for each pixel, by color type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** The size of a PNG whose image data is complete, or undefined when the file is not such a picture. */
export function pngSize(data: Buffer): { width: number; height: number } | undefined {
  try {
    if (!data.subarray(0, 8).equals(PNG_START) || data.toString('latin1', 12, 16) !== 'IHDR') return undefined;
    const [width, height, depth, channels] = [data.readUInt32BE(16), data.readUInt32BE(20), data.readUInt8(24), CHANNELS[data.readUInt8(25)]];
    if (width === 0 || height === 0 || !channels) return undefined;
    const pixels: Buffer[] = [];
    for (let at = 8; ; ) {
      const length = data.readUInt32BE(at);
      const type = data.toString('latin1', at + 4, at + 8);
      if (type === 'IEND') break;
      if (type === 'IDAT') pixels.push(data.subarray(at + 8, at + 8 + length));
      at += length + 12;
    }
    // Each row has one filter byte. Interlaced files need a little more, never less.
    const expected = (Math.ceil((width * channels * depth) / 8) + 1) * height;
    return inflateSync(Buffer.concat(pixels), { maxOutputLength: expected * 2 + 1024 }).length >= expected ? { width, height } : undefined;
  } catch {
    return undefined;
  }
}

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
