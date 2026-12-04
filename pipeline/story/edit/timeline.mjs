/**
 * The edit of an episode as numbers (no editor, no FFmpeg): which part of
 * each scene clip plays, how long each transition is, where every caption
 * and every spoken line lands. Used by workflow.mjs to drive ScreenFlow
 * Studio and by validate.mjs to check the exported video.
 *
 * Layout on the output timeline:
 *
 *   [title card] [scene 1 ...][T1][... scene 2 ...][T2][... scene 3] [end card]
 *
 * A transition Tk is its own short clip (made with FFmpeg): the tail of
 * scene k-1 blended with the head of scene k. The scenes play around it,
 * trimmed by its length, so the picture is continuous and every piece stays
 * an ordinary clip that can be moved, trimmed or deleted by hand.
 */

/** Transition lengths (s) by kind; a cut has none. */
export const TRANSITION_SECONDS = { crossfade: 0.6, dip: 0.8, wipe: 0.6, cut: 0 };
/** FFmpeg xfade transition for each kind. */
export const XFADE = { crossfade: 'fade', dip: 'fadeblack', wipe: 'wipeleft' };
const MIN_TRANSITION = 0.2;
const SPEECH_MARGIN = 0.08; // a transition never starts or ends this close to a word

const speech = (scene) => {
  const words = scene.captions.flatMap((c) => c.words);
  if (!words.length) return null;
  return {
    first: Math.min(...words.map((w) => w.start)),
    last: Math.max(...words.map((w) => w.end)),
  };
};

/**
 * Transitions between consecutive scenes, shortened so no word is ever
 * inside one (a word in a blend would be half-heard and its caption would
 * have nowhere to be). Too short to read: a cut.
 * -> [{ into: sceneIndex, kind, seconds, reason? }]
 */
export function planTransitions(scenes) {
  const out = [];
  for (let k = 1; k < scenes.length; k++) {
    const want = scenes[k].transitionIn ?? 'cut';
    let d = TRANSITION_SECONDS[want] ?? 0;
    let reason = null;
    if (d > 0) {
      const a = speech(scenes[k - 1]);
      const b = speech(scenes[k]);
      const tailRoom = scenes[k - 1].seconds - (a?.last ?? 0) - SPEECH_MARGIN;
      const headRoom = (b?.first ?? scenes[k].seconds) - SPEECH_MARGIN;
      const room = Math.min(tailRoom, headRoom, scenes[k - 1].seconds / 3, scenes[k].seconds / 3);
      if (room < d) {
        reason = `shortened from ${d}s to keep clear of speech`;
        d = room;
      }
      if (d < MIN_TRANSITION) {
        reason = 'speech too close to the join: cut';
        d = 0;
      }
    }
    out.push({ into: k, kind: d > 0 ? want : 'cut', seconds: +Math.max(0, d).toFixed(3), reason });
  }
  return out;
}

/**
 * The cut list and where everything lands.
 * src: { scenes: [sourceStartMs per scene], transitions: [sourceStartMs per transition into k or null],
 *        title: { start, ms } | null, end: { start, ms } | null }
 * -> { clips: [{ start, end }] (SOURCE ms, in play order), parts: [{ kind, scene?, outStart, ms }],
 *      outputMs, toOutput(sceneIndex, seconds) -> output ms }
 */
export function layout(scenes, transitions, src) {
  const d = (k) => transitions.find((t) => t.into === k)?.seconds ?? 0; // into scene k
  const clips = [];
  const parts = [];
  let out = 0;
  const push = (kind, start, ms, extra = {}) => {
    clips.push({ start: Math.round(start), end: Math.round(start + ms) });
    parts.push({ kind, outStart: out, ms: Math.round(ms), ...extra });
    out += Math.round(ms);
  };
  if (src.title) push('title', src.title.start, src.title.ms);
  scenes.forEach((s, k) => {
    const head = d(k) * 1000;
    const tail = (k + 1 < scenes.length ? d(k + 1) : 0) * 1000;
    const len = s.seconds * 1000;
    if (k > 0 && head > 0)
      push('transition', src.transitions[k], head, {
        scene: k,
        style: transitions.find((t) => t.into === k)?.kind,
      });
    push('scene', src.scenes[k] + head, len - head - tail, { scene: k, from: head });
  });
  if (src.end) push('end', src.end.start, src.end.ms);
  const sceneOut = (k) => parts.find((p) => p.kind === 'scene' && p.scene === k);
  const transOut = (k) => parts.find((p) => p.kind === 'transition' && p.scene === k);
  /** Output ms of a moment in scene k (seconds from the scene clip's start). */
  const toOutput = (k, seconds) => {
    const t = seconds * 1000;
    const s = sceneOut(k);
    if (t < s.from) return transOut(k).outStart + t; // in the blend into this scene
    if (t > s.from + s.ms) return transOut(k + 1).outStart + (t - s.from - s.ms); // in the blend out
    return s.outStart + (t - s.from);
  };
  return { clips, parts, outputMs: out, toOutput };
}

/**
 * Captions for the editor, in SOURCE ms of each scene clip, with measured
 * word timings. A speaker's name leads the line ("MIRA: ..."); it shares the
 * first word's start so the highlight begins with the speech.
 */
export function captionsFor(scenes, src, { names = true } = {}) {
  const out = [];
  scenes.forEach((s, k) => {
    const base = src.scenes[k];
    for (const c of s.captions) {
      const ms = (sec) => Math.round(base + sec * 1000);
      const start = ms(c.start);
      const end = ms(c.end);
      const words = c.words.map((w) => ({
        start: Math.max(start, ms(w.start)),
        end: Math.min(end, Math.max(ms(w.start), ms(w.end))),
      }));
      const label = names && c.name ? `${c.name.toUpperCase()}:` : null;
      out.push({
        start,
        end,
        text: [label, ...c.words.map((w) => w.text)].filter(Boolean).join(' '),
        words: label
          ? [{ start: words[0]?.start ?? start, end: words[0]?.start ?? start }, ...words]
          : words,
      });
    }
  });
  return out;
}

/** Where every spoken line should be heard in the finished video (output s). */
export function expectedLines(scenes, toOutput, offsetMs = 0) {
  return scenes.flatMap((s, k) =>
    s.lines.map((l) => ({
      beat: l.beat,
      speaker: l.speaker,
      file: l.file,
      at: (toOutput(k, l.at) + offsetMs) / 1000,
    })),
  );
}
