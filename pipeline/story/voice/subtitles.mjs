/**
 * Word-timed subtitles from the measured speech.
 *
 *   subtitleCues(lines)   lines: [{ beat, speaker, name, at (s, where the audio starts),
 *                          words: [{text,start,end}] (ms in the audio), end (s, line may not pass) }]
 *                         -> cues [{ speaker, name, start, end, words: [{text,start,end}] (s) }]
 *   toAss / toVtt / toSrt (cues, opts) -> file text
 *
 * A cue never holds two speakers, breaks at sentence ends and pauses, holds
 * at most 42 characters, stays up at least 0.7 s (when the next cue allows)
 * and disappears 40 ms before the next one starts, so cues never overlap.
 */
const MAX_CHARS = 42;
const MIN_SEC = 0.7;
const TAIL_SEC = 0.25;
const GAP_SEC = 0.04;

export function subtitleCues(lines) {
  const cues = [];
  for (const l of lines) {
    let cur = null;
    const flush = () => {
      if (cur) cues.push(cur);
      cur = null;
    };
    for (const [i, w] of l.words.entries()) {
      // A word cannot end after the next one starts (aligners overlap them by
      // a few ms); clamped, a cue split between them never overlaps the next.
      const next = l.words[i + 1];
      const endMs = next ? Math.max(w.start, Math.min(w.end, next.start)) : w.end;
      const word = { text: w.text, start: l.at + w.start / 1000, end: l.at + endMs / 1000 };
      if (
        cur &&
        (cur.text.length + 1 + word.text.length > MAX_CHARS ||
          word.start - cur.words.at(-1).end > 0.5 ||
          word.end - cur.start > 3.2)
      )
        flush();
      if (!cur)
        cur = {
          beat: l.beat,
          speaker: l.speaker,
          name: l.name,
          lineEnd: l.end,
          start: word.start,
          end: word.end,
          text: word.text,
          words: [word],
        };
      else {
        cur.text += ` ${word.text}`;
        cur.end = word.end;
        cur.words.push(word);
      }
      if (/[.!?…]["”’)]*$/.test(word.text)) flush();
    }
    flush();
  }
  cues.sort((a, b) => a.start - b.start);
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    const limit = Math.min(next ? next.start - GAP_SEC : Infinity, c.lineEnd ?? Infinity);
    c.end = Math.min(Math.max(c.end + TAIL_SEC, c.start + MIN_SEC), limit);
    c.end = Math.max(c.end, c.words.at(-1).end); // never before the last word is said
    delete c.lineEnd;
  });
  return cues;
}

const pad = (n, k = 2) => String(n).padStart(k, '0');
function clock(sec, sep = '.', msDigits = 3, hourDigits = 2) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const f = ms % 1000;
  return `${pad(h, hourDigits)}:${pad(m)}:${pad(s)}${sep}${msDigits === 2 ? pad(Math.floor(f / 10)) : pad(f, 3)}`;
}

/** Distinct, readable colours per speaker (ASS uses &HBBGGRR&). */
const PALETTE = ['FFD24A', '7FD3FF', 'A6F08C', 'FF9EC4', 'C9A6FF', 'FFB36B'];
const assColour = (hex) => `&H${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}&`;

export function speakerColours(cues) {
  const order = [...new Set(cues.map((c) => c.speaker).filter((s) => s !== 'narrator'))];
  return Object.fromEntries(order.map((s, i) => [s, PALETTE[i % PALETTE.length]]));
}

/** ASS with karaoke: each word lights up from grey to white as it is spoken. */
export function toAss(cues, { width = 1280, height = 720, title = 'Subtitles' } = {}) {
  const colours = speakerColours(cues);
  const size = Math.round(height * 0.05);
  const esc = (s) => s.replace(/[{}\\]/g, '');
  const head = `[Script Info]
Title: ${esc(title)}
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Line,Segoe UI,${size},&H00FFFFFF,&H00B4B4B4,&H00101010,&H80000000,1,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(size / 14))},1,2,40,40,${Math.round(height * 0.06)},1
Style: Narrator,Segoe UI,${size},&H00FFFFFF,&H00B4B4B4,&H00101010,&H80000000,0,1,0,0,100,100,0,0,1,${Math.max(2, Math.round(size / 14))},1,2,40,40,${Math.round(height * 0.06)},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const events = cues.map((c) => {
    const narrator = c.speaker === 'narrator';
    let t = c.start;
    let body = narrator
      ? ''
      : `{\\c${assColour(colours[c.speaker])}\\K0}${esc(c.name.toUpperCase())}: {\\r}`;
    for (const w of c.words) {
      const lead = Math.round((w.start - t) * 100); // silence before the word: nothing lights
      if (lead > 0) body += `{\\k${lead}}`;
      const dur = Math.max(1, Math.round((w.end - Math.max(w.start, t)) * 100));
      body += `{\\kf${dur}}${esc(w.text)} `;
      t = Math.max(t, w.start) + dur / 100;
    }
    return `Dialogue: 0,${clock(c.start, '.', 2, 1)},${clock(c.end, '.', 2, 1)},${narrator ? 'Narrator' : 'Line'},${esc(c.name)},0,0,0,,${body.trim()}`;
  });
  return `${head}${events.join('\n')}\n`;
}

/** WebVTT with the speaker as a voice span and a timestamp before each word. */
export function toVtt(cues) {
  const out = ['WEBVTT', ''];
  cues.forEach((c, i) => {
    out.push(String(i + 1), `${clock(c.start)} --> ${clock(c.end)}`);
    const words = c.words
      .map((w, k) => (k === 0 ? w.text : `<${clock(w.start)}>${w.text}`))
      .join(' ');
    out.push(c.speaker === 'narrator' ? words : `<v ${c.name}>${words}`, '');
  });
  return `${out.join('\n')}\n`;
}

export function toSrt(cues) {
  return `${cues
    .map(
      (c, i) =>
        `${i + 1}\n${clock(c.start, ',')} --> ${clock(c.end, ',')}\n${c.speaker === 'narrator' ? '' : `${c.name}: `}${c.text}\n`,
    )
    .join('\n')}`;
}
