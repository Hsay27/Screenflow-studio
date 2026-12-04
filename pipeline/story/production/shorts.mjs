/**
 * Render one Short: the storyboard reframed for 9:16 (reframe.mjs), the
 * scenes it touches built whole in Blender (so everyone stands where the
 * story put them) but only the Short's frames rendered, at 60 fps; then one
 * clip per scene part and an edit plan for ScreenFlow Studio.
 *
 *   const r = await renderShort({ file, sb, short, quality, out })
 *   -> { ok, planFile, seconds, beatMap, render, failed? }
 */
import { join } from 'node:path';
import { exportSceneClips, writeSubtitles } from '../storyboard/render.mjs';
import { renderBoard } from '../storyboard/pipeline.mjs';
import { renderFor } from './presets.mjs';
import { reframeVertical } from './reframe.mjs';

const PRE_ROLL = 0.15; // s before the first beat
const TAIL = 0.6; // s after the last beat: let the reaction land

/**
 * Where a Short plays in each scene (scene seconds), and the frames to render.
 * -> { seconds: { sceneId: [t0, t1] }, frames: { sceneId: [f0, f1] } }
 */
export function shortWindow(plan, fromBeat, toBeat, step = 1) {
  const a = plan.beats[fromBeat];
  const b = plan.beats[toBeat];
  if (!a || !b) throw new Error(`no timing for ${!a ? fromBeat : toBeat}`);
  const start = a.start - PRE_ROLL;
  const end = b.end + TAIL;
  const seconds = {};
  const frames = {};
  for (const sp of plan.scenes) {
    const s0 = sp.offsetSeconds;
    const s1 = s0 + sp.frames / plan.fps;
    const t0 = Math.max(start, s0) - s0;
    const t1 = Math.min(end, s1) - s0;
    if (t1 - t0 < 0.05) continue;
    const f0 = Math.floor(t0 * plan.fps) + 1;
    // Whole steps from the first frame, so the clip ends where the window ends.
    const n = Math.max(1, Math.ceil(((t1 - t0) * plan.fps) / step));
    const f1 = Math.min(sp.frames, f0 + (n - 1) * step);
    frames[sp.id] = [f0, f1];
    // Clip time starts at the first rendered frame.
    seconds[sp.id] = [(f0 - 1) / plan.fps, Math.min(t1, sp.frames / plan.fps)];
  }
  return { seconds, frames };
}

export async function renderShort({ file, sb, short, quality, out, lap, catalog }) {
  const { board, beatMap } = reframeVertical(sb, { scenes: short.scenes });
  const from = beatMap[short.from];
  const to = beatMap[short.to];
  const { render, step } = renderFor(quality, 'short');
  let win = null;
  const r = await renderBoard({
    file,
    sb: board,
    out,
    render,
    step,
    catalog,
    ranges: (plan) => {
      win = shortWindow(plan, from, to, step);
      return win.frames;
    },
    lap,
  });
  if (!r.ok) return { ok: false, failed: r.failed ?? [], stage: r.stage, report: r.report };
  const subs = writeSubtitles(r.plan, board, out, { width: render.width, height: render.height });
  r.plan.width = render.width;
  r.plan.height = render.height;
  const ex = exportSceneClips(r.plan, board, join(out, 'frames'), join(out, 'clips'), {
    step,
    cues: subs.cues,
    ranges: win.seconds,
    meta: { kind: 'short', short: short.id, hook: short.hookText ?? null },
  });
  const seconds = ex.clips.reduce((s, c) => s + c.seconds, 0);
  return { ok: true, planFile: ex.planFile, seconds: +seconds.toFixed(2), beatMap, render, step };
}
