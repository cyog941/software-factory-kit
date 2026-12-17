import type { RiskLane } from './state.js';

export const AUTONOMY_LEVELS = [
  { level: 0, name: 'Observe', summary: 'plans only, changes nothing' },
  { level: 1, name: 'Guided', summary: 'builds and reviews locally, you approve every merge' },
  { level: 2, name: 'Assisted', summary: 'also opens pull requests, you approve every merge' },
  { level: 3, name: 'Autonomous', summary: 'also merges low-risk changes that passed every gate' },
  { level: 4, name: 'Managed factory', summary: 'also merges ordinary changes, sensitive work needs you' },
] as const;

export function describeAutonomy(level: number): { name: string; summary: string } {
  return AUTONOMY_LEVELS[level] ?? AUTONOMY_LEVELS[1];
}

export const mayBuild = (level: number): boolean => level >= 1;
export const mayPublish = (level: number): boolean => level >= 2;
export const mayRunContinuously = (level: number): boolean => level >= 3;

/** Red-lane work and anything marked for a person never merges on its own, at any level. */
export function mayMergeAlone(level: number, item: { risk: RiskLane; humanReview: boolean }): boolean {
  if (item.humanReview || item.risk === 'red') return false;
  return level >= 4 || (level === 3 && item.risk === 'green');
}
