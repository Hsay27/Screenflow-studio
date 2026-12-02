/**
 * Voice enhancement DSP (deterministic, measured from the decoded audio):
 * - voice leveling: slow automatic gain toward a target speech RMS (dBFS)
 * - noise reduction: 80 Hz high-pass + adaptive downward gate below the
 *   measured noise floor (classic DSP, not ML denoising)
 * - music ducking: voice-activity curve used to lower background music
 * Curves are indexed by SOURCE time of the voice track.
 */
import type { AudioEnhance } from '@screenflow/project-format';
import type { AudioAnalysis } from '../analysis/media-analysis';

export interface EnhanceCurves {
  bucketMs: number;
  /** Leveling gain in dB per bucket. */
  levelDb: Float32Array;
  /** Gate gain in dB per bucket (0 or negative). */
  gateDb: Float32Array;
  /** Smoothed voice activity 0..1 per bucket. */
  voice: Float32Array;
  noiseFloorDb: number;
  speechDb: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const dbToGain = (db: number) => Math.pow(10, db / 20);

function percentile(values: number[], p: number): number {
  if (values.length === 0) return -120;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]!;
}

export function computeEnhanceCurves(a: AudioAnalysis, enhance: AudioEnhance): EnhanceCurves {
  const n = a.rmsDb.length;
  const finite = Array.from(a.rmsDb).filter((v) => v > -110);
  const noiseFloorDb = percentile(finite, 0.1);
  const speechThr = Math.max(noiseFloorDb + 10, -55);
  const speech = new Uint8Array(n);
  for (let i = 0; i < n; i++) speech[i] = a.rmsDb[i]! > speechThr ? 1 : 0;
  const speechVals = finite.filter((v) => v > speechThr);
  const speechDb = speechVals.length ? percentile(speechVals, 0.5) : -120;

  // Leveling: windowed mean of speech loudness (±600 ms), held through pauses.
  const levelDb = new Float32Array(n);
  const win = Math.max(1, Math.round(600 / a.bucketMs));
  let last = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) {
      if (speech[j]) {
        sum += a.rmsDb[j]!;
        cnt++;
      }
    }
    if (cnt > 0) last = clamp(enhance.targetDb - sum / cnt, -6, 12);
    levelDb[i] = enhance.voiceLeveling ? last : 0;
  }
  // Smooth the leveling curve (avoid pumping).
  smoothInPlace(levelDb, Math.round(300 / a.bucketMs));

  // Gate: attenuate buckets near the noise floor; fast attack, slow release.
  const gateDb = new Float32Array(n);
  if (enhance.noiseReduction) {
    const open = noiseFloorDb + 6;
    const attack = 1 - Math.exp(-a.bucketMs / 15);
    const release = 1 - Math.exp(-a.bucketMs / 120);
    let g = 0;
    for (let i = 0; i < n; i++) {
      const target = a.rmsDb[i]! > open ? 0 : -enhance.noiseReductionDb;
      g += (target - g) * (target > g ? attack : release);
      gateDb[i] = g;
    }
  }

  // Voice activity for ducking (attack 100 ms, release 500 ms).
  const voice = new Float32Array(n);
  const va = 1 - Math.exp(-a.bucketMs / 100);
  const vr = 1 - Math.exp(-a.bucketMs / 500);
  let v = 0;
  for (let i = 0; i < n; i++) {
    const target = speech[i]! ? 1 : 0;
    v += (target - v) * (target > v ? va : vr);
    voice[i] = v;
  }
  return { bucketMs: a.bucketMs, levelDb, gateDb, voice, noiseFloorDb, speechDb };
}

function smoothInPlace(arr: Float32Array, radius: number): void {
  if (radius <= 0) return;
  const src = Float32Array.from(arr);
  for (let i = 0; i < arr.length; i++) {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(arr.length - 1, i + radius); j++) {
      s += src[j]!;
      c++;
    }
    arr[i] = s / c;
  }
}

function sample(arr: Float32Array, bucketMs: number, ms: number): number {
  if (arr.length === 0) return 0;
  const f = ms / bucketMs;
  if (f <= 0) return arr[0]!;
  const i = Math.floor(f);
  if (i >= arr.length - 1) return arr[arr.length - 1]!;
  return arr[i]! + (arr[i + 1]! - arr[i]!) * (f - i);
}

/** Linear voice gain (leveling × gate) at a source time. */
export function voiceGainAt(c: EnhanceCurves, sourceMs: number): number {
  return dbToGain(sample(c.levelDb, c.bucketMs, sourceMs) + sample(c.gateDb, c.bucketMs, sourceMs));
}

/** Music gain multiplier from ducking at a source time. */
export function duckGainAt(c: EnhanceCurves, sourceMs: number, duckingDb: number): number {
  const v = sample(c.voice, c.bucketMs, sourceMs);
  return 1 - v * (1 - dbToGain(-duckingDb));
}

/** RBJ high-pass biquad (stateful, one per channel). */
export class HighPass {
  private b0: number;
  private b1: number;
  private b2: number;
  private a1: number;
  private a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(freq: number, sampleRate: number, q = Math.SQRT1_2) {
    const w0 = (2 * Math.PI * freq) / sampleRate;
    const alpha = Math.sin(w0) / (2 * q);
    const cos = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = (1 + cos) / 2 / a0;
    this.b1 = -(1 + cos) / a0;
    this.b2 = (1 + cos) / 2 / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  process(buf: Float32Array): void {
    for (let i = 0; i < buf.length; i++) {
      const x = buf[i]!;
      const y =
        this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1;
      this.x1 = x;
      this.y2 = this.y1;
      this.y1 = y;
      buf[i] = y;
    }
  }
}
