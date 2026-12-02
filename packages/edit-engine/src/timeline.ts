/**
 * Timeline time mapping. Clips select SOURCE ranges; the OUTPUT timeline is
 * their concatenation. All functions are pure.
 */
import type { Clip, ExtraSource } from '@screenflow/project-format';

/** Playback speed of a clip (1 when unset). */
export const clipSpeed = (c: Clip): number => c.speed ?? 1;
/** How long a clip lasts on the OUTPUT timeline. */
export const clipOutLen = (c: Clip): number => (c.end - c.start) / clipSpeed(c);

/** One stretch of the SOURCE timeline: the main recording or an extra source. */
export interface SourceSegment {
  /** 'main' or the extra source's id. */
  id: string;
  kind: 'main' | 'video' | 'image' | 'scene';
  start: number;
  end: number;
}

/** The SOURCE timeline: the main recording, then every extra source at its own range. */
export function sourceSegments(
  mainMs: number,
  extras: readonly ExtraSource[] = [],
): SourceSegment[] {
  return [
    { id: 'main', kind: 'main', start: 0, end: mainMs },
    ...extras.map((x) => ({
      id: x.id,
      kind: x.kind,
      start: x.start,
      end: x.start + x.durationMs,
    })),
  ];
}

/** End of the SOURCE timeline (the main recording's length when there are no extras). */
export function sourceEnd(mainMs: number, extras: readonly ExtraSource[] = []): number {
  return extras.reduce((n, x) => Math.max(n, x.start + x.durationMs), mainMs);
}

/**
 * Which source a SOURCE time belongs to, and the time inside that source.
 * Null in the unused gaps between sources.
 */
export function locateSource(
  t: number,
  mainMs: number,
  extras: readonly ExtraSource[] = [],
): { segment: SourceSegment; local: number } | null {
  for (const x of extras)
    if (t >= x.start && t <= x.start + x.durationMs)
      return {
        segment: { id: x.id, kind: x.kind, start: x.start, end: x.start + x.durationMs },
        local: t - x.start,
      };
  if (t <= mainMs || extras.length === 0)
    return {
      segment: { id: 'main', kind: 'main', start: 0, end: mainMs },
      local: Math.max(0, Math.min(t, mainMs)),
    };
  return null;
}

/**
 * Keep clips inside real footage. A clip belongs to the source its start
 * falls in and never runs past that source's end; clips in the gaps between
 * sources are dropped.
 */
export function normalizeClips(
  clips: readonly Clip[],
  durationMs: number,
  extras: readonly ExtraSource[] = [],
): Clip[] {
  const base = clips.length === 0 ? [{ id: 'clip-1', start: 0, end: durationMs }] : clips;
  return base
    .map((c) => {
      const x = extras.find((e) => c.start >= e.start && c.start < e.start + e.durationMs);
      if (x) return { ...c, end: Math.max(c.start, Math.min(c.end, x.start + x.durationMs)) };
      // Not inside an extra: the main recording (or nothing, past its end).
      return {
        ...c,
        start: Math.max(0, Math.min(c.start, durationMs)),
        end: Math.max(0, Math.min(c.end, durationMs)),
      };
    })
    .filter((c) => c.end - c.start >= 1);
}

export function outputDuration(clips: readonly Clip[]): number {
  return clips.reduce((n, c) => n + clipOutLen(c), 0);
}

export interface ClipPosition {
  clipIndex: number;
  clip: Clip;
  /** Output time where this clip begins. */
  outputStart: number;
}

export function clipPositions(clips: readonly Clip[]): ClipPosition[] {
  let acc = 0;
  return clips.map((clip, clipIndex) => {
    const p = { clipIndex, clip, outputStart: acc };
    acc += clipOutLen(clip);
    return p;
  });
}

/** Output ms → source ms (and which clip). Clamps to the timeline ends. */
export function outputToSource(
  t: number,
  clips: readonly Clip[],
): { source: number; clipIndex: number } | null {
  if (clips.length === 0) return null;
  let acc = 0;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i]!;
    const len = clipOutLen(c);
    if (t < acc + len || i === clips.length - 1) {
      const local = Math.max(0, Math.min(len, t - acc));
      return { source: c.start + local * clipSpeed(c), clipIndex: i };
    }
    acc += len;
  }
  return null;
}

/** Source ms → output ms, or null if that moment was cut out. */
export function sourceToOutput(s: number, clips: readonly Clip[]): number | null {
  let acc = 0;
  for (const c of clips) {
    if (s >= c.start && s <= c.end) return acc + (s - c.start) / clipSpeed(c);
    acc += clipOutLen(c);
  }
  return null;
}

/** Visible output intervals of a source range (may be split by cuts). */
export function sourceRangeToOutput(
  start: number,
  end: number,
  clips: readonly Clip[],
): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let acc = 0;
  for (const c of clips) {
    const s = Math.max(start, c.start);
    const e = Math.min(end, c.end);
    const k = clipSpeed(c);
    if (e > s) out.push({ start: acc + (s - c.start) / k, end: acc + (e - c.start) / k });
    acc += clipOutLen(c);
  }
  return out;
}

/** Remove an OUTPUT range (ripple delete). */
export function removeOutputRange(
  clips: readonly Clip[],
  start: number,
  end: number,
  newId: () => string,
): Clip[] {
  if (end <= start) return [...clips];
  const out: Clip[] = [];
  let acc = 0;
  for (const c of clips) {
    const len = clipOutLen(c);
    const k = clipSpeed(c);
    const sp = c.speed !== undefined ? { speed: c.speed } : {};
    const cs = acc;
    const ce = acc + len;
    acc = ce;
    if (end <= cs || start >= ce) {
      out.push(c);
      continue;
    }
    // Output-time lengths → source-time lengths via the clip speed.
    const keepBefore = start - cs;
    const keepAfter = ce - end;
    if (keepBefore >= 1)
      out.push({ id: c.id, start: c.start, end: c.start + keepBefore * k, ...sp });
    if (keepAfter >= 1)
      out.push({
        id: keepBefore >= 1 ? newId() : c.id,
        start: c.end - keepAfter * k,
        end: c.end,
        ...sp,
      });
  }
  return out;
}

/** Split the clip under OUTPUT time t into two. */
export function splitAt(clips: readonly Clip[], t: number, newId: () => string): Clip[] {
  const pos = outputToSource(t, clips);
  if (!pos) return [...clips];
  const c = clips[pos.clipIndex]!;
  if (pos.source - c.start < 1 || c.end - pos.source < 1) return [...clips];
  const out = [...clips];
  const sp = c.speed !== undefined ? { speed: c.speed } : {};
  out.splice(
    pos.clipIndex,
    1,
    { id: c.id, start: c.start, end: pos.source, ...sp },
    { id: newId(), start: pos.source, end: c.end, ...sp },
  );
  return out;
}

/** Keep only the OUTPUT range [start, end]. */
export function trimTo(
  clips: readonly Clip[],
  start: number,
  end: number,
  newId: () => string,
): Clip[] {
  const total = outputDuration(clips);
  let r = removeOutputRange(clips, Math.min(end, total), total, newId);
  r = removeOutputRange(r, 0, Math.max(0, start), newId);
  return r;
}
