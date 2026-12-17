import fs from 'node:fs';
import path from 'node:path';

export type Which = (command: string) => string | undefined;

/** Finds an executable on PATH (honouring PATHEXT on Windows) without running anything. */
export function createWhich(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, extraDirs: string[] = []): Which {
  const windows = platform === 'win32';
  const pathValue = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  const dirs = [...pathValue.split(windows ? ';' : ':'), ...extraDirs].map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
  const extensions = windows ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];

  return (command) => {
    for (const dir of dirs) {
      for (const extension of extensions) {
        const candidate = path.join(dir, command + extension.toLowerCase());
        try {
          if (!fs.statSync(candidate).isFile()) continue;
          if (!windows) fs.accessSync(candidate, fs.constants.X_OK);
          return candidate;
        } catch {
          // Not here; keep looking.
        }
      }
    }
    return undefined;
  };
}
