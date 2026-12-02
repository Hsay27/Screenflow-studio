'use client';
/**
 * Opt-in local transcription. Decodes the voice track in the browser,
 * downmixes + resamples to 16 kHz mono, and runs Whisper in a Web Worker.
 */
import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';

export interface TranscriptSegment {
  /** ms in the voice track's own timeline */
  start: number;
  end: number;
  text: string;
}

export const WHISPER_MODELS = [
  { id: 'onnx-community/whisper-tiny', label: 'Whisper tiny (fastest, ~40 MB download)' },
  { id: 'onnx-community/whisper-base', label: 'Whisper base (better, ~80 MB download)' },
  { id: 'onnx-community/whisper-small', label: 'Whisper small (best, ~250 MB download)' },
] as const;

export type TranscribeProgress =
  | { phase: 'decoding'; fraction: number }
  | { phase: 'downloading'; fraction: number; file?: string }
  | { phase: 'transcribing' };

const RATE = 16_000;

/** Decode any audio-bearing file to 16 kHz mono (box-filtered resampling). */
export async function decodeTo16kMono(
  file: Blob,
  onProgress?: (f: number) => void,
): Promise<Float32Array> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) throw new Error('No decodable audio track');
    const durationS = await input.computeDuration([track]);
    const first = await track.getFirstTimestamp();
    const out = new Float32Array(Math.ceil(durationS * RATE) + RATE);
    const sum = new Float32Array(out.length);
    const cnt = new Uint16Array(out.length);
    for await (const w of new AudioBufferSink(track).buffers()) {
      const b = w.buffer;
      const chans = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
      const t0 = w.timestamp - first;
      for (let i = 0; i < b.length; i++) {
        let v = 0;
        for (const ch of chans) v += ch[i]!;
        v /= chans.length;
        const k = Math.round((t0 + i / b.sampleRate) * RATE);
        if (k >= 0 && k < out.length) {
          sum[k]! += v;
          cnt[k]!++;
        }
      }
      onProgress?.(Math.min(1, (t0 + b.duration) / durationS));
    }
    for (let k = 0; k < out.length; k++) out[k] = cnt[k]! ? sum[k]! / cnt[k]! : 0;
    return out.subarray(0, Math.ceil(durationS * RATE));
  } finally {
    input.dispose();
  }
}

/** Split long Whisper chunks into caption-sized segments. */
export function toCaptionSegments(
  chunks: { text: string; timestamp: [number, number | null] }[],
  totalMs: number,
  maxChars = 84,
): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  for (const c of chunks) {
    const text = c.text.trim();
    if (!text) continue;
    const start = Math.max(0, c.timestamp[0] * 1000);
    const end = Math.min(totalMs, (c.timestamp[1] ?? c.timestamp[0] + 5) * 1000);
    if (end <= start) continue;
    if (text.length <= maxChars) {
      out.push({ start: Math.round(start), end: Math.round(end), text });
      continue;
    }
    // Proportional split by words.
    const words = text.split(/\s+/);
    const parts: string[] = [];
    let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length > maxChars && cur) {
        parts.push(cur);
        cur = w;
      } else cur = (cur + ' ' + w).trim();
    }
    if (cur) parts.push(cur);
    const totalChars = parts.reduce((n, p) => n + p.length, 0);
    let t = start;
    for (const p of parts) {
      const d = ((end - start) * p.length) / totalChars;
      out.push({ start: Math.round(t), end: Math.round(t + d), text: p });
      t += d;
    }
  }
  return out;
}

let worker: Worker | null = null;

export async function transcribe(
  file: Blob,
  opts: {
    model: string;
    language: string | null;
    onProgress?: (p: TranscribeProgress) => void;
    signal?: AbortSignal;
  },
): Promise<{ segments: TranscriptSegment[]; text: string; device: string }> {
  const audio = await decodeTo16kMono(file, (f) =>
    opts.onProgress?.({ phase: 'decoding', fraction: f }),
  );
  const totalMs = (audio.length / RATE) * 1000;
  worker ??= new Worker(new URL('./transcribe.worker.ts', import.meta.url), { type: 'module' });
  const w = worker;
  return new Promise((resolve, reject) => {
    let device = 'wasm';
    const files = new Map<string, { loaded: number; total: number }>();
    const onAbort = () => {
      w.terminate();
      worker = null;
      reject(new DOMException('Transcription cancelled', 'AbortError'));
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    w.onmessage = (e: MessageEvent) => {
      const m = e.data as { type: string; [k: string]: unknown };
      if (m.type === 'progress' && m.file && typeof m.total === 'number') {
        files.set(m.file as string, { loaded: (m.loaded as number) ?? 0, total: m.total });
        const tot = [...files.values()].reduce((n, f) => n + f.total, 0);
        const done = [...files.values()].reduce((n, f) => n + f.loaded, 0);
        opts.onProgress?.({
          phase: 'downloading',
          fraction: tot ? done / tot : 0,
          file: m.file as string,
        });
      } else if (m.type === 'ready') device = m.device as string;
      else if (m.type === 'status') opts.onProgress?.({ phase: 'transcribing' });
      else if (m.type === 'result') {
        opts.signal?.removeEventListener('abort', onAbort);
        const chunks = (m.chunks as { text: string; timestamp: [number, number | null] }[]) ?? [];
        resolve({
          segments: toCaptionSegments(chunks, totalMs),
          text: String(m.text ?? ''),
          device,
        });
      } else if (m.type === 'error') {
        opts.signal?.removeEventListener('abort', onAbort);
        reject(new Error(String(m.message)));
      }
    };
    w.onerror = (e) => reject(new Error(e.message || 'Transcription worker failed'));
    w.postMessage({ audio, model: opts.model, language: opts.language }, [audio.buffer]);
  });
}
