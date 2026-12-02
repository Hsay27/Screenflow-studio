import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import type { z } from 'zod';
import { err, errorMessage } from '@screenflow/shared';

export interface IpcGuard {
  /** Returns true only for the recorder window's own top-level frame. */
  isTrusted(sender: WebContents, frameUrl: string | undefined): boolean;
}

export interface IpcDiagnostics {
  warn(message: string): void;
  error(message: string, e?: unknown): void;
}

let diagnostics: IpcDiagnostics | null = null;

/** Route IPC rejections/failures to the local log (set once at startup). */
export function setIpcDiagnostics(d: IpcDiagnostics | null): void {
  diagnostics = d;
}

/**
 * Register an invoke handler that (1) rejects calls from any frame other than
 * our renderer and (2) validates the payload with Zod before running.
 */
export function handle<S extends z.ZodType, R>(
  guard: IpcGuard,
  channel: string,
  schema: S | null,
  fn: (payload: z.infer<S>, event: IpcMainInvokeEvent) => Promise<R> | R,
): void {
  ipcMain.handle(channel, async (event, payload: unknown) => {
    if (!guard.isTrusted(event.sender, event.senderFrame?.url)) {
      console.warn(
        `[ipc] rejected untrusted call to ${channel} from ${event.senderFrame?.url ?? 'unknown'}`,
      );
      diagnostics?.warn(`ipc rejected untrusted call to ${channel}`);
      throw new Error('Untrusted IPC sender');
    }
    let data: unknown = undefined;
    if (schema) {
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        diagnostics?.warn(`ipc invalid payload for ${channel}`);
        return err(
          'invalid',
          `Invalid payload for ${channel}: ${parsed.error.issues[0]?.message ?? 'unknown'}`,
        );
      }
      data = parsed.data;
    }
    try {
      return await fn(data as z.infer<S>, event);
    } catch (e) {
      if (diagnostics) diagnostics.error(`ipc ${channel} failed`, e);
      else console.error(`[ipc] ${channel} failed`, e);
      return err('internal', errorMessage(e));
    }
  });
}

export function on<S extends z.ZodType>(
  guard: IpcGuard,
  channel: string,
  schema: S,
  fn: (payload: z.infer<S>) => void,
): void {
  ipcMain.on(channel, (event, payload: unknown) => {
    if (!guard.isTrusted(event.sender, event.senderFrame?.url)) return;
    const parsed = schema.safeParse(payload);
    if (parsed.success) fn(parsed.data);
  });
}
