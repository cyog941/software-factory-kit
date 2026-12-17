import type { FactoryConfig } from '../config/factory-schema.js';
import type { Context } from '../context.js';
import { StandaloneAgentAdapter } from './standalone.js';
import { T3CodeAdapter } from './t3.js';
import type { HarnessAdapter } from './types.js';

export function createHarness(ctx: Context, config: FactoryConfig): HarnessAdapter {
  return config.harness.mode === 't3'
    ? new T3CodeAdapter(ctx, config.harness.t3_providers)
    : new StandaloneAgentAdapter(ctx, config.harness);
}
