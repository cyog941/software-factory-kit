import type { Exec } from '../util/exec.js';
import { failureText } from '../util/exec.js';
import { commandSecrets, redact } from '../util/redact.js';
import type { CheckResult } from './state.js';

const OUTPUT_LIMIT = 4000;

/**
 * Runs every command, even after a failure, so one repair batch can cover all problems. Results carry
 * the name only: they are saved and sent to agents, and an argument can be a credential. A tool may
 * print its own arguments, so their values are taken out of the output, together with other `secrets`.
 */
export async function runChecks(
  exec: Exec,
  commands: Record<string, string[]>,
  cwd: string,
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
  secrets: readonly string[] = [],
): Promise<CheckResult[]> {
  const known = [...secrets, ...Object.values(commands).flatMap(commandSecrets)];
  const results: CheckResult[] = [];
  for (const [name, command] of Object.entries(commands)) {
    const started = Date.now();
    const result = await exec(command[0]!, command.slice(1), { cwd, timeoutMs, ...(env ? { env } : {}) });
    const passed = result.code === 0;
    results.push({
      name,
      passed,
      durationMs: Date.now() - started,
      ...(passed ? {} : { output: redact(`${result.stdout}\n${result.stderr}`.trim(), env, known).slice(-OUTPUT_LIMIT) || failureText(result) }),
    });
  }
  return results;
}
