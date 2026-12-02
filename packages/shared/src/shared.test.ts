import { describe, expect, it } from 'vitest';
import {
  ActiveDurationClock,
  InvalidTransitionError,
  RECORDING_STATES,
  assertTransition,
  canTransition,
  fitWithin,
  isActiveCaptureState,
  normalizedToPixels,
  physicalSizeOf,
  screenPointToNormalized,
} from './index';

describe('recording state machine', () => {
  it('allows the happy path', () => {
    const path = [
      'idle',
      'selecting_source',
      'requesting_permissions',
      'preparing',
      'countdown',
      'recording',
      'paused',
      'recording',
      'finalizing',
      'completed',
      'idle',
    ] as const;
    for (let i = 1; i < path.length; i++) {
      expect(canTransition(path[i - 1]!, path[i]!)).toBe(true);
    }
  });

  it('rejects invalid transitions', () => {
    expect(canTransition('idle', 'recording')).toBe(false);
    expect(canTransition('idle', 'paused')).toBe(false);
    expect(canTransition('recording', 'recording')).toBe(false);
    expect(canTransition('paused', 'paused')).toBe(false);
    expect(canTransition('completed', 'recording')).toBe(false);
    expect(canTransition('finalizing', 'recording')).toBe(false);
    expect(() => assertTransition('idle', 'finalizing')).toThrow(InvalidTransitionError);
  });

  it('every state can reach idle eventually (no dead ends)', () => {
    for (const start of RECORDING_STATES) {
      const seen = new Set([start]);
      const queue = [start];
      while (queue.length) {
        const s = queue.shift()!;
        for (const next of RECORDING_STATES) {
          if (canTransition(s, next) && !seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      expect(seen.has('idle')).toBe(true);
    }
  });

  it('identifies active capture states', () => {
    expect(isActiveCaptureState('recording')).toBe(true);
    expect(isActiveCaptureState('paused')).toBe(true);
    expect(isActiveCaptureState('idle')).toBe(false);
    expect(isActiveCaptureState('completed')).toBe(false);
  });
});

describe('ActiveDurationClock', () => {
  it('excludes paused time', () => {
    const c = new ActiveDurationClock();
    c.start(1000);
    expect(c.elapsed(1500)).toBe(500);
    c.pause(2000);
    expect(c.elapsed(9000)).toBe(1000);
    c.resume(10000);
    expect(c.elapsed(10250)).toBe(1250);
  });

  it('rejects double start and pause while stopped', () => {
    const c = new ActiveDurationClock();
    expect(() => c.pause(0)).toThrow();
    c.start(0);
    expect(() => c.start(1)).toThrow();
  });
});

describe('geometry', () => {
  const secondary = { x: -1920, y: -200, width: 1920, height: 1080 };

  it('normalizes points on displays with negative origins', () => {
    expect(screenPointToNormalized({ x: -1920, y: -200 }, secondary)).toEqual({ x: 0, y: 0 });
    expect(screenPointToNormalized({ x: -960, y: 340 }, secondary)).toEqual({ x: 0.5, y: 0.5 });
    expect(screenPointToNormalized({ x: 0, y: 880 }, secondary)).toEqual({ x: 1, y: 1 });
  });

  it('reports out-of-bounds points unless clamped', () => {
    const p = screenPointToNormalized({ x: 100, y: 0 }, secondary);
    expect(p.x).toBeGreaterThan(1);
    expect(screenPointToNormalized({ x: 100, y: 0 }, secondary, true).x).toBe(1);
  });

  it('throws on empty capture bounds', () => {
    expect(() =>
      screenPointToNormalized({ x: 0, y: 0 }, { x: 0, y: 0, width: 0, height: 10 }),
    ).toThrow();
  });

  it('maps normalized to pixels for HiDPI frames', () => {
    const physical = physicalSizeOf({ x: 0, y: 0, width: 1512, height: 982 }, 2);
    expect(physical).toEqual({ width: 3024, height: 1964 });
    expect(normalizedToPixels({ x: 0.5, y: 0.25 }, physical)).toEqual({ x: 1512, y: 491 });
  });

  it('fits sizes preserving aspect ratio with even dimensions and no upscaling', () => {
    expect(fitWithin({ width: 3024, height: 1964 }, { width: 1920, height: 1080 })).toEqual({
      width: 1662,
      height: 1080,
    });
    expect(fitWithin({ width: 1280, height: 720 }, { width: 1920, height: 1080 })).toEqual({
      width: 1280,
      height: 720,
    });
    expect(fitWithin({ width: 1001, height: 701 }, { width: 4000, height: 4000 })).toEqual({
      width: 1000,
      height: 700,
    });
  });
});
