import { describe, expect, it } from 'vitest';
import { applyOperations } from '@screenflow/edit-engine';
import { createDefaultEdit } from '@screenflow/project-format';
import { staleStretches } from './retention';

const ctx = { durationMs: 12_000, sourceWidth: 1920, sourceHeight: 1080 };

describe('staleStretches', () => {
  it('flags long stretches without a cut, zoom or text change', () => {
    const e = {
      ...createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 12_000),
      zoom: { ...createDefaultEdit().zoom, segments: [] },
    };
    expect(staleStretches(e, 3000)).toEqual([{ start: 0, end: 12_000 }]);
    const z = applyOperations(
      e,
      [
        { op: 'add_zoom', zoom: { start: 2000, end: 4000, scale: 1.2 } },
        { op: 'add_text', text: { start: 6500, end: 9000, text: 'Step 2' } },
      ],
      ctx,
    );
    // 0–2 ok, 2–4 zoom, 4–6.5 ok, 6.5–9 text, 9–12 ok → nothing longer than 3 s.
    expect(staleStretches(z, 3000)).toEqual([]);
    expect(staleStretches(z, 2000)).toEqual([
      { start: 4000, end: 6500 },
      { start: 6500, end: 9000 },
      { start: 9000, end: 12_000 },
    ]);
  });

  it('counts word-caption changes as visual changes', () => {
    const e = applyOperations(
      createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 12_000),
      [
        { op: 'set_auto_zoom', enabled: false },
        { op: 'set_caption_style', style: { preset: 'keyword' } },
        {
          op: 'add_captions',
          captions: [0, 2500, 5000, 7500, 10_000].map((t) => ({
            start: t,
            end: t + 2400,
            text: 'word',
          })),
        },
      ],
      ctx,
    );
    expect(staleStretches(e, 3000)).toEqual([]);
  });

  it('counts clicks in the recording as visual changes', () => {
    const e = {
      ...createDefaultEdit(new Date('2026-11-12T00:00:00Z'), 12_000),
      zoom: { ...createDefaultEdit().zoom, segments: [] },
    };
    expect(staleStretches(e, 3000, [3000, 6000, 9000])).toEqual([]);
  });
});
