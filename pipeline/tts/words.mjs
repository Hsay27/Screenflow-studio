/**
 * Timed words from a voice or an aligner, put onto the words of the script.
 *
 * Captions must show the script's words (with their punctuation and
 * spelling), but timings come from what was spoken: Windows speech drops
 * punctuation, an aligner may hear "look out" for "lookout" or "twenty five"
 * for "25", and a pronunciation alias may say "Noh-vah" for "Nova".
 * timeWords() matches the two lists (edit-distance alignment on normalised
 * words) and gives every script word a start and end.
 */

/** Words of a line as shown: split on spaces, keeping punctuation. */
export const scriptWords = (text) => String(text).split(/\s+/).filter(Boolean);

/** Lowercase letters and digits only ("Nova!" -> "nova", "don't" -> "dont"). */
export const norm = (w) =>
  String(w)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

const ONES =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const TENS = ' ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

/** 42 -> "forty-two", 1905 -> "one thousand nine hundred five" (English, 0..999999). */
export function numberWords(n) {
  n = Math.floor(Math.abs(n));
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000)
    return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ''}`;
  if (n < 1000000)
    return `${numberWords(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${numberWords(n % 1000)}` : ''}`;
  return String(n);
}

/**
 * Heard words with numbers spelt out ("42" -> "forty-two"), so they match a
 * script that writes them as words. Each spelt word keeps the number's time.
 */
export function spellNumbers(words) {
  return words.flatMap((w) => {
    const m = /^([^\p{N}]*?)(\d{1,6})([^\p{N}]*)$/u.exec(w.text);
    if (!m) return [w];
    const parts = numberWords(Number(m[2])).split(' ');
    const span = (w.end - w.start) / parts.length;
    return parts.map((p, i) => ({
      ...w,
      text: `${i === 0 ? m[1] : ''}${p}${i === parts.length - 1 ? m[3] : ''}`,
      start: w.start + i * span,
      end: w.start + (i + 1) * span,
    }));
  });
}

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m || !n) return Math.max(m, n);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** 0 for the same word, up to 1 for unrelated words. */
const cost = (a, b) => (a === b ? 0 : lev(a, b) / Math.max(a.length, b.length, 1));

/**
 * timeWords(timed, text) -> [{ text, start, end, matched }] for every script word.
 * timed: [{ text, start, end }] in ms. Script words with no spoken match are
 * placed between their neighbours in proportion to their length.
 */
export function timeWords(timed, text) {
  const shown = scriptWords(text);
  const a = shown.map(norm);
  const spoken = (timed ?? []).filter((w) => norm(w.text));
  const b = spoken.map((w) => norm(w.text));
  const m = a.length;
  const n = b.length;
  // Edit-distance alignment; a substitution costs by spelling distance, a gap 0.75.
  const GAP = 0.75;
  const D = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
  const back = Array.from({ length: m + 1 }, () => new Uint8Array(n + 1));
  for (let i = 1; i <= m; i++) {
    D[i][0] = i * GAP;
    back[i][0] = 1;
  }
  for (let j = 1; j <= n; j++) {
    D[0][j] = j * GAP;
    back[0][j] = 2;
  }
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++) {
      const sub = D[i - 1][j - 1] + cost(a[i - 1], b[j - 1]);
      const del = D[i - 1][j] + GAP; // script word not spoken (as a separate word)
      const ins = D[i][j - 1] + GAP; // spoken word not in the script
      if (sub <= del && sub <= ins) {
        D[i][j] = sub;
        back[i][j] = 0;
      } else if (del <= ins) {
        D[i][j] = del;
        back[i][j] = 1;
      } else {
        D[i][j] = ins;
        back[i][j] = 2;
      }
    }
  const owner = new Array(n).fill(-1); // spoken j -> script i
  const match = new Array(m).fill(-1);
  for (let i = m, j = n; i > 0 || j > 0;) {
    const k = back[i][j];
    if (i > 0 && j > 0 && k === 0) {
      if (cost(a[i - 1], b[j - 1]) < 0.75) {
        match[i - 1] = j - 1;
        owner[j - 1] = i - 1;
      }
      i--;
      j--;
    } else if (i > 0 && (j === 0 || k === 1)) i--;
    else j--;
  }
  // Spoken words left over ("look" + "out" for "lookout"): they belong to the
  // script word before them when that one is matched, else the one after.
  const out = shown.map((t) => ({ text: t, start: null, end: null, matched: false }));
  for (let j = 0; j < n; j++) {
    let i = owner[j];
    if (i < 0) {
      const before = owner.slice(0, j).findLast((x) => x >= 0);
      const after = owner.slice(j + 1).find((x) => x >= 0);
      const cand = before ?? after;
      // Join it only to a neighbour whose spelling it continues; otherwise it is an extra word.
      if (cand != null && (a[cand].includes(b[j]) || b[j].length <= 2)) i = cand;
    }
    if (i < 0) continue;
    const o = out[i];
    o.start = o.start == null ? spoken[j].start : Math.min(o.start, spoken[j].start);
    o.end = o.end == null ? spoken[j].end : Math.max(o.end, spoken[j].end);
    o.matched = true;
  }
  // Unmatched script words: share the gap between matched neighbours.
  const first = spoken[0]?.start ?? 0;
  const last = spoken.at(-1)?.end ?? first;
  for (let i = 0; i < m;) {
    if (out[i].start != null) {
      i++;
      continue;
    }
    let k = i;
    while (k < m && out[k].start == null) k++;
    const t0 = i > 0 ? out[i - 1].end : first;
    const t1 = k < m ? out[k].start : last;
    const len = out.slice(i, k).reduce((s, w) => s + w.text.length + 1, 0);
    let t = t0;
    for (let x = i; x < k; x++) {
      const d = (Math.max(0, t1 - t0) * (out[x].text.length + 1)) / len;
      out[x].start = t;
      out[x].end = t + d;
      t += d;
    }
    i = k;
  }
  return out.map((w) => ({ ...w, start: round1(w.start), end: round1(w.end) }));
}

const round1 = (v) => Math.round(v * 10) / 10;

/**
 * Aligners sometimes squeeze a word to a few milliseconds next to one they
 * misheard. A word shorter than its fair minimum (about 45 ms per letter,
 * 90..350 ms) takes time across the shared boundary from a neighbour that has
 * more than it needs. Boundaries move; the line's start and end do not.
 */
export function balanceWords(words) {
  const out = words.map((w) => ({ ...w }));
  const need = (w) => Math.max(90, Math.min(350, 45 * norm(w.text).length));
  for (let pass = 0; pass < 2; pass++)
    for (let i = 0; i < out.length; i++) {
      const w = out[i];
      const short = need(w) - (w.end - w.start);
      if (short <= 0) continue;
      const next = out[i + 1];
      const prev = out[i - 1];
      const spareNext = next && next.start <= w.end + 1 ? next.end - next.start - need(next) : 0;
      const sparePrev = prev && prev.end >= w.start - 1 ? prev.end - prev.start - need(prev) : 0;
      if (spareNext >= sparePrev && spareNext > 0) {
        const d = Math.min(short, spareNext);
        w.end += d;
        next.start += d;
      } else if (sparePrev > 0) {
        const d = Math.min(short, sparePrev);
        w.start -= d;
        prev.end -= d;
      }
    }
  return out.map((w) => ({ ...w, start: round1(w.start), end: round1(w.end) }));
}

/**
 * Snap word edges to measured speech: a word does not start inside a pause
 * before it or run on into the pause after it. pauses: [[startMs, endMs]].
 */
export function snapToSpeech(words, pauses) {
  return words.map((w) => {
    let { start, end } = w;
    for (const [p0, p1] of pauses) {
      if (start >= p0 && start < p1 && end > p1) start = p1; // started in a pause
      if (end > p0 && end <= p1 && start < p0) end = p0; // ran into a pause
    }
    return { ...w, start, end: Math.max(end, start + 30) };
  });
}
