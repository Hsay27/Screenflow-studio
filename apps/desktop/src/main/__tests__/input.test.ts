import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseEvents, parseManifest } from '@screenflow/project-format';
import type { CaptureSource } from '@shared/ipc';
import {
  EVENTS_PARTIAL_FILE,
  InputTracker,
  buildEventsFile,
  intervalsFrom,
  mapAbsToMedia,
  mapButton,
  readRawEvents,
  type HookEvent,
  type HookEventName,
  type MouseHookLike,
  type RawEntry,
} from '../input-tracker';
import { SessionManager, type TrackerFactory } from '../session';

/** Fake global hook: records lifecycle + subscriptions, can emit events. */
class FakeHook implements MouseHookLike {
  running = false;
  starts = 0;
  stops = 0;
  subscribed: string[] = [];
  failStart = false;
  private listeners = new Map<HookEventName, Set<(e: HookEvent) => void>>();
  on(event: HookEventName, l: (e: HookEvent) => void) {
    this.subscribed.push(event);
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(l);
  }
  off(event: HookEventName, l: (e: HookEvent) => void) {
    this.listeners.get(event)?.delete(l);
  }
  start() {
    if (this.failStart) throw new Error('not permitted');
    this.running = true;
    this.starts++;
  }
  stop() {
    this.running = false;
    this.stops++;
  }
  listenerCount() {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
  /** Simulate the native layer delivering an event (even while "stopped"). */
  emit(event: HookEventName, e: HookEvent) {
    for (const l of this.listeners.get(event) ?? []) l(e);
  }
}

describe('time mapping', () => {
  const T0 = 1_700_000_000_000;
  const intervals = intervalsFrom(
    T0,
    [
      { pausedAbsMs: T0 + 2000, resumedAbsMs: T0 + 5000 },
      { pausedAbsMs: T0 + 6000, resumedAbsMs: T0 + 6500 },
    ],
    T0 + 9000,
  );

  it('builds active intervals from pauses', () => {
    expect(intervals).toEqual([
      { startAbsMs: T0, endAbsMs: T0 + 2000 },
      { startAbsMs: T0 + 5000, endAbsMs: T0 + 6000 },
      { startAbsMs: T0 + 6500, endAbsMs: T0 + 9000 },
    ]);
    // An unresumed pause ends the recording there.
    expect(intervalsFrom(T0, [{ pausedAbsMs: T0 + 100 }], T0 + 500)).toEqual([
      { startAbsMs: T0, endAbsMs: T0 + 100 },
    ]);
  });

  it('maps absolute times onto the pause-free timeline', () => {
    expect(mapAbsToMedia(T0, intervals)).toBe(0);
    expect(mapAbsToMedia(T0 + 1500, intervals)).toBe(1500);
    expect(mapAbsToMedia(T0 + 5000, intervals)).toBe(2000);
    expect(mapAbsToMedia(T0 + 5500, intervals)).toBe(2500);
    expect(mapAbsToMedia(T0 + 7000, intervals)).toBe(3500);
    expect(mapAbsToMedia(T0 + 9000, intervals)).toBe(5500);
  });

  it('drops times before start, during pauses and after stop', () => {
    expect(mapAbsToMedia(T0 - 1, intervals)).toBeNull();
    expect(mapAbsToMedia(T0 + 3000, intervals)).toBeNull();
    expect(mapAbsToMedia(T0 + 6200, intervals)).toBeNull();
    expect(mapAbsToMedia(T0 + 9001, intervals)).toBeNull();
  });

  it('maps hook buttons', () => {
    expect([1, 2, 3, 4, 'x'].map(mapButton)).toEqual(['left', 'right', 'middle', 'other', 'other']);
  });
});

describe('buildEventsFile', () => {
  const T0 = 1_000_000;
  // Secondary display LEFT of and ABOVE the primary: negative origin.
  const bounds = { x: -1920, y: -200, width: 1920, height: 1080 };
  const intervals = intervalsFrom(
    T0,
    [{ pausedAbsMs: T0 + 1000, resumedAbsMs: T0 + 3000 }],
    T0 + 4000,
  );

  it('normalizes against negative-origin bounds, drops paused events, validates', () => {
    const raw: RawEntry[] = [
      ['g', T0 - 50, -1920, -200, 1920, 1080, 1], // initial geometry (before start)
      ['p', T0 - 10, 0, 0], // before media start → dropped
      ['p', T0 + 100, -960, 340], // centre
      ['c', T0 + 200, -1920, -200, 'left', 'down', 1], // top-left
      ['c', T0 + 250, -1920, -200, 'left', 'up', 1],
      ['p', T0 + 1500, -100, -100], // paused → dropped
      ['c', T0 + 2000, -100, -100, 'left', 'down', 1], // paused → dropped
      ['s', T0 + 3500, 0, 880, 0, -3], // bottom-right corner, after resume
      ['p', T0 + 3600, 100, 100], // on the primary display: outside 0..1 (kept)
      ['p', T0 + 5000, 0, 0], // after stop → dropped
    ];
    const ev = buildEventsFile(raw, { intervals, offsetMs: 12, initialBounds: bounds });
    expect(ev.pointer).toEqual([
      [112, 0.5, 0.5],
      [1612, 1.05208, 0.27778],
    ]);
    expect(ev.clicks).toEqual([
      { t: 212, x: 0, y: 0, button: 'left', phase: 'down', clickCount: 1 },
      { t: 262, x: 0, y: 0, button: 'left', phase: 'up', clickCount: 1 },
    ]);
    expect(ev.scroll).toEqual([{ t: 1512, x: 1, y: 1, deltaX: 0, deltaY: -3 }]);
    expect(ev.geometry).toEqual([]);
    expect(ev.meta?.captureBounds).toEqual(bounds);
    const parsed = parseEvents(JSON.parse(JSON.stringify(ev)));
    expect(parsed.ok).toBe(true);
  });

  it('applies geometry changes to later events and records them', () => {
    const raw: RawEntry[] = [
      ['p', T0 + 100, -960, 340],
      ['g', T0 + 200, -1280, -200, 1280, 720, 1.5], // resolution change
      ['p', T0 + 300, -640, 160],
      ['g', T0 + 2000, -1920, -200, 1920, 1080, 1], // during pause → snapped to resume point
    ];
    const ev = buildEventsFile(raw, { intervals, offsetMs: 0, initialBounds: bounds });
    expect(ev.pointer).toEqual([
      [100, 0.5, 0.5],
      [300, 0.5, 0.5],
    ]);
    expect(ev.geometry).toEqual([
      { t: 200, bounds: { x: -1280, y: -200, width: 1280, height: 720 }, scaleFactor: 1.5 },
      { t: 1000, bounds: { x: -1920, y: -200, width: 1920, height: 1080 }, scaleFactor: 1 },
    ]);
    expect(parseEvents(ev).ok).toBe(true);
  });
});

describe('InputTracker lifecycle', () => {
  let dir: string;
  let now: number;
  let cursor: { x: number; y: number };
  beforeEach(async () => {
    vi.useFakeTimers();
    dir = await mkdtemp(join(tmpdir(), 'sf-input-'));
    now = 5_000_000;
    cursor = { x: 10, y: 20 };
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  function make(hook: MouseHookLike | null, reason?: string) {
    return new InputTracker(
      {
        partialPath: join(dir, EVENTS_PARTIAL_FILE),
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        scaleFactor: 2,
      },
      { getCursor: () => cursor, hook, hookUnavailableReason: reason, now: () => now },
    );
  }
  const tick = (ms: number) => {
    now += ms;
    vi.advanceTimersByTime(ms);
  };

  it('starts/stops the hook with pause/resume/stop, never subscribes to keyboard, drops paused events', async () => {
    const hook = new FakeHook();
    const t = make(hook);
    t.start();
    expect(hook.running).toBe(true);
    expect(t.status).toMatchObject({ hookRunning: true, polling: true, clicks: true });
    expect([...new Set(hook.subscribed)].sort()).toEqual(['mousedown', 'mouseup', 'wheel']);

    cursor = { x: 30, y: 40 };
    tick(50);
    hook.emit('mousedown', { button: 1, clicks: 1 });
    hook.emit('mouseup', { button: 1, clicks: 1 });
    tick(300); // still cursor → at least one keep-alive sample within 250 ms

    t.pause();
    expect(hook.running).toBe(false);
    expect(t.status).toMatchObject({ hookRunning: false, polling: false });
    cursor = { x: 90, y: 90 };
    hook.emit('mousedown', { button: 2, clicks: 1 }); // late delivery while paused → dropped
    tick(1000);

    t.resume();
    expect(hook.running).toBe(true);
    hook.emit('wheel', { rotation: 1, amount: 3, direction: 3 });
    tick(20);

    await t.stop();
    expect(hook.running).toBe(false);
    expect(hook.listenerCount()).toBe(0);
    expect(hook.starts).toBe(2);
    expect(hook.stops).toBe(2);
    expect(t.status).toMatchObject({ hookRunning: false, polling: false, pointer: true });
    hook.emit('mousedown', { button: 1, clicks: 1 }); // after stop: no listener, nothing stored

    const raw = await readRawEvents(join(dir, EVENTS_PARTIAL_FILE));
    const clicks = raw.filter((e) => e[0] === 'c');
    expect(clicks).toEqual([
      ['c', 5_000_050, 30, 40, 'left', 'down', 1],
      ['c', 5_000_050, 30, 40, 'left', 'up', 1],
    ]);
    expect(raw.some((e) => e[0] === 'c' && e[4] === 'right')).toBe(false);
    expect(raw.filter((e) => e[0] === 's')).toHaveLength(1);
    const pointer = raw.filter((e) => e[0] === 'p');
    // No samples while paused (between t=5_000_350 and t=5_001_350).
    expect(pointer.some((e) => e[1] > 5_000_350 && e[1] < 5_001_350)).toBe(false);
    expect(pointer.length).toBeGreaterThanOrEqual(3);
    // Nothing keyboard-shaped was ever persisted.
    const text = await readFile(join(dir, EVENTS_PARTIAL_FILE), 'utf8');
    expect(text).not.toMatch(/key/i);
  });

  it('falls back to pointer-only when the hook is unavailable or fails to start', async () => {
    const t1 = make(null, 'no permission');
    t1.start();
    tick(100);
    await t1.stop();
    expect(t1.status).toMatchObject({ pointer: true, clicks: false, reason: 'no permission' });

    const hook = new FakeHook();
    hook.failStart = true;
    const t2 = make(hook);
    t2.start();
    tick(100);
    expect(t2.status.clicks).toBe(false);
    expect(t2.status.reason).toMatch(/not permitted/);
    expect(t2.status.polling).toBe(true);
    await t2.stop();
    expect(hook.running).toBe(false);
  });

  it('flushes periodically so memory stays bounded', async () => {
    const t = make(new FakeHook());
    t.start();
    for (let i = 0; i < 120; i++) {
      cursor = { x: i, y: i };
      tick(17);
    }
    // Let the real fs append(s) triggered by the periodic flush settle.
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 100));
    // At least one periodic flush happened before stop.
    const before = await readRawEvents(join(dir, EVENTS_PARTIAL_FILE));
    expect(before.length).toBeGreaterThan(50);
    await t.stop();
  });
});

// ---------------------------------------------------------------- session integration

const display = {
  id: '7',
  bounds: { x: -1512, y: -100, width: 1512, height: 982 },
  scaleFactor: 2,
  rotation: 0 as const,
  physicalSize: { width: 3024, height: 1964 },
};
const screenSource: CaptureSource = {
  id: 'screen:7:0',
  name: 'Left Display',
  kind: 'screen',
  thumbnailDataUrl: null,
  display,
};
const app = { name: 'test', version: '0.0.0', platform: 'test', arch: 'x64', runtime: 'node' };
const startPayload = {
  sourceId: screenSource.id,
  tracks: [{ name: 'screen' as const, mimeType: 'video/webm;codecs=vp9' }],
  capture: { width: 1512, height: 982, frameRate: 30, cursor: 'always' as const },
  inputTracking: true,
};

/** Tiny "live" WebM (EBML header + Segment + Cluster) for finalize. */
function webm(): Uint8Array {
  return Uint8Array.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x82, 0x81, 0x77, 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0x1f, 0x43, 0xb6, 0x75, 0x81, 0x00,
  ]);
}

describe('SessionManager + input tracking', () => {
  let dir: string;
  let hook: FakeHook;
  let now: number;
  let cursor: { x: number; y: number };
  let factory: TrackerFactory;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sf-session-input-'));
    hook = new FakeHook();
    now = 9_000_000;
    cursor = { x: -756, y: 391 }; // centre of the left display
    factory = async ({ partialPath, display: d }) =>
      new InputTracker(
        { partialPath, bounds: d.bounds, scaleFactor: d.scaleFactor, flushMs: 10 },
        { getCursor: () => cursor, hook, now: () => now },
      );
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes a valid events.json and marks auto-zoom available', async () => {
    const m = new SessionManager(dir, app, Date.now, factory);
    const s = await m.start(startPayload, screenSource);
    if (!s.ok) throw new Error(s.message);
    const id = s.value.sessionId;
    expect(hook.running).toBe(true);
    await m.writeChunk(id, 'screen', 0, 0, webm());
    await m.timing({ sessionId: id, event: 'media-started', atAbsMs: now });
    now += 100;
    hook.emit('mousedown', { button: 1, clicks: 2 });
    now += 100;
    await m.timing({ sessionId: id, event: 'paused', atAbsMs: now });
    expect(hook.running).toBe(false);
    now += 1000;
    hook.emit('mousedown', { button: 1, clicks: 1 }); // dropped
    await m.timing({ sessionId: id, event: 'resumed', atAbsMs: now });
    expect(hook.running).toBe(true);
    now += 50;
    cursor = { x: -1512, y: -100 };
    hook.emit('mouseup', { button: 3, clicks: 1 });
    now += 50;
    const start = 9_000_000;
    const f = await m.finalize({
      sessionId: id,
      durationMs: 300,
      startedAtEpochMs: Date.now() - 2000,
      originMs: 0,
      pauses: [{ atMs: 200, wallDurationMs: 1000 }],
      stopReason: 'user',
      tracks: [{ name: 'screen', offsetMs: 5, durationMs: 300 }],
      timing: {
        screenStartAbsMs: start,
        activeIntervals: [
          { startAbsMs: start, endAbsMs: start + 200 },
          { startAbsMs: start + 1200, endAbsMs: start + 1300 },
        ],
      },
    });
    if (!f.ok) throw new Error(f.message);
    expect(hook.running).toBe(false);
    expect(hook.listenerCount()).toBe(0);

    const files = (await readdir(f.value.dir)).sort();
    expect(files).toContain('events.json');
    expect(files).not.toContain(EVENTS_PARTIAL_FILE);
    const manifest = parseManifest(await readFile(join(f.value.dir, 'project.json'), 'utf8'));
    if (!manifest.ok) throw new Error(manifest.message);
    expect(manifest.value.files.events).toBe('events.json');
    expect(manifest.value.inputTracking).toMatchObject({
      enabled: true,
      pointer: true,
      clicks: true,
      pointerSampleHz: 60,
    });
    expect(manifest.value.capabilities.autoZoom).toBe('available');

    const ev = parseEvents(await readFile(join(f.value.dir, 'events.json'), 'utf8'));
    if (!ev.ok) throw new Error(ev.message);
    expect(ev.value.clicks).toEqual([
      { t: 105, x: 0.5, y: 0.5, button: 'left', phase: 'down', clickCount: 2 },
      { t: 255, x: 0, y: 0, button: 'middle', phase: 'up', clickCount: 1 },
    ]);
    expect(ev.value.pointer.length).toBeGreaterThan(0);
    expect(ev.value.pointer.every(([t]) => t >= 0 && t <= 305 + 0.1)).toBe(true);
  });

  it('recovers events.json after a crash from the partial file + journal', async () => {
    const m1 = new SessionManager(dir, app, Date.now, factory);
    const s = await m1.start(startPayload, screenSource);
    if (!s.ok) throw new Error(s.message);
    const id = s.value.sessionId;
    await m1.writeChunk(id, 'screen', 0, 1000, webm());
    await m1.timing({ sessionId: id, event: 'media-started', atAbsMs: now });
    now += 400;
    hook.emit('mousedown', { button: 1, clicks: 1 });
    await m1.suspendForQuit();
    expect(hook.running).toBe(false);

    const m2 = new SessionManager(dir, app);
    const r = await m2.recover(id);
    if (!r.ok) throw new Error(r.message);
    expect(r.value.manifest.files.events).toBe('events.json');
    expect(r.value.manifest.capabilities.autoZoom).toBe('available');
    const ev = parseEvents(await readFile(join(r.value.dir, 'events.json'), 'utf8'));
    if (!ev.ok) throw new Error(ev.message);
    expect(ev.value.clicks).toEqual([
      { t: 400, x: 0.5, y: 0.5, button: 'left', phase: 'down', clickCount: 1 },
    ]);
  });

  it('does not track window captures or when the option is off', async () => {
    const m = new SessionManager(dir, app, Date.now, factory);
    const win: CaptureSource = { ...screenSource, id: 'window:1', kind: 'window', display: null };
    const s = await m.start({ ...startPayload, sourceId: win.id }, win);
    if (!s.ok) throw new Error(s.message);
    expect(hook.starts).toBe(0);
    await m.writeChunk(s.value.sessionId, 'screen', 0, 0, webm());
    const f = await m.finalize({
      sessionId: s.value.sessionId,
      durationMs: 100,
      startedAtEpochMs: Date.now(),
      originMs: 0,
      pauses: [],
      stopReason: 'user',
      tracks: [{ name: 'screen', offsetMs: 0, durationMs: 100 }],
      timing: {
        screenStartAbsMs: now,
        activeIntervals: [{ startAbsMs: now, endAbsMs: now + 100 }],
      },
    });
    if (!f.ok) throw new Error(f.message);
    expect(f.value.manifest.inputTracking.enabled).toBe(false);
    expect(f.value.manifest.capabilities.autoZoom).toBe('unavailable');
    expect(f.value.manifest.files.events).toBeNull();

    const s2 = await m.start({ ...startPayload, inputTracking: false }, screenSource);
    if (!s2.ok) throw new Error(s2.message);
    expect(hook.starts).toBe(0);
    await m.abort(s2.value.sessionId);
  });

  it('abort stops the hook', async () => {
    const m = new SessionManager(dir, app, Date.now, factory);
    const s = await m.start(startPayload, screenSource);
    if (!s.ok) throw new Error(s.message);
    expect(hook.running).toBe(true);
    await m.abort(s.value.sessionId);
    expect(hook.running).toBe(false);
    expect(hook.listenerCount()).toBe(0);
  });
});
