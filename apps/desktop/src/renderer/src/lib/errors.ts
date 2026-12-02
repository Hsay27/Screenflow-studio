/**
 * Forward uncaught renderer errors to the main-process log
 * (`log:renderer-error`). Duplicates are collapsed and a small client-side
 * budget applies; main enforces the real rate limit and validates payloads.
 */
const MAX_PER_MINUTE = 10;
let windowStart = 0;
let sent = 0;
let last = '';

function forward(
  kind: 'error' | 'unhandledrejection',
  message: string,
  extra: { source?: string; line?: number; column?: number; stack?: string } = {},
): void {
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    sent = 0;
  }
  const key = `${kind}:${message}:${extra.source ?? ''}:${extra.line ?? ''}`;
  if (key === last || sent >= MAX_PER_MINUTE) return;
  last = key;
  sent++;
  try {
    window.screenflow.reportRendererError({
      kind,
      message: message.slice(0, 2000),
      source: extra.source?.slice(0, 500),
      line: Number.isInteger(extra.line) && extra.line! >= 0 ? extra.line : undefined,
      column: Number.isInteger(extra.column) && extra.column! >= 0 ? extra.column : undefined,
      stack: extra.stack?.slice(0, 8000),
    });
  } catch {
    // never throw from an error handler
  }
}

export function installErrorForwarding(): void {
  window.addEventListener('error', (e) => {
    const err = e.error instanceof Error ? e.error : null;
    forward('error', err?.message ?? e.message ?? 'Unknown error', {
      source: e.filename || undefined,
      line: e.lineno || undefined,
      column: e.colno || undefined,
      stack: err?.stack,
    });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r: unknown = e.reason;
    const message =
      r instanceof Error
        ? `${r.name}: ${r.message}`
        : typeof r === 'string'
          ? r
          : 'Unhandled rejection';
    forward('unhandledrejection', message, { stack: r instanceof Error ? r.stack : undefined });
  });
}
