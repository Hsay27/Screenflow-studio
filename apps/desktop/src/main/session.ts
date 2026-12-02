/**
 * Main-process recording session manager.
 *
 * - Exactly one active session at a time (duplicate starts are rejected).
 * - Media chunks are streamed to `<recordings>/.inprogress/<id>/<track>.webm.part`
 *   in strict sequence order with backpressure: a write that fills the
 *   stream buffer is only acknowledged after 'drain', so the renderer never
 *   races ahead and memory stays bounded.
 * - A `session.json` journal is kept up to date so interrupted recordings can
 *   be recovered after a crash/power loss.
 * - Finalize: close streams → fix WebM duration → write events.json (input
 *   tracking), edit.json and project.json atomically (tmp + rename) → move the
 *   folder into place.
 * - Optional input tracker (cursor & clicks) runs for display captures; its raw
 *   events are flushed to an NDJSON partial file so recovery can rebuild
 *   events.json too.
 * - Electron-free so it can be unit tested with a temp directory.
 */
import { randomUUID } from 'node:crypto';
import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { z } from 'zod';
import {
  DisplayGeometrySchema,
  err,
  errorMessage,
  ok,
  type DisplayGeometry,
  type Rect,
  type Result,
} from '@screenflow/shared';
import {
  EDIT_FILE,
  EVENTS_FILE,
  MANIFEST_FILE,
  PROJECT_FORMAT_ID,
  THUMBNAIL_FILE,
  createDefaultEdit,
  parseEvents,
  parseManifest,
  type MediaTrack,
  type ProjectEventsV1,
  type ProjectManifest,
} from '@screenflow/project-format';
import {
  TrackNameSchema,
  type CaptureSource,
  type RecoverableSession,
  type SessionFinalizePayload,
  type SessionStartPayload,
  type SessionTimingPayload,
  type TrackName,
} from '@shared/ipc';
import {
  EVENTS_PARTIAL_FILE,
  POINTER_SAMPLE_HZ,
  buildEventsFile,
  intervalsFrom,
  readRawEvents,
  type ActiveInterval,
  type InputTracker,
  type TrackerStatus,
} from './input-tracker';
import { inProgressDir, isSafeId, projectFolderName, safeJoin } from './paths';
import { finalizeWebm } from './remux';

const JOURNAL = 'session.json';
const JOURNAL_INTERVAL_MS = 2000;

const JournalSchema = z.object({
  sessionId: z.string(),
  startedAtEpochMs: z.number(),
  name: z.string().optional(),
  source: z.object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(['screen', 'window']),
    display: DisplayGeometrySchema.nullable(),
  }),
  capture: z.object({
    width: z.number(),
    height: z.number(),
    frameRate: z.number().optional(),
    cursor: z.enum(['always', 'motion', 'never', 'unknown']),
  }),
  tracks: z.array(
    z.object({
      name: TrackNameSchema,
      mimeType: z.string(),
      video: z
        .object({ width: z.number(), height: z.number(), frameRate: z.number().optional() })
        .optional(),
    }),
  ),
  lastElapsedMs: z.number(),
  hasThumbnail: z.boolean(),
  /** User asked for cursor & click tracking. */
  inputTracking: z.boolean().optional(),
  /** Absolute-ms timing reported by the renderer (for recovery). */
  timing: z
    .object({
      screenStartAbsMs: z.number().optional(),
      pauses: z.array(z.object({ pausedAbsMs: z.number(), resumedAbsMs: z.number().optional() })),
    })
    .optional(),
  /** Last known tracker status snapshot. */
  tracking: z
    .object({
      pointer: z.boolean(),
      clicks: z.boolean(),
      reason: z.string().optional(),
      pointerSampleHz: z.number(),
    })
    .optional(),
});
type Journal = z.infer<typeof JournalSchema>;

/** The tracker surface SessionManager uses (InputTracker or a test double). */
export type InputTrackerLike = Pick<
  InputTracker,
  'start' | 'pause' | 'resume' | 'stop' | 'stopSync' | 'geometryChanged' | 'sampleNow' | 'status'
>;

export type TrackerFactory = (ctx: {
  partialPath: string;
  display: DisplayGeometry;
}) => Promise<InputTrackerLike>;

interface TrackWriter {
  name: TrackName;
  mimeType: string;
  stream: WriteStream;
  nextSeq: number;
  bytes: number;
}

interface ActiveSession {
  id: string;
  dir: string;
  journal: Journal;
  tracks: Map<TrackName, TrackWriter>;
  failed: string | null;
  lastJournalWrite: number;
  closing: boolean;
  tracker: InputTrackerLike | null;
}

export interface AppMeta {
  name: string;
  version: string;
  platform: string;
  arch: string;
  runtime: string;
}

export type SessionError =
  | 'already-recording'
  | 'no-session'
  | 'bad-track'
  | 'out-of-order'
  | 'write-failed'
  | 'finalize-failed'
  | 'not-found'
  | 'invalid';

export class SessionManager {
  private active: ActiveSession | null = null;

  constructor(
    private readonly recordingsDir: string,
    private readonly app: AppMeta,
    private readonly now: () => number = Date.now,
    private readonly trackerFactory: TrackerFactory | null = null,
  ) {}

  get activeSessionId(): string | null {
    return this.active?.id ?? null;
  }

  /** Status of the active session's input tracker (null when not tracking). */
  trackingStatus(): TrackerStatus | null {
    return this.active?.tracker?.status ?? null;
  }

  async start(
    payload: SessionStartPayload,
    source: CaptureSource,
  ): Promise<Result<{ sessionId: string }, SessionError>> {
    if (this.active) return err('already-recording', 'A recording is already in progress.');
    const names = payload.tracks.map((t) => t.name);
    if (new Set(names).size !== names.length) return err('invalid', 'Duplicate track names.');
    if (!names.includes('screen')) return err('invalid', 'A screen track is required.');

    const id = randomUUID();
    const dir = join(inProgressDir(this.recordingsDir), id);
    // Claim the slot synchronously so concurrent start() calls cannot both pass.
    const session: ActiveSession = {
      id,
      dir,
      journal: {
        sessionId: id,
        startedAtEpochMs: this.now(),
        name: payload.name,
        source: { id: source.id, name: source.name, kind: source.kind, display: source.display },
        capture: payload.capture,
        tracks: payload.tracks,
        lastElapsedMs: 0,
        hasThumbnail: false,
        inputTracking: payload.inputTracking === true,
        timing: { pauses: [] },
      },
      tracks: new Map(),
      failed: null,
      lastJournalWrite: 0,
      closing: false,
      tracker: null,
    };
    this.active = session;
    try {
      await mkdir(dir, { recursive: true });
      for (const t of payload.tracks) {
        const stream = createWriteStream(join(dir, `${t.name}.webm.part`), {
          flags: 'wx',
          highWaterMark: 4 * 1024 * 1024,
        });
        stream.on('error', (e) => {
          session.failed ??= errorMessage(e);
        });
        session.tracks.set(t.name, {
          name: t.name,
          mimeType: t.mimeType,
          stream,
          nextSeq: 0,
          bytes: 0,
        });
      }
      if (
        payload.inputTracking &&
        source.kind === 'screen' &&
        source.display &&
        this.trackerFactory
      ) {
        try {
          session.tracker = await this.trackerFactory({
            partialPath: join(dir, EVENTS_PARTIAL_FILE),
            display: source.display,
          });
          session.tracker.start();
        } catch (e) {
          console.warn('[session] input tracking unavailable', e);
          session.tracker = null;
          session.journal.tracking = {
            pointer: false,
            clicks: false,
            reason: `Input tracking failed to start: ${errorMessage(e)}`,
            pointerSampleHz: POINTER_SAMPLE_HZ,
          };
        }
      }
      await this.writeJournal(session);
      return ok({ sessionId: id });
    } catch (e) {
      this.active = null;
      session.tracker?.stopSync();
      await this.destroyStreams(session);
      await rm(dir, { recursive: true, force: true });
      return err('write-failed', `Could not create recording folder: ${errorMessage(e)}`);
    }
  }

  async writeChunk(
    sessionId: string,
    track: TrackName,
    seq: number,
    elapsedMs: number,
    data: Uint8Array,
  ): Promise<Result<{ bytes: number }, SessionError>> {
    const s = this.active;
    if (!s || s.id !== sessionId || s.closing)
      return err('no-session', 'No matching active recording session.');
    if (s.failed) return err('write-failed', s.failed);
    const w = s.tracks.get(track);
    if (!w) return err('bad-track', `Unknown track "${track}".`);
    if (seq !== w.nextSeq)
      return err('out-of-order', `Expected chunk ${w.nextSeq} for ${track}, got ${seq}.`);
    w.nextSeq++;
    try {
      if (!w.stream.write(data)) {
        await Promise.race([
          once(w.stream, 'drain'),
          once(w.stream, 'error').then(([e]) => Promise.reject(e as Error)),
        ]);
      }
    } catch (e) {
      s.failed ??= errorMessage(e);
      return err('write-failed', s.failed);
    }
    w.bytes += data.byteLength;
    s.journal.lastElapsedMs = Math.max(s.journal.lastElapsedMs, elapsedMs);
    if (this.now() - s.lastJournalWrite > JOURNAL_INTERVAL_MS) {
      await this.writeJournal(s).catch(() => undefined);
    }
    return ok({ bytes: w.bytes });
  }

  async writeThumbnail(sessionId: string, data: Uint8Array): Promise<Result<null, SessionError>> {
    const s = this.active;
    if (!s || s.id !== sessionId) return err('no-session', 'No matching active recording session.');
    try {
      await writeFile(join(s.dir, THUMBNAIL_FILE), data);
      s.journal.hasThumbnail = true;
      await this.writeJournal(s);
      return ok(null);
    } catch (e) {
      return err('write-failed', errorMessage(e));
    }
  }

  /** Renderer timing report: screen recorder start, pause and resume (absolute ms). */
  async timing(p: SessionTimingPayload): Promise<Result<null, SessionError>> {
    const s = this.active;
    if (!s || s.id !== p.sessionId || s.closing)
      return err('no-session', 'No matching active recording session.');
    const timing = (s.journal.timing ??= { pauses: [] });
    if (p.event === 'media-started') {
      timing.screenStartAbsMs ??= p.atAbsMs;
      s.tracker?.sampleNow(); // guarantees a cursor sample at ~t=0
    } else if (p.event === 'paused') {
      s.tracker?.pause();
      const last = timing.pauses.at(-1);
      if (!last || last.resumedAbsMs !== undefined) timing.pauses.push({ pausedAbsMs: p.atAbsMs });
    } else {
      const last = timing.pauses.at(-1);
      if (last && last.resumedAbsMs === undefined) last.resumedAbsMs = p.atAbsMs;
      s.tracker?.resume();
    }
    await this.writeJournal(s).catch(() => undefined);
    return ok(null);
  }

  /** Forward display-metrics changes for the captured display to the tracker. */
  geometryChanged(displayId: string, bounds: Rect, scaleFactor: number): void {
    const s = this.active;
    if (!s?.tracker || s.journal.source.display?.id !== displayId) return;
    s.tracker.geometryChanged(bounds, scaleFactor);
  }

  /** Synchronously stop input tracking (app quit safety net). */
  stopTrackingSync(): void {
    this.active?.tracker?.stopSync();
  }

  /** Finish the active session and produce a finalized project folder. */
  async finalize(
    payload: SessionFinalizePayload,
  ): Promise<Result<{ projectId: string; dir: string; manifest: ProjectManifest }, SessionError>> {
    const s = this.active;
    if (!s || s.id !== payload.sessionId)
      return err('no-session', 'No matching active recording session.');
    if (s.closing) return err('invalid', 'Session is already finalizing.');
    s.closing = true;
    try {
      await this.stopTracker(s);
      await this.closeStreams(s);
      if (s.failed) throw new Error(s.failed);
      s.journal.lastElapsedMs = Math.max(s.journal.lastElapsedMs, payload.durationMs);
      const screenMeta = payload.tracks.find((t) => t.name === 'screen');
      const result = await this.buildProject(s.dir, s.journal, {
        status: 'complete',
        durationMs: payload.durationMs,
        startedAtEpochMs: payload.startedAtEpochMs,
        originMs: payload.originMs,
        pauses: payload.pauses,
        stopReason: payload.stopReason,
        tracks: payload.tracks,
        intervals: payload.timing?.activeIntervals ?? journalIntervals(s.journal),
        screenOffsetMs: screenMeta?.offsetMs ?? 0,
      });
      this.active = null;
      return ok(result);
    } catch (e) {
      // Keep the in-progress folder so the recording can still be recovered.
      this.active = null;
      await this.writeJournal(s).catch(() => undefined);
      return err(
        'finalize-failed',
        `Could not finalize recording: ${errorMessage(e)}. It is kept for recovery.`,
      );
    }
  }

  /** Cancel the active session and delete its partial files. */
  async abort(sessionId: string): Promise<Result<null, SessionError>> {
    const s = this.active;
    if (!s || s.id !== sessionId) return err('no-session', 'No matching active recording session.');
    this.active = null;
    await s.tracker?.stop();
    await this.destroyStreams(s);
    await rm(s.dir, { recursive: true, force: true });
    return ok(null);
  }

  /** Called on app quit: flush and keep files for recovery. */
  async suspendForQuit(): Promise<void> {
    const s = this.active;
    if (!s) return;
    this.active = null;
    await this.stopTracker(s).catch(() => undefined);
    await this.closeStreams(s).catch(() => undefined);
    await this.writeJournal(s).catch(() => undefined);
  }

  async listRecoverable(): Promise<RecoverableSession[]> {
    const root = inProgressDir(this.recordingsDir);
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      return [];
    }
    const out: RecoverableSession[] = [];
    for (const id of entries) {
      if (!isSafeId(id) || id === this.active?.id) continue;
      const dir = join(root, id);
      const journal = await readJournal(dir);
      out.push({
        sessionId: id,
        startedAt: journal ? new Date(journal.startedAtEpochMs).toISOString() : null,
        sourceName: journal?.source.name ?? null,
        lastElapsedMs: journal?.lastElapsedMs ?? 0,
        bytes: await dirSize(dir),
      });
    }
    return out;
  }

  async recover(
    sessionId: string,
  ): Promise<Result<{ projectId: string; dir: string; manifest: ProjectManifest }, SessionError>> {
    if (!isSafeId(sessionId) || sessionId === this.active?.id)
      return err('not-found', 'Unknown session.');
    const dir = safeJoin(inProgressDir(this.recordingsDir), sessionId);
    if (!dir) return err('not-found', 'Unknown session.');
    const journal = await readJournal(dir);
    if (!journal)
      return err(
        'invalid',
        'The recording journal is missing or corrupt; the raw files are kept in the .inprogress folder.',
      );
    try {
      const result = await this.buildProject(dir, journal, {
        status: 'recovered',
        durationMs: journal.lastElapsedMs,
        startedAtEpochMs: journal.startedAtEpochMs,
        originMs: 0,
        pauses: [],
        stopReason: 'recovered',
        tracks: journal.tracks.map((t) => ({
          name: t.name,
          offsetMs: 0,
          durationMs: journal.lastElapsedMs,
          video:
            t.name === 'screen'
              ? {
                  width: journal.capture.width,
                  height: journal.capture.height,
                  frameRate: journal.capture.frameRate,
                }
              : t.video
                ? {
                    width: Math.round(t.video.width),
                    height: Math.round(t.video.height),
                    frameRate: t.video.frameRate,
                  }
                : undefined,
        })),
        intervals: journalIntervals(journal),
        screenOffsetMs: 0,
      });
      return ok(result);
    } catch (e) {
      return err('finalize-failed', errorMessage(e));
    }
  }

  async discard(sessionId: string): Promise<Result<null, SessionError>> {
    if (!isSafeId(sessionId) || sessionId === this.active?.id)
      return err('not-found', 'Unknown session.');
    const dir = safeJoin(inProgressDir(this.recordingsDir), sessionId);
    if (!dir) return err('not-found', 'Unknown session.');
    await rm(dir, { recursive: true, force: true });
    return ok(null);
  }

  // ------------------------------------------------------------ internals

  private async buildProject(
    dir: string,
    journal: Journal,
    info: {
      status: 'complete' | 'recovered';
      durationMs: number;
      startedAtEpochMs: number;
      originMs: number;
      pauses: SessionFinalizePayload['pauses'];
      stopReason: string;
      tracks: SessionFinalizePayload['tracks'];
      /** Active intervals (absolute ms) of the screen recorder, if known. */
      intervals: ActiveInterval[] | null;
      screenOffsetMs: number;
    },
  ) {
    const tracks: MediaTrack[] = [];
    for (const t of journal.tracks) {
      const part = join(dir, `${t.name}.webm.part`);
      const file = `${t.name}.webm`;
      const finalPath = join(dir, file);
      const hasPart = await exists(part);
      if (hasPart) await rename(part, finalPath);
      if (!(await exists(finalPath))) continue;
      const bytes = (await stat(finalPath)).size;
      if (bytes === 0) {
        await rm(finalPath, { force: true });
        continue;
      }
      const meta = info.tracks.find((x) => x.name === t.name);
      const media = await finalizeWebm(finalPath, meta?.durationMs ?? info.durationMs);
      if (media.method !== 'remuxed')
        console.warn(`[session] ${file}: ${media.method} (${media.reason})`);
      // Prefer the duration measured from the media packets over the UI clock.
      const durationMs =
        media.method === 'remuxed' ? media.durationMs : (meta?.durationMs ?? info.durationMs);
      tracks.push({
        id: t.name,
        kind: t.name,
        file,
        mimeType: t.mimeType,
        offsetMs: meta?.offsetMs ?? 0,
        durationMs,
        bytes: (await stat(finalPath)).size,
        video: meta?.video,
        audio: meta?.audio,
        deviceLabel: meta?.deviceLabel,
      });
    }
    if (!tracks.some((t) => t.kind === 'screen'))
      throw new Error('The screen recording file is missing or empty.');

    const startedAt = new Date(info.startedAtEpochMs);
    const endedAt = new Date(Math.max(this.now(), info.startedAtEpochMs));
    const projectId = projectFolderName(startedAt, journal.sessionId);
    const isScreen = journal.source.kind === 'screen';

    // ---- input tracking → events.json
    const partial = join(dir, EVENTS_PARTIAL_FILE);
    let events: ProjectEventsV1 | null = null;
    let trackingReason: string | undefined;
    const display = journal.source.display;
    if (!isScreen) {
      trackingReason = 'Cursor & click tracking is only available for full-display captures.';
    } else if (!journal.inputTracking) {
      trackingReason = 'Cursor & click tracking was turned off for this recording.';
    } else if (!display) {
      trackingReason = 'The captured display geometry is unknown, so input could not be mapped.';
    } else if (!journal.tracking || (!journal.tracking.pointer && !journal.tracking.clicks)) {
      trackingReason = journal.tracking?.reason ?? 'Input tracking was not available.';
    } else if (!info.intervals || info.intervals.length === 0) {
      trackingReason =
        journal.tracking?.reason ??
        'Recording timing is unknown, so input events could not be aligned.';
    } else {
      const built = buildEventsFile(await readRawEvents(partial), {
        intervals: info.intervals,
        offsetMs: info.screenOffsetMs,
        initialBounds: display.bounds,
        pointerSource: 'electron.screen.getCursorScreenPoint@60Hz',
        clickSource: journal.tracking?.clicks ? 'uiohook-napi (mouse only)' : undefined,
      });
      const check = parseEvents(built);
      if (!check.ok) throw new Error(`Generated events failed validation: ${check.message}`);
      events = check.value;
      await writeAtomic(join(dir, EVENTS_FILE), JSON.stringify(events));
    }
    await rm(partial, { force: true });
    const hasPointer = !!events && events.pointer.length > 0;
    const inputTracking: ProjectManifest['inputTracking'] = events
      ? {
          enabled: true,
          pointer: hasPointer,
          clicks: journal.tracking?.clicks ?? false,
          pointerSampleHz: journal.tracking?.pointerSampleHz ?? POINTER_SAMPLE_HZ,
          ...(journal.tracking?.reason ? { reason: journal.tracking.reason } : {}),
        }
      : { enabled: false, reason: trackingReason };

    const manifest: ProjectManifest = {
      format: PROJECT_FORMAT_ID,
      schemaVersion: 1,
      id: journal.sessionId,
      name:
        journal.name?.trim() ||
        `Recording ${startedAt.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`,
      createdAt: startedAt.toISOString(),
      app: { ...this.app },
      recording: {
        status: info.status,
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        durationMs: info.durationMs,
        pauses: info.pauses,
        stopReason: info.stopReason,
      },
      source: {
        kind: journal.source.kind,
        captureSourceId: journal.source.id,
        name: journal.source.name,
        display: journal.source.display,
        captureSize: { width: journal.capture.width, height: journal.capture.height },
      },
      tracks,
      sync: { clock: 'performance-now', originMs: info.originMs },
      cursor: {
        capture:
          journal.capture.cursor === 'never'
            ? 'hidden'
            : journal.capture.cursor === 'unknown'
              ? 'unknown'
              : 'baked-in',
        coordinateSpace: 'normalized-capture',
      },
      inputTracking,
      capabilities: hasPointer
        ? { autoZoom: 'available', systemAudio: tracks.some((t) => t.kind === 'system-audio') }
        : {
            autoZoom: 'unavailable',
            autoZoomReason: isScreen
              ? 'No cursor/click metadata was recorded; manual zoom still works.'
              : 'Window captures do not support automatic zoom yet; manual zoom only.',
            systemAudio: tracks.some((t) => t.kind === 'system-audio'),
          },
      files: {
        thumbnail: journal.hasThumbnail ? THUMBNAIL_FILE : null,
        events: events ? EVENTS_FILE : null,
        edit: EDIT_FILE,
      },
    };
    const check = parseManifest(manifest);
    if (!check.ok) throw new Error(`Generated manifest failed validation: ${check.message}`);

    await writeAtomic(join(dir, EDIT_FILE), JSON.stringify(createDefaultEdit(endedAt), null, 2));
    await writeAtomic(join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2));
    await rm(join(dir, JOURNAL), { force: true });

    const finalDir = join(this.recordingsDir, projectId);
    await rename(dir, finalDir);
    return { projectId, dir: finalDir, manifest };
  }

  private async stopTracker(s: ActiveSession): Promise<void> {
    if (!s.tracker) return;
    await s.tracker.stop();
    s.journal.tracking = snapshot(s.tracker.status);
  }

  private async writeJournal(s: ActiveSession): Promise<void> {
    s.lastJournalWrite = this.now();
    if (s.tracker) s.journal.tracking = snapshot(s.tracker.status);
    await writeAtomic(join(s.dir, JOURNAL), JSON.stringify(s.journal));
  }

  private async closeStreams(s: ActiveSession): Promise<void> {
    await Promise.all(
      [...s.tracks.values()].map(async (w) => {
        if (w.stream.closed) return;
        w.stream.end();
        await once(w.stream, 'close');
      }),
    );
  }

  private async destroyStreams(s: ActiveSession): Promise<void> {
    await Promise.all(
      [...s.tracks.values()].map(async (w) => {
        if (w.stream.closed) return;
        w.stream.destroy();
        await once(w.stream, 'close').catch(() => undefined);
      }),
    );
  }
}

function snapshot(st: TrackerStatus): NonNullable<Journal['tracking']> {
  return {
    pointer: st.pointer,
    clicks: st.clicks,
    pointerSampleHz: st.pointerSampleHz,
    ...(st.reason ? { reason: st.reason } : {}),
  };
}

/** Active intervals from journaled timing; open-ended (recovery/fallback). */
function journalIntervals(j: Journal): ActiveInterval[] | null {
  const start = j.timing?.screenStartAbsMs;
  if (start === undefined) return null;
  return intervalsFrom(start, j.timing?.pauses ?? [], Number.MAX_SAFE_INTEGER);
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, content);
  await rename(tmp, path);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readJournal(dir: string): Promise<Journal | null> {
  try {
    const parsed = JournalSchema.safeParse(JSON.parse(await readFile(join(dir, JOURNAL), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  try {
    for (const f of await readdir(dir)) total += (await stat(join(dir, f))).size;
  } catch {
    // ignore
  }
  return total;
}
