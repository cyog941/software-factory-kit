const MARK = '[redacted]';

const SECRET_NAME = String.raw`(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|credentials?)`;
/** Only as a whole word of an option, because "pass" and "auth" are also ordinary words. */
const SHORT_NAME = '(?:pass|passphrase|passcode|pwd|pw|auth)';
const OPTION = String.raw`--?(?:[\w-]{0,40}?${SECRET_NAME}|(?:[\w-]{0,40}-)?${SHORT_NAME})`;
/** A value of an option, of any length. Without quotes it ends at the next space. */
const VALUE = String.raw`(\\?"[^"\n]*"|'[^'\n]*'|\S+)`;
/** Not a secret, or already removed. */
const NOTHING = String.raw`(?:undefined|null|true|false)(?![\w-])|\[redacted`;
/** "-p" also means a project, a folder or a port. Only a path is easy to tell from a password. */
const PATH = String.raw`\.{0,2}[/\\]|\.{1,2}(?=\s|$)|[^\s"']{1,200}\.json\b`;
const SECRET_VARIABLE = /token|secret|passw(or)?d|api_?key|private_?key|access_?key|credential/i;

/**
 * Output can be one line of many megabytes. No pattern may therefore begin with an open-ended run of
 * characters: each starts at a fixed word, and what follows is bounded, or consumed by the match.
 */
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, MARK],
  [/\b(?:sk-[\w-]{16,}|gh[opsur]_\w{20,}|github_pat_\w{20,}|lin_a[p]i_\w{10,}|npm_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[A-Z0-9]{12,})/g, MARK],
  [/(?<![\w-])eyJ[\w-]{10,}\.[\w.-]+/g, MARK],
  // https://user:password@host and https://token@host
  [/(:\/\/)(?!git@)[^\s/@]+@/g, `$1${MARK}@`],
  [/\b(Bearer|Basic)\s{1,20}[\w+/.~=-]{16,}/gi, `$1 ${MARK}`],
  // Tools echo their own command line: --password=VALUE, --password VALUE and ['--password', 'VALUE']
  [new RegExp(String.raw`(?<![\w-])(${OPTION}(?:=|[ \t]{1,20}=[ \t]{1,20}))(?!${NOTHING})${VALUE}`, 'gi'), `$1${MARK}`],
  [new RegExp(String.raw`(?<![\w-])(${OPTION}(?:["']?[ \t]{1,20}|["']\s{0,20},\s{0,20}))(?!["']?-|=|${NOTHING})${VALUE}`, 'gi'), `$1${MARK}`],
  [new RegExp(String.raw`(?<![\w-])(-p(?:=|[ \t]{1,20}))(?!-|${PATH}|${NOTHING})${VALUE}`, 'g'), `$1${MARK}`],
  // PASSWORD=VALUE of any length. With a colon or spaces it can be a sentence, so short words stay.
  [new RegExp(String.raw`((?:${SECRET_NAME}|[_-]pass)\\?["']?=)(?!${NOTHING})(\\?"[^"\n]+"|'[^'\n]+'|[^\s"',;)]+)`, 'gi'), `$1${MARK}`],
  [new RegExp(String.raw`(${SECRET_NAME}\\?["']?\s{0,20}[:=]\s{0,20})(?!${NOTHING})(\\?"[^"\n]+"|'[^'\n]+'|[^\s"',;)]{6,})`, 'gi'), `$1${MARK}`],
];

const IS_SECRET_OPTION = new RegExp(`^(?:${OPTION})$`, 'i');
const HEADER = new RegExp(String.raw`^(?:(?:proxy-)?authorization\s*:\s*(?:\w+\s+)?|[\w-]*${SECRET_NAME}\s*:\s*)(\S[\s\S]*)$`, 'i');
const unquoted = (text: string): string => text.replace(/^(["'])([\s\S]*)\1$/, '$2');

/**
 * The credentials that stand in the arguments of a command. A tool can print such a value anywhere,
 * without the option that says what it is. References such as $TOKEN hold no value.
 */
export function commandSecrets(command: readonly string[]): string[] {
  // An argument can be a command line of its own, as in: sh -c "tool --password=VALUE"
  const words = command.flatMap((arg) => (/\s/.test(arg) ? [arg, ...(arg.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? [])] : [arg])).map(unquoted);
  const found = words.flatMap((word, i) => {
    const [, name = '', value = ''] = /^([\w.-]+)=([\s\S]+)$/.exec(word) ?? [];
    const next = words[i + 1] ?? '';
    const isProject = new RegExp(`^(?:${PATH})`).test(value || next);
    return [
      ...(IS_SECRET_OPTION.test(name) || SECRET_VARIABLE.test(name) || /[_-]pass$/i.test(name) || (name === '-p' && !isProject) ? [value] : []),
      ...((IS_SECRET_OPTION.test(word) || (word === '-p' && !isProject)) && !next.startsWith('-') ? [next] : []),
      ...(HEADER.exec(word)?.slice(1) ?? []),
      ...[...word.matchAll(/:\/\/(?!git@)(?:[^\s/@:]*:)?([^\s/@]+)@/g)].map((m) => m[1]!),
    ];
  });
  return [...new Set(found.map(unquoted))].filter((v) => v !== '' && !/^(?:true|false|null|undefined|\$.+|%\w+%)$/.test(v));
}

/** A short value is only removed as a word of its own. Inside of words it would hit ordinary text. */
function removeValue(text: string, value: string): string {
  if (value.length >= 4) return text.replaceAll(value, () => MARK);
  return text.replace(new RegExp(`(?<!\\w)${value.replace(/[^\w\s]/g, '\\$&')}(?!\\w)`, 'g'), () => MARK);
}

/**
 * Takes credentials out of text that came from a command or an agent, before it is saved, sent to
 * another agent or shown elsewhere. Covers known formats, the values of this environment's own secret
 * variables and the given secrets. A secret in an unknown format can still pass, so it is a net, not
 * a guarantee.
 */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env, secrets: readonly string[] = []): string {
  const values = Object.entries(env)
    .flatMap(([name, value]) => (value && value.length >= 8 && SECRET_VARIABLE.test(name) ? [value] : []))
    // Also the way a value looks inside of JSON or an address.
    .concat(secrets.flatMap((s) => [...new Set([s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s)])]))
    .sort((a, b) => b.length - a.length);
  const known = values.reduce(removeValue, text);
  return PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), known);
}

/** The same for every string inside a structured answer. */
export function redactAll<T>(value: T, env?: NodeJS.ProcessEnv, secrets?: readonly string[]): T {
  if (typeof value === 'string') return redact(value, env, secrets) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => redactAll(v, env, secrets)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactAll(v as unknown, env, secrets)])) as T;
}
