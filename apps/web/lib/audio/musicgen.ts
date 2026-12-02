'use client';
/** Main-thread wrapper for the MusicGen worker → WAV blob (mono). */
export type MusicGenProgress =
  | { phase: 'downloading'; fraction: number; file?: string }
  | { phase: 'generating'; device: string };

let worker: Worker | null = null;

export function generateAiMusic(
  prompt: string,
  seconds: number,
  onProgress?: (p: MusicGenProgress) => void,
  signal?: AbortSignal,
): Promise<{ wav: Blob; seconds: number; device: string }> {
  worker ??= new Worker(new URL('./musicgen.worker.ts', import.meta.url), { type: 'module' });
  const w = worker;
  const files = new Map<string, { loaded: number; total: number }>();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      w.terminate();
      worker = null;
      reject(new DOMException('Music generation cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    w.onmessage = (e: MessageEvent) => {
      const m = e.data as Record<string, unknown>;
      if (m.type === 'progress' && m.file && typeof m.total === 'number') {
        files.set(m.file as string, { loaded: (m.loaded as number) ?? 0, total: m.total });
        const tot = [...files.values()].reduce((n, f) => n + f.total, 0);
        const done = [...files.values()].reduce((n, f) => n + f.loaded, 0);
        onProgress?.({
          phase: 'downloading',
          fraction: tot ? done / tot : 0,
          file: m.file as string,
        });
      } else if (m.type === 'status')
        onProgress?.({ phase: 'generating', device: String(m.device) });
      else if (m.type === 'result') {
        signal?.removeEventListener('abort', onAbort);
        const audio = m.audio as Float32Array;
        const rate = m.rate as number;
        resolve({
          wav: monoWav(audio, rate),
          seconds: audio.length / rate,
          device: String(m.device),
        });
      } else if (m.type === 'error') {
        signal?.removeEventListener('abort', onAbort);
        reject(new Error(String(m.message)));
      }
    };
    w.postMessage({ prompt, seconds });
  });
}

function monoWav(samples: Float32Array, rate: number): Blob {
  const n = samples.length;
  const d = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o: number, s: string) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  d.setUint32(4, 36 + n * 2, true);
  w(8, 'WAVEfmt ');
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, 1, true);
  d.setUint32(24, rate, true);
  d.setUint32(28, rate * 2, true);
  d.setUint16(32, 2, true);
  d.setUint16(34, 16, true);
  w(36, 'data');
  d.setUint32(40, n * 2, true);
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? 0.89 / peak : 1;
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]! * g));
    d.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([d.buffer], { type: 'audio/wav' });
}
