'use client';
/**
 * On-device person segmentation with Google MediaPipe (Tasks Vision, selfie
 * segmenter). Runs in the browser on the GPU when available; nothing is
 * uploaded. Model + WASM are served from this app (/mediapipe/…).
 *
 * Produces a matte canvas (alpha = person) for the compositor.
 */
import type { ImageSegmenter } from '@mediapipe/tasks-vision';

const WASM = '/mediapipe/wasm';
const MODEL = '/mediapipe/models/selfie_segmenter.tflite';

type Mode = 'IMAGE' | 'VIDEO';
const segmenters: Partial<Record<Mode, Promise<ImageSegmenter>>> = {};

async function create(mode: Mode): Promise<ImageSegmenter> {
  const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
  const fileset = await FilesetResolver.forVisionTasks(WASM);
  const opts = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: mode,
    outputCategoryMask: false,
    outputConfidenceMasks: true,
  });
  try {
    return await ImageSegmenter.createFromOptions(fileset, opts('GPU'));
  } catch {
    return ImageSegmenter.createFromOptions(fileset, opts('CPU'));
  }
}

export function getSegmenter(mode: Mode): Promise<ImageSegmenter> {
  segmenters[mode] ??= create(mode).catch((e) => {
    delete segmenters[mode];
    throw e;
  });
  return segmenters[mode]!;
}

/** Turns a confidence map into an alpha matte with soft edges. */
export function confidenceToAlpha(
  conf: Float32Array,
  feather: number,
  out: Uint8ClampedArray,
): void {
  // Smoothstep between lo..hi; more feather = wider soft edge.
  const f = Math.max(0, Math.min(1, feather));
  const lo = 0.5 - 0.05 - 0.3 * f;
  const hi = 0.5 + 0.05 + 0.3 * f;
  for (let i = 0; i < conf.length; i++) {
    const x = Math.max(0, Math.min(1, (conf[i]! - lo) / (hi - lo)));
    const a = x * x * (3 - 2 * x);
    out[i * 4] = 255;
    out[i * 4 + 1] = 255;
    out[i * 4 + 2] = 255;
    out[i * 4 + 3] = Math.round(a * 255);
  }
}

export class PersonMatte {
  private canvas: OffscreenCanvas | null = null;
  private image: ImageData | null = null;
  private lastTs = -1;

  /** Matte for a frame (VIDEO mode needs increasing timestamps; IMAGE mode ignores ts). */
  run(
    seg: ImageSegmenter,
    frame: TexImageSource,
    feather: number,
    ts?: number,
  ): OffscreenCanvas | null {
    let res;
    try {
      if (ts !== undefined) {
        const t = Math.max(ts, this.lastTs + 1);
        this.lastTs = t;
        res = seg.segmentForVideo(frame, t);
      } else {
        res = seg.segment(frame);
      }
    } catch {
      return null;
    }
    const masks = res?.confidenceMasks;
    if (!masks?.length) {
      res?.close();
      return null;
    }
    // Single-class models give the person confidence; two-class ones put person last.
    const m = masks[masks.length - 1]!;
    const w = m.width;
    const h = m.height;
    const conf = m.getAsFloat32Array();
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = new OffscreenCanvas(w, h);
      this.image = new ImageData(w, h);
    }
    confidenceToAlpha(conf, feather, this.image!.data);
    res.close();
    this.canvas.getContext('2d')!.putImageData(this.image!, 0, 0);
    return this.canvas;
  }
}
