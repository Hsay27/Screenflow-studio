/**
 * Word timings for a recorded or synthesised line.
 *
 *   pauses(pcm, rate)            measured pauses [[startMs, endMs]] (quieter than -40 dBFS, >= 120 ms)
 *   whisperAlign(items, opts)    forced alignment with whisper.cpp for many lines in one run
 *   estimateWords(text, stats)   last resort: words spread over the measured speech (marked "estimated")
 *
 * whisper.cpp (offline, MIT) transcribes with DTW token timestamps, which
 * mark where each token ends. Its words are matched to the script
 * (tts/words.mjs), so a mis-heard word still gets its slot, and every edge is
 * snapped to the measured pauses. A line whose words mostly do not match is
 * not trusted: it falls back to an estimate and says so.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapToSpeech, spellNumbers, timeWords } from '../../tts/words.mjs';
import { run, tool, toolInfo } from '../tools.mjs';

export const ALIGNER = 'whisper.cpp b5907 ggml-base dtw';

/** Pauses in a line: windows of 10 ms quieter than floorDb lasting at least minMs. */
export function pauses(pcm, sampleRate, { floorDb = -40, minMs = 120 } = {}) {
  const win = Math.max(1, Math.round(sampleRate * 0.01));
  const floor = 10 ** (floorDb / 20) * 32768;
  const out = [];
  let start = null;
  for (let i = 0; i < pcm.length; i += win) {
    let e = 0;
    const end = Math.min(pcm.length, i + win);
    for (let j = i; j < end; j++) e += pcm[j] * pcm[j];
    const quiet = Math.sqrt(e / (end - i)) < floor;
    const t = (i / sampleRate) * 1000;
    if (quiet && start == null) start = t;
    if (!quiet && start != null) {
      if (t - start >= minMs) out.push([start, t]);
      start = null;
    }
  }
  const total = (pcm.length / sampleRate) * 1000;
  if (start != null && total - start >= minMs) out.push([start, total]);
  return out;
}

/** Spread words over the speech by length (no measurement: marked estimated). */
export function estimateWords(spoken, { speechStart, speechEnd }) {
  const words = spoken.split(/\s+/).filter(Boolean);
  const total = words.reduce((n, w) => n + w.length + 1, 0) || 1;
  const span = Math.max(1, speechEnd - speechStart);
  let t = speechStart;
  return words.map((w) => {
    const d = (span * (w.length + 1)) / total;
    const x = { text: w, start: t, end: t + d * 0.92 };
    t += d;
    return x;
  });
}

/** whisper.cpp JSON (-ojf) -> heard words [{ text, start, end }] in ms. */
export function wordsFromWhisper(json) {
  const words = [];
  let prevEnd = 0;
  for (const seg of json.transcription ?? [])
    for (const t of seg.tokens ?? []) {
      if (/^\s*\[.*\]\s*$/.test(t.text) || /^<\|.*\|>$/.test(t.text.trim())) continue;
      // DTW marks where a token ends (centiseconds); fall back to the token offsets.
      const end = t.t_dtw != null && t.t_dtw >= 0 ? t.t_dtw * 10 : t.offsets.to;
      const startsWord = /^\s/.test(t.text) || !words.length;
      const piece = t.text.trim();
      if (!piece) continue;
      if (startsWord) words.push({ text: piece, start: prevEnd, end });
      else {
        const w = words.at(-1);
        w.text += piece;
        w.end = Math.max(w.end, end);
      }
      prevEnd = end;
    }
  return words.filter((w) => /[\p{L}\p{N}]/u.test(w.text));
}

export const whisperAvailable = () => {
  try {
    return Boolean(tool('whisper') && toolInfo('whisper-model').path);
  } catch {
    return false;
  }
};

/**
 * Forced alignment for many lines in one whisper run (the model loads once).
 * items: [{ wav16, spoken, language, pauses, stats }] -> [{ words, matched, method }].
 * Words are on the spoken text's words (map them back to the script with `from`).
 */
export function whisperAlign(items) {
  if (!items.length) return [];
  const args = [
    '-m',
    toolInfo('whisper-model').path,
    '-ojf',
    '--dtw',
    'base',
    '-nfa',
    '-np',
    '-t',
    '8',
  ];
  const byLang = new Map();
  for (const it of items) {
    const lang = (it.language ?? 'en').split('-')[0];
    (byLang.get(lang) ?? byLang.set(lang, []).get(lang)).push(it);
  }
  for (const [lang, list] of byLang) {
    run(tool('whisper'), [...args, '-l', lang, ...list.flatMap((it) => ['-f', it.wav16])]);
  }
  return items.map((it) => {
    const jf = `${it.wav16}.json`;
    // Whisper writes numbers as digits; the script usually spells them.
    const heard = existsSync(jf)
      ? spellNumbers(wordsFromWhisper(JSON.parse(readFileSync(jf, 'utf8'))))
      : [];
    const timed = timeWords(heard, it.spoken);
    const matched = timed.filter((w) => w.matched).length / Math.max(1, timed.length);
    if (matched < 0.6)
      return {
        words: estimateWords(it.spoken, it.stats).map((w) => ({ ...w, matched: false })),
        matched,
        method: 'estimated',
        heard: heard.map((w) => w.text).join(' '),
      };
    return {
      words: snapToSpeech(timed, it.pauses),
      matched,
      method: 'aligned',
      heard: heard.map((w) => w.text).join(' '),
    };
  });
}

/** A 16 kHz mono copy for whisper (ffmpeg), in `dir`. */
export function to16k(src, dir, name) {
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `${name}.16k.wav`);
  run(tool('ffmpeg'), [
    '-y',
    '-loglevel',
    'error',
    '-i',
    src,
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    out,
  ]);
  return out;
}

/** A scratch folder that is removed afterwards. */
export async function withScratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sf-align-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
