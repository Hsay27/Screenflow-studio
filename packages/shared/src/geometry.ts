import { z } from 'zod';

/**
 * Coordinate conventions
 * ----------------------
 * - "Screen points": the OS virtual-desktop coordinate space reported by
 *   Electron's `screen` module (DIP on macOS/Windows). Can be negative for
 *   monitors left of / above the primary display.
 * - "Capture pixels": pixels of the recorded video frame.
 * - "Normalized": 0..1 relative to the captured area. This is what the
 *   project timeline stores so edits survive re-encoding/rescaling.
 */

export const RectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type Rect = z.infer<typeof RectSchema>;

export const SizeSchema = z.object({
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});
export type Size = z.infer<typeof SizeSchema>;

export const DisplayGeometrySchema = z.object({
  /** Electron display id (stringified). */
  id: z.string(),
  label: z.string().optional(),
  /** Bounds in screen points (may be negative). */
  bounds: RectSchema,
  workArea: RectSchema.optional(),
  /** Device pixel ratio of the display. */
  scaleFactor: z.number().positive(),
  /** Clockwise rotation in degrees. */
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  /** Physical pixel size (bounds * scaleFactor, rounded). */
  physicalSize: SizeSchema,
  isPrimary: z.boolean().optional(),
});
export type DisplayGeometry = z.infer<typeof DisplayGeometrySchema>;

export interface Point {
  x: number;
  y: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Convert a point in screen points to normalized (0..1) coordinates relative
 * to a captured rectangle (also in screen points). Points outside the capture
 * area return values outside 0..1 unless `clampToBounds` is set, so callers
 * can detect "cursor left the captured display".
 */
export function screenPointToNormalized(
  point: Point,
  captureBounds: Rect,
  clampToBounds = false,
): Point {
  if (captureBounds.width <= 0 || captureBounds.height <= 0) {
    throw new RangeError('Capture bounds must have a positive size');
  }
  const x = (point.x - captureBounds.x) / captureBounds.width;
  const y = (point.y - captureBounds.y) / captureBounds.height;
  return clampToBounds ? { x: clamp(x, 0, 1), y: clamp(y, 0, 1) } : { x, y };
}

/** Normalized (0..1) → pixel coordinates in a frame of the given size. */
export function normalizedToPixels(point: Point, frame: Size): Point {
  return { x: point.x * frame.width, y: point.y * frame.height };
}

export function isInsideNormalized(point: Point): boolean {
  return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}

/** Physical pixel size for display bounds at a given scale factor. */
export function physicalSizeOf(bounds: Rect, scaleFactor: number): Size {
  return {
    width: Math.round(bounds.width * scaleFactor),
    height: Math.round(bounds.height * scaleFactor),
  };
}

/**
 * Fit a source size inside a maximum box while preserving aspect ratio and
 * never upscaling. Output dimensions are rounded down to even numbers because
 * most video encoders require even dimensions.
 */
export function fitWithin(source: Size, max: Size): Size {
  if (source.width <= 0 || source.height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, max.width / source.width, max.height / source.height);
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return { width: even(source.width * scale), height: even(source.height * scale) };
}
