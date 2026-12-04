/**
 * Reads a story script (plain text or Markdown) into tokens with line numbers.
 * The parser builds the storyboard from these tokens, and the fidelity check
 * uses the same tokens to make sure no spoken line was dropped or rewritten.
 *
 * Understood (all optional, mix freely):
 *   # Title
 *   Game: minecraft  Format: short  Series: kip-and-nova  Episode: 2  Aspect: 9:16
 *   ## Characters   - Kip: curious explorer (aka Kipper)
 *   ## Scene 1: The meadow at sunset      (or INT./EXT. headings, or "Scene 2 - ...")
 *   KIP: (excited) Nova! Over here!        Kip (excited): ...   **Kip:** ...
 *   KIP                                    (screenplay style: name line, then speech)
 *   (excited)
 *   Nova! Over here!
 *   NARRATOR: ...   or   > narration in a blockquote
 *   [SFX: block break] [MUSIC: tense] [VFX: sparkles] [CAMERA: close-up on Kip] [SHORT: the reveal] [PAUSE: 2]
 *   Anything else is action prose: "Kip runs to the cottage and waves."
 */
import { norm } from './vocab.mjs';

export const META_KEYS = ['game', 'format', 'series', 'episode', 'aspect', 'logline', 'title'];
const CUE_RE = /\[(SFX|SOUND|MUSIC|VFX|FX|CAMERA|SHOT|SHORT|PAUSE|NOTE)\b\s*:?\s*([^\]]*)\]/gi;
const NARRATOR_RE = /^(narrator|narration|v\.?o\.?|voice[- ]over)$/i;
const NOT_SPEAKERS = new Set([
  'note',
  'notes',
  'location',
  'time',
  'setting',
  'scene',
  'title',
  'logline',
  'summary',
  'moral',
  'cut to',
  'fade in',
  'fade out',
  'later',
  'meanwhile',
  'tip',
  'warning',
]);

/** Spoken words: the line without stage directions in (parentheses) or *asterisks*. */
export function spoken(text) {
  return String(text)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/(^|\s)\*[^*]+\*(?=\s|$|[.,!?])/g, ' ')
    .replace(/^["“]|["”]$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stage directions inside a line: "(excited)", "*waves*". */
export function directions(text) {
  const out = [];
  for (const m of String(text).matchAll(/\(([^)]*)\)|(?:^|\s)\*([^*]+)\*/g))
    out.push((m[1] ?? m[2]).trim());
  return out.filter(Boolean);
}

function speakerName(raw) {
  const name = raw
    .replace(/\*\*/g, '')
    .replace(/\s*\((v\.?o\.?|o\.?s\.?|cont'?d)\)\s*$/i, '')
    .trim();
  if (!name || name.length > 32 || NOT_SPEAKERS.has(name.toLowerCase())) return null;
  if (NARRATOR_RE.test(name)) return 'NARRATOR';
  // One to three words, each starting with a capital letter (or all caps).
  if (!/^[A-Z][\w'-]*(\s+[A-Z][\w'-]*){0,2}$/.test(name)) return null;
  return name;
}

/**
 * tokens: {type, line, ...}
 *   title {text}; meta {key, value}; character {name, about}; scene {text};
 *   dialogue {speaker, text, raw, directions[]}; narration {text, raw};
 *   action {text}; cue {cue, value}
 */
export function lex(source) {
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const tokens = [];
  let section = 'top';
  let pendingSpeaker = null; // screenplay style: NAME on its own line
  let inFront = false;
  const push = (t) => tokens.push(t);

  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    const raw = lines[i];
    const line = raw.trim();
    if (i === 0 && line === '---') {
      inFront = true;
      continue;
    }
    if (inFront) {
      if (line === '---') inFront = false;
      else {
        const m = line.match(/^([A-Za-z]+)\s*:\s*(.+)$/);
        if (m && META_KEYS.includes(m[1].toLowerCase()))
          push({ type: 'meta', line: n, key: m[1].toLowerCase(), value: m[2].trim() });
      }
      continue;
    }
    if (!line) {
      pendingSpeaker = null;
      continue;
    }
    if (/^<!--.*-->$/.test(line)) continue;

    let m;
    if ((m = line.match(/^#\s+(.+)$/))) {
      push({ type: 'title', line: n, text: m[1].trim() });
      continue;
    }
    if ((m = line.match(/^#{2,4}\s+(.+)$/))) {
      const text = m[1].trim();
      if (/^(characters|cast|who'?s who)\b/i.test(text)) {
        section = 'characters';
        continue;
      }
      section = 'story';
      push({ type: 'scene', line: n, text });
      continue;
    }
    if (/^(INT|EXT|INT\.?\/EXT)[.\s]/.test(line) || /^scene\s+\d+\b/i.test(line)) {
      section = 'story';
      push({
        type: 'scene',
        line: n,
        text: line.replace(/^scene\s+(\d+)\s*[:.\-—]*\s*/i, 'Scene $1: '),
      });
      continue;
    }
    if (section === 'characters') {
      m = line.match(/^[-*+]\s+\**([^:*—–-]+?)\**\s*(?:[:—–-]\s*(.*))?$/);
      if (m) {
        push({ type: 'character', line: n, name: m[1].trim(), about: (m[2] ?? '').trim() });
        continue;
      }
    }
    if (section === 'top' && (m = line.match(/^\**([A-Za-z]+)\**\s*:\s*(.+)$/))) {
      if (META_KEYS.includes(m[1].toLowerCase())) {
        push({ type: 'meta', line: n, key: m[1].toLowerCase(), value: m[2].trim() });
        continue;
      }
    }

    // Cues anywhere on the line; a line that is only cues produces nothing else.
    const cues = [...line.matchAll(CUE_RE)];
    for (const c of cues)
      push({ type: 'cue', line: n, cue: c[1].toUpperCase(), value: c[2].trim() });
    const rest = line
      .replace(CUE_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\*\*([^*:]+):\*\*/, '$1:'); // **Name:** speech
    if (!rest) continue;
    if (section === 'top') section = 'story';

    if ((m = rest.match(/^>\s*(.+)$/))) {
      push({ type: 'narration', line: n, text: spoken(m[1]), raw: m[1] });
      continue;
    }
    // NAME (direction): speech   |   **Name:** speech   |   Name: speech
    m = rest.match(/^(\*\*[^*]+\*\*|[A-Za-z][\w' .-]{0,40}?)\s*(\([^)]*\))?\s*:\s*(\*\*)?\s*(.+)$/);
    if (m) {
      const speaker = speakerName(m[1].replace(/\*\*/g, '').replace(/:$/, ''));
      if (speaker) {
        const body = `${m[2] ?? ''} ${m[4]}`.trim();
        const tok =
          speaker === 'NARRATOR'
            ? { type: 'narration', line: n, text: spoken(body), raw: body }
            : {
                type: 'dialogue',
                line: n,
                speaker,
                text: spoken(body),
                raw: body,
                directions: directions(body),
              };
        if (tok.text) push(tok);
        continue;
      }
    }
    // Screenplay: an all-caps name alone on a line, optionally with (direction).
    m = rest.match(/^([A-Z][A-Z0-9' .-]{1,30}?)\s*(\([^)]*\))?$/);
    if (
      m &&
      !/[a-z]/.test(m[1]) &&
      speakerName(m[1].trim()) &&
      m[1].trim().split(/\s+/).length <= 3
    ) {
      pendingSpeaker = { name: speakerName(m[1].trim()), dirs: m[2] ? [m[2].slice(1, -1)] : [] };
      continue;
    }
    if (pendingSpeaker) {
      if (/^\([^)]*\)$/.test(rest)) {
        pendingSpeaker.dirs.push(rest.slice(1, -1));
        continue;
      }
      const sp = pendingSpeaker.name;
      const last = tokens.findLast((x) => x.type !== 'cue');
      // Speech that wraps over several lines continues the same token.
      if (last && last.line === n - 1 && last._screenplay && last.speaker === sp) {
        last.raw += ` ${rest}`;
        last.text = spoken(last.raw);
        last.directions = directions(last.raw);
        last.end = n;
        continue;
      }
      const body = `${pendingSpeaker.dirs.map((d) => `(${d})`).join(' ')} ${rest}`.trim();
      push(
        sp === 'NARRATOR'
          ? {
              type: 'narration',
              line: n,
              text: spoken(body),
              raw: body,
              speaker: sp,
              _screenplay: true,
            }
          : {
              type: 'dialogue',
              line: n,
              speaker: sp,
              text: spoken(body),
              raw: body,
              directions: directions(body),
              _screenplay: true,
            },
      );
      pendingSpeaker.dirs = [];
      continue;
    }
    push({ type: 'action', line: n, text: rest.replace(/^[-*+]\s+/, '') });
  }
  // A cue on the same line as speech or action belongs to it: put it after.
  return tokens
    .map((t, i) => ({ t, i }))
    .sort((a, b) => a.t.line - b.t.line || (a.t.type === 'cue') - (b.t.type === 'cue') || a.i - b.i)
    .map((x) => x.t);
}

/** Every spoken line in a script (dialogue and narration), for the fidelity check. */
export function spokenLines(source) {
  return lex(source)
    .filter((t) => t.type === 'dialogue' || t.type === 'narration')
    .map((t) => ({
      line: t.line,
      speaker: t.type === 'narration' ? 'NARRATOR' : t.speaker,
      text: t.text,
      norm: norm(t.text),
    }));
}
