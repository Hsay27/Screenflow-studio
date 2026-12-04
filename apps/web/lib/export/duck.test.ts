import { describe, expect, it } from 'vitest';
import { clipDuckGain, speechDuckCurve } from './audio-mix';

describe('speechDuckCurve', () => {
  it('ducks music while the voiceover speaks and recovers after', () => {
    const rate = 1000;
    // 0–1 s silence, 1–2 s speech, 2–4 s silence.
    const data = new Float32Array(4000);
    for (let i = 1000; i < 2000; i++) data[i] = Math.sin(i) * 0.5;
    const g = speechDuckCurve(data, rate, 12);
    expect(g(300)).toBeCloseTo(1, 2);
    expect(g(1500)).toBeLessThan(0.35); // −12 dB ≈ 0.25
    expect(g(950)).toBeLessThan(0.9); // look-ahead: starts ducking just before speech
    expect(g(3800)).toBeGreaterThan(0.85); // released
  });
});

describe('clipDuckGain', () => {
  it('ducks music only while a speaking clip plays, by its own speech', () => {
    const rate = 1000;
    const data = new Float32Array(3000);
    for (let i = 500; i < 1500; i++) data[i] = Math.sin(i) * 0.5; // speech 0.5–1.5 s into the clip
    const ducks = [{ start: 20_000, end: 23_000, fn: speechDuckCurve(data, rate, 12) }];
    expect(clipDuckGain(ducks, 5_000)).toBe(1); // the main recording: no clip speaks
    expect(clipDuckGain(ducks, 20_100)).toBeCloseTo(1, 2); // clip playing, silent part
    expect(clipDuckGain(ducks, 21_000)).toBeLessThan(0.35); // clip speaking
    expect(clipDuckGain(ducks, Number.NaN)).toBe(1); // nothing playing (gap)
  });
});
