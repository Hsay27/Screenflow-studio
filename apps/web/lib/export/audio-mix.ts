/**
 * Offline audio mixing for export. Decodes only the source ranges needed for
 * each output block (constant memory), applies per-track volume/mute/fades,
 * follows timeline cuts, and sums tracks into 48 kHz stereo blocks.
 */
import { clipOutLen, clipSpeed, outputToSource } from '@screenflow/edit-engine';
import type { AudioEnhance, AudioTrackSettings, Clip } from '@screenflow/project-format';
import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';
import type { HighPass } from '../audio/enhance';
import { duckGainAt, voiceGainAt, type EnhanceCurves } from '../audio/enhance';
import { mixSfx, type SfxEvent, type SfxKind } from '../audio/sfx';

export const MIX_RATE = 48_000;
export const MIX_CHANNELS = 2;

export function fadeGainAt(t: number, total: number, s: AudioTrackSettings): number {
  if (s.muted) return 0;
  let g = s.volume;
  if (s.fadeInMs > 0 && t < s.fadeInMs) g *= t / s.fadeInMs;
  if (s.fadeOutMs > 0 && t > total - s.fadeOutMs) g *= Math.max(0, (total - t) / s.fadeOutMs);
  return Math.max(0, g);
}

/** Split an OUTPUT range into contiguous SOURCE segments according to clips. */
export function sourceSegments(
  outStart: number,
  outEnd: number,
  clips: readonly Clip[],
): { outStart: number; srcStart: number; len: number }[] {
  const segs: { outStart: number; srcStart: number; len: number }[] = [];
  let acc = 0;
  for (const c of clips) {
    const len = clipOutLen(c);
    const s = Math.max(outStart, acc);
    const e = Math.min(outEnd, acc + len);
    // Source audio is muted on speed-changed clips (like every editor's speed ramp).
    if (e > s && clipSpeed(c) === 1)
      segs.push({ outStart: s, srcStart: c.start + (s - acc), len: e - s });
    acc += len;
  }
  return segs;
}

/** Reads decoded PCM for arbitrary source ranges of one audio file. */
export class TrackAudioReader {
  private constructor(
    private readonly input: Input,
    private readonly sink: AudioBufferSink,
    private readonly firstTs: number,
    /** Track offset (ms) relative to the screen track origin. */
    private readonly offsetMs: number,
  ) {}

  static async open(file: Blob, offsetMs: number): Promise<TrackAudioReader | null> {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) {
      input.dispose();
      return null;
    }
    const first = await track.getFirstTimestamp();
    return new TrackAudioReader(input, new AudioBufferSink(track), first, offsetMs);
  }

  /**
   * Add (mix) the source range [srcStartMs, srcStartMs+lenMs) into `out`
   * starting at sample `outOffset`, multiplied by gain(outputMs).
   */
  async mixInto(
    out: Float32Array[],
    outOffset: number,
    srcStartMs: number,
    lenMs: number,
    gainAt: (sampleIndexInBlock: number) => number,
  ): Promise<void> {
    const t0 = (srcStartMs - this.offsetMs) / 1000 + this.firstTs;
    const t1 = t0 + lenMs / 1000;
    const nOut = Math.round((lenMs / 1000) * MIX_RATE);
    if (t1 <= 0) return;
    for await (const wrapped of this.sink.buffers(Math.max(0, t0 - 0.05), t1 + 0.05)) {
      const buf = wrapped.buffer;
      const rate = buf.sampleRate;
      const chans = [0, 1].map((c) => buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)));
      for (let i = 0; i < nOut; i++) {
        const tt = t0 + i / MIX_RATE; // seconds in track time
        const local = (tt - wrapped.timestamp) * rate;
        if (local < 0 || local >= buf.length - 1) continue;
        const i0 = Math.floor(local);
        const f = local - i0;
        const g = gainAt(outOffset + i);
        if (g === 0) continue;
        for (let c = 0; c < MIX_CHANNELS; c++) {
          const d = chans[c]!;
          out[c]![outOffset + i]! += (d[i0]! + (d[i0 + 1]! - d[i0]!) * f) * g;
        }
      }
    }
  }

  dispose(): void {
    this.input.dispose();
  }
}

/** Fully decoded looping music (small files), resampled to MIX_RATE. */
export class MusicReader {
  private constructor(readonly data: Float32Array[]) {}

  static async open(file: Blob): Promise<MusicReader | null> {
    try {
      const ac = new OfflineAudioContext(MIX_CHANNELS, 1, MIX_RATE);
      const buf = await ac.decodeAudioData(await file.arrayBuffer());
      const data = [0, 1].map((c) => buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)));
      return new MusicReader(data);
    } catch {
      return null;
    }
  }

  mixInto(
    out: Float32Array[],
    outStartMs: number,
    n: number,
    gainAt: (i: number) => number,
    loop = true,
  ): void {
    const len = this.data[0]!.length;
    if (len === 0) return;
    const start = Math.round((outStartMs / 1000) * MIX_RATE);
    for (let i = 0; i < n; i++) {
      if (!loop && start + i >= len) break;
      const g = gainAt(i);
      if (g === 0) continue;
      const j = loop ? (start + i) % len : start + i;
      for (let c = 0; c < MIX_CHANNELS; c++) out[c]![i]! += this.data[c]![j]! * g;
    }
  }
}

/**
 * Gain curve (OUTPUT ms → 0..1) that ducks other audio while `data` is
 * speaking: 20 ms analysis, ~60 ms look-ahead, fast attack, ~400 ms release.
 */
export function speechDuckCurve(
  data: Float32Array,
  rate: number,
  db: number,
): (outMs: number) => number {
  const step = Math.max(1, Math.round(rate * 0.02));
  const nB = Math.ceil(data.length / step);
  const env = new Float32Array(nB);
  let e = 0;
  for (let b = 0; b < nB; b++) {
    let sum = 0;
    const s0 = b * step;
    const s1 = Math.min(data.length, s0 + step);
    for (let i = s0; i < s1; i++) sum += data[i]! * data[i]!;
    const active = Math.sqrt(sum / Math.max(1, s1 - s0)) > 0.02 ? 1 : 0;
    e += (active > e ? 0.4 : 0.05) * (active - e);
    env[b] = e;
  }
  const low = Math.pow(10, -Math.abs(db) / 20);
  return (outMs) => {
    const b = Math.floor(outMs / 20) + 3;
    const v = b >= 0 && b < nB ? env[b]! : 0;
    return 1 - (1 - low) * v;
  };
}

/** Speech in an added clip: SOURCE range and a gain curve over its own time. */
export interface ClipDuck {
  start: number;
  end: number;
  fn: (ms: number) => number;
}

/** Music gain at a SOURCE time from the speaking clip playing there (1 elsewhere). */
export function clipDuckGain(ducks: readonly ClipDuck[], sourceMs: number): number {
  if (Number.isNaN(sourceMs)) return 1;
  for (const d of ducks)
    if (sourceMs >= d.start && sourceMs < d.end) return d.fn(sourceMs - d.start);
  return 1;
}

export interface VoiceProcessing {
  curves: EnhanceCurves;
  enhance: AudioEnhance;
  /** Per-channel high-pass state (persists across blocks). */
  hp: HighPass[] | null;
  /** Voice track offset (ms) relative to the screen source timeline. */
  offsetMs: number;
}

export interface MixTrack {
  reader: TrackAudioReader;
  settings: AudioTrackSettings;
  /** Voice enhancement (leveling / noise reduction) for this track. */
  voice?: VoiceProcessing | null;
  /**
   * SOURCE range this track's sound belongs to. The main recording's audio
   * must not leak into an extra clip (and the other way round).
   */
  range?: { start: number; end: number };
}

const inRange = (
  seg: { srcStart: number; len: number },
  range: { start: number; end: number } | undefined,
): boolean => !range || (seg.srcStart < range.end && seg.srcStart + seg.len > range.start);

/** Produce one mixed block for OUTPUT range [outStart, outEnd). */
export async function mixBlock(
  outStart: number,
  outEnd: number,
  totalMs: number,
  clips: readonly Clip[],
  tracks: readonly MixTrack[],
  music: {
    reader: MusicReader;
    settings: AudioTrackSettings;
    duck: { curves: EnhanceCurves; db: number; offsetMs: number } | null;
    /**
     * Added clips whose own sound is speech: while one plays, music ducks
     * under it. fn takes ms from the clip's start (its SOURCE start).
     */
    clipDucks?: readonly ClipDuck[];
  } | null,
  sfx: {
    events: readonly SfxEvent[];
    buffers: Record<SfxKind, Float32Array>;
    volume: number;
  } | null = null,
  voiceover: {
    reader: MusicReader;
    settings: AudioTrackSettings;
    /** Duck music while the voiceover speaks (OUTPUT ms → gain). */
    duck: ((outMs: number) => number) | null;
  } | null = null,
): Promise<Float32Array[]> {
  const n = Math.max(1, Math.round(((outEnd - outStart) / 1000) * MIX_RATE));
  const out = [new Float32Array(n), new Float32Array(n)];
  // Source time for every output sample (NaN where nothing plays).
  const srcTime = new Float64Array(n).fill(Number.NaN);
  const segs = sourceSegments(outStart, outEnd, clips);
  for (const seg of segs) {
    const offset = Math.round(((seg.outStart - outStart) / 1000) * MIX_RATE);
    const len = Math.round((seg.len / 1000) * MIX_RATE);
    for (let i = 0; i < len && offset + i < n; i++)
      srcTime[offset + i] = seg.srcStart + (i / MIX_RATE) * 1000;
  }
  const fade = (s: AudioTrackSettings) => (i: number) =>
    fadeGainAt(outStart + (i / MIX_RATE) * 1000, totalMs, s);

  for (const tr of tracks) {
    if (!tr.voice) {
      for (const seg of segs) {
        if (!inRange(seg, tr.range)) continue;
        const offset = Math.round(((seg.outStart - outStart) / 1000) * MIX_RATE);
        await tr.reader.mixInto(out, offset, seg.srcStart, seg.len, fade(tr.settings));
      }
      continue;
    }
    // Voice path: decode into a scratch buffer, filter, apply curves, then sum.
    const tmp = [new Float32Array(n), new Float32Array(n)];
    for (const seg of segs) {
      if (!inRange(seg, tr.range)) continue;
      const offset = Math.round(((seg.outStart - outStart) / 1000) * MIX_RATE);
      await tr.reader.mixInto(tmp, offset, seg.srcStart, seg.len, () => 1);
    }
    if (tr.voice.hp) tmp.forEach((ch, c) => tr.voice!.hp![c]!.process(ch));
    const f = fade(tr.settings);
    for (let i = 0; i < n; i++) {
      const st = srcTime[i]!;
      if (Number.isNaN(st)) continue;
      const g = f(i) * voiceGainAt(tr.voice.curves, st - tr.voice.offsetMs);
      out[0]![i]! += tmp[0]![i]! * g;
      out[1]![i]! += tmp[1]![i]! * g;
    }
  }
  if (music) {
    const f = fade(music.settings);
    const duck = music.duck;
    const voDuck = voiceover?.duck ?? null;
    const clipDucks = music.clipDucks ?? [];
    music.reader.mixInto(out, outStart, n, (i) => {
      const st = srcTime[i]!;
      return (
        f(i) *
        (duck && !Number.isNaN(st) ? duckGainAt(duck.curves, st - duck.offsetMs, duck.db) : 1) *
        (voDuck ? voDuck(outStart + (i / MIX_RATE) * 1000) : 1) *
        clipDuckGain(clipDucks, st)
      );
    });
  }
  if (voiceover && !voiceover.settings.muted) {
    const f = fade(voiceover.settings);
    voiceover.reader.mixInto(out, outStart, n, f, false);
  }
  if (sfx && sfx.events.length)
    mixSfx(out, outStart, MIX_RATE, sfx.events, sfx.buffers, sfx.volume);
  return out;
}

/**
 * Brick-wall peak limiter for the final mix (stateful across blocks).
 * Instant attack, smooth release: nothing exceeds the ceiling (default
 * -1 dBFS, the usual delivery target for YouTube/social with AAC headroom),
 * and quiet passages are left untouched (unlike a tanh soft clip, which
 * colours every loud syllable).
 */
export class PeakLimiter {
  private gain = 1;
  private readonly release: number;
  constructor(
    readonly ceiling = 10 ** (-1 / 20),
    releaseMs = 120,
    sampleRate = MIX_RATE,
  ) {
    this.release = 1 - Math.exp(-1 / ((releaseMs / 1000) * sampleRate));
  }
  process(chans: Float32Array[]): void {
    const n = chans[0]?.length ?? 0;
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (const ch of chans) peak = Math.max(peak, Math.abs(ch[i]!));
      const max = peak > this.ceiling ? this.ceiling / peak : 1;
      // release toward unity, but never above what keeps this sample under the ceiling
      this.gain = Math.min(max, this.gain + (1 - this.gain) * this.release);
      for (const ch of chans) ch[i] = ch[i]! * this.gain;
    }
  }
}

export function toAudioBuffer(chans: Float32Array[]): AudioBuffer {
  const b = new AudioBuffer({
    length: chans[0]!.length,
    numberOfChannels: MIX_CHANNELS,
    sampleRate: MIX_RATE,
  });
  chans.forEach((c, i) => b.copyToChannel(c as Float32Array<ArrayBuffer>, i));
  return b;
}

export { outputToSource };
