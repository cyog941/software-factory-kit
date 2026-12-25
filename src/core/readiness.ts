import fs from 'node:fs';
import path from 'node:path';
import { LineCounter, isMap, isScalar, isSeq, parseDocument, visit, type Node, type Scalar, type YAMLMap } from 'yaml';
import type { FactoryConfig } from '../config/factory-schema.js';
import { inspectSnippet } from '../installer/agents-md.js';
import type { Exec } from '../util/exec.js';
import { isFile, readIfExists } from '../util/fs.js';
import type { CheckStatus } from '../util/ui.js';

export interface ReadinessCheck {
  name: string;
  status: CheckStatus;
  message: string;
  /** "file:line" of everything the verdict is based on. */
  proof: string[];
}

export interface ReadinessInput {
  root: string;
  exec: Exec;
  config?: FactoryConfig | undefined;
  /** What a missing gate counts as: FAIL on a build machine, WARN for a person who is still setting up. */
  gap: CheckStatus;
}

/** YAML or JSON that knows on which line each value stands. */
class Source {
  private readonly lines = new LineCounter();
  readonly contents: unknown;
  readonly error: string | undefined;

  constructor(readonly file: string, text: string) {
    const document = parseDocument(text, { lineCounter: this.lines, logLevel: 'silent' });
    this.contents = document.contents;
    this.error = document.errors[0]?.message.split('\n')[0];
  }

  static read(root: string, file: string): Source | undefined {
    const text = readIfExists(path.resolve(root, file));
    return text === undefined ? undefined : new Source(file, text);
  }

  line(node: unknown): number {
    return this.lines.linePos((node as Node | null)?.range?.[0] ?? 0).line;
  }

  proof(...keys: string[]): string {
    return `${this.file}:${this.line(keys.reduce<{ key: unknown; value: unknown }>(({ value }, key) => entry(value, key), { key: this.contents, value: this.contents }).key)}`;
  }
}

function entry(node: unknown, key: string): { key: unknown; value: unknown } {
  const pair = isMap(node) ? node.items.find((p) => isScalar(p.key) && String(p.key.value) === key) : undefined;
  return { key: pair?.key, value: pair?.value };
}

const get = (node: unknown, ...keys: string[]): unknown => keys.reduce((value, key) => entry(value, key).value, node);
const scalar = (node: unknown): unknown => (isScalar(node) ? node.value : undefined);
const textOf = (node: unknown): string => {
  const value = scalar(node);
  return typeof value === 'string' ? value : '';
};
const pairs = (node: unknown): { key: Node; value: unknown }[] => (isMap(node) ? node.items.map((p) => ({ key: p.key as Node, value: p.value })) : []);
const unique = <T>(values: T[]): T[] => [...new Set(values)];

export const proofOf = (root: string, file: string, ...keys: string[]): string => Source.read(root, file)?.proof(...keys) ?? `${file}:1`;

type Scripts = Map<string, { command: string; proof: string }>;

function readScripts(root: string): Scripts {
  const source = Source.read(root, 'package.json');
  return new Map(
    pairs(get(source?.contents, 'scripts')).map(({ key, value }) => [
      textOf(key), { command: textOf(value), proof: `package.json:${source!.line(key)}` },
    ]),
  );
}

const ELSEWHERE = /^(-w|-C|--(workspaces?|prefix|filter|cwd|dir))(=|$)/;
const NPM_ALIASES: Record<string, string> = { test: 'test', t: 'test', tst: 'test', start: 'start', stop: 'stop', restart: 'restart' };

/** The package script that a command line runs in the root of the project, whether or not it exists. */
function scriptOf(command: string, scripts: Scripts): string | undefined {
  const [manager = '', ...rest] = command.split(/\s+/);
  const own = rest.includes('--') ? rest.slice(0, rest.indexOf('--')) : rest;
  if (!/^(npm|pnpm|yarn|bun)$/.test(manager) || own.some((word) => ELSEWHERE.test(word))) return undefined;
  const [first = '', second] = rest.filter((word) => !word.startsWith('-'));
  if (first === 'run' || first === 'run-script') return second !== undefined && /^[\w:.-]+$/.test(second) && !/\.[cm]?[jt]sx?$/.test(second) ? second : undefined;
  if (manager === 'npm') return NPM_ALIASES[first];
  return scripts.has(first) && !(manager === 'bun' && first === 'test') ? first : undefined;
}

/** The commands of a shell line whose failure also fails the line. */
function enforced(text: string): string[] {
  return text
    .replace(/(^|\s)#.*$/, '')
    .replace(/\|\|\s*exit\s+[1-9]\d*/g, '')
    .split(/&&|;|\n/)
    .map((part) => part.trim().replace(/^(?:\w+=\S*\s+)+/, ''))
    .filter((part) => part !== '' && !/\||&\s*$/.test(part));
}

const isPlaceholder = (command: string): boolean => /no test specified/.test(command) || /^\s*(true|:|exit 0|echo\b[^&|;]*)?\s*$/.test(command);

function canonical(command: string, scripts: Scripts): string {
  const script = scriptOf(command, scripts);
  if (script !== undefined) return `script ${script}`;
  return command.replace(/["']/g, '').replace(/^npx\s+(?:(?:-y|--yes|--no-install)\s+)?/, '').replace(/^python3\b/, 'python').replace(/\s+/g, ' ').trim();
}

interface CiCommand {
  text: string;
  proof: string;
}

interface Pipeline {
  /** Where the trigger for pull requests stands. */
  trigger?: string;
  commands: CiCommand[];
  problems: string[];
}

function commandsIn(source: Source, node: unknown): CiCommand[] {
  if (isSeq(node)) return node.items.flatMap((item) => commandsIn(source, item));
  if (!isScalar(node) || typeof node.value !== 'string') return [];
  const { type }: Scalar = node;
  const start = source.line(node) + (type === 'BLOCK_LITERAL' || type === 'BLOCK_FOLDED' ? 1 : 0);
  return node.value.split('\n').flatMap((line, i) =>
    enforced(line).map((text) => ({ text, proof: `${source.file}:${type === 'BLOCK_LITERAL' ? start + i : start}` })),
  );
}

const isOff = (node: unknown): boolean =>
  /^(\$\{\{\s*)?false(\s*\}\})?$/.test(String(scalar(get(node, 'if')))) || String(scalar(get(node, 'continue-on-error'))) === 'true';

function pullRequestTrigger(source: Source): string | undefined {
  const on = get(source.contents, 'on');
  const names = isMap(on) ? pairs(on) : isSeq(on) ? on.items.map((key) => ({ key: key as Node, value: undefined })) : [{ key: on as Node, value: undefined }];
  const found = names.find(({ key, value }) => {
    const name = scalar(key);
    return name === 'pull_request' || name === 'merge_group' || (name === 'push' && pairs(value).length === 0);
  });
  return found && `${source.file}:${source.line(found.key)}`;
}

function githubCommands(root: string, source: Source, seen = new Set<string>()): CiCommand[] {
  if (seen.has(source.file)) return [];
  seen.add(source.file);
  const folder = (node: unknown): unknown => scalar(get(node, 'defaults', 'run', 'working-directory'));
  return pairs(get(source.contents, 'jobs')).filter(({ value }) => !isOff(value)).flatMap(({ value: job }) => {
    const uses = scalar(get(job, 'uses'));
    const called = typeof uses === 'string' && uses.startsWith('./') ? Source.read(root, uses.slice(2)) : undefined;
    if (called) return githubCommands(root, called, seen);
    const steps = get(job, 'steps');
    return (isSeq(steps) ? steps.items : []).filter((step) => {
      const at = scalar(get(step, 'working-directory')) ?? folder(job) ?? folder(source.contents) ?? '.';
      return !isOff(step) && (at === '.' || at === './');
    }).flatMap((step) => commandsIn(source, get(step, 'run')));
  });
}

const OTHER_PIPELINES = ['.gitlab-ci.yml', '.circleci/config.yml', 'azure-pipelines.yml', 'bitbucket-pipelines.yml'];
const SCRIPT_KEYS = ['script', 'before_script', 'run', 'command', 'bash', 'pwsh', 'powershell'];

function otherCommands(source: Source): CiCommand[] {
  const commands: CiCommand[] = [];
  const soft = (map: YAMLMap): boolean => scalar(get(map, 'allow_failure')) === true || scalar(get(map, 'continueOnError')) === true;
  visit(source.contents as Node, {
    Map: (_key, map) => (soft(map) ? visit.SKIP : undefined),
    Pair: (_key, pair) => {
      if (isScalar(pair.key) && SCRIPT_KEYS.includes(String(pair.key.value))) commands.push(...commandsIn(source, pair.value));
    },
  });
  return commands;
}

function readPipeline(root: string): Pipeline | undefined {
  const folder = path.join(root, '.github', 'workflows');
  const workflows = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => /\.ya?ml$/.test(f) && isFile(path.join(folder, f))).sort().map((f) => `.github/workflows/${f}`) : [];
  const files = [...workflows, ...OTHER_PIPELINES.filter((f) => isFile(path.join(root, f)))];
  if (files.length === 0) return undefined;
  const pipeline: Pipeline = { commands: [], problems: [] };
  for (const file of files) {
    const source = Source.read(root, file)!;
    if (source.error) {
      pipeline.problems.push(`${file} is not valid YAML: ${source.error}`);
      continue;
    }
    const commands = workflows.includes(file) ? githubCommands(root, source) : otherCommands(source);
    const trigger = workflows.includes(file) ? pullRequestTrigger(source) : commands[0]?.proof;
    if (!trigger || commands.length === 0) continue;
    pipeline.trigger ??= trigger;
    pipeline.commands.push(...commands);
  }
  return pipeline;
}

/** Everything the pipeline runs, including what its package scripts run in turn. */
function expand(commands: CiCommand[], scripts: Scripts): Map<string, string> {
  const found = new Map<string, string>();
  const add = ({ text, proof }: CiCommand): void => {
    const key = canonical(text, scripts);
    if (found.has(key)) return;
    found.set(key, proof);
    const name = scriptOf(text, scripts);
    if (name === undefined) return;
    for (const script of [`pre${name}`, name, `post${name}`]) for (const part of enforced(scripts.get(script)?.command ?? '')) add({ text: part, proof });
  };
  commands.forEach(add);
  return found;
}

function findIn(pipeline: Map<string, string>, command: string, scripts: Scripts, depth = 0): string | undefined {
  const key = canonical(command, scripts);
  const direct = pipeline.get(key) ?? (key.startsWith('script ') ? undefined : [...pipeline].find(([text]) => text.startsWith(`${key} `))?.[1]);
  const script = scripts.get(scriptOf(command, scripts) ?? '');
  if (direct || !script || depth > 5) return direct;
  const parts = enforced(script.command).map((part) => findIn(pipeline, part, scripts, depth + 1));
  return parts.length > 0 && parts.every(Boolean) ? parts[0] : undefined;
}

function projectChecks(root: string, config: FactoryConfig, scripts: Scripts, gap: CheckStatus): ReadinessCheck {
  const name = 'project checks';
  const source = Source.read(root, 'factory.yaml');
  const required = Object.entries(config.checks.required);
  if (required.length === 0) return { name, status: gap, message: 'none configured, so every change needs a person; add commands under checks.required in factory.yaml', proof: [] };
  const problems: string[] = [];
  const proof: string[] = [];
  for (const [id, words] of required) {
    const at = source?.proof('checks', 'required', id) ?? 'factory.yaml:1';
    const command = words.join(' ');
    const script = scriptOf(command, scripts);
    const found = scripts.get(script ?? '');
    proof.push(at, ...(found ? [found.proof] : []));
    if (script !== undefined && !found) problems.push(`${at} runs "${command}", but package.json has no "${script}" script`);
    else if (found && isPlaceholder(found.command)) problems.push(`${at} runs "${command}", but ${found.proof} checks nothing`);
  }
  return problems.length > 0
    ? { name, status: 'FAIL', message: problems.join('; '), proof }
    : { name, status: 'PASS', message: required.map(([id]) => id).join(', '), proof };
}

function pipelineChecks(root: string, config: FactoryConfig | undefined, scripts: Scripts, gap: CheckStatus): ReadinessCheck[] {
  const pipeline = readPipeline(root);
  if (!pipeline) return [{ name: 'CI', status: gap, message: 'no workflow found; run the project checks on every pull request', proof: [] }];
  if (pipeline.problems.length > 0) return [{ name: 'CI', status: 'FAIL', message: pipeline.problems.join('; '), proof: [] }];
  if (!pipeline.trigger) return [{ name: 'CI', status: gap, message: 'no workflow runs commands on pull requests', proof: [] }];

  const all = expand(pipeline.commands, scripts);
  const required = Object.entries(config?.checks.required ?? {}).map(([id, words]) => ({ id, command: words.join(' '), at: findIn(all, words.join(' '), scripts) }));
  const missing = required.filter((r) => !r.at);
  const ran = required.flatMap((r) => (r.at ? [r.at] : []));
  const guard = pipeline.commands.find(({ text }) => /(\bsfactory|software-factory(-kit)?\S*|\bcli\.js)["']?\s+doctor\b.*\s--ci\b/.test(text));
  return [
    { name: 'CI', status: 'PASS', message: 'runs on every pull request', proof: [pipeline.trigger] },
    ...(required.length === 0 ? [] : [
      missing.length > 0
        ? { name: 'CI runs the checks', status: gap, message: `never enforced on pull requests: ${missing.map((r) => `${r.id} (${r.command})`).join(', ')}`, proof: missing.map((r) => proofOf(root, 'factory.yaml', 'checks', 'required', r.id)) }
        : { name: 'CI runs the checks', status: 'PASS' as const, message: required.map((r) => r.id).join(', '), proof: ran },
    ]),
    guard
      ? { name: 'drift guard', status: 'PASS', message: 'CI runs doctor --ci', proof: [guard.proof] }
      : { name: 'drift guard', status: 'WARN', message: 'CI does not run "sfactory doctor --ci", so this setup can drift unnoticed', proof: [] },
  ];
}

const HOOKS = ['pre-commit', 'pre-push', 'commit-msg'];

async function hookCheck({ root, exec, gap }: ReadinessInput, scripts: Scripts, gated: boolean): Promise<ReadinessCheck> {
  const name = 'git hooks';
  const custom = (await exec('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root })).stdout.trim();
  const relative = custom ? path.relative(root, path.resolve(root, custom)).split(path.sep).join('/') : '';
  const folders = unique(['.husky', '.githooks', ...(relative && !relative.startsWith('..') && !relative.endsWith('/_') && !path.isAbsolute(relative) ? [relative] : [])]);
  const proof: string[] = [];
  const problems: string[] = [];
  const inspect = (commands: CiCommand[], file: string): void => {
    if (commands.length === 0) problems.push(`${file} runs nothing`);
    for (const { text, proof: at } of commands) {
      const script = scriptOf(text, scripts);
      if (script !== undefined && !scripts.has(script)) problems.push(`${at} runs "${text}", but package.json has no "${script}" script`);
      else proof.push(at);
    }
  };
  for (const file of folders.flatMap((folder) => HOOKS.map((hook) => `${folder}/${hook}`))) {
    if (!isFile(path.join(root, file))) continue;
    const lines = readIfExists(path.join(root, file))!.split(/\r?\n/);
    inspect(lines.flatMap((line, i) => enforced(line).filter((c) => !/husky\.sh|^exit 0$|^set\s/.test(c)).map((text) => ({ text, proof: `${file}:${i + 1}` }))), file);
  }
  for (const file of ['lefthook.yml', '.lefthook.yml']) {
    const source = Source.read(root, file);
    if (source) inspect(otherCommands(source), file);
  }
  const python = Source.read(root, '.pre-commit-config.yaml');
  if (python) {
    const repos = get(python.contents, 'repos');
    const ids = (isSeq(repos) ? repos.items : []).flatMap((repo) => {
      const hooks = get(repo, 'hooks');
      return isSeq(hooks) ? hooks.items.map((hook) => ({ text: textOf(get(hook, 'id')), proof: `${python.file}:${python.line(hook)}` })) : [];
    });
    inspect(ids, python.file);
  }
  if (problems.length > 0) return { name, status: 'FAIL', message: problems.join('; '), proof };
  if (proof.length > 0) return { name, status: 'PASS', message: 'every command they run exists', proof };
  return gated
    ? { name, status: 'PASS', message: 'none, and not needed: CI gates every pull request', proof: [] }
    : { name, status: gap, message: 'none, and CI does not gate pull requests either', proof: [] };
}

function agentsCheck(root: string, scripts: Scripts, gap: CheckStatus): ReadinessCheck {
  const name = 'AGENTS.md';
  const text = readIfExists(path.join(root, name));
  if (text === undefined) return { name, status: gap, message: 'not found; run "sfactory install"', proof: [] };
  const section = inspectSnippet(text);
  const problems: string[] = section === 'broken' ? ['the markers of the factory section do not match'] : [];
  const proof: string[] = [];
  let commands = 0;
  let files = 0;
  let factory = false;
  let fenced = false;
  let inSection = false;
  text.split(/\r?\n/).forEach((line, i) => {
    const at = `${name}:${i + 1}`;
    if (line.includes('software-factory:start')) inSection = true;
    if (line.includes('software-factory:end')) inSection = false;
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    const named = (file: string, strict: boolean): void => {
      if (!/^[\w@.][\w@./-]*$/.test(file) || file.split('/').includes('..')) return;
      if (fs.existsSync(path.join(root, file))) {
        files++;
        proof.push(at);
        factory ||= file === 'factory.yaml';
      } else if (strict) problems.push(`${at} names ${file}, which does not exist`);
    };
    for (const span of fenced ? [line.trim().replace(/^\$\s+/, '')] : [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)) {
      if (/(^|\s)cd\s/.test(span)) continue;
      named(span, inSection && /\.(md|yaml)$/.test(span));
      for (const part of enforced(span)) {
        const script = scriptOf(part, scripts);
        if (script === undefined) continue;
        const found = scripts.get(script);
        if (found) {
          commands++;
          proof.push(at, found.proof);
        } else problems.push(`${at} says "${part}", but package.json has no "${script}" script`);
      }
    }
    if (!fenced) for (const [, target = ''] of line.matchAll(/\]\(([^)#\s]+)[^)]*\)/g)) if (!/^[a-z][a-z+.-]*:/i.test(target)) named(target.replace(/^\.\//, ''), true);
  });
  if (problems.length > 0) return { name, status: gap, message: problems.join('; '), proof: unique(proof) };
  if (commands + files === 0) return { name, status: gap, message: 'names no command or file that exists here', proof: [] };
  if (section === 'stale') return { name, status: 'WARN', message: 'the factory section differs from this version; run "sfactory install" to refresh it', proof: unique(proof) };
  if (section === 'absent' && !factory) return { name, status: 'WARN', message: 'has no factory section; run "sfactory install"', proof: unique(proof) };
  return { name, status: 'PASS', message: `${commands} command(s) and ${files} file(s) it names exist`, proof: unique(proof) };
}

async function runtimeCheck({ root, exec }: ReadinessInput): Promise<ReadinessCheck> {
  const name = 'runtime state';
  const tracked = (await exec('git', ['ls-files', '--', '.factory'], { cwd: root })).stdout.trim().split('\n').filter(Boolean);
  if (tracked.length > 0) return { name, status: 'FAIL', message: `${tracked[0]} is committed; run "git rm -r --cached .factory"`, proof: [] };
  const rule = /^(.*):(\d+):([^\t]*)\t/.exec((await exec('git', ['check-ignore', '--verbose', '.factory/state.json'], { cwd: root })).stdout);
  return rule && !rule[3]!.startsWith('!')
    ? { name, status: 'PASS', message: '.factory/ stays out of git', proof: [`${rule[1]}:${rule[2]}`] }
    : { name, status: 'WARN', message: '.factory/ is not ignored; add it to .gitignore', proof: [] };
}

/** Whether the repository itself enforces the factory's rules. Only real files count, never a claim. */
export async function collectReadiness(input: ReadinessInput): Promise<ReadinessCheck[]> {
  const { root, config, gap } = input;
  const scripts = readScripts(root);
  const pipeline = pipelineChecks(root, config, scripts, gap);
  return [
    ...(config ? [projectChecks(root, config, scripts, gap)] : []),
    ...pipeline,
    await hookCheck(input, scripts, pipeline[0]!.status === 'PASS'),
    agentsCheck(root, scripts, gap),
    await runtimeCheck(input),
  ];
}
