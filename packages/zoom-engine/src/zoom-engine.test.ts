import { describe, expect, it } from 'vitest';
import {
  IDENTITY_VIEWPORT,
  clampViewport,
  ease,
  easings,
  interpolateViewport,
  viewportRect,
} from './index';

describe('easings', () => {
  it('start at 0 and end at 1, monotonic', () => {
    for (const fn of Object.values(easings)) {
      expect(fn(0)).toBeCloseTo(0);
      expect(fn(1)).toBeCloseTo(1);
      let prev = -Infinity;
      for (let i = 0; i <= 100; i++) {
        const v = fn(i / 100);
        expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
        prev = v;
      }
    }
  });

  it('clamps out-of-range progress', () => {
    expect(ease('easeInOutCubic', -1)).toBe(0);
    expect(ease('easeInOutCubic', 2)).toBe(1);
  });
});

describe('viewport', () => {
  it('keeps the visible region inside the frame near edges', () => {
    const v = clampViewport({ scale: 2, center: { x: 0.99, y: 0.01 } });
    expect(v.center).toEqual({ x: 0.75, y: 0.25 });
    const r = viewportRect(v);
    expect(r.x + r.width).toBeCloseTo(1);
    expect(r.y).toBeCloseTo(0);
  });

  it('clamps scale to limits', () => {
    expect(clampViewport({ scale: 0.5, center: { x: 0.5, y: 0.5 } }).scale).toBe(1);
    expect(clampViewport({ scale: 10, center: { x: 0.5, y: 0.5 } }).scale).toBe(3);
  });

  it('interpolates deterministically', () => {
    const to = { scale: 2, center: { x: 0.7, y: 0.6 } };
    expect(interpolateViewport(IDENTITY_VIEWPORT, to, 0)).toEqual(IDENTITY_VIEWPORT);
    expect(interpolateViewport(IDENTITY_VIEWPORT, to, 1)).toEqual(to);
    const mid = interpolateViewport(IDENTITY_VIEWPORT, to, 0.5);
    expect(mid.scale).toBeCloseTo(1.5);
    expect(interpolateViewport(IDENTITY_VIEWPORT, to, 0.5)).toEqual(mid);
  });
});
