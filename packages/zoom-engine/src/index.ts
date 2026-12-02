import { clamp, type Point } from '@screenflow/shared';

/**
 * Zoom engine primitives (deterministic, pure). The click-clustering /
 * auto-zoom generator is built on top of these in Milestone 4.
 */

export type EasingName = 'linear' | 'easeInOutCubic' | 'easeOutCubic' | 'easeInCubic';

export const easings: Readonly<Record<EasingName, (t: number) => number>> = {
  linear: (t) => t,
  easeInCubic: (t) => t * t * t,
  easeOutCubic: (t) => 1 - Math.pow(1 - t, 3),
  easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
};

export function ease(name: EasingName, t: number): number {
  return easings[name](clamp(t, 0, 1));
}

/** A zoom viewport: `scale` ≥ 1 and a normalized focus `center` (0..1). */
export interface Viewport {
  scale: number;
  center: Point;
}

export const IDENTITY_VIEWPORT: Viewport = { scale: 1, center: { x: 0.5, y: 0.5 } };

/**
 * Clamp a viewport so the visible region never leaves the source frame
 * (prevents black edges). At scale s the visible window is 1/s wide, so the
 * center must stay within [1/(2s), 1 - 1/(2s)].
 */
export function clampViewport(v: Viewport, minScale = 1, maxScale = 3): Viewport {
  const scale = clamp(v.scale, Math.max(1, minScale), maxScale);
  const half = 1 / (2 * scale);
  return {
    scale,
    center: { x: clamp(v.center.x, half, 1 - half), y: clamp(v.center.y, half, 1 - half) },
  };
}

/** Interpolate between two viewports with easing; result is clamped. */
export function interpolateViewport(
  from: Viewport,
  to: Viewport,
  t: number,
  easing: EasingName = 'easeInOutCubic',
): Viewport {
  const k = ease(easing, t);
  return clampViewport({
    scale: from.scale + (to.scale - from.scale) * k,
    center: {
      x: from.center.x + (to.center.x - from.center.x) * k,
      y: from.center.y + (to.center.y - from.center.y) * k,
    },
  });
}

/** Visible source rectangle (normalized) for a viewport. */
export function viewportRect(v: Viewport): { x: number; y: number; width: number; height: number } {
  const c = clampViewport(v);
  const size = 1 / c.scale;
  return { x: c.center.x - size / 2, y: c.center.y - size / 2, width: size, height: size };
}

export * from './auto-zoom';
