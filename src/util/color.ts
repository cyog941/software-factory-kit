import picocolors from 'picocolors';

/** Colors only for a terminal (picocolors alone also colors piped output on Windows and in CI). */
export function colorsEnabled(env: NodeJS.ProcessEnv, isTTY: boolean): boolean {
  if (env.NO_COLOR || env.TERM === 'dumb') return false;
  return isTTY || Boolean(env.FORCE_COLOR && env.FORCE_COLOR !== '0');
}

const pc = picocolors.createColors(colorsEnabled(process.env, Boolean(process.stdout.isTTY)));
export default pc;
