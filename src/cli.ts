#!/usr/bin/env node
import pc from './util/color.js';
import { createContext } from './context.js';
import { createProgram } from './program.js';
import { FactoryError, messageOf } from './util/errors.js';

const ctx = createContext();
try {
  await createProgram(ctx).parseAsync(process.argv);
} catch (error) {
  ctx.out.error(`${pc.red('Error:')} ${messageOf(error)}`);
  // Unexpected errors are bugs, so show where they happened.
  if (!(error instanceof FactoryError) && error instanceof Error && error.stack) ctx.out.error(error.stack);
  process.exitCode = 1;
}
