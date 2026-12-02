/// <reference lib="webworker" />
/**
 * Text-to-music on this device with Meta's MusicGen (small) via
 * transformers.js. Only the model weights are downloaded (once, cached by the
 * browser) from the Hugging Face hub; prompts and audio stay local.
 */
import { AutoTokenizer, MusicgenForConditionalGeneration, env } from '@huggingface/transformers';

env.allowLocalModels = false;
const MODEL = 'Xenova/musicgen-small';

type Gen = {
  tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>;
  model: MusicgenForConditionalGeneration;
  device: string;
};
let current: Gen | null = null;

self.onmessage = async (e: MessageEvent<{ prompt: string; seconds: number }>) => {
  const { prompt, seconds } = e.data;
  try {
    if (!current) {
      const hasGpu = 'gpu' in navigator && !!(navigator as unknown as { gpu?: unknown }).gpu;
      const progress_callback = (p: {
        status: string;
        file?: string;
        loaded?: number;
        total?: number;
      }) =>
        self.postMessage({
          type: 'progress',
          status: p.status,
          file: p.file,
          loaded: p.loaded,
          total: p.total,
        });
      const tokenizer = await AutoTokenizer.from_pretrained(MODEL, { progress_callback });
      const model = (await MusicgenForConditionalGeneration.from_pretrained(MODEL, {
        device: hasGpu ? 'webgpu' : 'wasm',
        dtype: { text_encoder: 'q8', decoder_model_merged: 'q8', encodec_decode: 'fp32' },
        progress_callback,
      })) as MusicgenForConditionalGeneration;
      current = { tokenizer, model, device: hasGpu ? 'webgpu' : 'wasm' };
    }
    self.postMessage({ type: 'status', status: 'generating', device: current.device });
    const inputs = current.tokenizer(prompt);
    // MusicGen produces ~50 audio tokens per second.
    const tokens = Math.max(100, Math.min(1500, Math.round(seconds * 50)));
    const out = (await current.model.generate({
      ...inputs,
      max_new_tokens: tokens,
      do_sample: true,
      guidance_scale: 3,
    })) as unknown as { data: Float32Array };
    const rate =
      (current.model.config as unknown as { audio_encoder?: { sampling_rate?: number } })
        .audio_encoder?.sampling_rate ?? 32000;
    const audio = out.data;
    self.postMessage({ type: 'result', audio, rate, device: current.device }, [audio.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: (err as Error).message ?? String(err) });
  }
};
