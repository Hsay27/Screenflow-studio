import { describe, expect, it } from 'vitest';
import { createDefaultEdit, parseEdit } from '@screenflow/project-format';
import {
  EditError,
  applyOperation,
  applyOperations,
  clipPositions,
  describeOperation,
  locateSource,
  normalizeClips,
  outputDuration,
  sourceEnd,
  sourceSegments,
  type EditContext,
  type EditOperation,
} from './index';

// A 20 s main recording.
const ctx: EditContext = { durationMs: 20_000, sourceWidth: 1920, sourceHeight: 1080 };
const base = () => createDefaultEdit(new Date('2026-11-13T10:00:00Z'), 20_000);

const scene = (at: 'start' | 'end' | number = 'end', durationMs = 3000): EditOperation => ({
  op: 'add_source',
  source: { kind: 'scene', name: 'Title', durationMs, width: 1920, height: 1080 },
  at,
});
const video = (at: 'start' | 'end' | number = 'end'): EditOperation => ({
  op: 'add_source',
  source: {
    kind: 'video',
    assetId: 'asset-1',
    name: 'b-roll.mp4',
    durationMs: 6000,
    width: 1280,
    height: 720,
    hasAudio: true,
  },
  at,
});

describe('extra sources', () => {
  it('a project without extras behaves exactly as before', () => {
    const e = base();
    expect(e.extras).toEqual([]);
    expect(sourceEnd(20_000, e.extras)).toBe(20_000);
    expect(sourceSegments(20_000)).toEqual([{ id: 'main', kind: 'main', start: 0, end: 20_000 }]);
    expect(locateSource(5000, 20_000)?.segment.id).toBe('main');
    // Old stored edits have no `extras` field at all.
    const { extras: _drop, ...old } = e;
    const parsed = parseEdit(JSON.stringify(old));
    expect(parsed.ok && parsed.value.extras).toEqual([]);
  });

  it('adds a scene at the end: own source range, one new clip, longer video', () => {
    const e = applyOperation(base(), scene(), ctx);
    expect(e.extras).toHaveLength(1);
    const x = e.extras[0]!;
    expect(x).toMatchObject({ id: 'src-1', kind: 'scene', durationMs: 3000, hasAudio: false });
    expect(x.start).toBeGreaterThan(20_000); // never touches the main recording
    expect(e.clips).toHaveLength(2);
    expect(e.clips[1]).toMatchObject({ start: x.start, end: x.start + 3000 });
    expect(outputDuration(e.clips)).toBe(23_000);
    expect(locateSource(x.start + 100, 20_000, e.extras)).toMatchObject({
      segment: { id: 'src-1', kind: 'scene' },
      local: 100,
    });
    // Between the recording and the scene there is no footage.
    expect(locateSource(20_500, 20_000, e.extras)).toBeNull();
  });

  it('places a source at the start, or splits the clip under an output time', () => {
    const intro = applyOperation(base(), scene('start'), ctx);
    expect(intro.clips[0]!.start).toBe(intro.extras[0]!.start);
    expect(intro.clips[1]).toMatchObject({ start: 0, end: 20_000 });

    const cutaway = applyOperation(base(), video(5000), ctx);
    const pos = clipPositions(cutaway.clips);
    expect(pos.map((p) => [Math.round(p.outputStart), p.clip.start])).toEqual([
      [0, 0],
      [5000, cutaway.extras[0]!.start],
      [11_000, 5000],
    ]);
    expect(outputDuration(cutaway.clips)).toBe(26_000);
    expect(cutaway.extras[0]).toMatchObject({ kind: 'video', assetId: 'asset-1', hasAudio: true });
  });

  it('texts and captions can live on an extra source; ranges are still checked', () => {
    let e = applyOperation(base(), scene(), ctx);
    const s = e.extras[0]!.start;
    e = applyOperation(
      e,
      {
        op: 'add_text',
        text: { start: s + 200, end: s + 2800, text: 'My Product', x: 0.5, y: 0.45 },
      },
      ctx,
    );
    expect(e.texts[0]).toMatchObject({ start: s + 200, text: 'My Product' });
    expect(() =>
      applyOperation(
        e,
        {
          op: 'add_text',
          text: { start: s + 60_000, end: s + 61_000, text: 'late', x: 0.5, y: 0.5 },
        },
        ctx,
      ),
    ).toThrow(/beyond the recording/);
  });

  it('several sources get separate ranges; a clip never runs out of its source', () => {
    const e = applyOperations(base(), [scene('start'), video(), scene('end', 2000)], ctx);
    const [a, b, c] = e.extras;
    expect(new Set(e.extras.map((x) => x.id)).size).toBe(3);
    expect(b!.start).toBeGreaterThanOrEqual(a!.start + a!.durationMs + 1000);
    expect(c!.start).toBeGreaterThanOrEqual(b!.start + b!.durationMs + 1000);
    // A clip that claims more than its source has is cut back to the source.
    const clamped = normalizeClips(
      [{ id: 'x', start: a!.start, end: a!.start + 60_000 }],
      20_000,
      e.extras,
    );
    expect(clamped[0]!.end).toBe(a!.start + a!.durationMs);
    // A clip in the gap between sources has no footage and is dropped.
    expect(normalizeClips([{ id: 'y', start: 20_300, end: 20_800 }], 20_000, e.extras)).toEqual([]);
  });

  it('removing a source removes its clips and everything anchored on it', () => {
    let e = applyOperations(base(), [scene('start'), video()], ctx);
    const s = e.extras[0]!.start;
    e = applyOperations(
      e,
      [
        { op: 'add_text', text: { start: s + 100, end: s + 900, text: 'Intro', x: 0.5, y: 0.5 } },
        {
          op: 'add_text',
          text: { start: 1000, end: 2000, text: 'On the recording', x: 0.5, y: 0.5 },
        },
      ],
      ctx,
    );
    const after = applyOperation(e, { op: 'remove_source', id: e.extras[0]!.id }, ctx);
    expect(after.extras.map((x) => x.name)).toEqual(['b-roll.mp4']);
    expect(after.clips.some((c) => c.start === s)).toBe(false);
    expect(after.texts.map((t) => t.text)).toEqual(['On the recording']);
    // The other source keeps its range: nothing else moves.
    expect(after.extras[0]!.start).toBe(e.extras[1]!.start);
    expect(() => applyOperation(after, { op: 'remove_source', id: 'nope' }, ctx)).toThrow(
      EditError,
    );
  });

  it('trimming a clip keeps it inside its own source', () => {
    const e = applyOperation(base(), scene('start'), ctx);
    const x = e.extras[0]!;
    const clip = e.clips[0]!;
    // Dragging the edges far past the scene stops at the scene's ends.
    const wide = applyOperation(
      e,
      { op: 'set_clip_bounds', clipId: clip.id, start: x.start - 5000, end: x.start + 90_000 },
      ctx,
    );
    expect(wide.clips[0]).toMatchObject({ start: x.start, end: x.start + x.durationMs });
    const short = applyOperation(
      e,
      { op: 'set_clip_bounds', clipId: clip.id, start: x.start + 500, end: x.start + 1500 },
      ctx,
    );
    expect(short.clips[0]).toMatchObject({ start: x.start + 500, end: x.start + 1500 });
    // The main clip still cannot leave the recording.
    const main = applyOperation(
      e,
      { op: 'set_clip_bounds', clipId: e.clips[1]!.id, end: 99_000 },
      ctx,
    );
    expect(main.clips[1]!.end).toBe(20_000);
    expect(() =>
      applyOperation(e, { op: 'set_clips', clips: [{ start: 20_400, end: 20_900 }] }, ctx),
    ).toThrow(/no footage/);
  });

  it('validates media and describes itself', () => {
    expect(() =>
      applyOperation(
        base(),
        {
          op: 'add_source',
          source: { kind: 'video', name: 'x.mp4', durationMs: 1000, width: 100, height: 100 },
        },
        ctx,
      ),
    ).toThrow(/needs the assetId/);
    expect(describeOperation(scene('start'))).toBe('Add scene “Title” (3.0s) at the start');
    const e = applyOperation(base(), video(), ctx);
    const quiet = applyOperation(
      e,
      { op: 'update_source', id: 'src-1', patch: { volume: 0.2 } },
      ctx,
    );
    expect(quiet.extras[0]!.volume).toBe(0.2);
  });
});
