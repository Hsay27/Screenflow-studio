/**
 * Deterministic automatic zoom generation and camera evaluation.
 *
 * This is a rule-based algorithm (filtering, temporal/spatial clustering,
 * cooldown, merging, eased transitions, clamping), not machine learning.
 * Types are structural so this package stays free of schema dependencies;
 * they match `ZoomSegment` / `ZoomSettings` / `ClickEvent` in project-format.
 */
import { clamp, type Point } from '@screenflow/shared';
import { clampViewport, ease, type EasingName, type Viewport } from './index';

export interface ClickLike {
  t: number;
  x: number;
  y: number;
  button: 'left' | 'right' | 'middle' | 'other';
  phase: 'down' | 'up';
  clickCount: number;
}

export type ZoomKind =
  'auto' | 'manual' | 'follow' | 'focus' | 'cinematic' | 'zoom-out' | 'spotlight' | 'smart-pan';

export interface SegmentLike {
  id: string;
  start: number;
  end: number;
  type: ZoomKind;
  origin: 'auto' | 'manual' | 'ai';
  scale: number;
  x: number;
  y: number;
  follow: boolean;
  easing: EasingName;
  inMs: number;
  outMs: number;
  enabled: boolean;
  region?: { x: number; y: number; w: number; h: number } | null;
}

export interface SettingsLike {
  defaultScale: number;
  minScale: number;
  maxScale: number;
  inMs: number;
  holdMs: number;
  outMs: number;
  groupMs: number;
  cooldownMs: number;
  groupDistance: number;
  followCursor: boolean;
  easing: EasingName;
  doubleClickBoost: number;
}

// ------------------------------------------------------------------ pointer track

/**
 * Smoothed, uniformly resampled cursor path. Smoothing is done once, offline,
 * with a fixed timestep so `at(t)` is a pure lookup (preview == export).
 */
export class PointerTrack {
  private readonly step = 1000 / 120;
  private readonly xs: Float32Array;
  private readonly ys: Float32Array;
  private readonly t0: number;

  constructor(samples: ReadonlyArray<readonly [number, number, number]>, tauMs: number) {
    const sorted = [...samples].filter((s) => Number.isFinite(s[0])).sort((a, b) => a[0] - b[0]);
    if (sorted.length === 0) {
      this.xs = new Float32Array(0);
      this.ys = new Float32Array(0);
      this.t0 = 0;
      return;
    }
    this.t0 = sorted[0]![0];
    const tEnd = sorted[sorted.length - 1]![0];
    const n = Math.max(1, Math.ceil((tEnd - this.t0) / this.step) + 1);
    this.xs = new Float32Array(n);
    this.ys = new Float32Array(n);
    // Forward + backward one-pole passes = zero-phase smoothing: the drawn cursor
    // never trails its real position (clicks and hovers line up with it).
    const alpha = tauMs <= 0 ? 1 : 1 - Math.exp(-this.step / (tauMs * 0.7));
    let j = 0;
    let sx = sorted[0]![1];
    let sy = sorted[0]![2];
    for (let i = 0; i < n; i++) {
      const t = this.t0 + i * this.step;
      while (j < sorted.length - 1 && sorted[j + 1]![0] <= t) j++;
      // Raw position at t (linear interpolation between samples).
      const a = sorted[j]!;
      const b = sorted[Math.min(j + 1, sorted.length - 1)]!;
      const k = b[0] > a[0] ? clamp((t - a[0]) / (b[0] - a[0]), 0, 1) : 0;
      const rx = a[1] + (b[1] - a[1]) * k;
      const ry = a[2] + (b[2] - a[2]) * k;
      sx += (rx - sx) * alpha;
      sy += (ry - sy) * alpha;
      this.xs[i] = sx;
      this.ys[i] = sy;
    }
    if (alpha < 1)
      for (let i = n - 2; i >= 0; i--) {
        this.xs[i] = this.xs[i + 1]! + (this.xs[i]! - this.xs[i + 1]!) * alpha;
        this.ys[i] = this.ys[i + 1]! + (this.ys[i]! - this.ys[i + 1]!) * alpha;
      }
  }

  get empty(): boolean {
    return this.xs.length === 0;
  }

  at(t: number): Point | null {
    if (this.xs.length === 0) return null;
    const f = (t - this.t0) / this.step;
    if (f <= 0) return { x: this.xs[0]!, y: this.ys[0]! };
    const i = Math.floor(f);
    if (i >= this.xs.length - 1)
      return { x: this.xs[this.xs.length - 1]!, y: this.ys[this.ys.length - 1]! };
    const k = f - i;
    return {
      x: this.xs[i]! + (this.xs[i + 1]! - this.xs[i]!) * k,
      y: this.ys[i]! + (this.ys[i + 1]! - this.ys[i]!) * k,
    };
  }
}

// ------------------------------------------------------------------ generation

export interface GenerateOptions {
  durationMs: number;
  /** Whether cursor samples exist (enables follow on multi-click clusters). */
  hasPointer: boolean;
  idPrefix?: string;
}

interface Cluster {
  clicks: ClickLike[];
}

const EDGE_MARGIN = 0.02;

/** Filter raw click events to meaningful zoom triggers. */
export function filterClicks(clicks: readonly ClickLike[], durationMs: number): ClickLike[] {
  const downs = clicks
    .filter((c) => c.phase === 'down' && (c.button === 'left' || c.button === 'right'))
    .filter((c) => c.t >= 0 && c.t <= durationMs)
    .filter(
      (c) =>
        c.x >= -EDGE_MARGIN &&
        c.x <= 1 + EDGE_MARGIN &&
        c.y >= -EDGE_MARGIN &&
        c.y <= 1 + EDGE_MARGIN,
    )
    .sort((a, b) => a.t - b.t || a.x - b.x);
  // Drop duplicates (same instant & place — e.g. duplicated events).
  const out: ClickLike[] = [];
  for (const c of downs) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.t - c.t) < 15 && Math.hypot(prev.x - c.x, prev.y - c.y) < 0.002) {
      prev.clickCount = Math.max(prev.clickCount, c.clickCount);
      continue;
    }
    out.push({ ...c, x: clamp(c.x, 0, 1), y: clamp(c.y, 0, 1) });
  }
  return out;
}

function centroid(cs: readonly ClickLike[]): Point {
  let x = 0;
  let y = 0;
  for (const c of cs) {
    x += c.x;
    y += c.y;
  }
  return { x: x / cs.length, y: y / cs.length };
}

/**
 * Generate editable zoom segments from clicks.
 * 1. filter → 2. temporal grouping (gap ≤ holdMs + groupMs) with spatial
 * splitting (> groupDistance from cluster centroid starts a new cluster)
 * → 3. timing (lead-in before first click, hold after last) → 4. cooldown:
 * segments closer than cooldownMs are chained (butted) so the camera pans
 * instead of zooming out/in (anti-flicker) → 5. scale with double-click boost.
 */
export function generateAutoZoom(
  clicks: readonly ClickLike[],
  settings: SettingsLike,
  opts: GenerateOptions,
): SegmentLike[] {
  const filtered = filterClicks(clicks, opts.durationMs);
  if (filtered.length === 0) return [];
  const prefix = opts.idPrefix ?? 'auto';

  const clusters: Cluster[] = [];
  for (const c of filtered) {
    const cur = clusters[clusters.length - 1];
    if (cur) {
      const last = cur.clicks[cur.clicks.length - 1]!;
      const gap = c.t - last.t;
      const center = centroid(cur.clicks);
      const dist = Math.hypot(c.x - center.x, c.y - center.y);
      const temporallyClose =
        gap <= settings.groupMs ||
        (gap <= settings.holdMs + settings.groupMs && dist <= settings.groupDistance);
      if (temporallyClose && dist <= settings.groupDistance * 2) {
        cur.clicks.push(c);
        continue;
      }
    }
    clusters.push({ clicks: [c] });
  }

  const segments: SegmentLike[] = clusters.map((cl, i) => {
    const first = cl.clicks[0]!;
    const last = cl.clicks[cl.clicks.length - 1]!;
    const center = centroid(cl.clicks);
    const spread = Math.max(...cl.clicks.map((c) => Math.hypot(c.x - center.x, c.y - center.y)));
    const doubled = cl.clicks.some((c) => c.clickCount >= 2);
    let scale = settings.defaultScale * (doubled ? settings.doubleClickBoost : 1);
    // Keep all clicks of the cluster in view: visible half-size is 1/(2*scale).
    if (spread > 0) scale = Math.min(scale, 1 / (2 * (spread + 0.08)));
    scale = clamp(scale, Math.max(1, settings.minScale), settings.maxScale);
    const start = Math.max(0, first.t - settings.inMs);
    const end = Math.min(opts.durationMs, last.t + settings.holdMs + settings.outMs);
    return {
      id: `${prefix}-${i + 1}`,
      start,
      end: Math.max(end, start + settings.inMs + settings.outMs),
      type: 'auto',
      origin: 'auto',
      scale,
      x: center.x,
      y: center.y,
      follow: settings.followCursor && opts.hasPointer && cl.clicks.length > 1 && spread > 0.03,
      easing: settings.easing,
      inMs: settings.inMs,
      outMs: settings.outMs,
      enabled: true,
      region: null,
    };
  });

  // Cooldown / anti-flicker: butt segments that would zoom out and straight back in.
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1]!;
    const cur = segments[i]!;
    if (cur.start < prev.end + settings.cooldownMs) {
      const mid = Math.max(prev.start + prev.inMs, Math.min(prev.end, cur.start));
      prev.end = mid;
      cur.start = mid;
    }
  }
  return segments.filter((s) => s.end - s.start >= 50);
}

// ------------------------------------------------------------------ camera

const PRIORITY: Record<SegmentLike['origin'], number> = { auto: 0, ai: 1, manual: 2 };
const CHAIN_EPS = 1;

function targetOf(
  s: SegmentLike,
  t: number,
  pointer: PointerTrack | null,
): { scale: number; center: Point } {
  let scale = s.scale;
  let center: Point = { x: s.x, y: s.y };
  if (s.type === 'zoom-out') return { scale: 1, center: { x: 0.5, y: 0.5 } };
  if ((s.type === 'focus' || s.type === 'spotlight') && s.region) {
    center = { x: s.region.x + s.region.w / 2, y: s.region.y + s.region.h / 2 };
    if (s.type === 'focus') scale = Math.min(s.scale, 0.9 / Math.max(s.region.w, s.region.h, 0.05));
  }
  if (s.type === 'spotlight' && !s.region) scale = Math.max(1, s.scale);
  if (s.type === 'cinematic') {
    // Slow continuous push-in across the whole segment.
    const k = clamp((t - s.start) / Math.max(1, s.end - s.start), 0, 1);
    scale = 1 + (s.scale - 1) * (0.35 + 0.65 * k);
  }
  const follows = s.follow || s.type === 'follow' || s.type === 'smart-pan';
  if (follows && pointer) {
    const p = pointer.at(t);
    if (p) center = p;
  }
  return { scale, center };
}

/** Pick the segment that owns time t (manual > ai > auto, then latest start). */
function primaryAt(t: number, segs: readonly SegmentLike[]): SegmentLike | null {
  let best: SegmentLike | null = null;
  for (const s of segs) {
    if (t < s.start || t > s.end) continue;
    if (
      !best ||
      PRIORITY[s.origin] > PRIORITY[best.origin] ||
      (PRIORITY[s.origin] === PRIORITY[best.origin] && s.start > best.start)
    )
      best = s;
  }
  return best;
}

/**
 * Camera viewport at source time t. Pure and deterministic.
 * Chained segments (one ends where the next begins, within cooldown) pan
 * smoothly between targets instead of zooming out and back in.
 */
export function cameraAt(
  t: number,
  segments: readonly SegmentLike[],
  settings: Pick<SettingsLike, 'minScale' | 'maxScale' | 'cooldownMs'>,
  pointer: PointerTrack | null = null,
  /**
   * Where the camera rests when no segment is active (default: frame centre).
   * With `clampToFrame = false` the centre is returned unclamped, so a
   * scale-1 segment can PAN (used by full-bleed `cover` framing, where the
   * visible window is smaller than the recording).
   */
  home: Point = { x: 0.5, y: 0.5 },
  clampToFrame = true,
): Viewport {
  const segs = segments.filter((s) => s.enabled);
  const p = primaryAt(t, segs);
  const identity: Viewport = { scale: 1, center: { x: home.x, y: home.y } };
  if (!p) return identity;
  const maxScale = Math.max(settings.maxScale, 1);

  const target = targetOf(p, t, pointer);
  const previous = segs
    .filter(
      (s) => s !== p && s.end >= p.start - settings.cooldownMs - CHAIN_EPS && s.start < p.start,
    )
    .sort((a, b) => b.end - a.end)[0];
  const next = segs
    .filter(
      (s) => s !== p && s.start <= p.end + settings.cooldownMs + CHAIN_EPS && s.start > p.start,
    )
    .sort((a, b) => a.start - b.start)[0];

  // Entering
  const inK = p.inMs > 0 ? clamp((t - p.start) / p.inMs, 0, 1) : 1;
  let from: Viewport = identity;
  if (previous) {
    const pt = targetOf(previous, Math.min(p.start, previous.end), pointer);
    from = { scale: pt.scale, center: pt.center };
  }
  // Leaving (only when nothing chains after us)
  const outK = next ? 1 : p.outMs > 0 ? clamp((p.end - t) / p.outMs, 0, 1) : 1;

  const kIn = ease(p.easing, inK);
  const kOut = ease(p.easing, outK);
  let scale = from.scale + (target.scale - from.scale) * kIn;
  let cx = from.center.x + (target.center.x - from.center.x) * kIn;
  let cy = from.center.y + (target.center.y - from.center.y) * kIn;
  if (outK < 1) {
    scale = 1 + (scale - 1) * kOut;
    cx = home.x + (cx - home.x) * kOut;
    cy = home.y + (cy - home.y) * kOut;
  }
  if (!clampToFrame)
    return {
      scale: clamp(scale, Math.max(1, settings.minScale), maxScale),
      center: { x: cx, y: cy },
    };
  return clampViewport(
    { scale, center: { x: cx, y: cy } },
    Math.max(1, settings.minScale),
    maxScale,
  );
}

/** Map smoothing (0..1) to a pointer time constant. */
export function smoothingToTau(smoothing: number): number {
  return clamp(smoothing, 0, 1) * 220;
}
