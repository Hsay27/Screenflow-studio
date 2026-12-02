import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseManifest } from '@screenflow/project-format';
import type { CaptureSource } from '@shared/ipc';
import { computeDurationPatch, fixWebmDurationFile, readWebmDurationMs } from '../webm-duration';
import { isSafeId, safeJoin } from '../paths';
import { SessionManager } from '../session';

// ---------------------------------------------------------------- EBML helpers

function vsize(n: number): number[] {
  // 8-byte size vint
  const out = [0x01, 0, 0, 0, 0, 0, 0, 0];
  let v = n;
  for (let i = 7; i >= 1; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return out;
}
const el = (id: number[], body: number[]) => [...id, ...vsize(body.length), ...body];
const UNKNOWN = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

/** Minimal "live" WebM shaped like Chromium MediaRecorder output. */
function liveWebm(clusterPayload = 5000): Uint8Array {
  const ebml = el([0x1a, 0x45, 0xdf, 0xa3], [...el([0x42, 0x82], [...Buffer.from('webm')])]);
  const info = el(
    [0x15, 0x49, 0xa9, 0x66],
    [
      ...el([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]), // TimecodeScale = 1,000,000
      ...el([0x4d, 0x80], [...Buffer.from('Chrome')]),
      ...el([0x57, 0x41], [...Buffer.from('Chrome')]),
    ],
  );
  const tracks = el([0x16, 0x54, 0xae, 0x6b], [0xae, 0x80]);
  const cluster = [
    0x1f,
    0x43,
    0xb6,
    0x75,
    ...UNKNOWN,
    ...new Array<number>(clusterPayload).fill(7),
  ];
  return Uint8Array.from([
    ...ebml,
    0x18,
    0x53,
    0x80,
    0x67,
    ...UNKNOWN,
    ...info,
    ...tracks,
    ...cluster,
  ]);
}

describe('webm duration', () => {
  it('inserts Duration into a live WebM header and preserves the rest', () => {
    const file = liveWebm(100);
    expect(readWebmDurationMs(file)).toBeNull();
    const r = computeDurationPatch(file, 61_234.5);
    expect(r.ok).toBe(true);
    if (!r.ok || r.patch.kind !== 'insert') throw new Error('expected insert patch');
    const out = Uint8Array.from([
      ...file.subarray(0, r.patch.replaceStart),
      ...r.patch.replacement,
      ...file.subarray(r.patch.replaceEnd),
    ]);
    expect(readWebmDurationMs(out)).toBeCloseTo(61_234.5, 3);
    // Tail (tracks + cluster) unchanged.
    expect(
      Buffer.from(out.subarray(out.length - 120)).equals(
        Buffer.from(file.subarray(file.length - 120)),
      ),
    ).toBe(true);
  });

  it('overwrites an existing Duration in place', () => {
    const file = liveWebm(10);
    const r1 = computeDurationPatch(file, 1000);
    if (!r1.ok || r1.patch.kind !== 'insert') throw new Error('expected insert');
    const withDur = Uint8Array.from([
      ...file.subarray(0, r1.patch.replaceStart),
      ...r1.patch.replacement,
      ...file.subarray(r1.patch.replaceEnd),
    ]);
    const r2 = computeDurationPatch(withDur, 2500);
    expect(r2.ok && r2.patch.kind).toBe('in-place');
  });

  it('rejects non-WebM data', () => {
    expect(computeDurationPatch(Uint8Array.from([1, 2, 3, 4]), 10).ok).toBe(false);
    expect(computeDurationPatch(liveWebm(), Number.NaN).ok).toBe(false);
  });

  it('fixes a file on disk (streamed rewrite)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sf-webm-'));
    try {
      const path = join(dir, 'screen.webm');
      const original = liveWebm(200_000);
      await writeFile(path, original);
      expect(await fixWebmDurationFile(path, 12_000)).toEqual({ applied: 'rewritten' });
      const fixed = new Uint8Array(await readFile(path));
      expect(readWebmDurationMs(fixed)).toBeCloseTo(12_000);
      expect(fixed.length).toBe(original.length + 11 + 0); // Info grows by the Duration element only
      expect(await fixWebmDurationFile(path, 13_000)).toEqual({ applied: 'in-place' });
      expect(readWebmDurationMs(new Uint8Array(await readFile(path)))).toBeCloseTo(13_000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('paths', () => {
  it('blocks traversal', () => {
    expect(safeJoin('/rec', '..', 'etc')).toBeNull();
    expect(safeJoin('/rec', '../etc')).toBeNull();
    expect(safeJoin('/rec', '/etc/passwd')).toBeNull();
    expect(safeJoin('/rec', 'a\0b')).toBeNull();
    // The result is in this OS's own format (C:\rec\… on Windows).
    expect(safeJoin('/rec', 'project', 'screen.webm')).toBe(
      resolvePath('/rec', 'project', 'screen.webm'),
    );
  });
  it.runIf(process.platform === 'win32')('blocks Windows traversal forms', () => {
    expect(safeJoin('C:\\rec', '..\\etc')).toBeNull();
    expect(safeJoin('C:\\rec', 'project\\..\\..\\etc')).toBeNull();
    expect(safeJoin('C:\\rec', 'D:\\secret.txt')).toBeNull();
    expect(safeJoin('C:\\rec', '\\\\server\\share\\x')).toBeNull();
    expect(safeJoin('C:\\rec', 'project', 'screen.webm')).toBe('C:\\rec\\project\\screen.webm');
  });
  it('validates ids', () => {
    expect(isSafeId('2026-11-04_10-00-00_abc123')).toBe(true);
    expect(isSafeId('../x')).toBe(false);
    expect(isSafeId('.inprogress')).toBe(false);
  });
});

// ---------------------------------------------------------------- session manager

const source: CaptureSource = {
  id: 'screen:1:0',
  name: 'Test Display',
  kind: 'screen',
  thumbnailDataUrl: null,
  display: {
    id: '1',
    bounds: { x: 0, y: 0, width: 1512, height: 982 },
    scaleFactor: 2,
    rotation: 0,
    physicalSize: { width: 3024, height: 1964 },
    isPrimary: true,
  },
};
const app = { name: 'test', version: '0.0.0', platform: 'test', arch: 'x64', runtime: 'node' };
const startPayload = {
  sourceId: source.id,
  tracks: [
    { name: 'screen' as const, mimeType: 'video/webm;codecs=vp9,opus' },
    { name: 'microphone' as const, mimeType: 'audio/webm;codecs=opus' },
  ],
  capture: { width: 1662, height: 1080, frameRate: 30, cursor: 'unknown' as const },
};

describe('SessionManager', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sf-session-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('records, enforces order, and finalizes a valid project', async () => {
    const m = new SessionManager(dir, app);
    const s = await m.start(startPayload, source);
    if (!s.ok) throw new Error(s.message);
    const id = s.value.sessionId;

    expect((await m.start(startPayload, source)).ok).toBe(false); // no duplicate sessions

    const webm = liveWebm(1000);
    expect((await m.writeChunk(id, 'screen', 0, 0, webm.subarray(0, 500))).ok).toBe(true);
    expect(await m.writeChunk(id, 'screen', 0, 0, webm.subarray(0, 10))).toMatchObject({
      ok: false,
      error: 'out-of-order',
    });
    expect(await m.writeChunk(id, 'screen', 5, 0, webm.subarray(0, 10))).toMatchObject({
      ok: false,
      error: 'out-of-order',
    });
    expect((await m.writeChunk(id, 'screen', 1, 1000, webm.subarray(500))).ok).toBe(true);
    expect((await m.writeChunk(id, 'microphone', 0, 1000, liveWebm(50))).ok).toBe(true);
    expect(await m.writeChunk('nope', 'screen', 2, 0, webm)).toMatchObject({
      ok: false,
      error: 'no-session',
    });

    const f = await m.finalize({
      sessionId: id,
      durationMs: 4321,
      startedAtEpochMs: Date.now() - 5000,
      originMs: 100,
      pauses: [{ atMs: 2000, wallDurationMs: 700 }],
      stopReason: 'user',
      tracks: [
        {
          name: 'screen',
          offsetMs: 0,
          durationMs: 4321,
          video: { width: 1662, height: 1080, frameRate: 30 },
        },
        { name: 'microphone', offsetMs: 3, durationMs: 4321 },
      ],
    });
    if (!f.ok) throw new Error(f.message);
    expect(m.activeSessionId).toBeNull();

    const files = (await readdir(f.value.dir)).sort();
    expect(files).toEqual(['edit.json', 'microphone.webm', 'project.json', 'screen.webm']);
    const manifest = parseManifest(await readFile(join(f.value.dir, 'project.json'), 'utf8'));
    expect(manifest.ok).toBe(true);
    if (manifest.ok) {
      expect(manifest.value.recording.durationMs).toBe(4321);
      expect(manifest.value.tracks.map((t) => t.kind)).toEqual(['screen', 'microphone']);
      expect(manifest.value.source.display?.scaleFactor).toBe(2);
      expect(manifest.value.capabilities.autoZoom).toBe('unavailable');
    }
    const screen = new Uint8Array(await readFile(join(f.value.dir, 'screen.webm')));
    expect(readWebmDurationMs(screen)).toBeCloseTo(4321);
    // In-progress area is empty afterwards.
    expect(await readdir(join(dir, '.inprogress'))).toEqual([]);
  });

  it('abort deletes partial files', async () => {
    const m = new SessionManager(dir, app);
    const s = await m.start(startPayload, source);
    if (!s.ok) throw new Error(s.message);
    await m.writeChunk(s.value.sessionId, 'screen', 0, 0, liveWebm(10));
    expect((await m.abort(s.value.sessionId)).ok).toBe(true);
    expect(await readdir(join(dir, '.inprogress'))).toEqual([]);
    expect((await m.start(startPayload, source)).ok).toBe(true); // slot freed
  });

  it('recovers an interrupted session from its journal', async () => {
    let now = Date.now();
    const m1 = new SessionManager(dir, app, () => now);
    const s = await m1.start(startPayload, source);
    if (!s.ok) throw new Error(s.message);
    const id = s.value.sessionId;
    now += 5000; // force a journal write on next chunk
    await m1.writeChunk(id, 'screen', 0, 7000, liveWebm(100));
    await m1.suspendForQuit(); // simulates quit/crash flush

    const m2 = new SessionManager(dir, app); // "next launch"
    const list = await m2.listRecoverable();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      sessionId: id,
      lastElapsedMs: 7000,
      sourceName: 'Test Display',
    });

    const r = await m2.recover(id);
    if (!r.ok) throw new Error(r.message);
    expect(r.value.manifest.recording.status).toBe('recovered');
    expect(r.value.manifest.tracks.map((t) => t.kind)).toEqual(['screen']); // empty mic track dropped
    expect(await m2.listRecoverable()).toEqual([]);
  });

  it('rejects recovery/discard of unsafe ids', async () => {
    const m = new SessionManager(dir, app);
    expect((await m.recover('../../etc')).ok).toBe(false);
    expect((await m.discard('../x')).ok).toBe(false);
  });

  it('requires a screen track and unique tracks', async () => {
    const m = new SessionManager(dir, app);
    expect(
      (
        await m.start(
          { ...startPayload, tracks: [{ name: 'microphone', mimeType: 'audio/webm' }] },
          source,
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await m.start(
          { ...startPayload, tracks: [startPayload.tracks[0]!, startPayload.tracks[0]!] },
          source,
        )
      ).ok,
    ).toBe(false);
  });
});
