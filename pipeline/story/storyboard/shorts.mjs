/**
 * Moments that would work as YouTube Shorts: a window of beats, 15 to 58
 * seconds, that opens on a hook and is dense with reactions, action and
 * effects. Scores are simple and explained, so a person (or Claude) can see
 * why a moment was picked and change it.
 *
 *   suggestShorts(sb, { times?, max? }) -> [{ id, title, from, to, reason, hook, score, seconds }]
 */
const STRONG = new Set(['surprised', 'scared', 'angry']);
const BIG = new Set(['jump', 'cheer', 'swing', 'run_to', 'aim']);
const IMPACT = /block-break|impact|chime|magic|stylized-shot|pop/;

export function beatScore(b, firstInScene) {
  const why = [];
  let s = 0;
  if (b.highlight) {
    s += 5;
    why.push(`marked: ${b.highlight}`);
  }
  if (STRONG.has(b.emotion)) {
    s += 2;
    why.push(`${b.emotion} reaction`);
  } else if (b.emotion === 'happy' || b.emotion === 'smug') s += 0.5;
  if (b.text && /!\s*$/.test(b.text)) {
    s += 1;
    why.push('exclamation');
  }
  if (b.text && /\?\s*$/.test(b.text)) {
    s += 0.5;
    why.push('question');
  }
  const big = (b.actions ?? []).filter((a) => BIG.has(a.do));
  if (big.length) {
    s += 1.5 * Math.min(2, big.length);
    why.push(big.map((a) => a.do).join('+'));
  }
  if (b.vfx?.length) {
    s += 2;
    why.push('visual effect');
  }
  if ((b.sfx ?? []).some((x) => IMPACT.test(x.id))) {
    s += 1;
    why.push('sound hit');
  }
  if (firstInScene) s += 0.5;
  return { score: s, why };
}

/** Flatten beats in story order with their times (estimates unless measured times are given). */
export function timeline(sb, times = null) {
  const out = [];
  let t = 0;
  for (const scene of sb.scenes)
    scene.shots.forEach((shot, si) =>
      shot.beats.forEach((b, bi) => {
        const d = b.duration?.actual ?? b.duration?.estimate ?? 1;
        const start = times?.[b.id]?.start ?? t;
        const end = times?.[b.id]?.end ?? t + d;
        out.push({ beat: b, scene, start, end, first: si === 0 && bi === 0 });
        t = end;
      }),
    );
  return out;
}

export function suggestShorts(
  sb,
  { times = null, max = 3, minSeconds = 15, maxSeconds = 58 } = {},
) {
  const tl = timeline(sb, times);
  if (!tl.length) return [];
  const total = tl.at(-1).end - tl[0].start;
  const scored = tl.map((x) => ({ ...x, ...beatScore(x.beat, x.first) }));
  const lo = Math.min(minSeconds, total);
  const candidates = [];
  for (let i = 0; i < scored.length; i++) {
    // A Short should open on something: a line, a reaction or a big action.
    if (!(scored[i].beat.text || scored[i].score >= 1.5)) continue;
    let sum = 0;
    for (let j = i; j < scored.length; j++) {
      sum += scored[j].score;
      const len = scored[j].end - scored[i].start;
      if (len > maxSeconds) break;
      if (len < lo) continue;
      // Density with a bonus for a strong opening and a strong final beat.
      const value = sum / Math.sqrt(len) + scored[i].score * 0.4 + scored[j].score * 0.3;
      candidates.push({ i, j, value, len });
    }
  }
  candidates.sort((a, b) => b.value - a.value);
  const picked = [];
  for (const c of candidates) {
    if (picked.length >= max) break;
    if (picked.some((p) => !(c.j < p.i || c.i > p.j))) continue;
    picked.push(c);
  }
  return picked
    .sort((a, b) => a.i - b.i)
    .map((c, k) => {
      const span = scored.slice(c.i, c.j + 1);
      const reasons = [...new Set(span.flatMap((x) => x.why))].slice(0, 5);
      const hookBeat = span.find((x) => x.beat.text)?.beat;
      return {
        id: `short-${k + 1}`,
        title: `${span[0].scene.title ?? span[0].scene.id}${span[0].scene !== span.at(-1).scene ? ` → ${span.at(-1).scene.title ?? span.at(-1).scene.id}` : ''}`,
        from: span[0].beat.id,
        to: span.at(-1).beat.id,
        reason: reasons.length ? reasons.join(', ') : 'steady dialogue',
        ...(hookBeat ? { hook: hookBeat.text } : {}),
        score: Math.round(c.value * 100) / 100,
        seconds: Math.round(c.len * 10) / 10,
      };
    });
}
