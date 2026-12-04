/**
 * A vertical (9:16) version of a storyboard, for Shorts. Cropping the 16:9
 * render would cut characters in half and leave two-shots as slivers, so
 * the cameras are planned again instead and Blender renders the scene from
 * them:
 *
 *   - every shot in the reframed scenes is re-cut around whoever is talking
 *     or acting (one run of beats per character, merged when shorter than
 *     MIN_RUN seconds so the cutting never stutters)
 *   - dialogue: a medium close-up on the speaker (a close-up for a strong
 *     emotion), a slight push in
 *   - travel (walk, run, enter): full shot following the character
 *   - big action (jump, swing, hit, fall...): full shot on the character
 *   - narration and pauses keep the previous focus; with none, the original
 *     camera loosened to a full shot
 *
 * All beats stay (the story, the positions and the script check stay
 * intact); only the cameras and shot boundaries change. Beat ids are
 * renumbered; the map from old to new comes back with the board.
 */

const TRAVEL = new Set(['walk_to', 'run_to', 'sprint_to', 'enter', 'exit', 'climb']);
const BIG = new Set([
  'jump',
  'swing',
  'punch',
  'kick',
  'block',
  'hit_react',
  'knock_down',
  'fall',
  'cheer',
  'aim',
  'mine',
  'get_up',
]);
const STRONG = new Set(['surprised', 'scared', 'sad', 'angry']);
export const MIN_RUN = 1.6; // seconds

const seconds = (b) => b.duration?.actual ?? b.duration?.estimate ?? 1;

/** Who a beat is about: the speaker, else the first actor, else null. */
export function focusOf(b) {
  if (b.kind === 'dialogue' && b.character) return b.character;
  return b.actions?.[0]?.who ?? null;
}

/** The camera for a run of beats about `who` (null: keep `fallback`, loosened). */
export function verticalCamera(who, beats, fallback) {
  if (!who) {
    const loose = ['extreme_wide', 'wide'].includes(fallback.size) ? 'full' : fallback.size;
    const { preset, over, side, ...rest } = fallback;
    void preset;
    void over;
    void side;
    return { ...rest, size: loose };
  }
  const acts = beats.flatMap((b) => (b.actions ?? []).filter((a) => a.who === who));
  if (acts.some((a) => TRAVEL.has(a.do))) return { size: 'full', subject: who, move: 'follow' };
  if (acts.some((a) => BIG.has(a.do))) return { size: 'full', subject: who, move: 'static' };
  const strong = beats.some((b) => STRONG.has(b.emotion));
  return {
    size: strong ? 'closeup' : 'medium_close',
    subject: who,
    move: 'dolly_in',
    amount: 0.04,
  };
}

/** Split one shot's beats into runs by focus, merging runs shorter than MIN_RUN. */
export function runsOf(beats, start = null) {
  const runs = [];
  let focus = start;
  for (const b of beats) {
    const f = focusOf(b) ?? focus;
    focus = f;
    const last = runs.at(-1);
    if (last && last.who === f) last.beats.push(b);
    else runs.push({ who: f, beats: [b] });
  }
  // Merge short runs into a neighbour; a merged run with two people frames both.
  const len = (r) => r.beats.reduce((t, b) => t + seconds(b), 0);
  for (
    let k = runs.findIndex((r) => len(r) < MIN_RUN);
    k >= 0 && runs.length > 1;
    k = runs.findIndex((r) => len(r) < MIN_RUN)
  ) {
    const r = runs[k];
    const before = runs[k - 1];
    const after = runs[k + 1];
    // A quick line between two of the same person's stays on that person
    // (the line is heard off screen, like a reaction shot).
    if (before && after && before.who === after.who && !before.both && !after.both) {
      before.beats.push(...r.beats, ...after.beats);
      runs.splice(k, 2);
      continue;
    }
    const into = k > 0 ? k - 1 : k + 1;
    const t = runs[into];
    t.beats = into < k ? [...t.beats, ...r.beats] : [...r.beats, ...t.beats];
    if (t.who !== r.who)
      t.both = [...new Set([...(t.both ?? [t.who]), ...(r.both ?? [r.who])].filter(Boolean))];
    runs.splice(k, 1);
  }
  return runs;
}

/**
 * -> { board, beatMap: { oldId: newId } }
 * scenes: ids of the scenes to reframe (default all).
 */
export function reframeVertical(sb, { scenes = null } = {}) {
  const board = structuredClone(sb);
  board.id = `${sb.id}-vertical`;
  board.aspect = '9:16';
  board.shorts = [];
  const beatMap = {};
  for (const scene of board.scenes) {
    if (scenes && !scenes.includes(scene.id)) {
      for (const sh of scene.shots) for (const b of sh.beats) beatMap[b.id] = b.id;
      continue;
    }
    const planned = [];
    let focus = null;
    for (const sh of scene.shots) {
      for (const run of runsOf(sh.beats, focus)) {
        const camera =
          run.both?.length > 1
            ? { size: 'medium', subject: run.both, move: 'static' }
            : verticalCamera(run.who, run.beats, sh.camera);
        const prev = planned.at(-1);
        // The same framing twice in a row would be a jump cut: one shot instead.
        if (prev && JSON.stringify(prev.camera) === JSON.stringify(camera)) {
          prev.beats.push(...run.beats);
          prev.from.add(sh.id);
        } else
          planned.push({ camera, who: run.who, beats: [...run.beats], from: new Set([sh.id]) });
        focus = run.who ?? focus;
      }
    }
    scene.shots = planned.map((p, k) => {
      const id = `${scene.id}.sh${k + 1}`;
      return {
        id,
        camera: p.camera,
        notes: `vertical: ${p.who ?? 'scene'} (from ${[...p.from].join(', ')})`,
        beats: p.beats.map((b, m) => {
          beatMap[b.id] = `${id}.b${m + 1}`;
          return { ...b, id: beatMap[b.id] };
        }),
      };
    });
  }
  return { board, beatMap };
}
