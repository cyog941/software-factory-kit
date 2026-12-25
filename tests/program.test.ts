import { describe, expect, it } from 'vitest';
import { createProgram } from '../src/program.js';
import { failureText, realExec, type ExecOptions } from '../src/util/exec.js';
import { exists, packageRoot, read, tempDir, tempRepo, testContext } from './helpers/fakes.js';

async function run(cwd: string, ...args: string[]) {
  const ctx = testContext({ cwd });
  const program = createProgram(ctx);
  for (const command of [program, ...program.commands]) command.exitOverride();
  let error: Error | undefined;
  await program.parseAsync(['node', 'sfactory', ...args]).catch((e: Error) => (error = e));
  const { exitCode } = process;
  process.exitCode = undefined;
  return { text: ctx.text(), error, exitCode };
}

describe('command line', () => {
  it('lists every command', async () => {
    const { text } = await run(tempDir(), '--help');
    for (const name of ['init', 'install', 'doctor', 'run', 'status', 'budget', 'demo', 'retro', 'report']) expect(text).toMatch(new RegExp(`^  ${name} `, 'm'));
    expect(text).toMatch(/^ {2}status .*speed/m);
  });

  it('prints the package version', async () => {
    const { version } = JSON.parse(read(packageRoot, 'package.json')) as { version: string };
    expect((await run(tempDir(), '--version')).text).toBe(version);
  });

  it.each([
    [['init', '--tracker', 'trello'], /Allowed choices are local, github, linear, jira/],
    [['init', '--autonomy', '5'], /level from 0 to 4/],
    [['install', '--harness', 'emacs'], /Unknown harness "emacs"/],
    [['install', '--all', '--harness', 'claude'], /cannot be used with/],
    [['launch'], /unknown command/],
  ])('rejects %j', async (args, message) => {
    expect((await run(tempDir(), ...args)).text).toMatch(message);
  });

  it('passes options through', async () => {
    const root = tempRepo();
    const { error } = await run(root, 'init', '--non-interactive', '--harness', 'claude,agy', '--tier', 'full', '--autonomy', '0');
    expect(error).toBeUndefined();
    expect(read(root, 'factory.yaml')).toMatch(/enabled: \[ ?claude, antigravity ?\][\s\S]*tier: full[\s\S]*level: 0/);
    expect((await run(root, 'budget', '--set', 'claude=40', '--set', 'codex=10')).text).toMatch(/claude\s+40%[\s\S]*codex\s+10%/);
    expect((await run(root, 'status')).text).toContain('Queue (local)');
    expect((await run(root, 'run', '--dry-run')).text).toContain('Nothing is ready');
    expect((await run(root, 'retro', '--since', '2w')).text).toContain('Break rate');
    expect((await run(root, 'retro', '--html', 'week.html')).text).toContain('week.html');
    expect((await run(root, 'report', '--html', 'report.html')).text).toContain('report.html');
    expect([exists(root, 'week.html'), exists(root, 'report.html')]).toEqual([true, true]);
    expect((await run(root, 'doctor', '--json')).text).toContain('"checks"');
    expect(exists(root, 'AGENTS.md')).toBe(true);
  });

  it('turns a failed doctor into an exit code', async () => {
    const root = tempRepo({ 'factory.yaml': 'version: 2\n' });
    expect((await run(root, 'doctor')).exitCode).toBe(1);
    expect((await run(root, 'doctor', '--ci')).exitCode).toBe(1);
    expect((await run(root, 'status')).error?.message).toContain('factory.yaml');
  });
});

describe('starting processes', () => {
  const node = (code: string, options: ExecOptions = {}, ...args: string[]) => realExec(process.execPath, ['-e', code, ...args], options);

  it('passes arguments without a shell and text on stdin', async () => {
    const odd = ['two words', '"quoted"', '$HOME', '%PATH%', '; exit 1', 'ünï'];
    const echoed = await node('console.log(JSON.stringify(process.argv.slice(1)))', {}, '--', ...odd);
    expect(JSON.parse(echoed.stdout)).toEqual(odd);
    expect((await node('process.stdin.pipe(process.stdout)', { input: 'a\nb' })).stdout).toBe('a\nb');
  });

  it('reports exit codes, missing commands and timeouts', async () => {
    const failed = await node('console.error("broken"); process.exit(3)');
    expect(failed.code).toBe(3);
    expect(failureText(failed)).toContain('broken');
    expect(await realExec('sfactory-no-such-command', [])).toMatchObject({ notFound: true });
    expect(await node('setTimeout(() => {}, 60000)', { timeoutMs: 300 })).toMatchObject({ timedOut: true });
  });

  it('does not hang on a timeout when a grandchild ignores it', async () => {
    const grandchild = "process.on('SIGTERM', () => {}); setTimeout(() => {}, 15000)";
    const started = Date.now();
    const result = await node(`require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit' }); setTimeout(() => {}, 15000)`, { timeoutMs: 1000 });
    expect(result).toMatchObject({ code: 124, timedOut: true });
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
