/**
 * Real media analysis in the browser (no uploads):
 * - waveform peaks + silence detection from decoded audio (RMS windows)
 * - frame extraction at exact timestamps, contact sheets
 * - scene-change detection from low-res frame differences
 */
import {
  contentColBounds,
  contentRowBounds,
  unionBounds,
  unionCols,
  type ColBounds,
  type RowBounds,
} from './framing';
import { ALL_FORMATS, AudioBufferSink, BlobSource, CanvasSink, Input } from 'mediabunny';

export interface AudioAnalysis {
  /** Peak (0..1) per bucket of `bucketMs`. */
  peaks: Float32Array;
  /** RMS in dBFS per bucket. */
  rmsDb: Float32Array;
  bucketMs: number;
  durationMs: number;
}

export async function analyzeAudio(
  file: Blob,
  bucketMs = 50,
  signal?: AbortSignal,
): Promise<AudioAnalysis | null> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return null;
    const durationMs = (await input.computeDuration([track])) * 1000;
    const first = await track.getFirstTimestamp();
    const n = Math.max(1, Math.ceil(durationMs / bucketMs));
    const peaks = new Float32Array(n);
    const sumSq = new Float64Array(n);
    const counts = new Uint32Array(n);
    const sink = new AudioBufferSink(track);
    for await (const w of sink.buffers()) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const d = w.buffer.getChannelData(0);
      const rate = w.buffer.sampleRate;
      const t0 = (w.timestamp - first) * 1000;
      for (let i = 0; i < d.length; i++) {
        const b = Math.floor((t0 + (i / rate) * 1000) / bucketMs);
        if (b < 0 || b >= n) continue;
        const v = Math.abs(d[i]!);
        if (v > peaks[b]!) peaks[b] = v;
        sumSq[b]! += v * v;
        counts[b]!++;
      }
    }
    const rmsDb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const rms = counts[i]! ? Math.sqrt(sumSq[i]! / counts[i]!) : 0;
      rmsDb[i] = rms > 0 ? 20 * Math.log10(rms) : -120;
    }
    return { peaks, rmsDb, bucketMs, durationMs };
  } finally {
    input.dispose();
  }
}

export interface SilenceRange {
  start: number;
  end: number;
}

/**
 * Silent ranges (source ms) where RMS stays below `thresholdDb` for at least
 * `minMs`. `padMs` keeps a little breathing room around speech.
 */
export function detectSilence(
  a: AudioAnalysis,
  thresholdDb = -45,
  minMs = 1200,
  padMs = 150,
): SilenceRange[] {
  const out: SilenceRange[] = [];
  let runStart = -1;
  for (let i = 0; i <= a.rmsDb.length; i++) {
    const silent = i < a.rmsDb.length && a.rmsDb[i]! < thresholdDb;
    if (silent && runStart < 0) runStart = i;
    if (!silent && runStart >= 0) {
      const start = runStart * a.bucketMs + padMs;
      const end = Math.min(a.durationMs, i * a.bucketMs) - padMs;
      if (end - start >= minMs - 2 * padMs && end > start)
        out.push({ start: Math.round(start), end: Math.round(end) });
      runStart = -1;
    }
  }
  return out;
}

// ------------------------------------------------------------------ video

export interface VideoProbe {
  durationMs: number;
  width: number;
  height: number;
  codec: string | null;
  frameRate: number | null;
  hasAudio: boolean;
}

export async function probeVideo(file: Blob): Promise<VideoProbe | null> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const t = await input.getPrimaryVideoTrack();
    if (!t) return null;
    const stats = await t.computePacketStats(200).catch(() => null);
    return {
      durationMs: (await input.computeDuration()) * 1000,
      width: t.displayWidth,
      height: t.displayHeight,
      codec: t.codec,
      frameRate: stats?.averagePacketRate ?? null,
      hasAudio: !!(await input.getPrimaryAudioTrack().catch(() => null)),
    };
  } finally {
    input.dispose();
  }
}

export interface ExtractedFrame {
  t: number;
  dataUrl: string;
  width: number;
  height: number;
}

async function canvasToJpeg(
  c: OffscreenCanvas | HTMLCanvasElement,
  quality: number,
): Promise<string> {
  const blob =
    c instanceof OffscreenCanvas
      ? await c.convertToBlob({ type: 'image/jpeg', quality })
      : await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', quality));
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000)
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(bin)}`;
}

/** Decode frames at exact source timestamps (ms) and encode them as JPEG data URLs. */
export async function extractFrames(
  file: Blob,
  timesMs: number[],
  maxWidth = 960,
  quality = 0.75,
): Promise<ExtractedFrame[]> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return [];
    const first = await track.getFirstTimestamp();
    const scale = Math.min(1, maxWidth / track.displayWidth);
    const width = Math.max(2, Math.round(track.displayWidth * scale));
    const height = Math.max(2, Math.round(track.displayHeight * scale));
    const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 });
    const out: ExtractedFrame[] = [];
    const sorted = [...timesMs].sort((a, b) => a - b);
    let i = 0;
    for await (const w of sink.canvasesAtTimestamps(sorted.map((t) => t / 1000 + first))) {
      const t = sorted[i++]!;
      if (!w) continue;
      out.push({ t, dataUrl: await canvasToJpeg(w.canvas, quality), width, height });
    }
    return out;
  } finally {
    input.dispose();
  }
}

/** A grid of small frames with timestamps burned in, as one JPEG. */
export async function contactSheet(
  file: Blob,
  startMs: number,
  endMs: number,
  count = 12,
  cols = 4,
): Promise<{ dataUrl: string; times: number[] } | null> {
  const n = Math.max(1, Math.min(36, count));
  const times = Array.from({ length: n }, (_, i) =>
    Math.round(startMs + ((endMs - startMs) * (i + 0.5)) / n),
  );
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const first = await track.getFirstTimestamp();
    const cellW = 320;
    const cellH = Math.round((cellW * track.displayHeight) / track.displayWidth);
    const rows = Math.ceil(n / cols);
    const sheet = new OffscreenCanvas(cellW * cols, cellH * rows);
    const ctx = sheet.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    const sink = new CanvasSink(track, { width: cellW, height: cellH, fit: 'fill', poolSize: 1 });
    let i = 0;
    for await (const w of sink.canvasesAtTimestamps(times.map((t) => t / 1000 + first))) {
      const x = (i % cols) * cellW;
      const y = Math.floor(i / cols) * cellH;
      if (w) ctx.drawImage(w.canvas, x, y);
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(x, y, 78, 22);
      ctx.fillStyle = '#fff';
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.fillText(`${(times[i]! / 1000).toFixed(1)}s`, x + 6, y + 16);
      i++;
    }
    return { dataUrl: await canvasToJpeg(sheet, 0.7), times };
  } finally {
    input.dispose();
  }
}

export interface SceneChange {
  t: number;
  score: number;
}

/** Sample frames every `stepMs` at low resolution and report large visual changes. */
export async function detectSceneChanges(
  file: Blob,
  stepMs = 500,
  threshold = 18,
  signal?: AbortSignal,
): Promise<SceneChange[]> {
  const motion = await frameMotion(file, stepMs, signal);
  return motion.filter((m) => m.score >= threshold);
}

/**
 * Mean absolute frame difference (0..255) between consecutive samples taken
 * every `stepMs` at 64×36. `t` is the later sample's source time (ms).
 */
export async function frameMotion(
  file: Blob,
  stepMs = 500,
  signal?: AbortSignal,
): Promise<SceneChange[]> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return [];
    const first = await track.getFirstTimestamp();
    const dur = (await input.computeDuration()) * 1000;
    const times: number[] = [];
    for (let t = 0; t < dur; t += stepMs) times.push(t);
    const sink = new CanvasSink(track, { width: 64, height: 36, fit: 'fill', poolSize: 1 });
    let prev: Uint8ClampedArray | null = null;
    const out: SceneChange[] = [];
    const scratch = new OffscreenCanvas(64, 36);
    const sctx = scratch.getContext('2d', { willReadFrequently: true })!;
    let i = 0;
    for await (const w of sink.canvasesAtTimestamps(times.map((t) => t / 1000 + first))) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const t = times[i++]!;
      if (!w) continue;
      sctx.drawImage(w.canvas, 0, 0);
      const px = sctx.getImageData(0, 0, 64, 36).data;
      if (prev) {
        let sum = 0;
        for (let k = 0; k < px.length; k += 4)
          sum +=
            (Math.abs(px[k]! - prev[k]!) +
              Math.abs(px[k + 1]! - prev[k + 1]!) +
              Math.abs(px[k + 2]! - prev[k + 2]!)) /
            3;
        out.push({ t, score: Math.round((sum / (px.length / 4)) * 10) / 10 });
      }
      prev = new Uint8ClampedArray(px);
    }
    return out;
  } finally {
    input.dispose();
  }
}

/** Ranges (source ms) where the picture barely changes for at least `minMs`. */
export function stillRanges(
  motion: readonly SceneChange[],
  stepMs: number,
  minMs: number,
  threshold = 0.6,
): SilenceRange[] {
  const out: SilenceRange[] = [];
  let runStart = -1;
  for (let i = 0; i <= motion.length; i++) {
    const still = i < motion.length && motion[i]!.score < threshold;
    if (still && runStart < 0) runStart = motion[i]!.t - stepMs;
    if (!still && runStart >= 0) {
      const end = motion[i - 1]!.t;
      if (end - runStart >= minMs) out.push({ start: runStart, end });
      runStart = -1;
    }
  }
  return out;
}

/**
 * Where the on-screen content sits inside the horizontal band [x0, x1] of
 * the recording, over several source times (their union): rows (any content)
 * and columns (strong content only, within those rows).
 */
export async function measureContent(
  file: Blob,
  timesMs: number[],
  x0: number,
  x1: number,
): Promise<{ rows: RowBounds | null; cols: ColBounds | null }> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return { rows: null, cols: null };
    const first = await track.getFirstTimestamp();
    const width = 640;
    const height = Math.max(2, Math.round((width * track.displayHeight) / track.displayWidth));
    const sink = new CanvasSink(track, { width, height, fit: 'fill', poolSize: 1 });
    const scratch = new OffscreenCanvas(width, height);
    const sctx = scratch.getContext('2d', { willReadFrequently: true })!;
    const rows: (RowBounds | null)[] = [];
    const cols: (ColBounds | null)[] = [];
    const sorted = [...timesMs].sort((a, b) => a - b);
    for await (const w of sink.canvasesAtTimestamps(sorted.map((t) => t / 1000 + first))) {
      if (!w) continue;
      sctx.drawImage(w.canvas, 0, 0, width, height);
      const px = sctx.getImageData(0, 0, width, height).data;
      const r = contentRowBounds(px, width, height, x0, x1);
      rows.push(r);
      if (r) cols.push(contentColBounds(px, width, height, x0, x1, r.top, r.bottom));
    }
    return { rows: unionBounds(rows), cols: unionCols(cols) };
  } finally {
    input.dispose();
  }
}
