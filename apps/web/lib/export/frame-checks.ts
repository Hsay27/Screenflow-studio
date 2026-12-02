/**
 * Pixel-check decisions for export validation, kept free of browser APIs so
 * they can be unit-tested. Diffs are mean absolute differences (0..255) of
 * downsampled frames.
 */

/** The export must match a fresh composite of the same instant. */
export const COMPOSITE_THRESHOLD = 14;
/** Below this the intended composite and the raw frame cannot be told apart. */
const DISTINGUISHABLE = 8;
const MARGIN = 4;

export interface RawCheck {
  ok: boolean;
  detail: string;
}

/**
 * "The export is not just the unedited recording": the exported frame must be
 * clearly closer to the composite than to the raw source frame.
 *
 * That is only a meaningful test where the composite itself differs from the
 * raw frame. A full-bleed 9:16 pan over a flat, mostly white screen looks
 * almost the same as the raw frame squeezed to the same size; failing a
 * correct export there would tell an agent the render is broken.
 */
export function rawSubstitutionCheck(
  dRef: number,
  dRaw: number,
  dCompositeVsRaw: number,
): RawCheck {
  if (dCompositeVsRaw < DISTINGUISHABLE)
    return {
      ok: true,
      detail: `not conclusive here: the composition is within ${dCompositeVsRaw.toFixed(1)} of the raw frame (flat screen); raw-source diff ${dRaw.toFixed(1)}, composite diff ${dRef.toFixed(1)}`,
    };
  return {
    ok: dRaw > dRef + MARGIN,
    detail: `raw-source diff ${dRaw.toFixed(1)} > composite diff ${dRef.toFixed(1)}`,
  };
}
