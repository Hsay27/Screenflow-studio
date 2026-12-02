/** Serializable result type used across IPC and file boundaries. */
export type Result<T, E extends string = string> =
  { ok: true; value: T } | { ok: false; error: E; message: string };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

export const err = <E extends string>(error: E, message: string): Result<never, E> => ({
  ok: false,
  error,
  message,
});

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}
