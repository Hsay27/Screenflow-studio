import { z } from 'zod';

/**
 * events.json — interaction metadata recorded alongside the video.
 * Populated by the input-tracking subsystem (Milestone 2). All times are ms on
 * the project timeline (pause-free, origin = manifest.sync.originMs); all
 * positions are normalized (0..1) to the captured area and MAY fall outside
 * 0..1 when the cursor leaves the captured display.
 */
export const EVENTS_SCHEMA_VERSION = 1 as const;

const t = z.number().nonnegative();
const coord = z.number().finite();

export const PointerSampleSchema = z.tuple([t, coord, coord]);

export const MouseButtonSchema = z.enum(['left', 'right', 'middle', 'other']);

export const ClickEventSchema = z.object({
  t,
  x: coord,
  y: coord,
  button: MouseButtonSchema,
  phase: z.enum(['down', 'up']),
  clickCount: z.number().int().positive(),
});

export const ScrollEventSchema = z.object({
  t,
  x: coord,
  y: coord,
  deltaX: z.number(),
  deltaY: z.number(),
});

export const GeometryChangeSchema = z.object({
  t,
  /** Capture bounds in screen points after the change. */
  bounds: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  scaleFactor: z.number().positive(),
});

export const ProjectEventsV1Schema = z.object({
  schemaVersion: z.literal(1),
  /** How the data was captured; informational. */
  meta: z
    .object({
      pointerSource: z.string().optional(),
      clickSource: z.string().optional(),
      /** Capture bounds (screen points) the coordinates are normalized against. */
      captureBounds: z
        .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
        .optional(),
    })
    .optional(),
  pointer: z.array(PointerSampleSchema),
  clicks: z.array(ClickEventSchema),
  scroll: z.array(ScrollEventSchema),
  geometry: z.array(GeometryChangeSchema),
});
export type ProjectEventsV1 = z.infer<typeof ProjectEventsV1Schema>;
export type ClickEvent = z.infer<typeof ClickEventSchema>;
export type ScrollEvent = z.infer<typeof ScrollEventSchema>;
export type PointerSample = z.infer<typeof PointerSampleSchema>;
