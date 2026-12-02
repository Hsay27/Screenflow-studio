import { z } from 'zod';
import { DisplayGeometrySchema, SizeSchema } from '@screenflow/shared';

export const PROJECT_FORMAT_ID = 'screenflow-project' as const;
export const MANIFEST_SCHEMA_VERSION = 1 as const;
export const MANIFEST_FILE = 'project.json';
export const EVENTS_FILE = 'events.json';
export const EDIT_FILE = 'edit.json';
export const THUMBNAIL_FILE = 'thumbnail.webp';

/** Relative file name inside the project folder — never a path. */
export const ProjectFileNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Must be a plain file name inside the project folder')
  .refine((s) => !s.includes('..'), 'Must not contain ".."');

export const TrackKindSchema = z.enum(['screen', 'microphone', 'system-audio', 'webcam']);
export type TrackKind = z.infer<typeof TrackKindSchema>;

export const MediaTrackSchema = z.object({
  id: z.string().min(1),
  kind: TrackKindSchema,
  file: ProjectFileNameSchema,
  /** Container/codec string actually used by the recorder. */
  mimeType: z.string().min(1),
  /**
   * Offset of this track's first sample relative to the project timeline
   * origin (ms). Positive = track starts after the origin.
   */
  offsetMs: z.number(),
  durationMs: z.number().nonnegative(),
  bytes: z.number().int().nonnegative(),
  video: z
    .object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      /** Frame rate reported by the capture track settings (may differ from requested). */
      frameRate: z.number().positive().optional(),
    })
    .optional(),
  audio: z
    .object({
      sampleRate: z.number().positive().optional(),
      channelCount: z.number().int().positive().optional(),
    })
    .optional(),
  deviceLabel: z.string().optional(),
});
export type MediaTrack = z.infer<typeof MediaTrackSchema>;

export const PauseSchema = z.object({
  /** Position on the (pause-free) media timeline where the pause happened. */
  atMs: z.number().nonnegative(),
  /** Wall-clock length of the pause. */
  wallDurationMs: z.number().nonnegative(),
});

export const ProjectManifestV1Schema = z.object({
  format: z.literal(PROJECT_FORMAT_ID),
  schemaVersion: z.literal(1),
  id: z.uuid(),
  name: z.string().min(1).max(200),
  createdAt: z.iso.datetime(),
  app: z.object({
    name: z.string(),
    version: z.string(),
    platform: z.string(),
    arch: z.string().optional(),
    runtime: z.string().optional(),
  }),
  recording: z.object({
    status: z.enum(['complete', 'recovered']),
    startedAt: z.iso.datetime(),
    endedAt: z.iso.datetime(),
    /** Active (pause-free) duration of the recording. */
    durationMs: z.number().nonnegative(),
    pauses: z.array(PauseSchema),
    /** Why the recording stopped, e.g. user, source-ended, low-disk, recovered. */
    stopReason: z.string().optional(),
  }),
  source: z.object({
    kind: z.enum(['screen', 'window']),
    /** desktopCapturer source id at record time (not stable across sessions). */
    captureSourceId: z.string(),
    name: z.string(),
    display: DisplayGeometrySchema.nullable(),
    /** Pixel size of the recorded video frames. */
    captureSize: SizeSchema,
  }),
  tracks: z.array(MediaTrackSchema).min(1),
  sync: z.object({
    /** Monotonic clock used for all offsets (renderer performance.now()). */
    clock: z.literal('performance-now'),
    /** Clock value (ms) that corresponds to project time 0. */
    originMs: z.number(),
  }),
  cursor: z.object({
    /** Whether the OS cursor is burned into the screen video. */
    capture: z.enum(['baked-in', 'hidden', 'unknown']),
    coordinateSpace: z.literal('normalized-capture'),
  }),
  inputTracking: z.object({
    enabled: z.boolean(),
    reason: z.string().optional(),
    /** Cursor positions were sampled (e.g. Electron screen.getCursorScreenPoint polling). */
    pointer: z.boolean().optional(),
    /** Mouse button/click events were captured (global hook; may need OS permission). */
    clicks: z.boolean().optional(),
    pointerSampleHz: z.number().positive().optional(),
  }),
  capabilities: z.object({
    autoZoom: z.enum(['available', 'unavailable']),
    autoZoomReason: z.string().optional(),
    systemAudio: z.boolean(),
  }),
  files: z.object({
    thumbnail: ProjectFileNameSchema.nullable(),
    events: ProjectFileNameSchema.nullable(),
    edit: ProjectFileNameSchema.nullable(),
  }),
});
export type ProjectManifestV1 = z.infer<typeof ProjectManifestV1Schema>;

/** The current manifest shape. */
export const ProjectManifestSchema = ProjectManifestV1Schema;
export type ProjectManifest = ProjectManifestV1;

/**
 * Whether a track's file also carries audio (recorder WebM with Opus voice, or
 * an imported phone/camera video with AAC). Used when there is no separate
 * microphone track.
 */
export function hasEmbeddedAudio(
  t: Pick<MediaTrack, 'mimeType' | 'audio'> | undefined | null,
): boolean {
  if (!t) return false;
  return !!t.audio || /opus|mp4a|aac|vorbis/i.test(t.mimeType);
}
