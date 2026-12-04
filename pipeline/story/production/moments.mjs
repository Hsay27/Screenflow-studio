/**
 * The moments of an episode worth showing, read from the storyboard and its
 * measured timings (what is actually said and done, never guessed):
 *
 *   twist      a surprise or reveal: "wait", "it was you", "all along",
 *              surprised reactions, reveal cameras, a narrator's turn
 *   emotional  sad, scared or angry moments, whispered or quiet lines,
 *              "sorry", "promise", "thank you", "afraid"...
 *   funny      laughs, smug and deadpan lines, facepalms and shrugs,
 *              "oops", "seriously?", comic sound hits
 *   action     jumps, runs, swings, hits, falls, effects and impacts
 *
 * classifyBeats(sb, times) scores every beat by category, with the reasons.
 * pickShorts(sb, times, opts) chooses 3 to 5 Shorts (20 to 60 s): complete
 * moments that open strong, end on a payoff and never cut a question from
 * its answer. Fewer when the episode does not have enough good ones; the
 * report says why.
 */
import { timeline } from '../storyboard/shorts.mjs';

const ACTION_BIG = new Set([
  'jump',
  'run_to',
  'sprint_to',
  'swing',
  'punch',
  'kick',
  'block',
  'hit_react',
  'knock_down',
  'fall',
  'climb',
  'aim',
  'mine',
]);
const FUNNY_ACTIONS = new Set(['facepalm', 'shrug', 'emote', 'shake_head', 'hands_on_hips']);
const CHEER = new Set(['cheer', 'clap']);
const TWIST_WORDS =
  /\b(wait|turns out|all along|the whole time|no way|actually|impossible|it was (you|him|her|them)|that('s| is) not|not a|behind you|it'?s a trap|who (took|did)|you knew|lied)\b/i;
const EMOTION_WORDS =
  /\b(sorry|miss (you|him|her)|promise|thank you|thanks|afraid|alone|love|forgive|goodbye|remember|scared|don'?t leave|trust (me|you)|proud)\b/i;
const FUNNY_WORDS =
  /\b(haha|ha ha|lol|oops|seriously|really\?|obviously|definitely|of course|whatever|nice try|best\.|worst|ever\.)\b/i;
const FUNNY_DIRECTION = /laugh|giggl|snort|sarcas|deadpan|teas|smirk|grin|mock|dry/i;
const QUIET_DIRECTION = /whisper|quiet|soft|tear|cry|sob|trembl|gentl|shak/i;
const IMPACT = /block-break|impact|thud|land|hit|crash|explo|magic|stylized-shot|whoosh/;
const COMIC = /pop|boing|fail|squeak|honk/;

const add = (o, k, v, why, reason) => {
  o[k] = (o[k] ?? 0) + v;
  why.push(reason);
};

/** Category scores of one beat: { categories: { twist?, emotional?, funny?, action? }, score, why }. */
export function classifyBeat(b, ctx = {}) {
  const c = {};
  const why = [];
  const text = b.text ?? '';
  const dir = `${b.direction ?? ''} ${b.description ?? ''}`;
  const acts = b.actions ?? [];
  if (b.highlight) add(c, 'marked', 4, why, `marked: ${b.highlight}`);
  // twist
  if (b.emotion === 'surprised') add(c, 'twist', 2, why, 'surprised');
  if (TWIST_WORDS.test(text)) add(c, 'twist', 2, why, `"${TWIST_WORDS.exec(text)[0]}"`);
  if (ctx.camera?.preset === 'reveal') add(c, 'twist', 1.5, why, 'reveal shot');
  if (b.kind === 'narration' && text) add(c, 'twist', 0.75, why, 'narrator');
  if (/\?!|!\?/.test(text)) add(c, 'twist', 1, why, '"?!"');
  // emotional
  if (b.emotion === 'sad' || b.emotion === 'scared') add(c, 'emotional', 2, why, b.emotion);
  if (b.emotion === 'angry') add(c, 'emotional', 1.5, why, 'angry');
  if (QUIET_DIRECTION.test(dir)) add(c, 'emotional', 1, why, QUIET_DIRECTION.exec(dir)[0]);
  if (EMOTION_WORDS.test(text)) add(c, 'emotional', 1.5, why, `"${EMOTION_WORDS.exec(text)[0]}"`);
  // funny
  if (b.emotion === 'smug') add(c, 'funny', 1.5, why, 'smug');
  if (FUNNY_DIRECTION.test(dir)) add(c, 'funny', 2, why, FUNNY_DIRECTION.exec(dir)[0]);
  if (FUNNY_WORDS.test(text)) add(c, 'funny', 1.5, why, `"${FUNNY_WORDS.exec(text)[0]}"`);
  const comicActs = acts.filter((a) => FUNNY_ACTIONS.has(a.do));
  if (comicActs.length) add(c, 'funny', 1.5, why, comicActs.map((a) => a.do).join('+'));
  if ((b.sfx ?? []).some((x) => COMIC.test(x.id))) add(c, 'funny', 0.75, why, 'comic sound');
  // action
  const big = acts.filter((a) => ACTION_BIG.has(a.do));
  if (big.length)
    add(c, 'action', 1.5 * Math.min(2, big.length), why, big.map((a) => a.do).join('+'));
  if (b.vfx?.length) add(c, 'action', 2, why, 'visual effect');
  if ((b.sfx ?? []).some((x) => IMPACT.test(x.id))) add(c, 'action', 1, why, 'impact sound');
  // general energy: a line, an exclamation, a reaction
  let energy = 0;
  if (text) energy += 0.5;
  if (/!\s*$/.test(text)) energy += 0.5;
  if (acts.some((a) => CHEER.has(a.do))) energy += 1;
  const score = Object.values(c).reduce((s, v) => s + v, 0) + energy;
  return { categories: c, score, why };
}

/** Every beat in story order with its times and scores. times: plan.beats (measured). */
export function classifyBeats(sb, times = null) {
  const cam = {};
  for (const s of sb.scenes)
    for (const sh of s.shots) for (const b of sh.beats) cam[b.id] = sh.camera;
  return timeline(sb, times).map((x, i, all) => {
    const prev = all[i - 1];
    return {
      id: x.beat.id,
      beat: x.beat,
      scene: x.scene.id,
      sceneTitle: x.scene.title ?? x.scene.id,
      start: x.start,
      end: x.end,
      firstInScene: !prev || prev.scene !== x.scene,
      lastInScene: !all[i + 1] || all[i + 1].scene !== x.scene,
      ...classifyBeat(x.beat, { camera: cam[x.beat.id] }),
    };
  });
}

const main = (cats) => {
  const e = Object.entries(cats).filter(([k]) => k !== 'marked');
  return e.length ? e.sort((a, b) => b[1] - a[1])[0][0] : null;
};

/**
 * Score one window of beats [i, j] as a Short. -> { value, notes } or null.
 *   opening  something happens in the first 3 s (a line, a reaction, action)
 *   payoff   it ends on a scene end, a reaction or a laugh, not mid-exchange
 *   context  it does not start on an answer to a question it cut off
 */
export function windowValue(beats, i, j, { minSeconds, maxSeconds }) {
  const len = beats[j].end - beats[i].start;
  if (len > maxSeconds || len < minSeconds) return null;
  const span = beats.slice(i, j + 1);
  const notes = [];
  const sum = span.reduce((s, b) => s + b.score, 0);
  let value = sum / Math.sqrt(len);
  // Opening: the strongest beat that starts in the first 3 s.
  const opening = Math.max(
    0,
    ...span.filter((b) => b.start - beats[i].start < 3).map((b) => b.score),
  );
  if (opening < 1) return null; // a Short must not open on nothing
  value += opening * 0.5;
  if (opening >= 2) notes.push('strong opening');
  // Peak: something worth watching to the end.
  const peak = span.reduce((a, b) => (b.score > a.score ? b : a));
  if (peak.score < 2) return null;
  // Payoff at the end.
  const last = beats[j];
  if (last.lastInScene) {
    value += 1;
    notes.push('ends with its scene');
  }
  if (/\?\s*$/.test(last.beat.text ?? '') && beats[j + 1]?.beat.text) {
    value -= 2;
    notes.push('ends on an unanswered question');
  }
  if (last.score >= 1.5 && last !== peak) {
    value += 0.5;
    notes.push('ends on a reaction');
  }
  // Context at the start.
  const before = beats[i - 1];
  if (
    before &&
    !beats[i].firstInScene &&
    /\?\s*$/.test(before.beat.text ?? '') &&
    beats[i].beat.text
  ) {
    value -= 1.5;
    notes.push('starts on an answer');
  }
  if (beats[i].firstInScene) value += 0.4;
  // Fewer scene changes keep a Short one story.
  const scenes = new Set(span.map((b) => b.scene)).size;
  value -= 0.5 * (scenes - 1);
  // Comfortable length.
  if (len >= 25 && len <= 45) value += 0.3;
  return { value, len, peak, notes };
}

/**
 * Choose Shorts. opts: { count: [min, max], seconds: [min, max], threshold }
 * -> { shorts: [...], considered, enough, note }
 */
export function pickShorts(
  sb,
  times,
  { count = [3, 5], seconds = [20, 60], threshold = 1.5 } = {},
) {
  const beats = classifyBeats(sb, times);
  const [minSeconds, maxSeconds] = seconds;
  const cands = [];
  for (let i = 0; i < beats.length; i++)
    for (let j = i; j < beats.length; j++) {
      if (beats[j].end - beats[i].start > maxSeconds) break;
      const v = windowValue(beats, i, j, { minSeconds, maxSeconds });
      if (v && v.value >= threshold) cands.push({ i, j, ...v });
    }
  cands.sort((a, b) => b.value - a.value);
  const picked = [];
  for (const c of cands) {
    if (picked.length >= count[1]) break;
    if (picked.some((p) => !(c.j < p.i || c.i > p.j))) continue;
    picked.push(c);
  }
  picked.sort((a, b) => a.i - b.i);
  const shorts = picked.map((c, k) => {
    const span = beats.slice(c.i, c.j + 1);
    const cats = {};
    for (const b of span)
      for (const [n, v] of Object.entries(b.categories)) cats[n] = (cats[n] ?? 0) + v;
    const kind = main(cats) ?? 'moment';
    const hook = span.find((b) => b.beat.text)?.beat.text ?? null;
    const peakLine = c.peak.beat.text ?? c.peak.beat.description ?? null;
    return {
      id: `short-${k + 1}`,
      kind,
      categories: Object.fromEntries(Object.entries(cats).map(([n, v]) => [n, +v.toFixed(2)])),
      from: span[0].id,
      to: span.at(-1).id,
      start: +span[0].start.toFixed(3),
      end: +span.at(-1).end.toFixed(3),
      seconds: +(span.at(-1).end - span[0].start).toFixed(1),
      scenes: [...new Set(span.map((b) => b.scene))],
      sceneTitles: [...new Set(span.map((b) => b.sceneTitle))],
      hook,
      peak: { beat: c.peak.id, at: +c.peak.start.toFixed(3), line: peakLine, why: c.peak.why },
      characters: [
        ...new Set(
          span
            .flatMap((b) => [b.beat.character, ...(b.beat.actions ?? []).map((a) => a.who)])
            .filter(Boolean),
        ),
      ],
      reasons: [...new Set([...span.flatMap((b) => b.why), ...c.notes])].slice(0, 8),
      score: +c.value.toFixed(2),
    };
  });
  const enough = shorts.length >= count[0];
  return {
    shorts,
    considered: cands.length,
    enough,
    note: enough
      ? `${shorts.length} Shorts`
      : `only ${shorts.length} good moment${shorts.length === 1 ? '' : 's'} of ${seconds[0]}–${seconds[1]} s (wanted ${count[0]}–${count[1]}); a longer or busier episode gives more`,
  };
}

/** The strongest moments by category, for chapters, thumbnails and descriptions. */
export function highlights(sb, times, { per = 3 } = {}) {
  const beats = classifyBeats(sb, times);
  const out = {};
  for (const cat of ['twist', 'emotional', 'funny', 'action'])
    out[cat] = beats
      .filter((b) => (b.categories[cat] ?? 0) >= 1.5)
      .sort((a, b) => b.categories[cat] - a.categories[cat])
      .slice(0, per)
      .map((b) => ({
        beat: b.id,
        scene: b.scene,
        at: +b.start.toFixed(3),
        line: b.beat.text ?? b.beat.description ?? null,
        character: b.beat.character ?? b.beat.actions?.[0]?.who ?? null,
        emotion: b.beat.emotion ?? null,
        score: +b.categories[cat].toFixed(2),
        why: b.why,
      }));
  return out;
}
