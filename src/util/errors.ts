/** An expected failure with a message meant for the person running the command (no stack trace). */
export class FactoryError extends Error {
  override name = 'FactoryError';
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
