/**
 * Chromium's MediaRecorder writes live WebM: the Segment has "unknown" size
 * and the Info element has no Duration, so players show no length and seeking
 * is unreliable. After recording we inject the real Duration into Info.
 *
 * - If Duration already exists → overwrite it in place.
 * - Otherwise → rewrite the file once (streamed, constant memory) with a new
 *   Info element that contains Duration. Only done when it is safe: the
 *   Segment has unknown size (or a size we can patch) and there is no SeekHead
 *   whose offsets would be invalidated by shifting bytes.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const ID_EBML = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_SEEKHEAD = 0x114d9b74;
const ID_CLUSTER = 0x1f43b675;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;

interface Vint {
  value: number;
  length: number;
  unknown: boolean;
}

function readVint(buf: Uint8Array, pos: number): Vint | null {
  const first = buf[pos];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length++;
  if (length > 8 || pos + length > buf.length) return null;
  let value = first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const b = buf[pos + i]!;
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { value, length, unknown: allOnes };
}

function readId(buf: Uint8Array, pos: number): { id: number; length: number } | null {
  const first = buf[pos];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (length <= 4 && !(first & (0x80 >> (length - 1)))) length++;
  if (length > 4 || pos + length > buf.length) return null;
  let id = 0;
  for (let i = 0; i < length; i++) id = id * 256 + buf[pos + i]!;
  return { id, length };
}

function encodeSize(value: number, length = 8): Uint8Array {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  if (v !== 0 || out[0]! >= 0x80 >> (length - 1)) throw new RangeError('size does not fit');
  out[0]! |= 0x80 >> (length - 1);
  return out;
}

function encodeId(id: number): Uint8Array {
  const bytes: number[] = [];
  let v = id;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return Uint8Array.from(bytes);
}

function readUint(buf: Uint8Array, pos: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[pos + i]!;
  return v;
}

interface Element {
  id: number;
  start: number;
  dataStart: number;
  size: Vint;
  end: number; // exclusive; Infinity when unknown size
}

function readElement(buf: Uint8Array, pos: number): Element | null {
  const id = readId(buf, pos);
  if (!id) return null;
  const size = readVint(buf, pos + id.length);
  if (!size) return null;
  const dataStart = pos + id.length + size.length;
  return {
    id: id.id,
    start: pos,
    dataStart,
    size,
    end: size.unknown ? Infinity : dataStart + size.value,
  };
}

export type DurationPatch =
  | { kind: 'in-place'; offset: number; bytes: Uint8Array }
  | { kind: 'insert'; replaceStart: number; replaceEnd: number; replacement: Uint8Array };

export type PatchResult = { ok: true; patch: DurationPatch } | { ok: false; reason: string };

/**
 * Compute the patch needed to set Duration, given the first bytes of a WebM
 * file (must contain the whole Info element; 64 KiB is plenty in practice).
 */
export function computeDurationPatch(header: Uint8Array, durationMs: number): PatchResult {
  if (!(durationMs >= 0) || !Number.isFinite(durationMs))
    return { ok: false, reason: 'invalid duration' };
  const ebml = readElement(header, 0);
  if (!ebml || ebml.id !== ID_EBML || !Number.isFinite(ebml.end))
    return { ok: false, reason: 'not an EBML file' };
  const segment = readElement(header, ebml.end);
  if (!segment || segment.id !== ID_SEGMENT) return { ok: false, reason: 'no Segment element' };

  let pos = segment.dataStart;
  let sawSeekHead = false;
  while (pos < header.length) {
    const el = readElement(header, pos);
    if (!el) return { ok: false, reason: 'truncated header before Info' };
    if (el.id === ID_SEEKHEAD) sawSeekHead = true;
    if (el.id === ID_CLUSTER) return { ok: false, reason: 'Cluster reached before Info' };
    if (el.id !== ID_INFO) {
      if (!Number.isFinite(el.end))
        return { ok: false, reason: 'unknown-size element before Info' };
      pos = el.end;
      continue;
    }
    if (!Number.isFinite(el.end) || el.end > header.length)
      return { ok: false, reason: 'Info not fully contained in header' };

    // Parse Info children.
    let timecodeScale = 1_000_000;
    const children: Uint8Array[] = [];
    let duration: Element | null = null;
    let c = el.dataStart;
    while (c < el.end) {
      const child = readElement(header, c);
      if (!child || !Number.isFinite(child.end) || child.end > el.end)
        return { ok: false, reason: 'malformed Info' };
      if (child.id === ID_TIMECODE_SCALE)
        timecodeScale = readUint(header, child.dataStart, child.size.value) || 1_000_000;
      if (child.id === ID_DURATION) duration = child;
      else children.push(header.subarray(child.start, child.end));
      c = child.end;
    }
    const ticks = (durationMs * 1_000_000) / timecodeScale;

    if (duration) {
      const len = duration.size.value;
      const bytes = new Uint8Array(len);
      const view = new DataView(bytes.buffer);
      if (len === 8) view.setFloat64(0, ticks);
      else if (len === 4) view.setFloat32(0, ticks);
      else return { ok: false, reason: `unsupported Duration size ${len}` };
      return { ok: true, patch: { kind: 'in-place', offset: duration.dataStart, bytes } };
    }

    if (sawSeekHead)
      return { ok: false, reason: 'SeekHead present; refusing to shift element offsets' };

    const durationEl = new Uint8Array(2 + 1 + 8);
    durationEl.set([0x44, 0x89, 0x88], 0);
    new DataView(durationEl.buffer).setFloat64(3, ticks);
    const body = concat([...children, durationEl]);
    const newInfo = concat([encodeId(ID_INFO), encodeSize(body.length, 8), body]);

    if (!segment.size.unknown) {
      // Patch Segment size in place (same vint length) to account for growth.
      const delta = newInfo.length - (el.end - el.start);
      let newSegSize: Uint8Array;
      try {
        newSegSize = encodeSize(segment.size.value + delta, segment.size.length);
      } catch {
        return { ok: false, reason: 'cannot grow known-size Segment' };
      }
      const sizeStart = segment.dataStart - segment.size.length;
      const prefix = concat([header.subarray(sizeStart, el.start)]);
      prefix.set(newSegSize, 0);
      return {
        ok: true,
        patch: {
          kind: 'insert',
          replaceStart: sizeStart,
          replaceEnd: el.end,
          replacement: concat([prefix, newInfo]),
        },
      };
    }
    return {
      ok: true,
      patch: { kind: 'insert', replaceStart: el.start, replaceEnd: el.end, replacement: newInfo },
    };
  }
  return { ok: false, reason: 'Info element not found in header' };
}

/** Read Duration (ms) from a WebM header, or null if absent. */
export function readWebmDurationMs(header: Uint8Array): number | null {
  const ebml = readElement(header, 0);
  if (!ebml || ebml.id !== ID_EBML) return null;
  const segment = readElement(header, ebml.end);
  if (!segment || segment.id !== ID_SEGMENT) return null;
  let pos = segment.dataStart;
  while (pos < header.length) {
    const el = readElement(header, pos);
    if (!el || !Number.isFinite(el.end)) return null;
    if (el.id === ID_INFO) {
      let scale = 1_000_000;
      let ticks: number | null = null;
      for (let c = el.dataStart; c < el.end;) {
        const child = readElement(header, c);
        if (!child || !Number.isFinite(child.end)) return null;
        if (child.id === ID_TIMECODE_SCALE)
          scale = readUint(header, child.dataStart, child.size.value);
        if (child.id === ID_DURATION) {
          const view = new DataView(
            header.buffer,
            header.byteOffset + child.dataStart,
            child.size.value,
          );
          ticks = child.size.value === 8 ? view.getFloat64(0) : view.getFloat32(0);
        }
        c = child.end;
      }
      return ticks === null ? null : (ticks * scale) / 1_000_000;
    }
    pos = el.end;
  }
  return null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export type FixResult =
  { applied: 'in-place' | 'rewritten' } | { applied: 'skipped'; reason: string };

const HEADER_BYTES = 64 * 1024;

/** Inject Duration into a WebM file on disk. Atomic for the rewrite path. */
export async function fixWebmDurationFile(path: string, durationMs: number): Promise<FixResult> {
  const fh = await open(path, 'r+');
  let patch: DurationPatch;
  try {
    const header = new Uint8Array(HEADER_BYTES);
    const { bytesRead } = await fh.read(header, 0, HEADER_BYTES, 0);
    const result = computeDurationPatch(header.subarray(0, bytesRead), durationMs);
    if (!result.ok) return { applied: 'skipped', reason: result.reason };
    patch = result.patch;
    if (patch.kind === 'in-place') {
      await fh.write(patch.bytes, 0, patch.bytes.length, patch.offset);
      await fh.sync();
      return { applied: 'in-place' };
    }
  } finally {
    await fh.close();
  }

  const tmp = `${path}.duration-tmp`;
  try {
    const head = await open(path, 'r');
    const prefix = new Uint8Array(patch.replaceStart);
    await head.read(prefix, 0, prefix.length, 0);
    await head.close();
    const out = createWriteStream(tmp, { flags: 'w' });
    out.write(prefix);
    out.write(patch.replacement);
    await pipeline(createReadStream(path, { start: patch.replaceEnd }), out);
    const sync = await open(tmp, 'r+');
    await sync.sync();
    await sync.close();
    await rename(tmp, path);
    return { applied: 'rewritten' };
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
