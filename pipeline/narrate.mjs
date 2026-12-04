#!/usr/bin/env node
/**
 * Builds a timed voiceover track + word-synced subtitles for a ScreenFlow edit.
 *
 *   node narrate.mjs <script.json> --provider elevenlabs|say [--voice <name-or-id>]
 *
 * elevenlabs: needs ELEVENLABS_API_KEY (env) or ~/.screenflow/elevenlabs.key
 * say:        built-in voice — macOS `say` (word timings estimated), or on
 *             Windows System.Speech through say-win.ps1 (word timings measured).
 *             Windows voices: powershell -File pipeline/say-win.ps1 -ListVoices
 *
 * Outputs next to the script: <name>.wav (full output length, 24 kHz mono),
 * <name>.captions.json (SOURCE-time captions for the add_captions tool).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { elevenSpeak, elevenVoiceId as findElevenVoice } from './tts/elevenlabs.mjs';
import { readJsonFile, sapiRate, sapiSpeak } from './tts/sapi.mjs';
import { readWav } from './tts/wav.mjs';
import { timeWords } from './tts/words.mjs';

const RATE = 24000;
const args = process.argv.slice(2);
const scriptPath = args[0];
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const provider = opt('provider', 'say');
const win32 = process.platform === 'win32';
// macOS default voice "Samantha"; on Windows the first English voice (say-win.ps1).
const voiceArg = opt('voice', provider === 'say' ? (win32 ? '' : 'Samantha') : null);
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
const outBase = opt('out', join(dirname(scriptPath), basename(scriptPath, '.json')));
// Base speaking speed (ElevenLabs 0.7–1.2). <1 = calmer, easier to follow.
const baseSpeed = Number(opt('speed', 1));

// ------------------------------------------------------------ providers

async function elevenVoiceId(nameOrId) {
  const id = await findElevenVoice(nameOrId);
  console.log(`voice: ${nameOrId ?? 'first on the account'} (${id})`);
  return id;
}

/** → { pcm: Int16Array @RATE, words: [{text,start,end}] (ms, relative) } */
async function ttsEleven(text, voiceId, speed = 1) {
  const r = await elevenSpeak(text, voiceId, { speed, style: 0.15 });
  return { pcm: r.pcm, words: r.words };
}

const readWavPcm = (file) => readWav(file).pcm;

function ttsSay(text, voice, speed = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'say-'));
  const f = join(dir, 'seg.wav');
  if (win32) {
    // System.Speech measures where each word starts: real timings, not estimates.
    const wf = join(dir, 'seg.words.json');
    sapiSpeak([
      { text, voice: voice || '', rate: sapiRate(speed), sampleRate: RATE, out: f, words: wf },
    ]);
    const pcm = readWavPcm(f);
    // Measured times on the script's own words (System.Speech drops punctuation).
    const words = timeWords(readJsonFile(wf), text).map(({ text: t, start, end }) => ({
      text: t,
      start,
      end,
    }));
    return { pcm, words };
  } else {
    execFileSync('say', [
      '-v',
      voice,
      '-r',
      String(Math.round(180 * speed)),
      '--file-format=WAVE',
      `--data-format=LEI16@${RATE}`,
      '-o',
      f,
      text,
    ]);
  }
  const pcm = readWavPcm(f);
  // No alignment from `say`: estimate word timings by character share (trim edge silence).
  const total = (pcm.length / RATE) * 1000;
  const tokens = text.split(/\s+/).filter(Boolean);
  const chars = tokens.reduce((n, w) => n + w.length + 1, 0);
  let t = 80;
  const span = Math.max(1, total - 160);
  const words = tokens.map((w) => {
    const d = (span * (w.length + 1)) / chars;
    const word = { text: w, start: t, end: t + d * 0.92 };
    t += d;
    return word;
  });
  return { pcm, words };
}

// ------------------------------------------------------------ build

const voiceId = provider === 'elevenlabs' ? await elevenVoiceId(voiceArg) : voiceArg;
// Cache generated speech so re-timing the same lines never re-bills TTS.
const cacheDir = join(dirname(scriptPath), 'cache');
mkdirSync(cacheDir, { recursive: true });
const tts = async (text, speed) => {
  const key = createHash('sha1')
    // Windows speech entries carry measured word timings since 2026-12; older ones were estimated.
    // ElevenLabs keys are unchanged, so cached paid lines are never billed again.
    .update(
      JSON.stringify(
        provider === 'say' && win32
          ? [provider, voiceId, text, speed, 'sapi-words']
          : [provider, voiceId, text, speed],
      ),
    )
    .digest('hex');
  const f = join(cacheDir, `${key}.json`);
  if (existsSync(f)) {
    const c = JSON.parse(readFileSync(f, 'utf8'));
    const b = Buffer.from(c.pcm, 'base64');
    return { pcm: new Int16Array(b.buffer, b.byteOffset, b.length / 2), words: c.words };
  }
  const r =
    provider === 'elevenlabs'
      ? await ttsEleven(text, voiceId, speed)
      : ttsSay(text, voiceId, speed);
  writeFileSync(
    f,
    JSON.stringify({
      pcm: Buffer.from(r.pcm.buffer, r.pcm.byteOffset, r.pcm.byteLength).toString('base64'),
      words: r.words,
    }),
  );
  return r;
};

const totalSamples = Math.round((script.outputDurationMs / 1000) * RATE);
const track = new Int16Array(totalSamples);
const allWords = [];
const segTimes = [];
let prevEnd = 0;
for (const [i, seg] of script.segments.entries()) {
  const window = seg.maxEnd - seg.start;
  let r = await tts(seg.text, baseSpeed);
  let dur = (r.pcm.length / RATE) * 1000;
  if (dur > window * 1.03) {
    const speed = Math.min(provider === 'elevenlabs' ? 1.15 : 1.25, baseSpeed * (dur / window));
    r = await tts(seg.text, speed);
    dur = (r.pcm.length / RATE) * 1000;
  }
  const start = Math.max(seg.start, prevEnd + 120);
  const startSample = Math.round((start / 1000) * RATE);
  const n = Math.min(r.pcm.length, totalSamples - startSample);
  track.set(r.pcm.subarray(0, n), startSample);
  prevEnd = start + dur;
  segTimes.push({ start, end: start + dur });
  const over = prevEnd - seg.maxEnd;
  console.log(
    `seg ${i + 1}: ${(start / 1000).toFixed(2)}s → ${(prevEnd / 1000).toFixed(2)}s (${(dur / 1000).toFixed(2)}s)${over > 150 ? `  ⚠ runs ${Math.round(over)}ms past its window` : ''}`,
  );
  for (const w of r.words)
    allWords.push({ text: w.text, start: start + w.start, end: start + w.end, seg: i });
}

// Loudness: bring speech to a consistent level whatever the voice/provider
// (active-speech RMS → --target dBFS, default -20), then a peak limiter at -1 dBFS.
{
  const target = Number(opt('target', -20));
  const win = Math.round(RATE * 0.05);
  let sum = 0;
  let n = 0;
  for (let i = 0; i + win <= track.length; i += win) {
    let e = 0;
    for (let j = i; j < i + win; j++) e += track[j] * track[j];
    const rms = Math.sqrt(e / win) / 32768;
    if (rms > 0.01) {
      sum += e;
      n += win;
    } // speech windows only (> -40 dBFS)
  }
  if (n > 0) {
    const rmsDb = 20 * Math.log10(Math.sqrt(sum / n) / 32768);
    const gain = 10 ** ((target - rmsDb) / 20);
    const ceil = 32768 * 10 ** (-1 / 20);
    const rel = 1 - Math.exp(-1 / (0.08 * RATE));
    let g = 1;
    for (let i = 0; i < track.length; i++) {
      const v = track[i] * gain;
      const need = Math.abs(v) > ceil ? ceil / Math.abs(v) : 1;
      g = Math.min(need, g + (1 - g) * rel);
      track[i] = Math.max(-32768, Math.min(32767, Math.round(v * g)));
    }
    console.log(
      `loudness: speech ${rmsDb.toFixed(1)} dBFS → ${target} dBFS (gain ${(20 * Math.log10(gain)).toFixed(1)} dB)`,
    );
  }
}
// WAV (PCM16 mono)
const data = Buffer.from(track.buffer);
const hdr = Buffer.alloc(44);
hdr.write('RIFF', 0);
hdr.writeUInt32LE(36 + data.length, 4);
hdr.write('WAVEfmt ', 8);
hdr.writeUInt32LE(16, 16);
hdr.writeUInt16LE(1, 20);
hdr.writeUInt16LE(1, 22);
hdr.writeUInt32LE(RATE, 24);
hdr.writeUInt32LE(RATE * 2, 28);
hdr.writeUInt16LE(2, 32);
hdr.writeUInt16LE(16, 34);
hdr.write('data', 36);
hdr.writeUInt32LE(data.length, 40);
writeFileSync(`${outBase}.wav`, Buffer.concat([hdr, data]));

// ------------------------------------------------------------ captions

const caps = [];
let cur = null;
for (const w of allWords) {
  const maxChars = Number(opt('caption-chars', 32));
  const tooLong =
    cur &&
    (cur.text.length + 1 + w.text.length > maxChars ||
      w.start - cur.lastEnd > 600 ||
      w.end - cur.start > 2600 ||
      w.seg !== cur.seg);
  if (!cur || tooLong) {
    if (cur) caps.push(cur);
    cur = { start: w.start, end: w.end, lastEnd: w.end, text: w.text, seg: w.seg };
  } else {
    cur.text += ` ${w.text}`;
    cur.end = w.end;
    cur.lastEnd = w.end;
  }
  if (/[.!?:]$/.test(w.text)) {
    caps.push(cur);
    cur = null;
  }
}
if (cur) caps.push(cur);
caps.forEach((c, i) => {
  const next = caps[i + 1];
  c.end = Math.min(c.end + 250, next ? next.start - 30 : script.outputDurationMs);
});

// clips: [srcStart, srcEnd, outStart, speed?]
const outToSrc = (t) => {
  // Half-open clips: a time exactly on a cut belongs to the NEXT clip.
  for (const [s, e, o, k = 1] of script.clips)
    if (t >= o && t < o + (e - s) / k) return s + (t - o) * k;
  const last = script.clips[script.clips.length - 1];
  return last[1];
};
// Never let one caption span a cut (its source range would jump): split at cuts.
const cutsOut = script.clips.slice(1).map(([, , o]) => o);
const sourceCaps = caps.flatMap((c) => {
  const cut = cutsOut.find((o) => o > c.start + 150 && o < c.end - 150);
  const parts = cut
    ? [
        { ...c, end: cut - 1 },
        { ...c, start: cut },
      ]
    : [c];
  return parts.map((p) => ({
    start: Math.round(outToSrc(p.start)),
    end: Math.round(outToSrc(p.end)),
    text: p.text,
  }));
});
writeFileSync(
  `${outBase}.captions.json`,
  JSON.stringify(
    {
      provider,
      voice: voiceId,
      segments: segTimes,
      output: caps.map(({ lastEnd: _l, seg: _s, ...c }) => c),
      captions: sourceCaps,
    },
    null,
    2,
  ),
);
console.log(
  `\nwrote ${outBase}.wav (${(totalSamples / RATE).toFixed(2)}s) and ${caps.length} captions → ${outBase}.captions.json`,
);
