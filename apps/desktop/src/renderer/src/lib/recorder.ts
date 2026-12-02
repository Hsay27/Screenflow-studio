/**
 * RecorderController — owns capture streams and MediaRecorders for one
 * recording. Media chunks (1 s timeslices) are written to disk through main
 * in strict order; each write is awaited so main's backpressure propagates
 * here and the recording is never accumulated in RAM.
 */
import { ActiveDurationClock, fitWithin, type DisplayGeometry } from '@screenflow/shared';
import type {
  ProjectSummary,
  SessionFinalizePayload,
  SessionStartPayload,
  TrackName,
} from '@shared/ipc';

export type Resolution = 'native' | '1080p' | '720p';

export interface RecorderOptions {
  sourceId: string;
  display: DisplayGeometry | null;
  resolution: Resolution;
  frameRate: 30 | 60;
  microphoneId: string | null;
  cameraId: string | null;
  systemAudio: boolean;
  /** "Track cursor & clicks" (main only honours it for display captures). */
  trackInput: boolean;
}

/** Absolute ms on the clock shared with main (timeOrigin + now). */
export const absNow = () => performance.timeOrigin + performance.now();

export type StopReason = SessionFinalizePayload['stopReason'];

export class CaptureError extends Error {
  constructor(
    readonly kind:
      | 'screen-permission'
      | 'microphone-permission'
      | 'microphone-unavailable'
      | 'camera-permission'
      | 'camera-unavailable'
      | 'source-unavailable'
      | 'unsupported'
      | 'session',
    message: string,
  ) {
    super(message);
    this.name = 'CaptureError';
  }
}

const TIMESLICE_MS = 1000;
const MAX_BOX: Record<Resolution, { width: number; height: number }> = {
  native: { width: 7680, height: 4320 },
  '1080p': { width: 1920, height: 1080 },
  '720p': { width: 1280, height: 720 },
};

function pickMime(candidates: string[]): string | null {
  return candidates.find((c) => MediaRecorder.isTypeSupported(c)) ?? null;
}

class TrackRecorder {
  readonly recorder: MediaRecorder;
  readonly stopped: Promise<void>;
  /** `start` event time (renderer performance.now() timebase), 0 until started. */
  startedAt = 0;
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();
  pendingBytes = 0;
  onStart: ((timeStamp: number) => void) | null = null;

  constructor(
    readonly name: TrackName,
    stream: MediaStream,
    readonly mimeType: string,
    bitrates: { video?: number; audio?: number },
    private readonly sessionId: () => string,
    private readonly elapsed: () => number,
    private readonly onError: (message: string) => void,
  ) {
    this.recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: bitrates.video,
      audioBitsPerSecond: bitrates.audio,
    });
    this.stopped = new Promise((resolve) =>
      this.recorder.addEventListener('stop', () => resolve(), { once: true }),
    );
    this.recorder.addEventListener(
      'start',
      (e) => {
        this.startedAt = e.timeStamp;
        this.onStart?.(e.timeStamp);
      },
      { once: true },
    );
    this.recorder.addEventListener('error', (e) => {
      const msg =
        (e as unknown as { error?: DOMException }).error?.message ?? 'MediaRecorder error';
      this.onError(`${this.name} recorder failed: ${msg}`);
    });
    this.recorder.addEventListener('dataavailable', (e) => this.enqueue(e.data));
  }

  private enqueue(blob: Blob): void {
    if (blob.size === 0) return;
    const seq = this.seq++;
    const elapsedMs = this.elapsed();
    this.pendingBytes += blob.size;
    this.queue = this.queue.then(async () => {
      try {
        const data = new Uint8Array(await blob.arrayBuffer());
        const r = await window.screenflow.writeChunk(
          this.sessionId(),
          this.name,
          seq,
          elapsedMs,
          data,
        );
        if (!r.ok) this.onError(r.message);
      } catch (e) {
        this.onError(`Failed to save ${this.name} data: ${(e as Error).message}`);
      } finally {
        this.pendingBytes -= blob.size;
      }
    });
  }

  /** Resolves once every chunk produced so far has been written to disk. */
  flushed(): Promise<void> {
    return this.queue;
  }

  async stop(): Promise<void> {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    await this.stopped;
    await this.flushed();
  }
}

export interface PreparedCapture {
  width: number;
  height: number;
  frameRate: number | undefined;
  hasMicrophone: boolean;
  microphoneLabel: string | undefined;
  webcam: { width: number; height: number; frameRate: number | undefined; label: string } | null;
  /** 'off' = not requested; 'unsupported' = requested but the OS gave no audio track. */
  systemAudio: 'recorded' | 'unsupported' | 'off';
}

export class RecorderController {
  private screenStream: MediaStream | null = null;
  private micStream: MediaStream | null = null;
  private camStream: MediaStream | null = null;
  private screenStartAbsMs: number | null = null;
  private pauseAbs: { pausedAbsMs: number; resumedAbsMs?: number }[] = [];
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private tracks: TrackRecorder[] = [];
  private sessionId: string | null = null;
  private clock = new ActiveDurationClock();
  private originMs = 0;
  private startedAtEpochMs = 0;
  private pauses: { atMs: number; wallDurationMs: number }[] = [];
  private pauseStartedAt: number | null = null;
  private prepared: PreparedCapture | null = null;
  private failed = false;
  private released = false;

  /** Called once for unrecoverable problems during recording. */
  onFatal: ((reason: StopReason, message: string) => void) | null = null;
  /** Non-fatal warnings (e.g. microphone disconnected). */
  onWarning: ((message: string) => void) | null = null;

  constructor(private readonly options: RecorderOptions) {}

  get id(): string | null {
    return this.sessionId;
  }

  elapsedMs(): number {
    return this.clock.elapsed(performance.now());
  }

  /** Live webcam stream (for a small preview while recording). */
  get webcamStream(): MediaStream | null {
    return this.camStream;
  }

  /** Total bytes produced by recorders but not yet written to disk. */
  pendingBytes(): number {
    return this.tracks.reduce((n, t) => n + t.pendingBytes, 0);
  }

  micLevel(): number {
    if (!this.analyser) return 0;
    const data = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    return Math.min(1, Math.sqrt(sum / data.length) * 4);
  }

  /** Acquire capture streams. Must be called before start(). */
  async prepare(): Promise<PreparedCapture> {
    const { display, resolution, frameRate, microphoneId, cameraId, systemAudio } = this.options;
    const box = MAX_BOX[resolution];
    const target = display ? fitWithin(display.physicalSize, box) : box;
    const videoConstraints: MediaTrackConstraints = {
      width: { max: target.width },
      height: { max: target.height },
      frameRate: { ideal: frameRate, max: frameRate },
    };
    // Raw system audio: no voice processing.
    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };

    const capture = (audio: boolean) =>
      navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: audio ? audioConstraints : false,
      });
    try {
      try {
        this.screenStream = await capture(systemAudio);
      } catch (e) {
        const name = (e as DOMException).name;
        // If only the audio part is unsupported, retry video-only.
        if (!systemAudio || name === 'NotAllowedError' || name === 'SecurityError') throw e;
        console.warn('[recorder] display capture with system audio failed; retrying without', e);
        this.screenStream = await capture(false);
      }
    } catch (e) {
      const name = (e as DOMException).name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        throw new CaptureError(
          'screen-permission',
          'Screen capture was blocked. Grant Screen Recording permission and try again.',
        );
      }
      throw new CaptureError(
        'source-unavailable',
        `Could not capture the selected source: ${(e as Error).message}`,
      );
    }
    const sysAudioTrack = this.screenStream.getAudioTracks()[0];
    const systemAudioState: PreparedCapture['systemAudio'] = !systemAudio
      ? 'off'
      : sysAudioTrack
        ? 'recorded'
        : 'unsupported';
    if (systemAudioState === 'unsupported')
      this.onWarning?.(
        "System audio isn't supported on this system — recording continues without it.",
      );
    sysAudioTrack?.addEventListener('ended', () =>
      this.onWarning?.('System audio capture stopped. Video recording continues.'),
    );

    const video = this.screenStream.getVideoTracks()[0];
    if (!video)
      throw new CaptureError('source-unavailable', 'The capture produced no video track.');
    video.addEventListener('ended', () => {
      this.fatal(
        'source-ended',
        'The captured screen or window became unavailable (disconnected, closed, or permission revoked). The recording so far was saved.',
      );
    });

    let microphoneLabel: string | undefined;
    if (microphoneId) {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: { exact: microphoneId },
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
      } catch (e) {
        this.release();
        const name = (e as DOMException).name;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          throw new CaptureError('microphone-permission', 'Microphone access was denied.');
        }
        throw new CaptureError(
          'microphone-unavailable',
          `The selected microphone is unavailable: ${(e as Error).message}`,
        );
      }
      const mic = this.micStream.getAudioTracks()[0];
      microphoneLabel = mic?.label;
      mic?.addEventListener('ended', () =>
        this.onWarning?.(
          'The microphone was disconnected. Video recording continues without audio.',
        ),
      );
      this.audioCtx = new AudioContext();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.audioCtx.createMediaStreamSource(this.micStream).connect(this.analyser);
    }

    let webcam: PreparedCapture['webcam'] = null;
    if (cameraId) {
      try {
        this.camStream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: { exact: cameraId },
            width: { ideal: 1280, max: 1280 },
            height: { ideal: 720, max: 720 },
            frameRate: { ideal: 30, max: 30 },
          },
          audio: false,
        });
      } catch (e) {
        this.release();
        const name = (e as DOMException).name;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          throw new CaptureError('camera-permission', 'Camera access was denied.');
        }
        throw new CaptureError(
          'camera-unavailable',
          `The selected camera is unavailable: ${(e as Error).message}`,
        );
      }
      const cam = this.camStream.getVideoTracks()[0];
      const cs = cam?.getSettings();
      webcam = {
        width: cs?.width ?? 1280,
        height: cs?.height ?? 720,
        frameRate: cs?.frameRate,
        label: cam?.label ?? '',
      };
      cam?.addEventListener('ended', () =>
        this.onWarning?.('The camera was disconnected. Screen recording continues.'),
      );
    }

    const s = video.getSettings();
    this.prepared = {
      width: s.width ?? target.width,
      height: s.height ?? target.height,
      frameRate: s.frameRate,
      hasMicrophone: !!this.micStream,
      microphoneLabel,
      webcam,
      systemAudio: systemAudioState,
    };
    return this.prepared;
  }

  /** Create the session on disk and start all recorders. */
  async start(name?: string): Promise<void> {
    if (!this.screenStream || !this.prepared) throw new Error('prepare() must be called first');
    if (this.sessionId) throw new Error('Recording already started');
    const micTrack = this.micStream?.getAudioTracks()[0];

    const screenMime = micTrack
      ? pickMime(['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'])
      : pickMime(['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']);
    const micMime = micTrack ? pickMime(['audio/webm;codecs=opus', 'audio/webm']) : null;
    const sysTrack = this.screenStream.getAudioTracks()[0];
    const sysMime = sysTrack ? pickMime(['audio/webm;codecs=opus', 'audio/webm']) : null;
    const camTrack = this.camStream?.getVideoTracks()[0];
    const camMime = camTrack
      ? pickMime(['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'])
      : null;
    if (!screenMime) throw new CaptureError('unsupported', 'This system cannot record WebM video.');

    const settings = this.screenStream.getVideoTracks()[0]!.getSettings() as MediaTrackSettings & {
      cursor?: string;
    };
    const cursor =
      settings.cursor === 'always' || settings.cursor === 'motion' || settings.cursor === 'never'
        ? settings.cursor
        : 'unknown';
    const tracksSpec: SessionStartPayload['tracks'] = [{ name: 'screen', mimeType: screenMime }];
    if (micMime) tracksSpec.push({ name: 'microphone', mimeType: micMime });
    if (sysMime) tracksSpec.push({ name: 'system-audio', mimeType: sysMime });
    const cam = this.prepared.webcam;
    if (camMime && cam)
      tracksSpec.push({
        name: 'webcam',
        mimeType: camMime,
        video: { width: cam.width, height: cam.height, frameRate: cam.frameRate },
      });

    const started = await window.screenflow.startSession({
      sourceId: this.options.sourceId,
      tracks: tracksSpec,
      inputTracking: this.options.trackInput,
      name,
      capture: {
        width: this.prepared.width,
        height: this.prepared.height,
        frameRate: this.prepared.frameRate,
        cursor,
      },
    });
    if (!started.ok) throw new CaptureError('session', started.message);
    this.sessionId = started.value.sessionId;

    const fps = this.prepared.frameRate ?? this.options.frameRate;
    const videoBits = Math.min(
      25_000_000,
      Math.round(this.prepared.width * this.prepared.height * fps * 0.1),
    );
    const sid = () => this.sessionId!;
    const elapsed = () => this.elapsedMs();
    const onErr = (m: string) => this.fatal('error', m);

    const screenTracks: MediaStreamTrack[] = [this.screenStream.getVideoTracks()[0]!];
    if (micTrack) screenTracks.push(micTrack);
    this.tracks.push(
      new TrackRecorder(
        'screen',
        new MediaStream(screenTracks),
        screenMime,
        { video: videoBits, audio: 128_000 },
        sid,
        elapsed,
        onErr,
      ),
    );
    if (micTrack && micMime) {
      this.tracks.push(
        new TrackRecorder(
          'microphone',
          new MediaStream([micTrack]),
          micMime,
          { audio: 128_000 },
          sid,
          elapsed,
          onErr,
        ),
      );
    }
    if (sysTrack && sysMime) {
      this.tracks.push(
        new TrackRecorder(
          'system-audio',
          new MediaStream([sysTrack]),
          sysMime,
          { audio: 160_000 },
          sid,
          elapsed,
          onErr,
        ),
      );
    }
    if (camTrack && camMime && cam) {
      this.tracks.push(
        new TrackRecorder(
          'webcam',
          new MediaStream([camTrack]),
          camMime,
          { video: Math.min(4_000_000, Math.round(cam.width * cam.height * 30 * 0.08)) },
          sid,
          elapsed,
          onErr,
        ),
      );
    }

    // Tell main when the screen recorder actually started (absolute ms) so
    // input events can be aligned with the video.
    const screenRec = this.tracks[0]!;
    screenRec.onStart = (timeStamp) => {
      this.screenStartAbsMs = performance.timeOrigin + timeStamp;
      void window.screenflow
        .reportTiming({ sessionId: sid(), event: 'media-started', atAbsMs: this.screenStartAbsMs })
        .catch(() => undefined);
    };

    this.originMs = performance.now();
    this.startedAtEpochMs = Date.now();
    for (const t of this.tracks) t.recorder.start(TIMESLICE_MS);
    this.clock.start(this.originMs);
    void this.captureThumbnail();
  }

  pause(): void {
    if (!this.clock.running) return;
    for (const t of this.tracks) if (t.recorder.state === 'recording') t.recorder.pause();
    const now = performance.now();
    this.clock.pause(now);
    this.pauseStartedAt = now;
    const atAbsMs = performance.timeOrigin + now;
    this.pauseAbs.push({ pausedAbsMs: atAbsMs });
    if (this.sessionId)
      void window.screenflow
        .reportTiming({ sessionId: this.sessionId, event: 'paused', atAbsMs })
        .catch(() => undefined);
  }

  resume(): void {
    if (this.clock.running || this.pauseStartedAt === null) return;
    const now = performance.now();
    this.pauses.push({ atMs: this.clock.elapsed(now), wallDurationMs: now - this.pauseStartedAt });
    this.pauseStartedAt = null;
    const atAbsMs = performance.timeOrigin + now;
    const last = this.pauseAbs.at(-1);
    if (last && last.resumedAbsMs === undefined) last.resumedAbsMs = atAbsMs;
    if (this.sessionId)
      void window.screenflow
        .reportTiming({ sessionId: this.sessionId, event: 'resumed', atAbsMs })
        .catch(() => undefined);
    for (const t of this.tracks) if (t.recorder.state === 'paused') t.recorder.resume();
    this.clock.resume(now);
  }

  /** Active (non-paused) intervals of the screen recorder, absolute ms. */
  private activeIntervals(endAbsMs: number): { startAbsMs: number; endAbsMs: number }[] {
    const start = this.screenStartAbsMs ?? performance.timeOrigin + this.originMs;
    const out: { startAbsMs: number; endAbsMs: number }[] = [];
    let cursor = start;
    for (const p of this.pauseAbs) {
      if (p.pausedAbsMs < cursor) continue;
      out.push({ startAbsMs: cursor, endAbsMs: p.pausedAbsMs });
      if (p.resumedAbsMs === undefined) return out;
      cursor = Math.max(cursor, p.resumedAbsMs);
    }
    if (endAbsMs >= cursor) out.push({ startAbsMs: cursor, endAbsMs });
    return out;
  }

  /** Stop recorders, flush every chunk to disk and finalize the project. */
  async stop(reason: StopReason): Promise<ProjectSummary> {
    if (!this.sessionId) throw new Error('Not recording');
    if (this.pauseStartedAt !== null) this.resume();
    const durationMs = this.elapsedMs();
    const stopAbsMs = absNow();
    if (this.clock.running) this.clock.pause(performance.now());
    await Promise.all(this.tracks.map((t) => t.stop()));
    const p = this.prepared!;
    const result = await window.screenflow.finalizeSession({
      sessionId: this.sessionId,
      durationMs,
      startedAtEpochMs: this.startedAtEpochMs,
      originMs: this.originMs,
      pauses: this.pauses,
      stopReason: reason,
      systemAudio: p.systemAudio,
      timing: {
        screenStartAbsMs: this.screenStartAbsMs ?? performance.timeOrigin + this.originMs,
        activeIntervals: this.activeIntervals(stopAbsMs),
      },
      tracks: this.tracks.map((t) => ({
        name: t.name,
        offsetMs: t.startedAt ? Math.max(0, t.startedAt - this.originMs) : 0,
        durationMs,
        video:
          t.name === 'screen'
            ? { width: p.width, height: p.height, frameRate: p.frameRate }
            : t.name === 'webcam' && p.webcam
              ? { width: p.webcam.width, height: p.webcam.height, frameRate: p.webcam.frameRate }
              : undefined,
        audio:
          t.name === 'microphone'
            ? this.audioInfo(this.micStream)
            : t.name === 'system-audio'
              ? this.audioInfo(this.screenStream)
              : undefined,
        deviceLabel:
          t.name === 'microphone'
            ? p.microphoneLabel
            : t.name === 'webcam'
              ? p.webcam?.label || undefined
              : undefined,
      })),
    });
    this.release();
    if (!result.ok) throw new CaptureError('session', result.message);
    return result.value;
  }

  /** Discard the recording entirely (used for cancel during countdown/prep). */
  async cancel(): Promise<void> {
    const id = this.sessionId;
    for (const t of this.tracks) if (t.recorder.state !== 'inactive') t.recorder.stop();
    this.release();
    if (id) await window.screenflow.abortSession(id);
  }

  /** Stop every capture track and audio node. Idempotent. */
  release(): void {
    if (this.released) return;
    this.released = true;
    for (const s of [this.screenStream, this.micStream, this.camStream])
      s?.getTracks().forEach((t) => t.stop());
    void this.audioCtx?.close().catch(() => undefined);
    this.audioCtx = null;
    this.analyser = null;
  }

  private audioInfo(stream: MediaStream | null) {
    const s = stream?.getAudioTracks()[0]?.getSettings();
    return s ? { sampleRate: s.sampleRate, channelCount: s.channelCount } : undefined;
  }

  private fatal(reason: StopReason, message: string): void {
    if (this.failed) return;
    this.failed = true;
    this.onFatal?.(reason, message);
  }

  private async captureThumbnail(): Promise<void> {
    if (!this.screenStream || !this.sessionId) return;
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = new MediaStream(this.screenStream.getVideoTracks());
    try {
      await video.play();
      await new Promise((r) => setTimeout(r, 300));
      const w = 640;
      const h = Math.max(2, Math.round((video.videoHeight / Math.max(1, video.videoWidth)) * w));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d')?.drawImage(video, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.85));
      if (blob && this.sessionId)
        await window.screenflow.writeThumbnail(
          this.sessionId,
          new Uint8Array(await blob.arrayBuffer()),
        );
    } catch {
      // Thumbnail is optional.
    } finally {
      video.pause();
      video.srcObject = null;
    }
  }
}
