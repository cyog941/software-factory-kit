const MARK = '[redacted]';

const SECRET_NAME = String.raw`[\w-]*(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|credentials?)`;
const SECRET_VARIABLE = /token|secret|passw(or)?d|api_?key|private_?key|access_?key|credential/i;

const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, MARK],
  [/\b(?:sk-[\w-]{16,}|gh[opsur]_\w{20,}|github_pat_\w{20,}|lin_a[p]i_\w{10,}|npm_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[A-Z0-9]{12,}|eyJ[\w-]{10,}\.[\w.-]+)/g, MARK],
  // https://user:password@host and https://token@host
  [/([a-z][a-z0-9+.-]*:\/\/)(?!git@)[^\s/@]+@/gi, `$1${MARK}@`],
  [/\b(Bearer|Basic)\s+[\w+/.~=-]{16,}/gi, `$1 ${MARK}`],
  [new RegExp(String.raw`(${SECRET_NAME}\\?["']?\s*[:=]\s*)(?!undefined\b|null\b|true\b|false\b|\[redacted)(\\?"[^"\n]+"|'[^'\n]+'|[^\s"',;)]{6,})`, 'gi'), `$1${MARK}`],
];

/**
 * Takes credentials out of text that came from a command or an agent, before it is saved, sent to
 * another agent or shown elsewhere. Covers known formats and the values of this environment's own
 * secret variables. A secret in an unknown format can still pass, so it is a net, not a guarantee.
 */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  const values = Object.entries(env)
    .flatMap(([name, value]) => (value && value.length >= 8 && SECRET_VARIABLE.test(name) ? [value] : []))
    .sort((a, b) => b.length - a.length);
  const known = values.reduce((result, value) => result.replaceAll(value, () => MARK), text);
  return PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), known);
}

/** The same for every string inside a structured answer. */
export function redactAll<T>(value: T, env?: NodeJS.ProcessEnv): T {
  if (typeof value === 'string') return redact(value, env) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => redactAll(v, env)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactAll(v as unknown, env)])) as T;
}
