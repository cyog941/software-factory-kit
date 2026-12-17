import path from 'node:path';
import type { HarnessId } from '../config/factory-schema.js';
import type { Provider } from '../config/models-schema.js';
import { isDirectory } from '../util/fs.js';
import type { Which } from '../util/which.js';

export interface HarnessDefinition {
  id: HarnessId;
  name: string;
  /** Command that can run without a person, first match wins. */
  commands: string[];
  /** Folder in the home directory that shows the tool has been used on this machine. */
  homeDir: string;
  provider: Provider;
  /** Skill folders, relative to the project (scope project) or the home folder (scope user). */
  skillDirs: string[];
}

export const HARNESS_DEFINITIONS: Record<HarnessId, HarnessDefinition> = {
  claude: { id: 'claude', name: 'Claude Code', commands: ['claude'], homeDir: '.claude', provider: 'claude-code', skillDirs: ['.claude/skills'] },
  codex: { id: 'codex', name: 'Codex', commands: ['codex'], homeDir: '.codex', provider: 'codex', skillDirs: ['.codex/skills', '.agents/skills'] },
  antigravity: { id: 'antigravity', name: 'Antigravity', commands: ['agy', 'antigravity'], homeDir: '.gemini/config', provider: 'antigravity', skillDirs: ['.gemini/config/skills', '.agents/skills'] },
  dsh: { id: 'dsh', name: 'DeepSeek Harness', commands: ['dsh'], homeDir: '.dsh', provider: 'deepseek', skillDirs: ['.dsh/skills'] },
  cursor: { id: 'cursor', name: 'Cursor', commands: ['cursor-agent'], homeDir: '.cursor', provider: 'cursor', skillDirs: ['.cursor/skills'] },
  // T3 Code runs the agents above, so its skills live in their folders.
  t3: { id: 't3', name: 'T3 Code', commands: ['t3'], homeDir: '.t3', provider: 't3', skillDirs: ['.claude/skills', '.codex/skills', '.agents/skills'] },
};

export interface DetectedHarness {
  id: HarnessId;
  name: string;
  installed: boolean;
  /** Path of the command, present only when the factory can start this harness by itself. */
  command?: string;
}

export function detectHarnesses(which: Which, home: string): DetectedHarness[] {
  return Object.values(HARNESS_DEFINITIONS).map((definition) => {
    const command = definition.commands.map(which).find(Boolean);
    return {
      id: definition.id,
      name: definition.name,
      installed: command !== undefined || isDirectory(path.join(home, definition.homeDir)),
      ...(command ? { command } : {}),
    };
  });
}
