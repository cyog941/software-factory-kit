import { Command, InvalidArgumentError, Option } from 'commander';
import { runBudget } from './commands/budget.js';
import { runDemo } from './commands/demo.js';
import { runDoctor } from './commands/doctor.js';
import { runInit } from './commands/init.js';
import { parseHarnessList, runInstall } from './commands/install.js';
import { runRetro } from './commands/retro.js';
import { runRun } from './commands/run.js';
import { runStatus } from './commands/status.js';
import { HARNESSES, TRACKERS, type HarnessId, type TrackerName } from './config/factory-schema.js';
import { TIERS, type Tier } from './config/models-schema.js';
import type { Context } from './context.js';
import { messageOf } from './util/errors.js';
import { packageVersion } from './util/package.js';

const harnessList = (value: string): HarnessId[] => {
  try {
    return parseHarnessList(value);
  } catch (error) {
    throw new InvalidArgumentError(messageOf(error));
  }
};

const level = (value: string): number => {
  if (!/^[0-4]$/.test(value)) throw new InvalidArgumentError('Use a level from 0 to 4.');
  return Number(value);
};

const collect = (value: string, previous: string[] = []): string[] => [...previous, value];

export function createProgram(ctx: Context): Command {
  const program = new Command('sfactory')
    .description('A software factory for AI coding agents: plan, build, get an independent NO, fix, approve.')
    .version(packageVersion(ctx.packageRoot), '-v, --version')
    .showHelpAfterError('(run with --help to see the options)')
    .configureOutput({ writeOut: (text) => ctx.out.log(text.trimEnd()), writeErr: (text) => ctx.out.error(text.trimEnd()) });

  program
    .command('init')
    .description('set up the factory in this project')
    .option('-y, --yes', 'use the detected defaults and ask nothing')
    .option('--non-interactive', 'same as --yes')
    .option('--plan', 'list every file it would add or skip, and write nothing')
    .addOption(new Option('--tracker <name>', 'where work comes from').choices(TRACKERS))
    .option('--tracker-project <key>', 'Linear team key, Jira project key or GitHub owner/name')
    .option('--harness <list>', `agents to set up: ${HARNESSES.join(', ')}`, harnessList)
    .addOption(new Option('--tier <name>', 'budget tier').choices(TIERS))
    .option('--autonomy <level>', 'how much it may do alone, 0 to 4', level)
    .option('--force', 'replace existing factory files; without it, init only adds')
    .option('--allow-external', 'permit files outside the project')
    .action(async (o: { yes?: boolean; nonInteractive?: boolean; plan?: boolean; tracker?: TrackerName; trackerProject?: string; harness?: HarnessId[]; tier?: Tier; autonomy?: number; force?: boolean; allowExternal?: boolean }) => {
      await runInit(ctx, {
        yes: o.yes === true || o.nonInteractive === true,
        plan: o.plan === true,
        force: o.force === true,
        allowExternal: o.allowExternal === true,
        ...(o.tracker ? { tracker: o.tracker } : {}),
        ...(o.trackerProject ? { trackerProject: o.trackerProject } : {}),
        ...(o.harness ? { harnesses: o.harness } : {}),
        ...(o.tier ? { tier: o.tier } : {}),
        ...(o.autonomy === undefined ? {} : { autonomy: o.autonomy }),
      });
    });

  program
    .command('install')
    .description('link the skills into your agents')
    .addOption(new Option('--harness <list>', `agents: ${HARNESSES.join(', ')}`).argParser(harnessList).conflicts('all'))
    .option('--all', 'every supported agent')
    .addOption(new Option('--scope <scope>', 'this project or your user account').choices(['project', 'user']).default('project'))
    .option('--copy', 'copy the files instead of linking them')
    .action(async (o: { harness?: HarnessId[]; all?: boolean; scope: 'project' | 'user'; copy?: boolean }) => {
      await runInstall(ctx, { scope: o.scope, all: o.all === true, copy: o.copy === true, ...(o.harness ? { harnesses: o.harness } : {}) });
    });

  program
    .command('doctor')
    .description('check the setup and how ready the repository is')
    .option('--json', 'machine-readable output')
    .option('--online', 'also contact the tracker')
    .option('--ci', 'check what is in the repository and fail on gaps or drift; needs no agents or accounts')
    .action(async (o: { json?: boolean; online?: boolean; ci?: boolean }) => {
      process.exitCode = await runDoctor(ctx, o);
    });

  program
    .command('run')
    .description('take ready work through the line')
    .option('--once', 'stop after one item')
    .option('--dry-run', 'show the plan without starting an agent')
    .option('--item <id>', 'work on this item, or resume it when blocked')
    .option('--approve', 'approve the reviewed commit of --item and merge it')
    .action(async (o: { once?: boolean; dryRun?: boolean; item?: string; approve?: boolean }) => {
      await runRun(ctx, o);
    });

  program
    .command('status')
    .description('show the queue, items, reviews, speed and budget')
    .option('--json', 'machine-readable output')
    .action(async (o: { json?: boolean }) => {
      await runStatus(ctx, o);
    });

  program
    .command('budget')
    .description('show or record how much of each plan is used')
    .option('--set <plan=pct>', 'record usage, for example claude=45 (repeatable)', collect)
    .option('--json', 'machine-readable output')
    .action(async (o: { set?: string[]; json?: boolean }) => {
      await runBudget(ctx, o);
    });

  program
    .command('demo')
    .description('watch a complete line in a temporary project, no API keys needed')
    .option('--keep', 'keep the temporary project')
    .action(async (o: { keep?: boolean }) => {
      await runDemo(ctx, o);
    });

  program
    .command('retro')
    .description('speed week over week, a scorecard and at most three improvements')
    .option('--since <period>', 'period to look at: 7d, 48h, 2w or a date', '7d')
    .option('--json', 'machine-readable output')
    .option('--html [path]', 'also write a page to share, by default next to the saved retro')
    .action(async (o: { since: string; json?: boolean; html?: string | boolean }) => {
      await runRetro(ctx, o);
    });

  program
    .command('report')
    .description('write the retro as one HTML file to share')
    .option('--since <period>', 'period to look at: 7d, 48h, 2w or a date', '7d')
    .option('--html [path]', 'where to write it, by default next to the saved retro')
    .action(async (o: { since: string; html?: string | boolean }) => {
      await runRetro(ctx, { since: o.since, html: o.html ?? true });
    });

  return program;
}
