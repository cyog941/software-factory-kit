import path from 'node:path';
import type { Context } from '../context.js';
import { HARNESSES, type HarnessId } from '../config/factory-schema.js';
import { detectGit } from '../detect/git.js';
import { detectHarnesses } from '../detect/harnesses.js';
import { upsertAgentsSnippet } from '../installer/agents-md.js';
import { SKILLS, installSkills, isTemporaryInstall, type InstallReport, type InstallScope } from '../installer/skills.js';
import { FactoryError } from '../util/errors.js';
import { isTaken } from '../util/fs.js';
import { badge, plural, table } from '../util/ui.js';

export interface InstallCommandOptions {
  harnesses?: HarnessId[];
  all?: boolean;
  scope?: InstallScope;
  copy?: boolean;
  /** Leave everything that exists as it is. */
  addOnly?: boolean;
}

/** "claude, codex" → ids. Accepts a few common names for the same tool. */
export function parseHarnessList(value: string): HarnessId[] {
  const aliases: Record<string, HarnessId> = { agy: 'antigravity', 'claude-code': 'claude', 't3-code': 't3', deepseek: 'dsh' };
  return value
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
    .map((name) => {
      const id = aliases[name] ?? name;
      if (!(HARNESSES as readonly string[]).includes(id)) throw new FactoryError(`Unknown harness "${name}". Choose from: ${HARNESSES.join(', ')}.`);
      return id as HarnessId;
    });
}

function summarize(report: InstallReport): { status: 'PASS' | 'WARN'; text: string } {
  const results = report.dirs.flatMap((d) => d.results);
  const conflicts = results.filter((r) => r.status === 'conflict' || r.status === 'kept');
  const changed = results.filter((r) => r.status === 'installed' || r.status === 'updated');
  const methods = [...new Set(changed.map((r) => r.method))].join(', ');
  const where = report.dirs.map((d) => d.dir).join(' and ');
  const what = changed.length > 0 ? `${plural(changed.length, 'skill link')} written (${methods})` : 'already up to date';
  return conflicts.length > 0 ? { status: 'WARN', text: `${what}, ${conflicts.length} left alone in ${where}` } : { status: 'PASS', text: `${what} in ${where}` };
}

export async function runInstall(ctx: Context, options: InstallCommandOptions = {}): Promise<InstallReport[]> {
  const scope = options.scope ?? 'project';
  const root = (await detectGit(ctx.exec, ctx.cwd)).root ?? ctx.cwd;
  const harnesses = options.all
    ? [...HARNESSES]
    : (options.harnesses ?? detectHarnesses(ctx.which, ctx.home).filter((h) => h.installed).map((h) => h.id));

  const reports = installSkills(ctx, { harnesses, scope, root, copy: options.copy ?? false, addOnly: options.addOnly ?? false });
  const rows = reports.map((report) => {
    const { status, text } = summarize(report);
    return [badge(status), report.name, text];
  });
  if (scope === 'project') {
    const snippet = options.addOnly && isTaken(path.join(root, 'AGENTS.md')) ? 'kept as it is' : upsertAgentsSnippet(root);
    rows.push([badge('PASS'), 'Any agent', `AGENTS.md ${snippet === 'unchanged' ? 'already up to date' : snippet}`]);
  }
  ctx.out.log(`Installing ${SKILLS.length} skills (${scope} scope)`);
  if (harnesses.length === 0) ctx.out.log('  No harness was detected. Name one with --harness, or use --all.');
  if (rows.length > 0) ctx.out.log(table(rows));
  const conflicts = new Map(reports.flatMap((r) => r.dirs.flatMap((d) => d.results)).filter((r) => r.status === 'conflict' || r.status === 'kept').map((r) => [r.path, r.detail]));
  for (const [file, detail] of conflicts) ctx.out.log(`  Left alone: ${file} (${detail})`);
  for (const report of reports) if (report.note) ctx.out.log(`  ${report.name} setup note: ${report.note}`);
  if (!options.copy && harnesses.length > 0 && isTemporaryInstall(ctx.packageRoot)) {
    ctx.out.log('  Skills were copied because npx runs from a temporary folder. Run install again after upgrading.');
  }
  return reports;
}
