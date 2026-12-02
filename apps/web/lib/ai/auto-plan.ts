import { hasEmbeddedAudio } from '@screenflow/project-format';
/**
 * Deterministic "Auto Edit" plan generator. Works without any AI model: it
 * applies an editing style (see edit-styles.ts) — the look, click-driven auto
 * zoom, and the style's pacing rules (dead air = silence and/or a still screen
 * with no click nearby). The AI agent uses it as a baseline and refines it.
 */
import {
  outputDuration,
  sourceRangeToOutput,
  sourceToOutput,
  type EditOperation,
} from '@screenflow/edit-engine';
import type { ProjectEdit } from '@screenflow/project-format';
import {
  analyzeAudio,
  detectSilence,
  frameMotion,
  stillRanges,
  type SilenceRange,
} from '../analysis/media-analysis';
import type { ProjectRecord } from '../storage/db';
import { getMediaFile } from '../storage/projects';
import { EDIT_STYLES, editStyle, presetOps, type EditStyle, type EditStyleId } from './edit-styles';

export type AutoEditStyle = EditStyleId;

export const AUTO_EDIT_STYLES = EDIT_STYLES.map(({ id, label, description }) => ({
  id,
  label,
  description,
}));

export interface AutoPlan {
  ops: EditOperation[];
  notes: string[];
}

export interface DeadAirRange {
  /** OUTPUT ms. */
  start: number;
  end: number;
  why: string;
}

const MOTION_STEP = 250;

/**
 * Stretches (OUTPUT ms) a professional editor would cut for this style:
 * pauses in speech and still screens, minus context around every click,
 * leaving a short natural beat; plus idle time before/after the action.
 */
export async function findDeadAir(
  project: ProjectRecord,
  edit: ProjectEdit,
  style: EditStyle,
  notes: string[] = [],
): Promise<DeadAirRange[]> {
  const p = style.pacing;
  const clicks = (project.events?.clicks ?? []).filter((c) => c.phase === 'down').map((c) => c.t);
  const total = outputDuration(edit.clips);
  const removals: DeadAirRange[] = [];

  // --- voice
  const voice =
    project.manifest.tracks.find((t) => t.kind === 'microphone') ??
    project.manifest.tracks.find((t) => t.kind === 'screen' && hasEmbeddedAudio(t));
  const vf = voice ? await getMediaFile(project, voice.file) : null;
  const audio = vf ? await analyzeAudio(vf).catch(() => null) : null;
  let silence: SilenceRange[] | null = null; // null = no usable voice
  if (audio) {
    const all = detectSilence(audio, -45, 300, 0);
    const silentAll = all.length === 1 && all[0]!.end - all[0]!.start > audio.durationMs * 0.9;
    if (silentAll)
      notes.push('The voice track is silent throughout; pacing uses the picture only.');
    else silence = all;
  } else if (voice) notes.push('Could not decode the voice track; pacing uses the picture only.');

  // --- picture
  let stills: SilenceRange[] = [];
  if (p.maxStillMs !== null) {
    const screen = project.manifest.tracks.find((t) => t.kind === 'screen');
    const sf = screen ? await getMediaFile(project, screen.file) : null;
    const motion = sf ? await frameMotion(sf, MOTION_STEP).catch(() => []) : [];
    stills = stillRanges(motion, MOTION_STEP, p.maxStillMs);
  }

  // --- candidates (SOURCE ms)
  const cands: SilenceRange[] = [];
  if (silence && p.maxPauseMs !== null) {
    const min = p.maxPauseMs;
    cands.push(...silence.filter((s) => s.end - s.start >= min));
  }
  for (const st of stills) {
    if (!silence) cands.push(st);
    else
      for (const s of silence) {
        const a = Math.max(st.start, s.start);
        const b = Math.min(st.end, s.end);
        if (b - a >= (p.maxStillMs ?? Infinity)) cands.push({ start: a, end: b });
      }
  }

  // Subtract context around each click, keep a natural beat, map to output.
  for (const c of cands) {
    let pieces: [number, number][] = [[c.start, c.end]];
    for (const t of clicks) {
      const k0 = t - p.clickBeforeMs;
      const k1 = t + p.clickAfterMs;
      pieces = pieces.flatMap(([x, y]): [number, number][] => {
        if (k1 <= x || k0 >= y) return [[x, y]];
        const out: [number, number][] = [];
        if (k0 > x) out.push([x, k0]);
        if (k1 < y) out.push([k1, y]);
        return out;
      });
    }
    for (const [x, y] of pieces) {
      const a = x + p.keepPauseMs / 2;
      const b = y - p.keepPauseMs / 2;
      if (b - a < 300) continue;
      const why = silence
        ? `pause ${((y - x) / 1000).toFixed(1)}s`
        : `still screen ${((y - x) / 1000).toFixed(1)}s`;
      for (const r of sourceRangeToOutput(a, b, edit.clips))
        if (r.end - r.start >= 300) removals.push({ ...r, why });
    }
  }

  // Idle before the first / after the last interaction.
  if (p.trimIdleEnds) {
    const activity = [...clicks, ...movementTimes(project.events?.pointer ?? [])].sort(
      (a, b) => a - b,
    );
    if (activity.length) {
      const first = sourceToOutput(activity[0]!, edit.clips);
      const last = sourceToOutput(activity[activity.length - 1]!, edit.clips);
      if (first !== null && first > 2000)
        removals.push({ start: 0, end: first - 800, why: 'idle before first interaction' });
      if (last !== null && total - last > 2500)
        removals.push({ start: last + 1500, end: total, why: 'idle after last interaction' });
    }
  }

  // Merge overlaps and near-touching cuts (a < 0.4 s sliver between two cuts
  // reads as a flash), unless a click happens in between.
  const clickOut = clicks
    .map((t) => sourceToOutput(t, edit.clips))
    .filter((t): t is number => t !== null);
  const merged: DeadAirRange[] = [];
  for (const r of removals.sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < 400 && !clickOut.some((t) => t > last.end && t < r.start)) {
      last.end = Math.max(last.end, r.end);
      if (!last.why.includes(r.why)) last.why = `${last.why}; ${r.why}`;
    } else merged.push({ ...r });
  }
  return merged.map((r) => ({
    ...r,
    start: Math.round(r.start),
    end: Math.round(Math.min(r.end, total)),
  }));
}

export async function buildAutoPlan(
  project: ProjectRecord,
  edit: ProjectEdit,
  styleId: AutoEditStyle,
): Promise<AutoPlan> {
  const style = editStyle(styleId);
  const ops: EditOperation[] = [];
  const notes: string[] = [];
  ops.push(...presetOps(style));
  ops.push(...style.ops.filter((o) => o.op !== 'remove_music' || edit.audio.music));
  notes.push(`Style “${style.label}”: ${style.description}.`);

  if (style.kind === 'creator') {
    notes.push(
      'Creator look: full-screen framing (crop focus adjustable in Frame), click zoom off.',
    );
  } else if (style.noZoom) {
    for (const z of edit.zoom.segments.filter((z) => z.origin !== 'auto'))
      ops.push({ op: 'remove_zoom', id: z.id });
    notes.push('No zooms: reviewers must see the full screen (address bar, consent screen).');
  } else if (!project.events)
    notes.push('No cursor/click data: automatic zoom could not be generated.');
  else
    notes.push(
      `Auto zoom from ${project.events.clicks.filter((c) => c.phase === 'down').length} recorded clicks, with this style's timing.`,
    );

  if (!project.manifest.tracks.some((t) => t.kind === 'webcam')) {
    // No camera recorded: never leave an empty stacked strip.
    if (style.ops.some((o) => o.op === 'set_webcam'))
      ops.push({ op: 'set_webcam', webcam: { enabled: false, layout: 'overlay' } });
  } else
    ops.push({
      op: 'set_webcam',
      webcam: {
        enabled: [
          'tutorial',
          'customer-onboarding',
          'professional-saas-demo',
          'screen-tutorial-reel',
        ].includes(style.id),
      },
    });

  // Title card from the project name (skipped for auto-generated names).
  const first = edit.clips[0];
  const name = project.manifest.name ?? '';
  if (style.titleCard && first && name && !/^recording\b/i.test(name)) {
    const hasTitle = edit.texts.some((t) => t.start <= first.start + 500 && t.end > first.start);
    if (!hasTitle)
      ops.push({
        op: 'add_text',
        text: {
          start: first.start,
          end: Math.min(first.end, first.start + 2200),
          text: name.slice(0, 80),
          kind: 'text',
          x: 0.5,
          y: 0.5,
          fontSize: 72,
        },
      });
  } else if (style.titleCard)
    notes.push('Title card: give the project a real name (or ask Claude to write a title).');

  if (style.captions === 'required' && edit.captions.length === 0)
    notes.push(
      'Captions are required for this style: use Captions → Transcribe (or Claude: transcribe_audio).',
    );

  // Speech units: captions if present, else voice between pauses (SOURCE ms).
  const units = style.punchIn || style.hookTitle ? await speechUnits(project, edit) : [];

  // Hook headline for the first seconds (Claude should rewrite it as a promise).
  if (style.hookTitle && first) {
    const hasTop = edit.texts.some((t) => t.start < first.start + 1500 && t.y < 0.3);
    const firstLine = edit.captions[0]?.text ?? '';
    const hook = firstLine || (!/^(recording\b|img_|vid_|mov_|\d)/i.test(name) ? name : '');
    if (!hasTop && hook)
      ops.push({
        op: 'add_text',
        text: {
          start: first.start,
          end: style.persistentHook
            ? (edit.clips.at(-1)?.end ?? first.end)
            : Math.min(first.end, first.start + 3000),
          text: hook.length > 60 ? `${hook.slice(0, 57).trim()}…` : hook,
          kind: 'text',
          x: 0.5,
          y: 0.13,
          fontSize: 62,
          background: '#000000b3',
        },
      });
    else if (!hasTop)
      notes.push('Hook headline: add a one-line promise at the top for the first 3 s.');
  }

  // Zoom rhythm (what creators teach): a slow push-in across one sentence,
  // then a quick punch-in on the next; repeat.
  if (style.punchIn && units.length >= 2) {
    const y = Math.min(0.6, Math.max(0.3, edit.frame.focusY ?? 0.4));
    let push = 0;
    let punch = 0;
    for (let i = 0; i < units.length && push + punch < 120; i++) {
      const u = units[i]!;
      const len = u.end - u.start;
      if (len < 900) continue;
      const slow = i % 2 === 0;
      ops.push({
        op: 'add_zoom',
        zoom: {
          start: Math.round(u.start),
          end: Math.round(u.end),
          type: 'manual',
          scale: slow ? Math.max(1.04, 1 + (style.punchIn.scale - 1) * 0.55) : style.punchIn.scale,
          x: 0.5,
          y,
          inMs: slow ? Math.round(Math.max(300, len - 120)) : 80,
          outMs: 80,
          easing: slow ? 'linear' : 'easeOutCubic',
        },
      });
      if (slow) push++;
      else punch++;
    }
    if (push + punch)
      notes.push(
        `Zoom rhythm: ${push} slow push-in(s) + ${punch} quick punch-in(s) (${style.punchIn.scale}×), alternating by sentence.`,
      );
  }

  // Pacing
  const total = outputDuration(edit.clips);
  const dead = await findDeadAir(project, edit, style, notes);
  const removedTotal = dead.reduce((n, r) => n + r.end - r.start, 0);
  if (dead.length && removedTotal < total - 1000) {
    for (const r of [...dead].sort((a, b) => b.start - a.start))
      ops.push({ op: 'remove_timeline_range', start: r.start, end: r.end });
    notes.push(
      `Cut ${dead.length} dead-air range(s), ${(removedTotal / 1000).toFixed(1)}s total (${(total / 1000).toFixed(1)}s → ${((total - removedTotal) / 1000).toFixed(1)}s).`,
    );
    if (edit.audio.music)
      notes.push(
        'Note: the music/voiceover track plays in output time — re-time a recorded narration after cutting.',
      );
  } else if (dead.length) notes.push('Cuts skipped: they would remove almost the entire video.');
  else notes.push('No dead air found for this style.');
  return { ops, notes };
}

function movementTimes(pointer: readonly (readonly [number, number, number])[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < pointer.length; i++) {
    const a = pointer[i - 1]!;
    const b = pointer[i]!;
    if (Math.hypot(b[1] - a[1], b[2] - a[2]) > 0.01) out.push(b[0]);
  }
  return out;
}

/** Spoken units (SOURCE ms): captions when present, else voice between pauses. */
async function speechUnits(
  project: ProjectRecord,
  edit: ProjectEdit,
): Promise<{ start: number; end: number }[]> {
  if (edit.captions.length >= 3) return edit.captions.map((c) => ({ start: c.start, end: c.end }));
  const voice =
    project.manifest.tracks.find((t) => t.kind === 'microphone') ??
    project.manifest.tracks.find((t) => t.kind === 'screen' && hasEmbeddedAudio(t));
  const f = voice ? await getMediaFile(project, voice.file) : null;
  const a = f ? await analyzeAudio(f).catch(() => null) : null;
  if (!a) return [];
  const sil = detectSilence(a, -45, 250, 0);
  const out: { start: number; end: number }[] = [];
  let t = 0;
  for (const s of sil) {
    if (s.start - t >= 600) out.push({ start: t, end: s.start });
    t = s.end;
  }
  if (a.durationMs - t >= 600) out.push({ start: t, end: a.durationMs });
  return out;
}
