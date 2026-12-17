import { loadFactoryConfig, loadModelsConfig } from '../config/load.js';
import type { FactoryConfig } from '../config/factory-schema.js';
import type { Context } from '../context.js';
import { Coordinator } from '../core/coordinator.js';
import { detectGit } from '../detect/git.js';
import { createHarness } from '../harnesses/index.js';
import { createTracker } from '../trackers/index.js';
import { FactoryError } from '../util/errors.js';
import path from 'node:path';

/** The project a command works on: the git root, or the current folder outside a repository. */
export async function loadProject(ctx: Context): Promise<{ root: string; isRepo: boolean; config: FactoryConfig }> {
  const git = await detectGit(ctx.exec, ctx.cwd);
  const root = path.resolve(git.root ?? ctx.cwd);
  return { root, isRepo: git.isRepo, config: loadFactoryConfig(root) };
}

export async function createCoordinator(ctx: Context): Promise<Coordinator> {
  const { root, isRepo, config } = await loadProject(ctx);
  if (!isRepo) throw new FactoryError('The factory needs a git repository. Run "git init" and make a first commit.');
  return new Coordinator({
    ctx,
    root,
    config,
    models: loadModelsConfig(root, config),
    tracker: await createTracker(ctx, root, config),
    harness: createHarness(ctx, config),
  });
}
