/**
 * IPC contract between the sandboxed renderer and the main process.
 * Every invoke payload is validated with Zod in the main process; the renderer
 * never passes filesystem paths — projects/sessions are referenced by id and
 * resolved by main inside the recordings directory.
 */
import { z } from 'zod';
import type { DisplayGeometry, RecordingState, Result } from '@screenflow/shared';

export { IPC } from './channels';

// ---------------------------------------------------------------- schemas

const Id = z.string().min(1).max(200);
export const TrackNameSchema = z.enum(['screen', 'microphone', 'webcam', 'system-audio']);
export type TrackName = z.infer<typeof TrackNameSchema>;

export const SourceSelectSchema = z.object({ sourceId: Id });

export const PermissionKindSchema = z.enum(['screen', 'microphone', 'camera', 'accessibility']);
export type PermissionKind = z.infer<typeof PermissionKindSchema>;
export const OpenSettingsSchema = z.object({ kind: PermissionKindSchema });

const VideoDimsSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  frameRate: z.number().positive().optional(),
});

export const TrackSpecSchema = z.object({
  name: TrackNameSchema,
  mimeType: z.string().min(1).max(200),
  /** Video dimensions for secondary video tracks (webcam), kept for recovery. */
  video: VideoDimsSchema.optional(),
});

export const SessionStartSchema = z.object({
  sourceId: Id,
  tracks: z.array(TrackSpecSchema).min(1).max(4),
  name: z.string().max(200).optional(),
  /** Actual capture settings reported by the video track. */
  capture: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    frameRate: z.number().positive().optional(),
    cursor: z.enum(['always', 'motion', 'never', 'unknown']),
  }),
  /** User option "Track cursor & clicks" (only honoured for display captures). */
  inputTracking: z.boolean().optional(),
});
export type SessionStartPayload = z.infer<typeof SessionStartSchema>;

export const SessionChunkSchema = z.object({
  sessionId: Id,
  track: TrackNameSchema,
  seq: z.number().int().nonnegative(),
  /** Active recording time when the chunk was produced (for crash recovery). */
  elapsedMs: z.number().nonnegative(),
  data: z.instanceof(Uint8Array),
});

export const SessionThumbnailSchema = z.object({
  sessionId: Id,
  data: z
    .instanceof(Uint8Array)
    .refine((d) => d.byteLength <= 5 * 1024 * 1024, 'thumbnail too large'),
});

const AbsMs = z.number().positive().finite();

/**
 * Renderer → main timing reports, in ABSOLUTE ms
 * (`performance.timeOrigin + performance.now()`, same clock as main):
 * when the screen MediaRecorder actually started, and pause/resume moments.
 * Main uses pause/resume to stop/start input tracking and journals all of it
 * for crash recovery.
 */
export const SessionTimingSchema = z.object({
  sessionId: Id,
  event: z.enum(['media-started', 'paused', 'resumed']),
  atAbsMs: AbsMs,
});
export type SessionTimingPayload = z.infer<typeof SessionTimingSchema>;

export const ActiveIntervalSchema = z
  .object({ startAbsMs: AbsMs, endAbsMs: AbsMs })
  .refine((i) => i.endAbsMs >= i.startAbsMs, 'interval end before start');

export const TrackFinalizeSchema = z.object({
  name: TrackNameSchema,
  offsetMs: z.number(),
  durationMs: z.number().nonnegative(),
  video: VideoDimsSchema.optional(),
  audio: z
    .object({
      sampleRate: z.number().positive().optional(),
      channelCount: z.number().int().positive().optional(),
    })
    .optional(),
  deviceLabel: z.string().max(300).optional(),
});

export const SessionFinalizeSchema = z.object({
  sessionId: Id,
  durationMs: z.number().nonnegative(),
  startedAtEpochMs: z.number().positive(),
  originMs: z.number(),
  pauses: z
    .array(z.object({ atMs: z.number().nonnegative(), wallDurationMs: z.number().nonnegative() }))
    .max(10000),
  stopReason: z.enum([
    'user',
    'shortcut',
    'tray',
    'source-ended',
    'display-removed',
    'low-disk',
    'error',
  ]),
  tracks: z.array(TrackFinalizeSchema).min(1),
  /**
   * Authoritative timing for mapping input events onto the media timeline:
   * the active (non-paused) intervals of the screen recorder in absolute ms.
   */
  timing: z
    .object({
      screenStartAbsMs: AbsMs,
      activeIntervals: z.array(ActiveIntervalSchema).min(1).max(10001),
    })
    .optional(),
  /** Whether a system-audio track was requested but not provided by the OS. */
  systemAudio: z.enum(['recorded', 'unsupported', 'off']).optional(),
});
export type SessionFinalizePayload = z.infer<typeof SessionFinalizeSchema>;

export const SessionAbortSchema = z.object({ sessionId: Id });
export const ProjectRefSchema = z.object({ projectId: Id });

export const AcceleratorSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[A-Za-z0-9+]+$/, 'Accelerators look like CommandOrControl+Shift+R');

export const SettingsUpdateSchema = z.object({
  shortcuts: z
    .object({ toggleRecording: AcceleratorSchema, togglePause: AcceleratorSchema })
    .optional(),
  hideWindowWhileRecording: z.boolean().optional(),
  countdownSeconds: z.number().int().min(0).max(10).optional(),
  editorUrl: z.url({ protocol: /^https?$/ }).optional(),
  allowDirectTransfer: z.boolean().optional(),
});

/** Renderer → main crash/error report (`log:renderer-error`, fire-and-forget). */
export const RendererErrorSchema = z.object({
  kind: z.enum(['error', 'unhandledrejection']),
  message: z.string().max(2000),
  /** Script URL (only app:// paths are logged in full). */
  source: z.string().max(500).optional(),
  line: z.number().int().nonnegative().optional(),
  column: z.number().int().nonnegative().optional(),
  stack: z.string().max(8000).optional(),
});
export type RendererErrorPayload = z.infer<typeof RendererErrorSchema>;

export const RecordingStatusSchema = z.object({
  state: z.string().max(40),
  elapsedMs: z.number().nonnegative(),
});

// ---------------------------------------------------------------- types

export interface AppInfo {
  version: string;
  platform: string;
  arch: string;
  recordingsDir: string;
  electronVersion: string;
}

export interface CaptureSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnailDataUrl: string | null;
  display: DisplayGeometry | null;
}

export type PermissionStatus = 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown';

export interface PermissionsInfo {
  platform: string;
  screen: PermissionStatus;
  microphone: PermissionStatus;
  camera: PermissionStatus;
  /** macOS Accessibility (needed for the global click hook). */
  accessibility: PermissionStatus;
}

export interface StorageInfo {
  recordingsDir: string;
  freeBytes: number | null;
  level: 'ok' | 'low' | 'critical' | 'unknown';
}

export interface SessionStarted {
  sessionId: string;
}

export interface ProjectSummary {
  projectId: string;
  name: string;
  createdAt: string;
  durationMs: number;
  width: number;
  height: number;
  status: 'complete' | 'recovered';
  totalBytes: number;
  tracks: string[];
  thumbnailUrl: string | null;
  screenUrl: string | null;
}

export interface RecoverableSession {
  sessionId: string;
  startedAt: string | null;
  sourceName: string | null;
  lastElapsedMs: number;
  bytes: number;
}

export interface Settings {
  shortcuts: { toggleRecording: string; togglePause: string };
  hideWindowWhileRecording: boolean;
  countdownSeconds: number;
  editorUrl: string;
  /**
   * "Open in Web Editor" may hand the project to the editor over the
   * token-protected local bridge (127.0.0.1 only). Off → folder import only.
   */
  allowDirectTransfer: boolean;
}

export interface OpenEditorResult {
  /** True when a LocalBridge grant was created and passed in the URL fragment. */
  directTransfer: boolean;
}

export type ShortcutAction = 'toggle-recording' | 'toggle-pause';
export type TrayAction = 'stop' | 'toggle-pause' | 'show';

/** The API exposed on `window.screenflow` by the preload script. */
export interface ScreenflowApi {
  getAppInfo(): Promise<AppInfo>;
  listSources(): Promise<Result<CaptureSource[]>>;
  selectSource(sourceId: string): Promise<Result<CaptureSource>>;
  getPermissions(): Promise<PermissionsInfo>;
  requestMicrophoneAccess(): Promise<boolean>;
  requestCameraAccess(): Promise<boolean>;
  /** Shows the macOS Accessibility prompt (only on explicit user action). */
  requestAccessibilityAccess(): Promise<PermissionStatus>;
  openPermissionSettings(kind: PermissionKind): Promise<void>;
  getStorage(): Promise<StorageInfo>;
  startSession(payload: SessionStartPayload): Promise<Result<SessionStarted>>;
  writeChunk(
    sessionId: string,
    track: TrackName,
    seq: number,
    elapsedMs: number,
    data: Uint8Array,
  ): Promise<Result<{ bytes: number }>>;
  writeThumbnail(sessionId: string, data: Uint8Array): Promise<Result<null>>;
  reportTiming(payload: SessionTimingPayload): Promise<Result<null>>;
  finalizeSession(payload: SessionFinalizePayload): Promise<Result<ProjectSummary>>;
  abortSession(sessionId: string): Promise<Result<null>>;
  listProjects(): Promise<ProjectSummary[]>;
  revealProject(projectId: string): Promise<void>;
  openInEditor(projectId: string): Promise<OpenEditorResult>;
  listRecoverable(): Promise<RecoverableSession[]>;
  recoverSession(sessionId: string): Promise<Result<ProjectSummary>>;
  discardSession(sessionId: string): Promise<Result<null>>;
  getSettings(): Promise<Settings>;
  updateSettings(patch: z.input<typeof SettingsUpdateSchema>): Promise<Result<Settings>>;
  setRecordingStatus(state: RecordingState, elapsedMs: number): void;
  /** Opens the local diagnostics log folder. */
  openLogsFolder(): Promise<void>;
  /** Forwards an uncaught renderer error to the local log (rate-limited in main). */
  reportRendererError(payload: RendererErrorPayload): void;
  onShortcut(cb: (action: ShortcutAction) => void): () => void;
  onTrayAction(cb: (action: TrayAction) => void): () => void;
  onDisplaysChanged(cb: () => void): () => void;
}
