import { describe, expect, it } from 'vitest';
import { PeakLimiter } from './audio-mix';

describe('PeakLimiter', () => {
  it('keeps every sample under the ceiling and leaves quiet audio untouched', () => {
    const lim = new PeakLimiter(10 ** (-1 / 20), 120, 48000);
    const n = 48000;
    const quiet = [new Float32Array(n).fill(0.2), new Float32Array(n).fill(-0.2)];
    lim.process(quiet);
    expect(quiet[0]![n - 1]).toBeCloseTo(0.2, 5);
    const loud = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++)
      loud[0]![i] = loud[1]![i] = 1.8 * Math.sin((i / 48000) * 2 * Math.PI * 220);
    lim.process(loud);
    const peak = Math.max(...loud[0]!.map(Math.abs));
    expect(peak).toBeLessThanOrEqual(10 ** (-1 / 20) + 1e-6);
    expect(peak).toBeGreaterThan(0.85);
  });
  it('recovers after a transient', () => {
    const lim = new PeakLimiter(0.89, 50, 48000);
    const a = [new Float32Array(48000), new Float32Array(48000)];
    a[0]![0] = a[1]![0] = 3;
    for (let i = 1; i < 48000; i++) a[0]![i] = a[1]![i] = 0.5;
    lim.process(a);
    expect(a[0]![47999]).toBeCloseTo(0.5, 2);
  });
});
