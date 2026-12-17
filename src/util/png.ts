import { inflateSync } from 'node:zlib';

const START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** By color type: the samples of each pixel, and the bits that a sample may have. */
const COLORS: Record<number, { samples: number; depths: number[] }> = {
  0: { samples: 1, depths: [1, 2, 4, 8, 16] },
  2: { samples: 3, depths: [8, 16] },
  3: { samples: 1, depths: [1, 2, 4, 8] },
  4: { samples: 2, depths: [8, 16] },
  6: { samples: 4, depths: [8, 16] },
};
/** The passes of an interlaced picture: first column, first row, and the steps between them. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
/** More than any screen capture needs. A small file can claim to be a huge picture. */
const MAX_BYTES = 1024 ** 3;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface Chunk {
  type: string;
  data: Buffer;
}

/** All chunks up to the end of the file, or undefined when one is cut off, damaged or left over. */
function readChunks(file: Buffer): Chunk[] | undefined {
  if (!file.subarray(0, START.length).equals(START)) return undefined;
  const chunks: Chunk[] = [];
  for (let at = START.length; at < file.length; ) {
    // Length, type and checksum take 12 bytes.
    if (file.length - at < 12) return undefined;
    const end = at + 8 + file.readUInt32BE(at);
    if (end + 4 > file.length || crc32(file.subarray(at + 4, end)) !== file.readUInt32BE(end)) return undefined;
    chunks.push({ type: file.toString('latin1', at + 4, at + 8), data: file.subarray(at + 8, end) });
    at = end + 4;
  }
  return chunks;
}

/** True when the palette is where it must be, and there is nothing that a reader may not ignore. */
function isWellOrdered(types: string[], chunks: Chunk[], color: number, depth: number): boolean {
  const firstData = types.indexOf('IDAT');
  const lastData = types.lastIndexOf('IDAT');
  if (firstData < 0 || types.slice(firstData, lastData + 1).some((t) => t !== 'IDAT')) return false;
  if (types.indexOf('IHDR', 1) >= 0 || types.indexOf('IEND') !== types.length - 1 || chunks.at(-1)!.data.length > 0) return false;
  // An uppercase first letter marks a part without which the picture cannot be shown.
  if (types.some((t) => !/^[A-Za-z]{4}$/.test(t) || (/^[A-Z]/.test(t) && !['IHDR', 'PLTE', 'IDAT', 'IEND'].includes(t)))) return false;
  const palettes = chunks.filter((c) => c.type === 'PLTE');
  if (palettes.length === 0) return color !== 3;
  const size = palettes[0]!.data.length / 3;
  const limit = color === 3 ? 2 ** depth : 256;
  return palettes.length === 1 && color !== 0 && color !== 4 && types.indexOf('PLTE') < firstData && Number.isInteger(size) && size >= 1 && size <= limit;
}

/**
 * The size of a PNG that is complete and undamaged, or undefined. Reads the file as a viewer would, up
 * to the filter byte of each row: a header alone, or a file that was cut off, shows nothing.
 */
export function pngSize(file: Buffer): { width: number; height: number } | undefined {
  const chunks = readChunks(file);
  const header = chunks?.[0];
  if (!chunks || header?.type !== 'IHDR' || header.data.length !== 13) return undefined;
  const [width, height] = [header.data.readUInt32BE(0), header.data.readUInt32BE(4)];
  const [depth, color, compression, filter, interlace] = [...header.data.subarray(8)] as [number, number, number, number, number];
  const format = COLORS[color];
  if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) return undefined;
  if (!format?.depths.includes(depth) || compression !== 0 || filter !== 0 || interlace > 1) return undefined;
  if (!isWellOrdered(chunks.map((c) => c.type), chunks, color, depth)) return undefined;

  const parts = interlace === 0 ? [{ columns: width, rows: height }] : ADAM7.map(([x, y, dx, dy]) => ({ columns: Math.ceil((width - x) / dx), rows: Math.ceil((height - y) / dy) }));
  // Each row starts with the number of its filter. A part without columns has no rows either.
  const layout = parts.filter((p) => p.columns > 0 && p.rows > 0).map((p) => ({ rows: p.rows, bytes: 1 + Math.ceil((p.columns * format.samples * depth) / 8) }));
  const expected = layout.reduce((sum, p) => sum + p.rows * p.bytes, 0);
  if (expected > MAX_BYTES) return undefined;
  let pixels: Buffer;
  try {
    // Fails for damaged, cut off and oversized data. The checksum of the content is part of the format.
    pixels = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)), { maxOutputLength: expected });
  } catch {
    return undefined;
  }
  if (pixels.length !== expected) return undefined;
  let at = 0;
  for (const { rows, bytes } of layout) {
    for (let row = 0; row < rows; row++, at += bytes) if (pixels[at]! > 4) return undefined;
  }
  return { width, height };
}
