/// <reference lib="webworker" />
/**
 * Local speech-to-text worker (Whisper via transformers.js). Audio never
 * leaves the device; only the model weights are downloaded (once, cached by
 * the browser) from the Hugging Face hub.
 */
import { env, pipeline } from '@huggingface/transformers';

env.allowLocalModels = false;

type Asr = (
  audio: Float32Array,
  opts: Record<string, unknown>,
) => Promise<{ text: string; chunks?: { text: string; timestamp: [number, number | null] }[] }>;

let current: { model: string; asr: Asr } | null = null;

self.onmessage = async (
  e: MessageEvent<{ audio: Float32Array; model: string; language: string | null }>,
) => {
  const { audio, model, language } = e.data;
  try {
    if (!current || current.model !== model) {
      const hasGpu = 'gpu' in navigator && !!(navigator as unknown as { gpu?: unknown }).gpu;
      const asr = (await pipeline('automatic-speech-recognition', model, {
        device: hasGpu ? 'webgpu' : 'wasm',
        dtype: hasGpu ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
        progress_callback: (p: {
          status: string;
          file?: string;
          progress?: number;
          loaded?: number;
          total?: number;
        }) => {
          self.postMessage({
            type: 'progress',
            status: p.status,
            file: p.file,
            progress: p.progress,
            loaded: p.loaded,
            total: p.total,
          });
        },
      })) as unknown as Asr;
      current = { model, asr };
      self.postMessage({ type: 'ready', device: hasGpu ? 'webgpu' : 'wasm' });
    }
    self.postMessage({ type: 'status', status: 'transcribing' });
    const out = await current.asr(audio, {
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: true,
      ...(language ? { language, task: 'transcribe' } : {}),
    });
    self.postMessage({ type: 'result', text: out.text, chunks: out.chunks ?? [] });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err as Error).message ?? String(err) });
  }
};
