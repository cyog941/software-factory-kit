import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { captureProblem } from '../src/core/evidence.js';
import { failureText } from '../src/util/exec.js';
import { redact, redactAll } from '../src/util/redact.js';
import { SHA_A, SHA_B, png, pngChunk, pngFile, pngHeader, tempDir, write } from './helpers/fakes.js';

describe('captures', () => {
  const good = { status: 'captured', commit: SHA_A, dirty: false, shots: [{ viewport: '1440x900', file: 'a.png' }, { viewport: '390x844', file: 'b.png' }], failures: [] as unknown[] };
  const desk = png(1440, 900);
  const phone = png(390, 844);
  const problem = (manifest: unknown, files: Record<string, string | Buffer> = { 'a.png': desk, 'b.png': phone }, sizes = ['1440x900', '390x844']): string | undefined => {
    const dir = tempDir();
    write(dir, { ...files, ...(manifest === undefined ? {} : { 'capture.json': typeof manifest === 'string' ? manifest : JSON.stringify(manifest) }) });
    return captureProblem(dir, SHA_A, sizes);
  };

  it('accepts a complete set', () => {
    expect(problem(good)).toBeUndefined();
    // A capture of the whole page is higher than the screen.
    expect(problem(good, { 'a.png': png(1440, 5000), 'b.png': phone })).toBeUndefined();
    expect(problem(good, undefined, ['390x844'])).toBeUndefined();
  });

  it.each<[string, unknown, RegExp, Record<string, string | Buffer>?]>([
    ['no manifest', undefined, /no capture\.json/],
    ['a damaged manifest', '{', /not valid JSON/],
    ['another format', { status: 'captured' }, /unexpected format/],
    ['a failed run', { ...good, status: 'failed' }, /did not succeed/],
    ['a failed step', { ...good, failures: [{}] }, /1 failed/],
    ['another commit', { ...good, commit: SHA_B }, /show commit/],
    ['no commit', { ...good, commit: null }, /commit unknown/],
    ['uncommitted changes', { ...good, dirty: true }, /uncommitted/],
    ['an unknown checkout state', { ...good, dirty: null }, /uncommitted/],
    ['a missing size', { ...good, shots: good.shots.slice(1) }, /no capture at 1440x900/],
    ['an empty file', good, /b\.png is missing or empty/, { 'a.png': desk, 'b.png': '' }],
    ['a missing file', good, /b\.png is missing or empty/, { 'a.png': desk }],
    ['the manifest itself as a picture', { ...good, shots: good.shots.map((s) => ({ ...s, file: 'capture.json' })) }, /capture\.json is not a readable PNG/, {}],
    ['one picture for two sizes', { ...good, shots: good.shots.map((s) => ({ ...s, file: 'a.png' })) }, /a\.png is listed twice/],
    ['another kind of file', good, /b\.png is not a readable PNG/, { 'a.png': desk, 'b.png': 'GIF89a' }],
    ['half a picture', good, /b\.png is not a readable PNG/, { 'a.png': desk, 'b.png': phone.subarray(0, 50) }],
    ['a picture of another width', good, /b\.png is 1440x900, which does not match 390x844/, { 'a.png': desk, 'b.png': desk }],
    ['a picture that is too low', good, /a\.png is 1440x100, which does not match 1440x900/, { 'a.png': png(1440, 100), 'b.png': phone }],
    ['a file in another folder', { ...good, shots: [...good.shots, { viewport: '1440x900', file: 'sub/c.png' }] }, /missing or empty/, { 'a.png': desk, 'b.png': phone, 'sub/c.png': desk }],
  ])('reports %s', (_what, manifest, message, files) => {
    expect(problem(manifest, files)).toMatch(message);
  });
});

describe('reading a PNG', () => {
  const problem = (file: Buffer, viewport: string): string | undefined => {
    const dir = tempDir();
    const manifest = { status: 'captured', commit: SHA_A, dirty: false, shots: [{ viewport, file: 'a.png' }], failures: [] };
    write(dir, { 'a.png': file, 'capture.json': JSON.stringify(manifest) });
    return captureProblem(dir, SHA_A, [viewport]);
  };
  const end = pngChunk('IEND');
  const data = (bytes: number): Buffer => pngChunk('IDAT', deflateSync(Buffer.alloc(bytes)));
  const palette = pngChunk('PLTE', Buffer.alloc(6));
  /** 5 x 3 pixels, 8 bits, RGB: three rows of one filter byte and 15 bytes of color. */
  const header = pngHeader(5, 3, 8, 2);
  const edited = (file: Buffer, at: number, value: number): Buffer => {
    const copy = Buffer.from(file);
    copy[at] = value;
    return copy;
  };

  // Bytes by hand: a filter byte and the packed pixels for each row.
  it.each<[string, number[], number]>([
    ['1-bit gray', [1, 0], 3 * 2],
    ['2-bit gray', [2, 0], 3 * 3],
    ['16-bit gray', [16, 0], 3 * 11],
    ['RGB', [8, 2], 3 * 16],
    ['16-bit RGB', [16, 2], 3 * 31],
    ['gray with alpha', [8, 4], 3 * 11],
    ['RGB with alpha', [8, 6], 3 * 21],
    // Six of the seven passes have pixels here: 1, 1, 1, 3, 2 rows of 2, and 5.
    ['interlaced gray', [8, 0, 0, 0, 1], 2 + 2 + 2 + 4 + 2 * 3 + 6],
  ])('accepts %s', (_what, format, bytes) => {
    expect(problem(pngFile(pngHeader(5, 3, ...format), data(bytes), end), '5x3')).toBeUndefined();
    for (const wrong of [bytes - 1, bytes + 1]) expect(problem(pngFile(pngHeader(5, 3, ...format), data(wrong), end), '5x3')).toBe('a.png is not a readable PNG');
  });

  it('accepts a palette, other information, and data in several parts', () => {
    const packed = deflateSync(Buffer.alloc(48));
    expect(problem(pngFile(pngHeader(5, 3, 1, 3), palette, data(6), end), '5x3')).toBeUndefined();
    expect(problem(pngFile(header, pngChunk('tEXt', Buffer.from('a\0b')), pngChunk('IDAT', packed.subarray(0, 4)), pngChunk('IDAT', packed.subarray(4)), end), '5x3')).toBeUndefined();
  });

  const good = pngFile(header, data(48), end);
  const row = Buffer.alloc(48);
  row[16] = 5;
  it.each<[string, Buffer]>([
    ['almost nothing', Buffer.alloc(1)],
    ['only a header', pngFile(header)],
    ['a bit depth of 0', pngFile(pngHeader(5, 3, 0, 2), data(3), end)],
    ['a bit depth that the color type does not have', pngFile(pngHeader(5, 3, 4, 2), data(3 * 9), end)],
    ['an unknown color type', pngFile(pngHeader(5, 3, 8, 5), data(48), end)],
    ['another compression', pngFile(pngHeader(5, 3, 8, 2, 1), data(48), end)],
    ['another filter method', pngFile(pngHeader(5, 3, 8, 2, 0, 1), data(48), end)],
    ['an unknown interlace method', pngFile(pngHeader(5, 3, 8, 2, 0, 0, 2), data(48), end)],
    ['a size of 0', pngFile(pngHeader(5, 0, 8, 2), data(0), end)],
    ['a size that is too large to check', pngFile(pngHeader(0x7fffffff, 0x7fffffff, 8, 2), data(48), end)],
    ['a wrong checksum of the header', edited(good, 29, good[29]! ^ 1)],
    ['a wrong checksum of the data', edited(good, good.length - 13, good[good.length - 13]! ^ 1)],
    ['a wrong checksum at the end', edited(good, good.length - 1, good.at(-1)! ^ 1)],
    ['a changed size', edited(good, 19, 4)],
    ['a row with an unknown filter', pngFile(header, pngChunk('IDAT', deflateSync(row)), end)],
    ['data that is not compressed', pngFile(header, pngChunk('IDAT', Buffer.alloc(48)), end)],
    ['data that stops early', pngFile(header, pngChunk('IDAT', deflateSync(Buffer.alloc(48)).subarray(0, -2)), end)],
    ['no data', pngFile(header, end)],
    ['no end', pngFile(header, data(48))],
    ['a file that was cut off', good.subarray(0, -3)],
    ['something after the end', Buffer.concat([good, Buffer.from('x')])],
    ['a part after the end', pngFile(header, data(48), end, pngChunk('tEXt'))],
    ['two headers', pngFile(header, header, data(48), end)],
    ['data on both sides of another part', pngFile(header, data(48), pngChunk('tEXt'), pngChunk('IDAT'), end)],
    ['an unknown part that a viewer needs', pngFile(header, pngChunk('ABCD'), data(48), end)],
    ['no palette where one is needed', pngFile(pngHeader(5, 3, 1, 3), data(6), end)],
    ['a palette with too many colors', pngFile(pngHeader(5, 3, 1, 3), pngChunk('PLTE', Buffer.alloc(9)), data(6), end)],
  ])('refuses %s', (_what, file) => {
    expect(problem(file, '5x3')).toBe('a.png is not a readable PNG');
  });
});

describe('redaction', () => {
  const none: NodeJS.ProcessEnv = {};
  // Put together here, so that no scanner takes these examples for real credentials.
  const fake = (prefix: string): string => `${prefix}${'a1B2c3D4'.repeat(5)}`;

  it.each(['gh' + 'p_', 'gh' + 's_', 'github' + '_pat_', 'sk' + '-', 'lin' + '_api_', 'npm' + '_', 'AK' + 'IA'])('removes tokens that start with %s', (prefix) => {
    const token = prefix.startsWith('AK') ? `${prefix}${'A1B2C3D4'.repeat(2)}` : fake(prefix);
    expect(redact(`before ${token} after`, none)).toBe('before [redacted] after');
  });

  it('removes credentials from addresses, headers and settings', () => {
    expect(redact('fatal: https://me:hunter2@example.com/x.git', none)).toBe('fatal: https://[redacted]@example.com/x.git');
    expect(redact(`Authorization: Bearer ${fake('')}`, none)).toBe('Authorization: Bearer [redacted]');
    expect(redact('DB_PASSWORD=correct-horse next', none)).toBe('DB_PASSWORD=[redacted] next');
    expect(redact('{"api_key": "abc def"}', none)).toBe('{"api_key": [redacted]}');
  });

  it('removes the values of the secret variables of this environment', () => {
    const env = { MY_SERVICE_TOKEN: 'plain-looking-value', HOME: '/home/somebody' };
    expect(redact('got plain-looking-value in /home/somebody', env)).toBe('got [redacted] in /home/somebody');
  });

  it('removes the value of a secret option in an echoed command line', () => {
    expect(redact('> tool --password hunter2 --user me', none)).toBe('> tool --password [redacted] --user me');
    expect(redact("> tool --db-api-key 'a b' --token=abcdefgh -v", none)).toBe('> tool --db-api-key [redacted] --token=[redacted] -v');
    expect(redact('--password --user me', none)).toBe('--password --user me');
  });

  it.each([
    ['tool --password=12345', 'tool --password=[redacted]'],
    ['tool --password=1 --user=me', 'tool --password=[redacted] --user=me'],
    ['tool --token=ab,c;d)e next', 'tool --token=[redacted] next'],
    ['tool --db-password="a b" -v', 'tool --db-password=[redacted] -v'],
    ["tool --apiKey='x' -v", 'tool --apiKey=[redacted] -v'],
    ['tool --password=true-story', 'tool --password=[redacted]'],
    ['tool --pass=abc --auth=me:pw', 'tool --pass=[redacted] --auth=[redacted]'],
    ['tool -p=12345 -v', 'tool -p=[redacted] -v'],
    ['tool -p hunter2 -v', 'tool -p [redacted] -v'],
    ['tool --password 12 -v', 'tool --password [redacted] -v'],
    ['tool --token ab,cd -v', 'tool --token [redacted] -v'],
    ["[ 'tool', '--password', '12345' ]", "[ 'tool', '--password', [redacted] ]"],
    ['DB_PASSWORD=12345 tool', 'DB_PASSWORD=[redacted] tool'],
    ['DB_PASS=12 tool', 'DB_PASS=[redacted] tool'],
  ])('removes a secret option of any length: %s', (text, clean) => {
    expect(redact(text, none)).toBe(clean);
  });

  it.each(['vitest --pass-with-no-tests run', 'tsc -p tsconfig.json', 'tsc -p .', 'mkdir -p ./dist/a', 'tool --token=undefined --password=false', 'PWD=/srv/app', 'bypass=1 compass=2'])(
    'keeps an ordinary command: %s',
    (text) => {
      expect(redact(text, none)).toBe(text);
    },
  );

  it.each(['a', 'a-', '-a', 'token', 'token ', '--token', '--token ', '--token=', '--token="', "'--token', ", ' -p ', ' -p=', 'token=', 'token="', "token='\"", 'eyJ-', 'eyJaaaaaaaaaaaa-', '://', 'a://b', 'Bearer ', 'sk-', '-----BEGIN ', 'BEGIN PRIVATE KEY', ' ', '-'])(
    'handles a line of one megabyte of "%s" in linear time',
    (part) => {
      const line = part.repeat(Math.ceil(1_000_000 / part.length));
      const started = performance.now();
      redact(line, none);
      expect(performance.now() - started).toBeLessThan(500);
    },
  );

  it('leaves ordinary output alone', () => {
    const text = 'FAIL tests/token.test.ts > expected token: undefined\nssh://git@github.com/o/r\nTokens: 1200 in, 30 out';
    expect(redact(text, none)).toBe(text);
  });

  it('reaches every string of an answer', () => {
    const token = fake('npm' + '_');
    expect(redactAll({ a: [token, 1, null], b: { c: `x ${token}` } }, none)).toEqual({ a: ['[redacted]', 1, null], b: { c: 'x [redacted]' } });
  });

  it('cleans before it shortens, so that no half of a token is left', () => {
    const token = fake('npm' + '_');
    for (let pad = 0; pad < 4000; pad += 97) {
      const text = failureText({ code: 1, stdout: '', stderr: `${token}${' .'.repeat(pad)}` });
      expect(text).not.toMatch(/c3D4a1B2/);
    }
  });
});
