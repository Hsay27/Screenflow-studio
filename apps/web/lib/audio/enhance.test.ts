import { describe, expect, it } from 'vitest';
import { DEFAULT_AUDIO_ENHANCE } from '@screenflow/project-format';
import { HighPass, computeEnhanceCurves, dbToGain, duckGainAt, voiceGainAt } from './enhance';

/** Synthetic analysis: 2 s noise (-60 dB), 2 s quiet speech (-32 dB), 2 s loud speech (-14 dB). */
function analysis() {
  const bucketMs = 50;
  const n = 120;
  const rmsDb = new Float32Array(n);
  for (let i = 0; i < n; i++) rmsDb[i] = i < 40 ? -60 : i < 80 ? -32 : -14;
  return { peaks: new Float32Array(n), rmsDb, bucketMs, durationMs: n * bucketMs };
}

describe('voice enhancement curves', () => {
  it('levels quiet speech up and loud speech down toward the target', () => {
    const c = computeEnhanceCurves(analysis(), {
      ...DEFAULT_AUDIO_ENHANCE,
      voiceLeveling: true,
      targetDb: -20,
    });
    const quiet = 20 * Math.log10(voiceGainAt(c, 3000));
    const loud = 20 * Math.log10(voiceGainAt(c, 5500));
    expect(quiet).toBeGreaterThan(6); // boosted
    expect(loud).toBeLessThan(-3); // attenuated
    expect(c.noiseFloorDb).toBeCloseTo(-60);
  });

  it('gates noise-only regions and leaves speech open', () => {
    const c = computeEnhanceCurves(analysis(), {
      ...DEFAULT_AUDIO_ENHANCE,
      noiseReduction: true,
      noiseReductionDb: 18,
    });
    expect(20 * Math.log10(voiceGainAt(c, 1500))).toBeLessThan(-15);
    expect(20 * Math.log10(voiceGainAt(c, 3500))).toBeGreaterThan(-1);
  });

  it('is neutral when disabled', () => {
    const c = computeEnhanceCurves(analysis(), {
      ...DEFAULT_AUDIO_ENHANCE,
      voiceLeveling: false,
      noiseReduction: false,
    });
    expect(voiceGainAt(c, 1000)).toBeCloseTo(1);
    expect(voiceGainAt(c, 5000)).toBeCloseTo(1);
  });

  it('ducks music only while speaking', () => {
    const c = computeEnhanceCurves(analysis(), DEFAULT_AUDIO_ENHANCE);
    expect(duckGainAt(c, 1500, 12)).toBeCloseTo(1, 2);
    expect(duckGainAt(c, 5000, 12)).toBeCloseTo(dbToGain(-12), 2);
  });
});

describe('HighPass', () => {
  it('removes DC / low rumble and passes speech-band tones', () => {
    const rate = 48000;
    const rms = (f: number) => {
      const hp = new HighPass(80, rate);
      const buf = new Float32Array(rate);
      for (let i = 0; i < buf.length; i++) buf[i] = Math.sin((2 * Math.PI * f * i) / rate);
      hp.process(buf);
      let s = 0;
      for (let i = rate / 2; i < rate; i++) s += buf[i]! * buf[i]!;
      return Math.sqrt(s / (rate / 2));
    };
    expect(rms(20)).toBeLessThan(0.1); // 20 Hz rumble strongly attenuated
    expect(rms(1000)).toBeGreaterThan(0.69); // 1 kHz ≈ unchanged (0.707)
  });
});
