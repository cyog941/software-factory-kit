import path from 'node:path';
import { parseDocument } from 'yaml';
import type { z } from 'zod';
import { FactoryError } from '../util/errors.js';
import { readIfExists } from '../util/fs.js';
import { factorySchema, type FactoryConfig } from './factory-schema.js';
import { currentPresetSchema, modelsSchema, type ModelsConfig } from './models-schema.js';

export class ConfigError extends FactoryError {
  override name = 'ConfigError';
  constructor(
    readonly file: string,
    readonly problems: string[],
  ) {
    super(`${file} is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

export function parseYaml<T extends z.ZodType>(schema: T, text: string, file: string): z.infer<T> {
  const document = parseDocument(text);
  if (document.errors.length > 0) throw new ConfigError(file, document.errors.map((e) => e.message.split('\n')[0] ?? e.message));
  const result = schema.safeParse(document.toJS());
  if (result.success) return result.data;
  throw new ConfigError(
    file,
    result.error.issues.map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`),
  );
}

function readYaml<T extends z.ZodType>(schema: T, file: string, hint: string): z.infer<T> {
  const text = readIfExists(file);
  if (text === undefined) throw new FactoryError(`${file} does not exist. ${hint}`);
  return parseYaml(schema, text, path.basename(file));
}

export const FACTORY_FILE = 'factory.yaml';

export function loadFactoryConfig(root: string): FactoryConfig {
  return readYaml(factorySchema, path.join(root, FACTORY_FILE), 'Run "sfactory init" first.');
}

export function loadModelsConfig(root: string, factory: FactoryConfig): ModelsConfig {
  return readYaml(modelsSchema, path.resolve(root, factory.models.file), 'Run "sfactory init" to copy the current preset.');
}

/** The dated preset that current.yaml points at, as text (to copy verbatim) and parsed. */
export function loadCurrentPreset(packageRoot: string): { name: string; text: string; config: ModelsConfig } {
  const dir = path.join(packageRoot, 'presets', 'models');
  const pointer = readYaml(currentPresetSchema, path.join(dir, 'current.yaml'), 'The package is incomplete; reinstall it.');
  const file = path.join(dir, pointer.file);
  const text = readIfExists(file);
  if (text === undefined) throw new FactoryError(`current.yaml points at ${pointer.file}, which does not exist.`);
  const config = parseYaml(modelsSchema, text, pointer.file);
  if (config.preset !== pointer.preset) {
    throw new ConfigError('current.yaml', [`preset "${pointer.preset}" does not match "${config.preset}" in ${pointer.file}`]);
  }
  return { name: pointer.preset, text, config };
}
