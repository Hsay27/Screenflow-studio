import { hasEmbeddedAudio } from '@screenflow/project-format';
/**
 * Frame-accurate export: decode original media → composite each frame with
 * the shared renderer (same as preview) → encode with WebCodecs → mux with
 * Mediabunny. Never substitutes the source recording for the output.
 */
import { outputDuration, outputToSource } from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';
import { createRenderModel, renderFrame, type RenderSources } from '@screenflow/video-engine';
import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  StreamTarget,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type Quality,
  type StreamTargetChunk,
  type VideoCodec,
  type WrappedCanvas,
} from 'mediabunny';
import type { ProjectRecord } from '../storage/db';
import { getAsset, getMediaFile } from '../storage/projects';
import { HighPass, computeEnhanceCurves, type EnhanceCurves } from '../audio/enhance';
import { analyzeAudio } from '../analysis/media-analysis';
import { sfxEvents, synthSfx } from '../audio/sfx';
import { loadExtraSources, personMatter } from '../vision/render-extras';
import { SourceFrames, type SourceFrame } from '../media/source-frames';
import {
  MIX_RATE,
  MusicReader,
  PeakLimiter,
  TrackAudioReader,
  mixBlock,
  speechDuckCurve,
  toAudioBuffer,
  type ClipDuck,
  type MixTrack,
} from './audio-mix';

export type ExportFormat = 'mp4' | 'webm';
export type ExportResolution = 'project' | '720p' | '1080p' | '1440p' | '2160p';
export type ExportQuality = 'low' | 'medium' | 'high' | 'very-high';

export interface ExportOptions {
  format: ExportFormat;
  resolution: ExportResolution;
  fps: 24 | 25 | 30 | 60;
  quality: ExportQuality;
  /** Stream to a user-chosen file (constant memory). Otherwise buffered in memory. */
  writable?: WritableStream<StreamTargetChunk>;
  signal?: AbortSignal;
  onProgress?: (p: ExportProgress) => void;
}

export interface ExportProgress {
  phase: 'preparing' | 'rendering' | 'finalizing';
  frame: number;
  totalFrames: number;
  fraction: number;
  etaSec: number | null;
}

export interface ExportPlan {
  width: number;
  height: number;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec | null;
  container: ExportFormat;
  mimeType: string;
  fallbackNote: string | null;
}

export interface ExportResult extends ExportPlan {
  blob: Blob | null;
  bytes: number;
  durationMs: number;
  fps: number;
  frames: number;
  elapsedMs: number;
}

const QUALITY: Record<ExportQuality, Quality> = {
  low: QUALITY_LOW,
  medium: QUALITY_MEDIUM,
  high: QUALITY_HIGH,
  'very-high': QUALITY_VERY_HIGH,
};
const RES: Record<Exclude<ExportResolution, 'project'>, number> = {
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
};

export function outputSize(
  edit: ProjectEdit,
  resolution: ExportResolution,
): { width: number; height: number } {
  const { width, height } = edit.output;
  if (resolution === 'project') return { width, height };
  const shorter = Math.min(width, height);
  const s = RES[resolution] / shorter;
  const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);
  return { width: even(width * s), height: even(height * s) };
}

/** Pick codecs the browser can actually encode; fall back honestly. */
export async function planExport(
  edit: ProjectEdit,
  opts: Pick<ExportOptions, 'format' | 'resolution' | 'fps' | 'quality'>,
  hasAudio: boolean,
): Promise<ExportPlan> {
  const { width, height } = outputSize(edit, opts.resolution);
  const enc = { width, height, bitrate: QUALITY[opts.quality], frameRate: opts.fps };
  const tryVideo = async (codecs: VideoCodec[]) => {
    for (const c of codecs) if (await canEncodeVideo(c, enc)) return c;
    return null;
  };
  const tryAudio = async (codecs: AudioCodec[]) => {
    for (const c of codecs)
      if (await canEncodeAudio(c, { numberOfChannels: 2, sampleRate: MIX_RATE })) return c;
    return null;
  };
  let container = opts.format;
  let fallbackNote: string | null = null;
  let videoCodec =
    container === 'mp4'
      ? await tryVideo(['avc', 'hevc', 'av1'])
      : await tryVideo(['vp9', 'vp8', 'av1']);
  if (!videoCodec && container === 'mp4') {
    videoCodec = await tryVideo(['vp9', 'vp8']);
    if (videoCodec) {
      container = 'webm';
      fallbackNote = `MP4 (H.264) encoding at ${width}×${height} is not supported by this browser; exporting WebM instead.`;
    }
  }
  if (!videoCodec)
    throw new Error(
      `This browser cannot encode video at ${width}×${height} ${opts.fps} fps. Try a lower resolution or Chrome/Edge.`,
    );
  let audioCodec: AudioCodec | null = null;
  if (hasAudio) {
    audioCodec =
      container === 'mp4' ? await tryAudio(['aac', 'opus']) : await tryAudio(['opus', 'vorbis']);
    if (!audioCodec)
      fallbackNote = `${fallbackNote ? `${fallbackNote} ` : ''}No supported audio encoder; the export will be silent.`;
  }
  return {
    width,
    height,
    videoCodec,
    audioCodec,
    container,
    mimeType: container === 'mp4' ? 'video/mp4' : 'video/webm',
    fallbackNote,
  };
}

async function videoInput(file: Blob) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('No video track found');
  if (!(await track.canDecode()))
    throw new Error(`This browser cannot decode the recording's ${track.codec ?? 'video'} codec`);
  const first = await track.getFirstTimestamp();
  return { input, track, first, sink: new CanvasSink(track, { poolSize: 3 }) };
}

/** Lazily pulls decoded frames for a monotonic-ish list of timestamps. */
async function* frameStream(
  sink: CanvasSink,
  timestamps: number[],
): AsyncGenerator<WrappedCanvas | null> {
  yield* sink.canvasesAtTimestamps(timestamps);
}

export async function exportVideo(
  project: ProjectRecord,
  edit: ProjectEdit,
  opts: ExportOptions,
): Promise<ExportResult> {
  const started = performance.now();
  const report = (p: ExportProgress) => opts.onProgress?.(p);
  report({ phase: 'preparing', frame: 0, totalFrames: 0, fraction: 0, etaSec: null });

  const tracks = project.manifest.tracks;
  const screenTrack = tracks.find((t) => t.kind === 'screen');
  if (!screenTrack) throw new Error('No screen track');
  const totalMs = outputDuration(edit.clips);
  if (totalMs <= 0) throw new Error('The timeline is empty');

  // ---------- audio sources
  const mixTracks: MixTrack[] = [];
  const micTrack = tracks.find((t) => t.kind === 'microphone');
  const sysTrack = tracks.find((t) => t.kind === 'system-audio');
  const voiceTrack = micTrack ?? (hasEmbeddedAudio(screenTrack) ? screenTrack : undefined);
  const enhance = edit.audio.enhance;
  // Voice analysis drives leveling, noise gating and music ducking.
  let curves: EnhanceCurves | null = null;
  const voiceOffset = voiceTrack ? voiceTrack.offsetMs - screenTrack.offsetMs : 0;
  const needsVoiceAnalysis =
    enhance.voiceLeveling || enhance.noiseReduction || (enhance.ducking && !!edit.audio.music);
  if (voiceTrack && needsVoiceAnalysis) {
    const vf = await getMediaFile(project, voiceTrack.file);
    const analysis = vf ? await analyzeAudio(vf, 20).catch(() => null) : null;
    if (analysis) curves = computeEnhanceCurves(analysis, enhance);
  }
  for (const [t, settings, isVoice] of [
    [voiceTrack, edit.audio.microphone, true],
    [sysTrack, edit.audio.systemAudio, false],
  ] as const) {
    if (!t || settings.muted) continue;
    const f = await getMediaFile(project, t.file);
    const reader = f ? await TrackAudioReader.open(f, t.offsetMs - screenTrack.offsetMs) : null;
    if (!reader) continue;
    const voice =
      isVoice && curves && (enhance.voiceLeveling || enhance.noiseReduction)
        ? {
            curves,
            enhance,
            hp: enhance.noiseReduction
              ? [new HighPass(80, MIX_RATE), new HighPass(80, MIX_RATE)]
              : null,
            offsetMs: voiceOffset,
          }
        : null;
    mixTracks.push({ reader, settings, voice, range: { start: 0, end: project.durationMs + 500 } });
  }
  // Extra video clips bring their own sound, heard only while they are on screen.
  for (const x of edit.extras ?? []) {
    if (x.kind !== 'video' || !x.hasAudio || x.volume <= 0 || !x.assetId) continue;
    const a = await getAsset(x.assetId);
    const reader = a ? await TrackAudioReader.open(a.file, x.start) : null;
    if (reader)
      mixTracks.push({
        reader,
        settings: { volume: x.volume, muted: false, fadeInMs: 0, fadeOutMs: 0 },
        range: { start: x.start, end: x.start + x.durationMs },
      });
  }
  let music: Parameters<typeof mixBlock>[5] = null;
  if (edit.audio.music && !edit.audio.music.settings.muted) {
    const a = await getAsset(edit.audio.music.assetId);
    const r = a ? await MusicReader.open(a.file) : null;
    // Added clips marked as speech (dialogue scenes) duck the music too.
    const clipDucks: ClipDuck[] = [];
    if (r && enhance.ducking)
      for (const x of edit.extras ?? []) {
        if (x.kind !== 'video' || !x.hasAudio || !x.ducksMusic || !x.assetId) continue;
        const xa = await getAsset(x.assetId);
        const xr = xa ? await MusicReader.open(xa.file).catch(() => null) : null;
        if (xr)
          clipDucks.push({
            start: x.start,
            end: x.start + x.durationMs,
            fn: speechDuckCurve(xr.data[0]!, MIX_RATE, enhance.duckingDb),
          });
      }
    if (r)
      music = {
        reader: r,
        settings: edit.audio.music.settings,
        duck:
          enhance.ducking && curves
            ? { curves, db: enhance.duckingDb, offsetMs: voiceOffset }
            : null,
        clipDucks,
      };
  }
  const sfxEv = sfxEvents(edit);
  const sfx = sfxEv.length
    ? {
        events: sfxEv,
        buffers: {
          pop: synthSfx('pop', MIX_RATE),
          whoosh: synthSfx('whoosh', MIX_RATE),
          click: synthSfx('click', MIX_RATE),
        },
        volume: edit.audio.sfx.volume,
      }
    : null;
  let voiceover: Parameters<typeof mixBlock>[7] = null;
  if (edit.audio.voiceover && !edit.audio.voiceover.settings.muted) {
    const a = await getAsset(edit.audio.voiceover.assetId);
    const r = a ? await MusicReader.open(a.file) : null;
    if (r)
      voiceover = {
        reader: r,
        settings: edit.audio.voiceover.settings,
        duck: enhance.ducking ? speechDuckCurve(r.data[0]!, MIX_RATE, enhance.duckingDb) : null,
      };
  }
  const hasAudio = mixTracks.length > 0 || music !== null || sfx !== null || voiceover !== null;

  const plan = await planExport(edit, opts, hasAudio);
  const fps = opts.fps;
  const totalFrames = Math.max(1, Math.round((totalMs / 1000) * fps));

  // ---------- video sources
  const sourceFrames = await SourceFrames.open(project, edit, 3);
  const camTrack = tracks.find((t) => t.kind === 'webcam');
  let cam: Awaited<ReturnType<typeof videoInput>> | null = null;
  if (camTrack && edit.webcam.enabled) {
    const f = await getMediaFile(project, camTrack.file);
    if (f) cam = await videoInput(f).catch(() => null);
  }
  const camOffset = camTrack ? camTrack.offsetMs - screenTrack.offsetMs : 0;

  let bg: Partial<RenderSources> = {};
  if (edit.frame.background.kind === 'image' && edit.frame.background.imageAssetId) {
    const a = await getAsset(edit.frame.background.imageAssetId);
    if (a) {
      const bmp = await createImageBitmap(a.file);
      bg = {
        backgroundImage: bmp,
        backgroundImageWidth: bmp.width,
        backgroundImageHeight: bmp.height,
      };
    }
  }

  // Image cards, person background, on-device person matte (MediaPipe).
  const extras = await loadExtraSources(edit);
  const matteFor = await personMatter(edit);

  // ---------- output
  const canvas = new OffscreenCanvas(plan.width, plan.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not create a 2D canvas for rendering');
  const format =
    plan.container === 'mp4'
      ? new Mp4OutputFormat({ fastStart: opts.writable ? false : 'in-memory' })
      : new WebMOutputFormat();
  const bufferTarget = opts.writable ? null : new BufferTarget();
  const output = new Output({
    format,
    target: opts.writable ? new StreamTarget(opts.writable) : bufferTarget!,
  });
  const videoSource = new CanvasSource(canvas, {
    codec: plan.videoCodec,
    bitrate: QUALITY[opts.quality],
    keyFrameInterval: 2,
  });
  output.addVideoTrack(videoSource, { frameRate: fps });
  const audioSource = plan.audioCodec
    ? new AudioBufferSource({ codec: plan.audioCodec, bitrate: 160_000 })
    : null;
  if (audioSource) output.addAudioTrack(audioSource);
  await output.start();

  const model = createRenderModel(edit, project.events, project.durationMs);
  const sourceTimes = Array.from(
    { length: totalFrames },
    (_, i) => outputToSource((i * 1000) / fps, edit.clips)?.source ?? 0,
  );
  const screenFrames = sourceFrames.frames(sourceTimes);
  const camFrames = cam
    ? frameStream(
        cam.sink,
        sourceTimes.map((t) => Math.max(0, (t - camOffset) / 1000) + cam!.first),
      )
    : null;

  const cleanup = () => {
    sourceFrames.dispose();
    cam?.input.dispose();
    for (const t of mixTracks) t.reader.dispose();
  };

  let audioWrittenMs = 0;
  const limiter = new PeakLimiter();
  const writeAudioUntil = async (ms: number) => {
    if (!audioSource) return;
    while (audioWrittenMs < Math.min(ms, totalMs)) {
      const end = Math.min(totalMs, audioWrittenMs + 1000);
      const block = await mixBlock(
        audioWrittenMs,
        end,
        totalMs,
        edit.clips,
        mixTracks,
        music,
        sfx,
        voiceover,
      );
      limiter.process(block);
      await audioSource.add(toAudioBuffer(block));
      audioWrittenMs = end;
    }
  };

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (opts.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      const s: SourceFrame | null = (await screenFrames.next()).value ?? null;
      const onMain = s?.sourceId === 'main';
      const camFrame = camFrames ? ((await camFrames.next()).value ?? null) : null;
      // The webcam and the person matte belong to the main recording only.
      const c = onMain ? camFrame : null;
      const outT = (i * 1000) / fps;
      const sourceT = sourceTimes[i]!;
      renderFrame(
        ctx,
        plan.width,
        plan.height,
        sourceT,
        outT,
        {
          screen: s?.canvas ?? null,
          screenWidth: s?.width ?? sourceFrames.mainSize.width,
          screenHeight: s?.height ?? sourceFrames.mainSize.height,
          scene: s?.scene ?? null,
          webcam: c?.canvas ?? null,
          webcamWidth: c?.canvas.width,
          webcamHeight: c?.canvas.height,
          ...bg,
          ...extras,
          personMask:
            matteFor && onMain && s?.canvas
              ? matteFor(s.canvas as unknown as TexImageSource)
              : null,
        },
        model,
      );
      await videoSource.add(i / fps, 1 / fps);
      if (i % fps === 0) await writeAudioUntil(outT + 1000);
      if (i % 5 === 0 || i === totalFrames - 1) {
        const elapsed = (performance.now() - started) / 1000;
        const frac = (i + 1) / totalFrames;
        report({
          phase: 'rendering',
          frame: i + 1,
          totalFrames,
          fraction: frac,
          etaSec: frac > 0.02 ? (elapsed / frac) * (1 - frac) : null,
        });
      }
    }
    await writeAudioUntil(totalMs);
    report({ phase: 'finalizing', frame: totalFrames, totalFrames, fraction: 1, etaSec: 0 });
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => undefined);
    cleanup();
    throw e;
  }
  cleanup();

  const buffer = bufferTarget?.buffer ?? null;
  const blob = buffer ? new Blob([buffer], { type: plan.mimeType }) : null;
  return {
    ...plan,
    blob,
    bytes: buffer?.byteLength ?? 0,
    durationMs: totalMs,
    fps,
    frames: totalFrames,
    elapsedMs: performance.now() - started,
  };
}

/** Rough output size estimate (bytes) for the UI. */
export function estimateBytes(
  width: number,
  height: number,
  fps: number,
  quality: ExportQuality,
  durationMs: number,
): number {
  const bpp = { low: 0.04, medium: 0.07, high: 0.11, 'very-high': 0.16 }[quality];
  return ((width * height * fps * bpp + 160_000) / 8) * (durationMs / 1000);
}
