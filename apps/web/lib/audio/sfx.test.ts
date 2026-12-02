import { describe, expect, it } from 'vitest';
import { applyOperations } from '@screenflow/edit-engine';
import { createDefaultEdit } from '@screenflow/project-format';
import { mixSfx, sfxEvents, synthSfx } from './sfx';

const ctx = { durationMs: 10_000, sourceWidth: 1920, sourceHeight: 1080 };

describe('sound effects', () => {
  it('synthesizes short, bounded effects', () => {
    for (const k of ['pop', 'whoosh', 'click'] as const) {
      const s = synthSfx(k, 48000);
      expect(s.length).toBeGreaterThan(100);
      expect(s.length).toBeLessThan(48000 * 0.4);
      expect(Math.max(...s.map(Math.abs))).toBeLessThanOrEqual(1);
      expect(Math.max(...s.map(Math.abs))).toBeGreaterThan(0.05);
    }
  });

  it('places effects on punch-ins, text pops and cuts (off by default)', () => {
    const base = createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 10_000);
    const e = applyOperations(
      base,
      [
        { op: 'set_auto_zoom', enabled: false },
        { op: 'add_zoom', zoom: { start: 1000, end: 2500, inMs: 80 } },
        { op: 'add_zoom', zoom: { start: 4000, end: 6000, inMs: 900 } },
        { op: 'add_text', text: { start: 3000, end: 4000, text: 'Hook' } },
        { op: 'split_clip', at: 7000 },
      ],
      ctx,
    );
    expect(sfxEvents(e)).toEqual([]);
    const on = applyOperations(e, [{ op: 'set_sfx', sfx: { enabled: true, cuts: true } }], ctx);
    expect(sfxEvents(on)).toEqual([
      { at: 1000, kind: 'pop' },
      { at: 3000, kind: 'pop' },
      { at: 4000, kind: 'whoosh' },
      { at: 7000, kind: 'click' },
    ]);
  });

  it('mixes an effect into the right samples, across block edges', () => {
    const rate = 1000;
    const buffers = {
      pop: new Float32Array([1, 1, 1, 1]),
      whoosh: new Float32Array(1),
      click: new Float32Array(1),
    };
    const a = [new Float32Array(10), new Float32Array(10)];
    mixSfx(a, 0, rate, [{ at: 8, kind: 'pop' }], buffers, 0.5);
    expect(Array.from(a[0]!)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0.5, 0.5]);
    const b = [new Float32Array(10), new Float32Array(10)];
    mixSfx(b, 10, rate, [{ at: 8, kind: 'pop' }], buffers, 0.5);
    expect(Array.from(b[1]!.slice(0, 3))).toEqual([0.5, 0.5, 0]);
  });
});
