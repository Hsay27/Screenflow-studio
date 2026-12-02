/**
 * Generated sound effects (no downloaded files, no licensing issues):
 * a pop for text appearing / quick punch-ins, a whoosh for slower zooms, a
 * soft click for cuts. Creators use these to make edits feel intentional.
 */
import { clipOutLen, outputDuration, sourceToOutput } from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';

export type SfxKind = 'pop' | 'whoosh' | 'click';

export interface SfxEvent {
  /** OUTPUT ms. */
  at: number;
  kind: SfxKind;
}

/** Deterministic noise (same export every time). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000 - 0.5;
  };
}

/** Mono samples for one effect at `rate`, normalized to a consistent peak. */
export function synthSfx(kind: SfxKind, rate: number): Float32Array {
  const raw = synthRaw(kind, rate);
  let peak = 0;
  for (const v of raw) peak = Math.max(peak, Math.abs(v));
  const target = kind === 'click' ? 0.5 : 0.7;
  if (peak > 0) for (let i = 0; i < raw.length; i++) raw[i] = (raw[i]! / peak) * target;
  return raw;
}

function synthRaw(kind: SfxKind, rate: number): Float32Array {
  if (kind === 'pop') {
    const n = Math.round(rate * 0.09);
    const out = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const f = 900 * Math.exp(-t * 30) + 260;
      ph += (2 * Math.PI * f) / rate;
      out[i] = Math.sin(ph) * Math.exp(-t * 45) * 0.8;
    }
    return out;
  }
  if (kind === 'click') {
    const n = Math.round(rate * 0.018);
    const out = new Float32Array(n);
    const r = rng(7);
    for (let i = 0; i < n; i++) out[i] = r() * Math.exp(-(i / rate) * 320) * 0.9;
    return out;
  }
  // whoosh: band-passed noise swelling then fading, with a rising centre.
  const n = Math.round(rate * 0.32);
  const out = new Float32Array(n);
  const r = rng(11);
  let lp = 0;
  let lp2 = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const cut = 0.04 + 0.22 * p;
    lp += cut * (r() - lp);
    lp2 += 0.5 * cut * (lp - lp2);
    const env = Math.sin(Math.PI * Math.pow(p, 0.7)) ** 2;
    out[i] = (lp - lp2) * env * 6;
  }
  return out;
}

/** When effects play (OUTPUT ms), from the edit's zooms, texts and cuts. */
export function sfxEvents(edit: ProjectEdit): SfxEvent[] {
  const sfx = edit.audio.sfx;
  if (!sfx?.enabled) return [];
  const total = outputDuration(edit.clips);
  const ev: SfxEvent[] = [];
  const at = (src: number) => sourceToOutput(src, edit.clips);
  if (sfx.zoom)
    for (const z of edit.zoom.segments) {
      if (!z.enabled || z.origin === 'auto') continue;
      const o = at(z.start);
      if (o !== null) ev.push({ at: o, kind: z.inMs <= 200 ? 'pop' : 'whoosh' });
    }
  if (sfx.text)
    for (const t of edit.texts) {
      const o = at(t.start);
      if (o !== null && o > 50) ev.push({ at: o, kind: 'pop' });
    }
  if (sfx.cuts) {
    let acc = 0;
    for (const c of edit.clips.slice(0, -1)) {
      acc += clipOutLen(c);
      ev.push({ at: acc, kind: 'click' });
    }
  }
  // De-duplicate: at most one effect per 150 ms (pop wins over whoosh/click).
  const rank = { pop: 0, whoosh: 1, click: 2 } as const;
  ev.sort((a, b) => a.at - b.at || rank[a.kind] - rank[b.kind]);
  const out: SfxEvent[] = [];
  for (const e of ev)
    if (e.at < total && (!out.length || e.at - out[out.length - 1]!.at >= 150)) out.push(e);
  return out;
}

/** Add effects that overlap OUTPUT block [blockStart, blockStart + n/rate) into stereo `out`. */
export function mixSfx(
  out: Float32Array[],
  blockStart: number,
  rate: number,
  events: readonly SfxEvent[],
  buffers: Record<SfxKind, Float32Array>,
  volume: number,
): void {
  const n = out[0]!.length;
  const blockEnd = blockStart + (n / rate) * 1000;
  for (const e of events) {
    const buf = buffers[e.kind];
    const len = (buf.length / rate) * 1000;
    if (e.at >= blockEnd || e.at + len <= blockStart) continue;
    const offset = Math.round(((e.at - blockStart) / 1000) * rate);
    for (let i = Math.max(0, -offset); i < buf.length && offset + i < n; i++) {
      const v = buf[i]! * volume;
      out[0]![offset + i]! += v;
      if (out[1]) out[1][offset + i]! += v;
    }
  }
}
