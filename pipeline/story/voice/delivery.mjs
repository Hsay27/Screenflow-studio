/**
 * How a line is spoken: the character's voice, the line's emotion and
 * direction, and pronunciations. Pure functions (tested without any voice).
 *
 * A character voice (storyboard characters[].voice, defaulting to the cast sheet):
 *   engine        sapi | piper | elevenlabs | recording | none
 *   voice         Windows voice name, or ElevenLabs voice name or id
 *   model         Piper voice (tools.json id) or ElevenLabs model id
 *   speaker       Piper speaker number
 *   rate          speed (1 = normal)
 *   pitch         semitones up (+) or down (-), applied after synthesis
 *   volume        dB after levelling
 *   language      BCP-47, e.g. en-US (chooses the Windows voice, the aligner language)
 *   direction     default delivery words ("dry", "warm and slow")
 *   emotions      per-emotion overrides: { happy: { rate, pitch, volume } }
 *   pronunciations{ "Nova": "Noh-vah" } (the script and subtitles keep "Nova")
 *   takes         folder of recordings named <beat-id>.wav (engine recording)
 *   fallback      a voice to use while this one cannot be (ElevenLabs switched off)
 */
import { createHash } from 'node:crypto';
import { scriptWords } from '../../tts/words.mjs';

export const ENGINES = ['sapi', 'piper', 'elevenlabs', 'recording', 'none'];
export const PAID = new Set(['elevenlabs']);

/** Emotion -> delivery (rate multiplier, pitch semitones, volume dB, ElevenLabs style). */
export const EMOTION_DELIVERY = {
  neutral: {},
  happy: { rate: 1.05, pitch: 0.8, volume: 1, style: 0.35, stability: 0.4 },
  sad: { rate: 0.88, pitch: -1, volume: -2, style: 0.3, stability: 0.6 },
  angry: { rate: 1.05, pitch: -0.5, volume: 3, style: 0.5, stability: 0.3 },
  surprised: { rate: 1.08, pitch: 1.5, volume: 2, style: 0.45, stability: 0.35 },
  thinking: { rate: 0.92, style: 0.2 },
  scared: { rate: 1.1, pitch: 1, volume: -1, style: 0.45, stability: 0.3 },
  smug: { rate: 0.95, pitch: -0.4, style: 0.3 },
};

/** Words in a direction ("(whispering)", "slowly") -> delivery changes. */
export const DIRECTION_WORDS = [
  [/\bwhisper(s|ing|ed)?\b/i, { volume: -8, rate: 0.92 }],
  [/\b(shout|shouts|shouting|yell|yells|yelling|loud|loudly)\b/i, { volume: 4, rate: 1.04 }],
  [/\b(quiet|quietly|soft|softly|under (his|her|their) breath)\b/i, { volume: -4 }],
  [/\b(slow|slowly|drawn out)\b/i, { rate: 0.85 }],
  [/\b(fast|quickly|rushed|rapid)\b/i, { rate: 1.15 }],
  [/\b(dry|deadpan|flat)\b/i, { pitch: -0.3, style: 0 }],
  [/\b(warm|gentle|gently)\b/i, { rate: 0.95, volume: -1 }],
];

const clampRate = (r) => Math.max(0.6, Math.min(1.6, r));

/** Delivery for one line: character voice x emotion x direction. */
export function delivery(voice, { emotion, direction } = {}) {
  const d = {
    rate: voice.rate ?? 1,
    pitch: voice.pitch ?? 0,
    volume: voice.volume ?? 0,
    style: undefined,
    stability: undefined,
  };
  const apply = (x) => {
    if (!x) return;
    if (x.rate) d.rate *= x.rate;
    if (x.pitch) d.pitch += x.pitch;
    if (x.volume) d.volume += x.volume;
    if (x.style != null) d.style = x.style;
    if (x.stability != null) d.stability = x.stability;
  };
  if (emotion) apply({ ...EMOTION_DELIVERY[emotion], ...(voice.emotions?.[emotion] ?? {}) });
  for (const text of [voice.direction, direction].filter(Boolean))
    for (const [re, x] of DIRECTION_WORDS) if (re.test(text)) apply(x);
  d.rate = Math.round(clampRate(d.rate) * 1000) / 1000;
  d.pitch = Math.round(Math.max(-6, Math.min(6, d.pitch)) * 100) / 100;
  d.volume = Math.round(Math.max(-12, Math.min(6, d.volume)) * 10) / 10;
  return d;
}

/**
 * Pronunciations: the text the voice is given, and for every spoken word the
 * index of the script word it came from (so timings return to the script).
 * Matching is whole-word and case-insensitive; punctuation stays attached.
 */
export function spokenText(text, pronunciations = {}) {
  const shown = scriptWords(text);
  const table = Object.entries(pronunciations).map(([k, v]) => [k.toLowerCase(), v]);
  const spoken = [];
  const from = [];
  shown.forEach((w, i) => {
    const m = /^([^\p{L}\p{N}]*)([\p{L}\p{N}'’-]+)([^\p{L}\p{N}]*)$/u.exec(w);
    const hit = m && table.find(([k]) => k === m[2].toLowerCase());
    const say = hit ? `${m[1]}${hit[1]}${m[3]}` : w;
    for (const part of say.split(/\s+/).filter(Boolean)) {
      spoken.push(part);
      from.push(i);
    }
  });
  return { text: spoken.join(' '), from, shown };
}

/** The voice actually used for a character now (ElevenLabs falls back while it is off). */
export function effectiveVoice(voice, { paidAllowed = false } = {}) {
  if (!voice) return { engine: 'none' };
  if (PAID.has(voice.engine) && !paidAllowed) {
    if (voice.fallback) return { ...voice.fallback, fallbackFor: voice.engine };
    return { ...voice, blocked: true };
  }
  return voice;
}

/** Identity of a voice: two characters with the same identity sound the same. */
export function voiceIdentity(v) {
  switch (v?.engine) {
    case 'sapi':
      return `sapi:${v.voice ?? `default-${v.language ?? 'en'}`}:${v.pitch ?? 0}`;
    case 'piper':
      return `piper:${v.model ?? 'voice-libritts'}#${v.speaker ?? 0}:${v.pitch ?? 0}`;
    case 'elevenlabs':
      return `elevenlabs:${v.voice ?? 'default'}`;
    case 'recording':
      return `recording:${v.takes ?? 'per-line'}`;
    default:
      return 'none';
  }
}

export const sha = (x) =>
  createHash('sha256')
    .update(typeof x === 'string' ? x : JSON.stringify(x))
    .digest('hex');

/** Everything that changes the sound of a line (the cache key for its audio). */
export function lineKey({ voice, text, d, take = null }) {
  return sha({
    v: 3,
    engine: voice.engine,
    voice: voice.voice ?? null,
    model: voice.model ?? null,
    speaker: voice.speaker ?? null,
    language: voice.language ?? null,
    text,
    rate: d.rate,
    pitch: d.pitch,
    volume: d.volume,
    style: d.style ?? null,
    stability: d.stability ?? null,
    take,
  }).slice(0, 24);
}
