import { describe, expect, it } from 'vitest';
import {
  PointerTrack,
  cameraAt,
  filterClicks,
  generateAutoZoom,
  viewportRect,
  type ClickLike,
  type SegmentLike,
  type SettingsLike,
} from './index';

const settings: SettingsLike = {
  defaultScale: 1.6,
  minScale: 1,
  maxScale: 3,
  inMs: 350,
  holdMs: 900,
  outMs: 450,
  groupMs: 700,
  cooldownMs: 300,
  groupDistance: 0.15,
  followCursor: true,
  easing: 'easeInOutCubic',
  doubleClickBoost: 1.15,
};

const click = (t: number, x: number, y: number, clickCount = 1): ClickLike => ({
  t,
  x,
  y,
  button: 'left',
  phase: 'down',
  clickCount,
});

describe('filterClicks', () => {
  it('keeps downs, drops ups/duplicates/out-of-range, sorts', () => {
    const r = filterClicks(
      [
        click(500, 0.5, 0.5),
        { ...click(520, 0.5, 0.5), phase: 'up' },
        click(100, 0.2, 0.2),
        click(105, 0.2, 0.2), // duplicate
        click(200, 1.5, 0.5), // off-display
        click(99999, 0.5, 0.5), // beyond duration
        { ...click(300, 0.4, 0.4), button: 'middle' },
      ],
      10_000,
    );
    expect(r.map((c) => c.t)).toEqual([100, 500]);
  });
});

describe('generateAutoZoom', () => {
  it('creates one segment per isolated click with lead-in and hold', () => {
    const segs = generateAutoZoom([click(2000, 0.3, 0.4), click(8000, 0.7, 0.6)], settings, {
      durationMs: 12_000,
      hasPointer: false,
    });
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({
      start: 1650,
      end: 2000 + 900 + 450,
      scale: 1.6,
      x: 0.3,
      y: 0.4,
      origin: 'auto',
    });
  });

  it('groups nearby rapid clicks into one segment and boosts double clicks', () => {
    const segs = generateAutoZoom(
      [click(1000, 0.5, 0.5), click(1300, 0.52, 0.5), click(1600, 0.51, 0.52, 2)],
      settings,
      { durationMs: 10_000, hasPointer: true },
    );
    expect(segs).toHaveLength(1);
    expect(segs[0]!.scale).toBeCloseTo(1.6 * 1.15, 1);
    expect(segs[0]!.end).toBe(1600 + 1350);
  });

  it('chains close segments instead of flickering out/in (cooldown)', () => {
    const segs = generateAutoZoom([click(1000, 0.2, 0.2), click(2400, 0.8, 0.8)], settings, {
      durationMs: 10_000,
      hasPointer: false,
    });
    expect(segs).toHaveLength(2);
    expect(segs[0]!.end).toBe(segs[1]!.start);
    // Mid-transition the camera stays zoomed (never back to 1x).
    for (let t = segs[0]!.start + 400; t < segs[1]!.start + 400; t += 25) {
      expect(cameraAt(t, segs, settings).scale).toBeGreaterThan(1.3);
    }
  });

  it('handles rapid repeated clicking without explosion of segments', () => {
    const clicks = Array.from({ length: 60 }, (_, i) =>
      click(1000 + i * 80, 0.5 + (i % 3) * 0.01, 0.5),
    );
    const segs = generateAutoZoom(clicks, settings, { durationMs: 20_000, hasPointer: false });
    expect(segs.length).toBe(1);
  });

  it('returns nothing without clicks', () => {
    expect(generateAutoZoom([], settings, { durationMs: 1000, hasPointer: false })).toEqual([]);
  });
});

describe('cameraAt', () => {
  const seg: SegmentLike = {
    id: 'a',
    start: 1000,
    end: 3000,
    type: 'manual',
    origin: 'manual',
    scale: 2,
    x: 0.95,
    y: 0.05,
    follow: false,
    easing: 'easeInOutCubic',
    inMs: 400,
    outMs: 400,
    enabled: true,
  };

  it('is identity outside segments and fully zoomed in the hold', () => {
    expect(cameraAt(500, [seg], settings).scale).toBe(1);
    expect(cameraAt(2000, [seg], settings).scale).toBe(2);
    expect(cameraAt(3500, [seg], settings).scale).toBe(1);
  });

  it('eases in and out smoothly and monotonically', () => {
    let prev = 1;
    for (let t = 1000; t <= 1400; t += 10) {
      const s = cameraAt(t, [seg], settings).scale;
      expect(s).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = s;
    }
    expect(cameraAt(1200, [seg], settings).scale).toBeCloseTo(1.5, 1);
  });

  it('clamps near edges so no black borders appear', () => {
    const v = cameraAt(2000, [seg], settings);
    const r = viewportRect(v);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('manual segments override overlapping auto segments', () => {
    const auto: SegmentLike = {
      ...seg,
      id: 'b',
      origin: 'auto',
      type: 'auto',
      x: 0.2,
      y: 0.8,
      start: 500,
      end: 4000,
      scale: 1.5,
    };
    expect(cameraAt(2000, [auto, seg], settings).scale).toBe(2);
  });

  it('disabled segments are ignored', () => {
    expect(cameraAt(2000, [{ ...seg, enabled: false }], settings).scale).toBe(1);
  });

  it('follows the smoothed cursor deterministically', () => {
    const pointer = new PointerTrack(
      [
        [0, 0.3, 0.3],
        [2000, 0.6, 0.6],
      ],
      100,
    );
    const follow = { ...seg, follow: true, x: 0.5, y: 0.5 };
    const a = cameraAt(2500, [follow], settings, pointer);
    const b = cameraAt(2500, [follow], settings, pointer);
    expect(a).toEqual(b);
    expect(a.center.x).toBeGreaterThan(0.55);
  });
});

describe('PointerTrack', () => {
  it('smooths and interpolates', () => {
    const p = new PointerTrack(
      [
        [0, 0, 0],
        [1000, 1, 1],
      ],
      0,
    );
    expect(p.at(500)!.x).toBeCloseTo(0.5, 1);
    expect(p.at(-10)).toEqual({ x: 0, y: 0 });
    expect(new PointerTrack([], 50).at(10)).toBeNull();
  });

  it('cursor smoothing has no lag (zero-phase): a step is centred on its real time', () => {
    const samples: [number, number, number][] = [];
    for (let t = 0; t <= 2000; t += 10) samples.push([t, t < 1000 ? 0 : 1, 0]);
    const tr = new PointerTrack(samples, 110);
    expect(tr.at(1000)!.x).toBeGreaterThan(0.35);
    expect(tr.at(1000)!.x).toBeLessThan(0.65);
    expect(tr.at(400)!.x).toBeLessThan(0.02);
    expect(tr.at(1600)!.x).toBeGreaterThan(0.98);
  });
});
