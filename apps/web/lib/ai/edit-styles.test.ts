import { describe, expect, it } from 'vitest';
import { applyOperations, type EditContext } from '@screenflow/edit-engine';
import { createDefaultEdit, parseEdit } from '@screenflow/project-format';
import { stillRanges } from '../analysis/media-analysis';
import { EDIT_STYLES, EDIT_STYLE_IDS, editStyle, playbookText, presetOps } from './edit-styles';

const ctx: EditContext = { durationMs: 20_000, sourceWidth: 1920, sourceHeight: 1080 };
const base = () => createDefaultEdit(new Date('2026-11-04T10:00:00Z'), 20_000);

describe('edit styles', () => {
  it('every style applies cleanly on top of its preset', () => {
    for (const st of EDIT_STYLES) {
      const ops = [...presetOps(st), ...st.ops.filter((o) => o.op !== 'remove_music')];
      const e = applyOperations(base(), ops, ctx);
      expect(parseEdit(e).ok, st.id).toBe(true);
    }
  });

  it('styles have distinct, sensible pacing and a playbook', () => {
    expect(new Set(EDIT_STYLE_IDS).size).toBe(EDIT_STYLES.length);
    for (const st of EDIT_STYLES) {
      expect(st.playbook.length).toBeGreaterThanOrEqual(4);
      expect(st.pacing.keepPauseMs).toBeLessThan(st.pacing.maxPauseMs ?? Infinity);
      expect(playbookText(st)).toContain(st.label);
    }
    // A reel cuts much tighter than a tutorial.
    expect(editStyle('social-media-reel').pacing.maxPauseMs!).toBeLessThan(
      editStyle('tutorial').pacing.maxPauseMs!,
    );
  });

  it('OAuth verification style turns zoom off and keeps the full screen', () => {
    const st = editStyle('google-oauth-verification');
    const e = applyOperations(
      base(),
      [...presetOps(st), ...st.ops.filter((o) => o.op !== 'remove_music')],
      ctx,
    );
    expect(e.zoom.autoEnabled).toBe(false);
    expect(st.noZoom).toBe(true);
  });

  it('LinkedIn style outputs square video', () => {
    const st = editStyle('linkedin-explainer');
    const e = applyOperations(base(), [...presetOps(st), ...st.ops], ctx);
    expect(e.output.aspect).toBe('1:1');
    expect(e.output.width).toBe(e.output.height);
  });

  it('talking-head reel: full-bleed 9:16, keyword captions mid-frame, no click zoom', () => {
    const st = editStyle('talking-head-reel');
    expect(st.kind).toBe('creator');
    const e = applyOperations(base(), [...presetOps(st), ...st.ops], ctx);
    expect(parseEdit(e).ok).toBe(true);
    expect(e.output.aspect).toBe('9:16');
    expect(e.frame.fit).toBe('cover');
    expect(e.captionStyle.preset).toBe('keyword');
    expect(e.captionStyle.position).toBe('middle');
    expect(e.zoom.autoEnabled).toBe(false);
    // A later partial frame change must not reset the crop mode (Zod 4 partial defaults).
    const e2 = applyOperations(e, [{ op: 'set_frame', frame: { padding: 0.05 } }], ctx);
    expect(e2.frame.fit).toBe('cover');
    const e3 = applyOperations(e, [{ op: 'set_caption_style', style: { fontSize: 60 } }], ctx);
    expect(e3.captionStyle.preset).toBe('keyword');
  });

  it('unknown style falls back to the default', () => {
    expect(editStyle('nope').id).toBe('professional-saas-demo');
  });
});

describe('stillRanges', () => {
  it('finds stretches where the picture does not change', () => {
    const step = 250;
    // moving 0–2s, still 2–5s, moving after
    const motion = Array.from({ length: 30 }, (_, i) => {
      const t = (i + 1) * step;
      return { t, score: t > 2000 && t <= 5000 ? 0.1 : 6 };
    });
    expect(stillRanges(motion, step, 1500)).toEqual([{ start: 2000, end: 5000 }]);
    expect(stillRanges(motion, step, 4000)).toEqual([]);
  });
});
