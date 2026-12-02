import { describe, expect, it } from 'vitest';
import { contentColBounds, contentRowBounds, frameShot, framingFor, unionBounds } from './framing';

/** A dark page with light "content" rectangles: [x0, y0, x1, y1] in fractions. */
function frame(w: number, h: number, rects: [number, number, number, number][]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([14, 16, 24, 255], i * 4);
  for (const [x0, y0, x1, y1] of rects)
    for (let y = Math.floor(y0 * h); y < Math.floor(y1 * h); y++)
      for (let x = Math.floor(x0 * w); x < Math.floor(x1 * w); x++)
        data.set([230, 232, 240, 255], (y * w + x) * 4);
  return data;
}

describe('contentRowBounds', () => {
  it('finds content that ends halfway down the page', () => {
    const b = contentRowBounds(frame(200, 100, [[0.1, 0.05, 0.9, 0.55]]), 200, 100, 0, 1)!;
    expect(b.top).toBeCloseTo(0.05, 2);
    expect(b.bottom).toBeCloseTo(0.55, 2);
  });

  it('only looks inside the horizontal band the camera will show', () => {
    // Tall sidebar on the left, short table in the middle.
    const data = frame(200, 100, [
      [0, 0, 0.1, 1],
      [0.3, 0.1, 0.6, 0.4],
    ]);
    const band = contentRowBounds(data, 200, 100, 0.25, 0.65)!;
    expect(band.top).toBeCloseTo(0.1, 2);
    expect(band.bottom).toBeCloseTo(0.4, 2);
    expect(contentRowBounds(data, 200, 100, 0, 0.65)!.bottom).toBeCloseTo(1, 2);
  });

  it('ignores stray specks and returns null for an empty band', () => {
    const data = frame(200, 100, [[0.5, 0.9, 0.505, 0.91]]); // 1 px in a 200 px row
    expect(contentRowBounds(data, 200, 100, 0, 1)).toBeNull();
  });
});

describe('framingFor', () => {
  it('punches in so the content fills the frame, centred on it', () => {
    const f = framingFor({ top: 0.05, bottom: 0.55 }, { maxScale: 2 });
    expect(f.scale).toBeCloseTo(1 / 0.56, 1);
    expect(f.y).toBeCloseTo(0.3, 2);
  });

  it('respects the maximum zoom and keeps the window inside the recording', () => {
    const f = framingFor({ top: 0, bottom: 0.2 }, { maxScale: 1.5 });
    expect(f.scale).toBe(1.5);
    expect(f.y).toBeCloseTo(1 / 1.5 / 2, 2); // clamped to the top edge
  });

  it('leaves full-height content and empty frames alone', () => {
    expect(framingFor({ top: 0.01, bottom: 0.99 })).toEqual({ scale: 1, y: 0.5 });
    expect(framingFor(null)).toEqual({ scale: 1, y: 0.5 });
  });
});

describe('unionBounds', () => {
  it('covers every sample of a shot', () => {
    expect(unionBounds([{ top: 0.2, bottom: 0.4 }, null, { top: 0.1, bottom: 0.7 }])).toEqual({
      top: 0.1,
      bottom: 0.7,
    });
    expect(unionBounds([null, null])).toBeNull();
  });
});

describe('contentColBounds', () => {
  it('finds a dialog inside the band and ignores the dimmed page behind it', () => {
    const w = 300;
    const h = 100;
    const data = frame(w, h, [[0.4, 0.3, 0.6, 0.7]]);
    // Dimmed table text across the whole width: visible, but low contrast.
    for (let y = 10; y < 90; y += 6)
      for (let x = 0; x < w; x += 3) data.set([52, 56, 70, 255], (y * w + x) * 4);
    expect(contentRowBounds(data, w, h, 0.3, 0.7)!.top).toBeCloseTo(0.1, 1); // rows see it
    const cols = contentColBounds(data, w, h, 0.3, 0.7, 0, 1)!;
    expect(cols.left).toBeCloseTo(0.4, 2);
    expect(cols.right).toBeCloseTo(0.6, 2);
  });
});

describe('frameShot', () => {
  const rows = { top: 0.05, bottom: 0.55 }; // content ends halfway down → wants ~1.5×
  const band = { x: 0.5, w: 0.3 }; // camera shows [0.35, 0.65] at scale 1

  it('keeps x when the content runs past the view on both sides', () => {
    const f = frameShot(rows, { left: 0.35, right: 0.65 }, band, { maxScale: 1.5 });
    expect(f).toMatchObject({ scale: 1.5, x: 0.5 });
  });

  it('keeps the editor’s aim when content runs off one side (a wide table)', () => {
    // Table starts at 0.40 inside the view and runs off the right side.
    const f = frameShot(rows, { left: 0.4, right: 0.65 }, band, { maxScale: 1.5 });
    expect(f).toMatchObject({ scale: 1.5, x: 0.5 });
  });

  it('limits the zoom so a dialog is never cut', () => {
    // Dialog 0.38–0.62: 0.24 wide in a 0.30 view → almost no room to punch in.
    const f = frameShot(rows, { left: 0.38, right: 0.62 }, band, { maxScale: 1.5 });
    expect(f.scale).toBeLessThan(1.2);
    const w = 0.3 / f.scale;
    expect(f.x - w / 2).toBeLessThanOrEqual(0.38);
    expect(f.x + w / 2).toBeGreaterThanOrEqual(0.62);
  });

  it('centres narrow content and never shows outside the scale-1 view', () => {
    const f = frameShot(rows, { left: 0.36, right: 0.44 }, band, { maxScale: 1.5 });
    const w = 0.3 / f.scale;
    expect(f.x - w / 2).toBeGreaterThanOrEqual(0.35 - 1e-9);
    expect(f.x - w / 2).toBeLessThanOrEqual(0.36);
  });
});
