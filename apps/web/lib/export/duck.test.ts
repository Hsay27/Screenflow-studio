import { describe, expect, it } from 'vitest';
import { speechDuckCurve } from './audio-mix';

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
