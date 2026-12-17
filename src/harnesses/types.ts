import type { HarnessMode } from '../config/factory-schema.js';
import type { CallUsage } from '../core/budget.js';
import type { ResolvedModel } from '../core/routing.js';
import type { InstallOptions, InstallReport } from '../installer/skills.js';

export type Role = 'architect' | 'builder' | 'reviewer' | 'visual-reviewer';

export interface DispatchRequest {
  role: Role;
  itemId: string;
  title: string;
  model: ResolvedModel;
  prompt: string;
  /** Checkout the agent works in. */
  cwd: string;
  /** Main checkout of the project. */
  repoRoot: string;
  /** Judges and planners must not change files. */
  readOnly: boolean;
  /** Ask the harness to create this checkout itself (only when managesWorktrees is true). */
  worktree?: { base: string; branch: string };
  /** Continue this thread instead of starting a new one. */
  threadId?: string;
  outputSchema?: Record<string, unknown>;
  /** Project commands an agent may run without asking. */
  allowedCommands: string[][];
  /** Where a person's agent leaves its answer in skill-only mode. */
  resultFile: string;
  timeoutMs: number;
}

export interface DispatchResult {
  /** manual: a person has to run the printed prompt, then start the factory again. */
  status: 'completed' | 'failed' | 'needs_input' | 'manual';
  reply: string;
  /** Structured answer, when the harness supports schemas. */
  output?: unknown;
  error?: string;
  threadId?: string;
  /** Family that really did the work, when it differs from the routed one (skill-only mode). */
  family?: string;
  instructions?: string;
  usage?: CallUsage;
}

export interface HarnessHealth {
  ok: boolean;
  message: string;
}

export interface HarnessAdapter {
  readonly mode: HarnessMode;
  /** True when the harness creates worktrees and keeps threads that can be continued. */
  readonly managesWorktrees: boolean;
  detect(): Promise<HarnessHealth>;
  installSkills(options: Omit<InstallOptions, 'harnesses'>): InstallReport[];
  dispatch(request: DispatchRequest): Promise<DispatchResult>;
}
