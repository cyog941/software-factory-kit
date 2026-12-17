import { describe, expect, it } from 'vitest';
import { captureProblem, pngSize } from '../src/core/evidence.js';
import { failureText } from '../src/util/exec.js';
import { redact, redactAll } from '../src/util/redact.js';
import { SHA_A, SHA_B, png, tempDir, write } from './helpers/fakes.js';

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
  it('needs the whole picture behind the header', () => {
    expect(pngSize(png(40, 30))).toEqual({ width: 40, height: 30 });
    const lies = png(40, 30);
    lies.writeUInt32BE(4000, 16);
    expect(pngSize(lies)).toBeUndefined();
    const huge = png(40, 30);
    huge.writeUInt32BE(0xffffffff, 16);
    huge.writeUInt32BE(0xffffffff, 20);
    expect(pngSize(huge)).toBeUndefined();
    expect(pngSize(Buffer.alloc(0))).toBeUndefined();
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

  it.each(['a', 'a-', '-a', 'token', 'token ', '--token', 'token="', "token='\"", 'eyJ-', 'eyJaaaaaaaaaaaa-', '://', 'a://b', 'Bearer ', 'sk-', '-----BEGIN ', 'BEGIN PRIVATE KEY', ' ', '-'])(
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
