/**
 * Local, rotating diagnostics log (no network, no telemetry).
 *
 * `screenflow.log` in `app.getPath('logs')`; when a write would push it past
 * `maxBytes` it is rotated to `screenflow.1.log` (older → `.2`, …), keeping
 * `maxFiles` files in total. Writes are synchronous so `uncaughtException`
 * lines are on disk before the process dies, and a logging failure never
 * throws into the caller.
 *
 * Privacy: callers must never pass keyboard data or tokens; as a second line
 * of defense every entry goes through `sanitizeLogText`, which redacts
 * bearer tokens / 64-hex secrets, replaces the home directory with `~`, and
 * caps the entry length.
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LoggerOptions {
  dir: string;
  fileName?: string;
  /** Rotate when the active file would exceed this many bytes (default 2 MB). */
  maxBytes?: number;
  /** Total files kept, including the active one (default 3). */
  maxFiles?: number;
  now?: () => Date;
  /** Also mirror to the console (default true). */
  console?: boolean;
}

const MAX_ENTRY = 8000;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function sanitizeLogText(text: string, home: string = homedir()): string {
  let out = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/token=[^&\s"']+/gi, 'token=[redacted]')
    .replace(/\b[0-9a-f]{64}\b/gi, '[redacted]');
  if (home && home.length > 1) out = out.replace(new RegExp(escapeRegExp(home), 'g'), '~');
  if (out.length > MAX_ENTRY) out = `${out.slice(0, MAX_ENTRY)}… [truncated]`;
  return out;
}

export function describeError(e: unknown): string {
  if (e instanceof Error) return e.stack ?? `${e.name}: ${e.message}`;
  try {
    return typeof e === 'string' ? e : JSON.stringify(e);
  } catch {
    return String(e);
  }
}

export class RotatingLogger {
  readonly filePath: string;
  private size = -1;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private readonly now: () => Date;
  private readonly mirror: boolean;

  constructor(private readonly opts: LoggerOptions) {
    const name = opts.fileName ?? 'screenflow.log';
    this.filePath = join(opts.dir, name);
    this.maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
    this.maxFiles = Math.max(1, opts.maxFiles ?? 3);
    this.now = opts.now ?? (() => new Date());
    this.mirror = opts.console ?? true;
  }

  /** Path of rotated file `n` (1 = newest backup). */
  rotatedPath(n: number): string {
    const name = this.opts.fileName ?? 'screenflow.log';
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    return join(this.opts.dir, `${base}.${n}${ext}`);
  }

  info(message: string): void {
    this.write('info', message);
  }

  warn(message: string): void {
    this.write('warn', message);
  }

  error(message: string, e?: unknown): void {
    this.write('error', e === undefined ? message : `${message}: ${describeError(e)}`);
  }

  write(level: LogLevel, message: string): void {
    const text = sanitizeLogText(message).replace(/\r?\n/g, '\n    ');
    const line = `${this.now().toISOString()} [${level.toUpperCase()}] ${text}\n`;
    if (this.mirror) {
      const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
      fn(`[log] ${text}`);
    }
    try {
      if (this.size < 0) {
        mkdirSync(this.opts.dir, { recursive: true });
        try {
          this.size = statSync(this.filePath).size;
        } catch {
          this.size = 0;
        }
      }
      const bytes = Buffer.byteLength(line);
      if (this.size > 0 && this.size + bytes > this.maxBytes) this.rotate();
      appendFileSync(this.filePath, line);
      this.size += bytes;
    } catch {
      // Logging must never take the app down.
    }
  }

  private rotate(): void {
    if (this.maxFiles === 1) {
      rmSync(this.filePath, { force: true });
    } else {
      rmSync(this.rotatedPath(this.maxFiles - 1), { force: true });
      for (let i = this.maxFiles - 2; i >= 1; i--) {
        try {
          renameSync(this.rotatedPath(i), this.rotatedPath(i + 1));
        } catch {
          // missing backup
        }
      }
      renameSync(this.filePath, this.rotatedPath(1));
    }
    this.size = 0;
  }
}

/**
 * Fixed-window rate limiter (used for renderer error reports): at most
 * `limit` events per `windowMs`; returns how many were dropped in the
 * previous window when a new window opens, so that can be logged once.
 */
export class RateLimiter {
  private windowStart = -Infinity;
  private count = 0;
  private dropped = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  take(): { allowed: boolean; droppedBefore: number } {
    const t = this.now();
    let droppedBefore = 0;
    if (t - this.windowStart >= this.windowMs) {
      droppedBefore = this.dropped;
      this.windowStart = t;
      this.count = 0;
      this.dropped = 0;
    }
    if (this.count < this.limit) {
      this.count++;
      return { allowed: true, droppedBefore };
    }
    this.dropped++;
    return { allowed: false, droppedBefore };
  }
}
