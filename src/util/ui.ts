import { stripVTControlCharacters } from 'node:util';
import pc from './color.js';

export interface Output {
  log(message?: string): void;
  error(message: string): void;
}

export const consoleOutput: Output = {
  log: (message = '') => process.stdout.write(`${message}\n`),
  error: (message) => process.stderr.write(`${message}\n`),
};

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL';

export function badge(status: CheckStatus): string {
  if (status === 'PASS') return pc.green('PASS');
  if (status === 'WARN') return pc.yellow('WARN');
  return pc.red('FAIL');
}

export function visibleLength(text: string): number {
  return stripVTControlCharacters(text).length;
}

export function pad(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleLength(text)));
}

/** Plain aligned columns. The last column is never padded, so there is no trailing space. */
export function table(rows: string[][], indent = '  '): string {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, visibleLength(cell))));
  return rows
    .map((row) => indent + row.map((cell, i) => (i === row.length - 1 ? cell : pad(cell, widths[i] ?? 0))).join('  '))
    .join('\n');
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
