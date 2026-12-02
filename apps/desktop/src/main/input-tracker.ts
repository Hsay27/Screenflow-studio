/**
 * Cursor & click tracking (Milestone 2) — Electron-free core so it can be
 * unit tested with a fake cursor source and a fake mouse hook.
 *
 * - Pointer: polls the cursor position (Electron `screen.getCursorScreenPoint`,
 *   DIP screen points) at ~60 Hz. A sample is stored when the cursor moved,
 *   and at least every `maxGapMs` while it is still.
 * - Clicks/scroll: a global MOUSE hook (uiohook-napi). Only `mousedown`,
 *   `mouseup` and `wheel` are subscribed — keyboard events are never
 *   subscribed to and no keyboard data is stored anywhere. Click positions are
 *   read from the cursor source at event time (same DIP space as polling, so
 *   no hook-pixel vs DIP mismatch).
 * - If the hook is unavailable (no permission, load/start error) tracking
 *   continues pointer-only and the reason is recorded.
 * - Everything is stamped with ABSOLUTE ms (`performance.timeOrigin +
 *   performance.now()`); mapping to the pause-free media timeline happens at
 *   finalize (see `buildEventsFile`). While paused, hook and polling are fully
 *   stopped, so nothing is captured.
 * - Memory is bounded: raw events are appended to an NDJSON partial file in
 *   the in-progress folder every second (crash recovery reads it back).
 */
import { appendFile, readFile } from 'node:fs/promises';
import { screenPointToNormalized, type Point, type Rect } from '@screenflow/shared';
import type { ProjectEventsV1 } from '@screenflow/project-format';

export const EVENTS_PARTIAL_FILE = 'events.partial.ndjson';
export const POINTER_SAMPLE_HZ = 60;

export type MouseButtonName = 'left' | 'right' | 'middle' | 'other';

/** The subset of a uiohook mouse/wheel event we read. */
export interface HookEvent {
  button?: unknown;
  clicks?: number;
  amount?: number;
  rotation?: number;
  direction?: number;
}

export type HookEventName = 'mousedown' | 'mouseup' | 'wheel';

/** Minimal mouse-hook interface (uiohook-napi adapter or a test fake). */
export interface MouseHookLike {
  on(event: HookEventName, listener: (e: HookEvent) => void): void;
  off(event: HookEventName, listener: (e: HookEvent) => void): void;
  start(): void;
  stop(): void;
}

export interface TrackerDeps {
  getCursor(): Point;
  /** null when the hook cannot be used; `hookUnavailableReason` explains why. */
  hook: MouseHookLike | null;
  hookUnavailableReason?: string;
  /** Absolute ms (performance.timeOrigin + performance.now()). */
  now(): number;
  /** Persist raw lines (defaults to appending to `partialPath`). */
  append?(path: string, data: string): Promise<void>;
}

export interface TrackerOptions {
  partialPath: string;
  bounds: Rect;
  scaleFactor: number;
  pointerHz?: number;
  maxGapMs?: number;
  flushMs?: number;
  /** Hard cap on unflushed raw entries (protects memory if the disk stalls). */
  maxBuffered?: number;
}

export interface TrackerStatus {
  pointer: boolean;
  clicks: boolean;
  reason?: string;
  hookRunning: boolean;
  polling: boolean;
  pointerSampleHz: number;
}

/** Raw (absolute-time, screen-point) entries persisted as NDJSON arrays. */
export type RawEntry =
  | ['p', number, number, number]
  | ['c', number, number, number, MouseButtonName, 'down' | 'up', number]
  | ['s', number, number, number, number, number]
  | ['g', number, number, number, number, number, number];

export function mapButton(button: unknown): MouseButtonName {
  if (button === 1) return 'left';
  if (button === 2) return 'right';
  if (button === 3) return 'middle';
  return 'other';
}

export class InputTracker {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private buffer: RawEntry[] = [];
  private writing: Promise<void> = Promise.resolve();
  private last: { t: number; x: number; y: number } | null = null;
  private hookRunning = false;
  private hookListening = false;
  private clicksAvailable: boolean;
  private reason: string | undefined;
  private pointerSamples = 0;
  private dropped = 0;
  private state: 'idle' | 'running' | 'paused' | 'stopped' = 'idle';
  private readonly pointerHz: number;
  private readonly maxGapMs: number;
  private readonly flushMs: number;
  private readonly maxBuffered: number;

  private readonly onDown = (e: HookEvent) => this.click(e, 'down');
  private readonly onUp = (e: HookEvent) => this.click(e, 'up');
  private readonly onWheel = (e: HookEvent) => this.wheel(e);

  constructor(
    private readonly opts: TrackerOptions,
    private readonly deps: TrackerDeps,
  ) {
    this.pointerHz = opts.pointerHz ?? POINTER_SAMPLE_HZ;
    this.maxGapMs = opts.maxGapMs ?? 250;
    this.flushMs = opts.flushMs ?? 1000;
    this.maxBuffered = opts.maxBuffered ?? 200_000;
    this.clicksAvailable = !!deps.hook;
    this.reason = deps.hook ? undefined : deps.hookUnavailableReason;
  }

  get status(): TrackerStatus {
    return {
      pointer: this.pointerSamples > 0,
      clicks: this.clicksAvailable,
      reason: this.reason,
      hookRunning: this.hookRunning,
      polling: this.pollTimer !== null,
      pointerSampleHz: this.pointerHz,
    };
  }

  start(): void {
    if (this.state !== 'idle') return;
    this.state = 'running';
    this.push(['g', this.deps.now(), ...rectTuple(this.opts.bounds), this.opts.scaleFactor]);
    if (this.deps.hook) {
      this.deps.hook.on('mousedown', this.onDown);
      this.deps.hook.on('mouseup', this.onUp);
      this.deps.hook.on('wheel', this.onWheel);
      this.hookListening = true;
    }
    this.flushTimer = setInterval(() => void this.flush(), this.flushMs);
    this.activate();
  }

  pause(): void {
    if (this.state !== 'running') return;
    this.state = 'paused';
    this.deactivate();
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'running';
    this.last = null; // always store the first sample after a resume
    this.activate();
  }

  /** Store a cursor sample right now (e.g. when the media actually starts). */
  sampleNow(): void {
    this.last = null;
    this.sample();
  }

  /** Display bounds/scale changed (display-metrics-changed). */
  geometryChanged(bounds: Rect, scaleFactor: number): void {
    if (this.state === 'stopped' || this.state === 'idle') return;
    this.push(['g', this.deps.now(), ...rectTuple(bounds), scaleFactor]);
  }

  /** Stop everything (idempotent) and flush buffered events to disk. */
  async stop(): Promise<void> {
    this.stopSync();
    await this.flush();
  }

  /** Synchronous teardown for app quit: hook + timers off immediately. */
  stopSync(): void {
    if (this.state === 'stopped') return;
    this.state = 'stopped';
    this.deactivate();
    if (this.hookListening && this.deps.hook) {
      this.deps.hook.off('mousedown', this.onDown);
      this.deps.hook.off('mouseup', this.onUp);
      this.deps.hook.off('wheel', this.onWheel);
      this.hookListening = false;
    }
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = null;
  }

  /** Write buffered entries to the partial file (serialized). */
  flush(): Promise<void> {
    if (this.buffer.length === 0) return this.writing;
    const lines = this.buffer.map((e) => JSON.stringify(e)).join('\n') + '\n';
    this.buffer = [];
    const append = this.deps.append ?? ((p: string, d: string) => appendFile(p, d));
    this.writing = this.writing
      .then(() => append(this.opts.partialPath, lines))
      .catch((e: unknown) => {
        console.warn('[input] could not persist events', e);
      });
    return this.writing;
  }

  // ------------------------------------------------------------ internals

  private activate(): void {
    this.sample();
    this.pollTimer = setInterval(() => this.sample(), Math.round(1000 / this.pointerHz));
    if (this.deps.hook && this.clicksAvailable) {
      try {
        this.deps.hook.start();
        this.hookRunning = true;
      } catch (e) {
        this.clicksAvailable = false;
        this.reason = `Click tracking unavailable: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }

  private deactivate(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.hookRunning && this.deps.hook) {
      try {
        this.deps.hook.stop();
      } catch (e) {
        console.warn('[input] hook stop failed', e);
      }
      this.hookRunning = false;
    }
  }

  private sample(): void {
    if (this.state !== 'running') return;
    let p: Point;
    try {
      p = this.deps.getCursor();
    } catch {
      return;
    }
    const t = this.deps.now();
    const last = this.last;
    if (last && last.x === p.x && last.y === p.y && t - last.t < this.maxGapMs) return;
    this.last = { t, x: p.x, y: p.y };
    this.pointerSamples++;
    this.push(['p', t, p.x, p.y]);
  }

  private click(e: HookEvent, phase: 'down' | 'up'): void {
    if (this.state !== 'running') return; // drop anything delivered while paused/stopped
    const t = this.deps.now();
    const p = this.deps.getCursor();
    const count = Math.max(1, Math.round(Number(e.clicks) || 1));
    this.push(['c', t, p.x, p.y, mapButton(e.button), phase, count]);
  }

  private wheel(e: HookEvent): void {
    if (this.state !== 'running') return;
    const t = this.deps.now();
    const p = this.deps.getCursor();
    const delta = (Number(e.rotation) || 0) * (Number(e.amount) || 1);
    // uiohook: direction 3 = vertical, 4 = horizontal.
    const horizontal = e.direction === 4;
    this.push(['s', t, p.x, p.y, horizontal ? delta : 0, horizontal ? 0 : delta]);
  }

  private push(entry: RawEntry): void {
    if (this.buffer.length >= this.maxBuffered) {
      this.dropped++;
      return;
    }
    this.buffer.push(entry);
  }
}

function rectTuple(r: Rect): [number, number, number, number] {
  return [r.x, r.y, r.width, r.height];
}

// ---------------------------------------------------------------- finalize

export interface ActiveInterval {
  startAbsMs: number;
  endAbsMs: number;
}

/** Read the NDJSON partial file; malformed (e.g. torn last) lines are skipped. */
export async function readRawEvents(path: string): Promise<RawEntry[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return [];
  }
  const out: RawEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const v = JSON.parse(line) as unknown;
      if (Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'number')
        out.push(v as RawEntry);
    } catch {
      // torn write after a crash
    }
  }
  return out;
}

/**
 * Map an absolute time onto the pause-free media timeline. Returns null for
 * times before the first interval, inside a pause, or after the last one.
 */
export function mapAbsToMedia(abs: number, intervals: ActiveInterval[]): number | null {
  let acc = 0;
  for (const iv of intervals) {
    if (abs < iv.startAbsMs) return null;
    if (abs <= iv.endAbsMs) return acc + (abs - iv.startAbsMs);
    acc += iv.endAbsMs - iv.startAbsMs;
  }
  return null;
}

/** Like mapAbsToMedia, but snaps paused/early times to the next active moment. */
function mapAbsToMediaSnapped(abs: number, intervals: ActiveInterval[]): number | null {
  let acc = 0;
  for (const iv of intervals) {
    if (abs < iv.startAbsMs) return acc;
    if (abs <= iv.endAbsMs) return acc + (abs - iv.startAbsMs);
    acc += iv.endAbsMs - iv.startAbsMs;
  }
  return null;
}

/**
 * Build active intervals from the screen recorder start time, pause/resume
 * pairs (absolute ms) and the stop time.
 */
export function intervalsFrom(
  startAbsMs: number,
  pauses: { pausedAbsMs: number; resumedAbsMs?: number }[],
  endAbsMs: number,
): ActiveInterval[] {
  const out: ActiveInterval[] = [];
  let cursor = startAbsMs;
  for (const p of [...pauses].sort((a, b) => a.pausedAbsMs - b.pausedAbsMs)) {
    if (p.pausedAbsMs < cursor) continue;
    out.push({ startAbsMs: cursor, endAbsMs: p.pausedAbsMs });
    if (p.resumedAbsMs === undefined) return out;
    cursor = Math.max(cursor, p.resumedAbsMs);
  }
  if (endAbsMs >= cursor) out.push({ startAbsMs: cursor, endAbsMs });
  return out;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r5 = (n: number) => Math.round(n * 1e5) / 1e5;

/**
 * Convert raw absolute-time screen-point events into events.json v1:
 * times on the project timeline (media time + `offsetMs`, the screen track
 * offset), positions normalized to the display bounds active at that time.
 */
export function buildEventsFile(
  raw: RawEntry[],
  opts: {
    intervals: ActiveInterval[];
    offsetMs: number;
    initialBounds: Rect;
    pointerSource?: string;
    clickSource?: string;
  },
): ProjectEventsV1 {
  const entries = [...raw].sort((a, b) => a[1] - b[1]);
  let bounds = opts.initialBounds;
  const out: ProjectEventsV1 = {
    schemaVersion: 1,
    meta: {
      pointerSource: opts.pointerSource,
      clickSource: opts.clickSource,
      captureBounds: { ...opts.initialBounds },
    },
    pointer: [],
    clicks: [],
    scroll: [],
    geometry: [],
  };
  const norm = (x: number, y: number) => screenPointToNormalized({ x, y }, bounds);
  for (const e of entries) {
    if (e[0] === 'g') {
      const next = { x: e[2], y: e[3], width: e[4], height: e[5] };
      const changed =
        next.x !== bounds.x ||
        next.y !== bounds.y ||
        next.width !== bounds.width ||
        next.height !== bounds.height;
      if (next.width > 0 && next.height > 0) bounds = next;
      const t = mapAbsToMediaSnapped(e[1], opts.intervals);
      // The initial geometry sample (before media start) is meta.captureBounds.
      if (t === null || (!changed && out.geometry.length === 0)) continue;
      out.geometry.push({ t: r1(t + opts.offsetMs), bounds: next, scaleFactor: e[6] });
      continue;
    }
    const m = mapAbsToMedia(e[1], opts.intervals);
    if (m === null) continue;
    const t = r1(Math.max(0, m + opts.offsetMs));
    const p = norm(e[2], e[3]);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (e[0] === 'p') out.pointer.push([t, r5(p.x), r5(p.y)]);
    else if (e[0] === 'c')
      out.clicks.push({
        t,
        x: r5(p.x),
        y: r5(p.y),
        button: e[4],
        phase: e[5],
        clickCount: Math.max(1, Math.round(e[6])),
      });
    else if (e[0] === 's')
      out.scroll.push({ t, x: r5(p.x), y: r5(p.y), deltaX: e[4], deltaY: e[5] });
  }
  return out;
}
