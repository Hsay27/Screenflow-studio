import { describe, expect, it } from 'vitest';
import { createDefaultEdit, parseEdit, type ClickEvent } from '@screenflow/project-format';
import {
  EditError,
  EditHistory,
  STYLE_PRESETS,
  applyOperation,
  applyOperations,
  describeOperation,
  outputDuration,
  outputToSource,
  removeOutputRange,
  sourceRangeToOutput,
  sourceToOutput,
  splitAt,
  type EditContext,
} from './index';

const ctx: EditContext = { durationMs: 20_000, sourceWidth: 1658, sourceHeight: 1078 };
const base = () => createDefaultEdit(new Date('2026-11-04T10:00:00Z'), 20_000);
let n = 0;
const newId = () => `x-${++n}`;

describe('timeline mapping', () => {
  const clips = [
    { id: 'a', start: 0, end: 5000 },
    { id: 'b', start: 8000, end: 12000 },
  ];
  it('maps output ↔ source across cuts', () => {
    expect(outputDuration(clips)).toBe(9000);
    expect(outputToSource(6000, clips)).toEqual({ source: 9000, clipIndex: 1 });
    expect(sourceToOutput(9000, clips)).toBe(6000);
    expect(sourceToOutput(6000, clips)).toBeNull();
    expect(sourceRangeToOutput(4000, 9000, clips)).toEqual([
      { start: 4000, end: 5000 },
      { start: 5000, end: 6000 },
    ]);
  });
  it('ripple-deletes and splits', () => {
    expect(removeOutputRange(clips, 4000, 6000, newId).map((c) => [c.start, c.end])).toEqual([
      [0, 4000],
      [9000, 12000],
    ]);
    expect(splitAt(clips, 2000, newId).map((c) => [c.start, c.end])).toEqual([
      [0, 2000],
      [2000, 5000],
      [8000, 12000],
    ]);
  });
});

describe('operations', () => {
  it('removes the first five seconds (ripple)', () => {
    const e = applyOperation(base(), { op: 'remove_timeline_range', start: 0, end: 5000 }, ctx);
    expect(e.clips.map((c) => [c.start, c.end])).toEqual([[5000, 20000]]);
    expect(parseEdit(e).ok).toBe(true);
  });

  it('trims, splits and deletes clips', () => {
    let e = applyOperation(base(), { op: 'trim_clip', start: 1000, end: 15000 }, ctx);
    expect(e.clips.map((c) => [c.start, c.end])).toEqual([[1000, 15000]]);
    e = applyOperation(e, { op: 'split_clip', at: 4000 }, ctx);
    expect(e.clips).toHaveLength(2);
    e = applyOperation(e, { op: 'delete_clip', clipId: e.clips[1]!.id }, ctx);
    expect(outputDuration(e.clips)).toBe(4000);
    expect(() => applyOperation(e, { op: 'delete_clip', clipId: e.clips[0]!.id }, ctx)).toThrow(
      EditError,
    );
  });

  it('replaces the whole cut list with set_clips', () => {
    const e = applyOperation(
      base(),
      {
        op: 'set_clips',
        clips: [
          { start: 0, end: 2000 },
          { start: 5000, end: 9000 },
        ],
      },
      ctx,
    );
    expect(e.clips).toEqual([
      { id: 'clip-1', start: 0, end: 2000 },
      { id: 'clip-2', start: 5000, end: 9000 },
    ]);
    expect(outputDuration(e.clips)).toBe(6000);
    expect(() =>
      applyOperation(base(), { op: 'set_clips', clips: [{ start: 0, end: 10 }] }, ctx),
    ).toThrow(EditError);
  });

  it('refuses to remove everything', () => {
    expect(() =>
      applyOperation(base(), { op: 'remove_timeline_range', start: 0, end: 20_000 }, ctx),
    ).toThrow(/entire/);
  });

  it('adds, updates and removes zooms with validation', () => {
    let e = applyOperation(
      base(),
      { op: 'add_zoom', zoom: { start: 12000, end: 14000, x: 0.8, y: 0.2, scale: 2 } },
      ctx,
    );
    const z = e.zoom.segments[0]!;
    expect(z).toMatchObject({ id: 'zoom-1', origin: 'manual', scale: 2, x: 0.8, enabled: true });
    e = applyOperation(e, { op: 'update_zoom', id: z.id, patch: { inMs: 800 } }, ctx);
    expect(e.zoom.segments[0]!.inMs).toBe(800);
    expect(() =>
      applyOperation(e, { op: 'update_zoom', id: z.id, patch: { scale: 9 } }, ctx),
    ).toThrow(EditError);
    expect(() =>
      applyOperation(e, { op: 'add_zoom', zoom: { start: 50_000, end: 51_000 } }, ctx),
    ).toThrow(/beyond/);
    e = applyOperation(e, { op: 'remove_zoom', id: z.id }, ctx);
    expect(e.zoom.segments).toHaveLength(0);
  });

  it('regenerates auto zoom from clicks and keeps manual segments', () => {
    const clicks: ClickEvent[] = [
      { t: 2000, x: 0.3, y: 0.3, button: 'left', phase: 'down', clickCount: 1 },
      { t: 9000, x: 0.7, y: 0.6, button: 'left', phase: 'down', clickCount: 1 },
    ];
    const c2 = { ...ctx, clicks, pointer: [] };
    let e = applyOperation(base(), { op: 'add_zoom', zoom: { start: 15000, end: 17000 } }, c2);
    e = applyOperation(e, { op: 'set_auto_zoom', enabled: true }, c2);
    expect(e.zoom.segments.filter((s) => s.origin === 'auto')).toHaveLength(2);
    expect(e.zoom.segments.filter((s) => s.origin === 'manual')).toHaveLength(1);
    e = applyOperation(e, { op: 'set_auto_zoom', settings: { defaultScale: 2.2 } }, c2);
    expect(e.zoom.segments.find((s) => s.origin === 'auto')!.scale).toBeCloseTo(2.2);
    e = applyOperation(e, { op: 'set_auto_zoom', enabled: false }, c2);
    expect(e.zoom.segments.map((s) => s.origin)).toEqual(['manual']);
  });

  it('changes aspect ratio without stretching (derives output size)', () => {
    let e = applyOperation(base(), { op: 'set_aspect_ratio', aspect: '9:16' }, ctx);
    expect(e.output).toMatchObject({ width: 1080, height: 1920 });
    e = applyOperation(e, { op: 'set_aspect_ratio', aspect: '1:1' }, ctx);
    expect(e.output).toMatchObject({ width: 1080, height: 1080 });
    e = applyOperation(e, { op: 'set_output', resolution: '2160p' }, ctx);
    expect(e.output).toMatchObject({ width: 2160, height: 2160 });
  });

  it('deep-merges cursor style and validates it', () => {
    const e = applyOperation(
      base(),
      { op: 'set_cursor_effect', cursor: { ripple: { size: 0.1 } } },
      ctx,
    );
    expect(e.cursor.ripple).toMatchObject({ enabled: true, size: 0.1 });
    expect(() =>
      applyOperation(base(), { op: 'set_cursor_effect', cursor: { ripple: { size: 5 } } }, ctx),
    ).toThrow(EditError);
  });

  it('rejects unknown/invalid operations', () => {
    expect(() => applyOperation(base(), { op: 'rm_rf' } as never, ctx)).toThrow(
      /Invalid operation/,
    );
    expect(() =>
      applyOperation(base(), { op: 'set_background', background: { from: 'red' } }, ctx),
    ).toThrow(EditError);
  });

  it('applies plans atomically', () => {
    const e0 = base();
    expect(() =>
      applyOperations(
        e0,
        [
          { op: 'set_background', background: { from: '#ff0000' } },
          { op: 'remove_zoom', id: 'nope' },
        ],
        ctx,
      ),
    ).toThrow(/Operation 2/);
    expect(e0.frame.background.from).toBe('#1e1b4b');
  });

  it('every style preset applies cleanly', () => {
    for (const p of STYLE_PRESETS) {
      const e = applyOperations(base(), p.ops, ctx);
      expect(parseEdit(e).ok).toBe(true);
    }
    const reel = applyOperations(
      base(),
      STYLE_PRESETS.find((p) => p.id === 'social-reel')!.ops,
      ctx,
    );
    expect(reel.output.aspect).toBe('9:16');
  });

  it('adds captions/text/blur and describes ops', () => {
    let e = applyOperation(
      base(),
      { op: 'add_captions', captions: [{ start: 0, end: 1500, text: 'Hello' }] },
      ctx,
    );
    e = applyOperation(
      e,
      { op: 'add_text', text: { start: 1000, end: 3000, text: 'Step 1', kind: 'step', step: 1 } },
      ctx,
    );
    e = applyOperation(
      e,
      { op: 'add_blur', blur: { start: 0, end: 2000, x: 0.1, y: 0.1, w: 0.2, h: 0.1 } },
      ctx,
    );
    expect(e.captions[0]!.id).toBe('cap-1');
    expect(e.texts[0]!.id).toBe('text-1');
    expect(e.blurs[0]!.id).toBe('blur-1');
    expect(describeOperation({ op: 'remove_timeline_range', start: 0, end: 5000 })).toBe(
      'Remove 0.0s–5.0s (5.0s)',
    );
  });
});

describe('history', () => {
  it('undoes/redoes and finds the last AI edit', () => {
    const h = new EditHistory();
    const a = base();
    const b = applyOperation(a, { op: 'set_background', background: { from: '#ff0000' } }, ctx);
    const c = applyOperation(b, { op: 'set_frame', frame: { padding: 0.2 } }, ctx);
    h.push({ label: 'bg', source: 'ai', before: a, after: b });
    h.push({ label: 'pad', source: 'user', before: b, after: c });
    expect(h.lastAi()?.label).toBe('bg');
    expect(h.undo()?.before).toBe(b);
    expect(h.redo()?.after).toBe(c);
    expect(EditHistory.from(h.toJSON()).past).toHaveLength(2);
  });

  it('add_hook_clip copies a moment to the start; set_sfx patches without resetting', () => {
    const e = applyOperation(base(), { op: 'add_hook_clip', start: 12_000, end: 15_000 }, ctx);
    expect(e.clips[0]).toMatchObject({ start: 12_000, end: 15_000 });
    expect(e.clips[1]).toMatchObject({ start: 0, end: 20_000 });
    expect(outputDuration(e.clips)).toBe(23_000);
    expect(() => applyOperation(base(), { op: 'add_hook_clip', start: 0, end: 100 }, ctx)).toThrow(
      EditError,
    );
    expect(() =>
      applyOperation(base(), { op: 'add_hook_clip', start: 0, end: 16_000 }, ctx),
    ).toThrow(EditError);
    const s1 = applyOperation(base(), { op: 'set_sfx', sfx: { enabled: true, cuts: true } }, ctx);
    const s2 = applyOperation(s1, { op: 'set_sfx', sfx: { volume: 0.2 } }, ctx);
    expect(s2.audio.sfx).toMatchObject({ enabled: true, cuts: true, volume: 0.2, zoom: true });
  });

  it('voiceover track: set, adjust volume, remove', () => {
    const e = applyOperation(
      base(),
      { op: 'set_voiceover', assetId: 'vo1', name: 'narration.wav' },
      ctx,
    );
    expect(e.audio.voiceover).toMatchObject({
      assetId: 'vo1',
      settings: { volume: 1, muted: false },
    });
    const e2 = applyOperation(
      e,
      { op: 'set_audio', track: 'voiceover', settings: { volume: 0.8 } },
      ctx,
    );
    expect(e2.audio.voiceover!.settings.volume).toBe(0.8);
    expect(applyOperation(e2, { op: 'remove_voiceover' }, ctx).audio.voiceover).toBeNull();
    expect(() =>
      applyOperation(base(), { op: 'set_audio', track: 'voiceover', settings: { volume: 1 } }, ctx),
    ).toThrow(EditError);
  });

  it('clip speed: slowed/fast clips stretch the output timeline and map both ways', () => {
    const clips = [
      { id: 'a', start: 0, end: 4000, speed: 0.5 }, // 8 s on output
      { id: 'b', start: 10_000, end: 14_000 }, // 4 s
      { id: 'c', start: 20_000, end: 24_000, speed: 2 }, // 2 s
    ];
    expect(outputDuration(clips)).toBe(14_000);
    expect(outputToSource(2000, clips)).toEqual({ source: 1000, clipIndex: 0 });
    expect(outputToSource(9000, clips)).toEqual({ source: 11_000, clipIndex: 1 });
    expect(outputToSource(13_000, clips)).toEqual({ source: 22_000, clipIndex: 2 });
    expect(sourceToOutput(1000, clips)).toBe(2000);
    expect(sourceToOutput(22_000, clips)).toBe(13_000);
    expect(sourceRangeToOutput(3000, 11_000, clips)).toEqual([
      { start: 6000, end: 8000 },
      { start: 8000, end: 9000 },
    ]);
    // Split and ripple-delete keep the speed and convert output lengths to source.
    const sp = splitAt(clips, 4000, () => 'n');
    expect(sp.slice(0, 2)).toEqual([
      { id: 'a', start: 0, end: 2000, speed: 0.5 },
      { id: 'n', start: 2000, end: 4000, speed: 0.5 },
    ]);
    const rm = removeOutputRange(clips, 2000, 6000, () => 'm');
    expect(rm[0]).toEqual({ id: 'a', start: 0, end: 1000, speed: 0.5 });
    expect(rm[1]).toEqual({ id: 'm', start: 3000, end: 4000, speed: 0.5 });
    expect(outputDuration(rm)).toBe(10_000);
  });

  it('set_clips / set_clip_speed', () => {
    const e = applyOperation(
      base(),
      {
        op: 'set_clips',
        clips: [
          { start: 0, end: 4000, speed: 0.5 },
          { start: 5000, end: 9000 },
        ],
      },
      ctx,
    );
    expect(e.clips[0]).toEqual({ id: 'clip-1', start: 0, end: 4000, speed: 0.5 });
    expect(e.clips[1]).toEqual({ id: 'clip-2', start: 5000, end: 9000 });
    const f = applyOperation(e, { op: 'set_clip_speed', clipId: 'clip-2', speed: 2 }, ctx);
    expect(outputDuration(f.clips)).toBe(10_000);
    const g = applyOperation(f, { op: 'set_clip_speed', clipId: 'clip-1', speed: 1 }, ctx);
    expect(g.clips[0]!.speed).toBeUndefined();
  });
});
