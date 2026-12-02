/**
 * Automatic framing for full-bleed vertical video made from a wide screen
 * recording. A 9:16 window over a desktop app often shows a page whose
 * content ends halfway down, leaving the lower half of the frame empty.
 * These helpers measure where the content really is and pick the zoom that
 * fills the frame with it. Pure functions (no browser APIs) so they are
 * unit-tested.
 */

export interface RowBounds {
  /** First and last row with content, as fractions of the frame height. */
  top: number;
  bottom: number;
}

/**
 * Vertical extent of the on-screen content inside a horizontal band
 * [x0, x1] (fractions of the width) of one RGBA frame.
 *
 * The background is the most common colour in the band; a row counts as
 * content when enough of its pixels differ from it. Returns null for an
 * empty (single-colour) band.
 */
export function contentRowBounds(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  x1: number,
  opts: { tolerance?: number; minRowFraction?: number } = {},
): RowBounds | null {
  const tolerance = opts.tolerance ?? 22;
  const minRowFraction = opts.minRowFraction ?? 0.012;
  const c0 = Math.max(0, Math.min(width - 1, Math.floor(x0 * width)));
  const c1 = Math.max(c0 + 1, Math.min(width, Math.ceil(x1 * width)));
  const bandW = c1 - c0;

  // Background = most common colour (quantised to 16 levels per channel).
  const counts = new Map<number, number>();
  let bgKey = 0;
  let best = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = c0; x < c1; x += 2) {
      const i = (y * width + x) * 4;
      const key = ((data[i]! >> 4) << 8) | ((data[i + 1]! >> 4) << 4) | (data[i + 2]! >> 4);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      if (n > best) {
        best = n;
        bgKey = key;
      }
    }
  }
  const bg = [((bgKey >> 8) & 15) * 16 + 8, ((bgKey >> 4) & 15) * 16 + 8, (bgKey & 15) * 16 + 8];

  let top = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    let differing = 0;
    for (let x = c0; x < c1; x++) {
      const i = (y * width + x) * 4;
      const d = Math.max(
        Math.abs(data[i]! - bg[0]!),
        Math.abs(data[i + 1]! - bg[1]!),
        Math.abs(data[i + 2]! - bg[2]!),
      );
      if (d > tolerance) differing++;
    }
    if (differing / bandW >= minRowFraction) {
      if (top < 0) top = y;
      bottom = y;
    }
  }
  if (top < 0) return null;
  return { top: top / height, bottom: (bottom + 1) / height };
}

/** Smallest range covering every sample (content may change during a shot). */
export function unionBounds(all: (RowBounds | null)[]): RowBounds | null {
  const found = all.filter((b): b is RowBounds => !!b);
  if (!found.length) return null;
  return {
    top: Math.min(...found.map((b) => b.top)),
    bottom: Math.max(...found.map((b) => b.bottom)),
  };
}

export interface ColBounds {
  /** First and last column with content, as fractions of the frame width. */
  left: number;
  right: number;
}

/**
 * Horizontal extent of the STRONG content (bright text, buttons, panels)
 * inside the band [x0, x1], looking only at rows [y0, y1]. A higher
 * tolerance than for rows on purpose: a dimmed page behind a dialog must not
 * count, or the dialog would look like it spans the whole band.
 */
export function contentColBounds(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  opts: { tolerance?: number; minColFraction?: number } = {},
): ColBounds | null {
  const tolerance = opts.tolerance ?? 70;
  const minColFraction = opts.minColFraction ?? 0.01;
  const c0 = Math.max(0, Math.min(width - 1, Math.floor(x0 * width)));
  const c1 = Math.max(c0 + 1, Math.min(width, Math.ceil(x1 * width)));
  const r0 = Math.max(0, Math.min(height - 1, Math.floor(y0 * height)));
  const r1 = Math.max(r0 + 1, Math.min(height, Math.ceil(y1 * height)));
  const counts = new Map<number, number>();
  let bgKey = 0;
  let best = 0;
  for (let y = r0; y < r1; y += 2) {
    for (let x = c0; x < c1; x += 2) {
      const i = (y * width + x) * 4;
      const key = ((data[i]! >> 4) << 8) | ((data[i + 1]! >> 4) << 4) | (data[i + 2]! >> 4);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      if (n > best) {
        best = n;
        bgKey = key;
      }
    }
  }
  const bg = [((bgKey >> 8) & 15) * 16 + 8, ((bgKey >> 4) & 15) * 16 + 8, (bgKey & 15) * 16 + 8];
  let left = -1;
  let right = -1;
  for (let x = c0; x < c1; x++) {
    let differing = 0;
    for (let y = r0; y < r1; y++) {
      const i = (y * width + x) * 4;
      const d = Math.max(
        Math.abs(data[i]! - bg[0]!),
        Math.abs(data[i + 1]! - bg[1]!),
        Math.abs(data[i + 2]! - bg[2]!),
      );
      if (d > tolerance) differing++;
    }
    if (differing / (r1 - r0) >= minColFraction) {
      if (left < 0) left = x;
      right = x;
    }
  }
  if (left < 0) return null;
  return { left: left / width, right: (right + 1) / width };
}

export function unionCols(all: (ColBounds | null)[]): ColBounds | null {
  const found = all.filter((b): b is ColBounds => !!b);
  if (!found.length) return null;
  return {
    left: Math.min(...found.map((b) => b.left)),
    right: Math.max(...found.map((b) => b.right)),
  };
}

export interface Framing {
  /** Zoom scale for the shot (1 = the content already fills the frame). */
  scale: number;
  /** Vertical centre of the camera, as a fraction of the recording height. */
  y: number;
  /** Horizontal centre of the camera (only set by frameShot). */
  x?: number;
}

/**
 * Full framing of one shot. `band` is what the camera shows at scale 1
 * (centre x, width w, as fractions of the recording width).
 *
 * Vertically: punch in until the content fills the frame (see framingFor).
 * Horizontally the punch-in narrows the view, so:
 *  - content that fits the narrower view is centred;
 *  - a self-contained element with free space on both sides (a dialog, a
 *    card) limits the zoom so that nothing of it is cut;
 *  - anything that runs off the view on at least one side (a wide table) is
 *    cropped already: the camera stays where the editor aimed it.
 */
export function frameShot(
  rows: RowBounds | null,
  cols: ColBounds | null,
  band: { x: number; w: number },
  opts: { maxScale?: number; margin?: number } = {},
): Required<Framing> {
  const margin = opts.margin ?? 0.03;
  const v = framingFor(rows, opts);
  let scale = v.scale;
  let x = band.x;
  if (cols && scale > 1) {
    const b0 = band.x - band.w / 2;
    const b1 = band.x + band.w / 2;
    const edge = band.w * 0.04;
    const pad = band.w * margin;
    const freeLeft = cols.left > b0 + edge;
    const freeRight = cols.right < b1 - edge;
    const need = cols.right - cols.left + pad * 2;
    if (freeLeft && freeRight && need > band.w / scale) scale = Math.max(1, band.w / need);
    const w = band.w / scale;
    if (need <= w || (freeLeft && freeRight)) x = (cols.left + cols.right) / 2;
    // Stay inside what the scale-1 camera showed: never reveal new areas.
    x = Math.max(b0 + w / 2, Math.min(b1 - w / 2, x));
  }
  const half = 1 / scale / 2;
  const y = Math.max(half, Math.min(1 - half, v.y));
  return {
    scale: Math.round(scale * 100) / 100,
    y: Math.round(y * 1000) / 1000,
    x: Math.round(x * 1000) / 1000,
  };
}

/**
 * Zoom and vertical position that fill the frame with the content.
 * `margin` keeps a little air above and below; `maxScale` stops the punch-in
 * from getting so tight that the horizontal context is lost.
 */
export function framingFor(
  bounds: RowBounds | null,
  opts: { maxScale?: number; margin?: number } = {},
): Framing {
  if (!bounds) return { scale: 1, y: 0.5 };
  const maxScale = opts.maxScale ?? 1.6;
  const margin = opts.margin ?? 0.03;
  const span = Math.min(1, bounds.bottom - bounds.top + margin * 2);
  const scale = Math.max(1, Math.min(maxScale, 1 / span));
  // Never let the window leave the recording.
  const half = 1 / scale / 2;
  const y = Math.max(half, Math.min(1 - half, (bounds.top + bounds.bottom) / 2));
  return { scale: Math.round(scale * 100) / 100, y: Math.round(y * 1000) / 1000 };
}
