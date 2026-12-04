/**
 * Every spoken line of a storyboard, as audio with word timings and mouth
 * shapes, made before the animation so scenes last as long as the speech.
 *
 *   const { lines, report } = await generateDialogue(sb, { cacheDir, faces })
 *   lines[beatId] = { file, seconds, text, words: [{text,start,end}] (ms in file),
 *                     cues: [{start (s), value}], speaker, identity, timing, ... }
 *
 * Per line: choose the voice (ElevenLabs only when switched on, else the
 * character's fallback), work out the delivery (emotion, direction,
 * pronunciations), and look in the cache. Missing lines are synthesised per
 * provider in batches, then pitched, trimmed to the speech (60 ms before,
 * 120 ms after), levelled to -20 dBFS speech, timed word by word (measured by
 * the voice, or forced alignment, or, failing both, an estimate that is
 * labelled as one) and lip-synced with Rhubarb. The cache key covers every
 * setting that changes the sound, so nothing is generated (or billed) twice.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ELEVEN_RATE, elevenSpeak, elevenVoiceId } from '../../tts/elevenlabs.mjs';
import { readJsonFile, sapiSpeak, sapiVoices, xml } from '../../tts/sapi.mjs';
import { levelSpeech, readWav, speechStats, writeWav } from '../../tts/wav.mjs';
import { balanceWords, snapToSpeech, timeWords } from '../../tts/words.mjs';
import { run, tool, toolInfo } from '../tools.mjs';
import {
  ALIGNER,
  estimateWords,
  pauses,
  to16k,
  whisperAlign,
  whisperAvailable,
  withScratch,
} from './align.mjs';
import { elevenBlocked, elevenBudget, voiceConfig } from './config.mjs';
import { delivery, effectiveVoice, lineKey, sha, spokenText, voiceIdentity } from './delivery.mjs';

export const RATE = 24000;
/** Bump when word timing or lip sync changes: cached audio is re-timed, never re-made. */
export const TIMING_VERSION = 3;
const LEAD_MS = 60;
const TAIL_MS = 120;

/** The voice for a beat's speaker (narrator or character), as written in the storyboard. */
export function speakerVoice(sb, b) {
  if (b.kind === 'narration') return sb.narrator?.voice ?? null;
  return sb.characters.find((c) => c.id === b.character)?.voice ?? null;
}

/** Spoken beats in order. */
export const spokenBeats = (sb) =>
  sb.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.beats.filter((b) => b.text)));

/** Where a recording for a beat lives. */
export const takePath = (voice, b) =>
  b.take ?? (voice?.takes ? join(voice.takes, `${b.id}.wav`) : null);

/** Plan every line: voice, delivery, cache key (no audio is made). */
export function planLines(sb, { paidAllowed = false } = {}) {
  return spokenBeats(sb).map((b) => {
    const asWritten = speakerVoice(sb, b);
    const voice = effectiveVoice(asWritten, { paidAllowed });
    const d = delivery(voice, { emotion: b.emotion, direction: b.direction });
    const sp = spokenText(b.text, voice.pronunciations ?? asWritten?.pronunciations);
    const take = voice.engine === 'recording' ? takePath(voice, b) : null;
    const takeHash = take && existsSync(take) ? sha(readFileSync(take)).slice(0, 16) : take;
    return {
      beat: b.id,
      speaker: b.kind === 'narration' ? 'narrator' : b.character,
      text: b.text,
      spoken: sp,
      voice,
      written: asWritten,
      d,
      take,
      identity: voiceIdentity(voice),
      key: voice.engine === 'none' ? null : lineKey({ voice, text: sp.text, d, take: takeHash }),
    };
  });
}

function sapiVoiceFor(v) {
  if (v.voice) return v.voice;
  const lang = (v.language ?? 'en-US').toLowerCase();
  const all = sapiVoices();
  const hit =
    all.find((x) => x.culture.toLowerCase() === lang) ??
    all.find((x) => x.culture.toLowerCase().startsWith(lang.split('-')[0]));
  if (!hit) throw new Error(`no Windows voice for language ${v.language ?? 'en-US'}`);
  return hit.name;
}

function ssml(text, v, d) {
  const lang = v.language ?? 'en-US';
  const rate = Math.round((d.rate - 1) * 100);
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>` +
    `<prosody rate='${rate >= 0 ? '+' : ''}${rate}%'>${xml(text)}</prosody></speak>`
  );
}

/** Raw speech for lines that are not cached, grouped by provider. Writes raw/<key>.wav (+ .words.json). */
async function synthesise(todo, raw, { fetchImpl, log }) {
  const by = (e) => todo.filter((l) => l.voice.engine === e);
  // Windows speech: one PowerShell for every line.
  const sapi = by('sapi');
  if (sapi.length) {
    sapiSpeak(
      sapi.map((l) => ({
        ssml: true,
        text: ssml(l.spoken.text, l.voice, l.d),
        voice: sapiVoiceFor(l.voice),
        rate: 0,
        sampleRate: RATE,
        out: join(raw, `${l.key}.wav`),
        words: join(raw, `${l.key}.words.json`),
      })),
    );
    log?.(`   windows speech: ${sapi.length} line(s)`);
  }
  // Piper: one run per voice model and speed (the model loads once).
  const piper = by('piper');
  const groups = new Map();
  for (const l of piper) {
    const k = `${l.voice.model ?? 'voice-libritts'}|${l.d.rate}`;
    (groups.get(k) ?? groups.set(k, []).get(k)).push(l);
  }
  for (const [k, list] of groups) {
    const [model, rate] = k.split('|');
    const lines = list
      .map((l) =>
        JSON.stringify({
          text: l.spoken.text,
          speaker_id: l.voice.speaker ?? 0,
          output_file: join(raw, `${l.key}.wav`),
        }),
      )
      .join('\n');
    run(
      tool('piper'),
      [
        '--model',
        toolInfo(model).path,
        '--json-input',
        '--length_scale',
        String(1 / Number(rate)),
        '--quiet',
      ],
      { input: `${lines}\n` },
    );
    log?.(`   piper ${model}: ${list.length} line(s)`);
  }
  // ElevenLabs: only reached when switched on (planLines falls back otherwise).
  const eleven = by('elevenlabs');
  if (eleven.length) {
    const blocked = elevenBlocked();
    if (blocked) throw new Error(blocked);
    const chars = eleven.reduce((n, l) => n + l.spoken.text.length, 0);
    const budget = elevenBudget(voiceConfig());
    if (chars > budget)
      throw new Error(
        `ElevenLabs: ${chars} characters to generate, over the ${budget} per run allowed in voice.json (elevenlabs.maxCharactersPerRun)`,
      );
    const ids = new Map();
    for (const l of eleven) {
      const name = l.voice.voice ?? null;
      if (!ids.has(name)) ids.set(name, await elevenVoiceId(name, { fetchImpl }));
      const r = await elevenSpeak(
        l.spoken.text,
        ids.get(name),
        {
          speed: Math.max(0.7, Math.min(1.2, l.d.rate)),
          style: l.d.style,
          stability: l.d.stability,
          model: l.voice.model,
          language: l.voice.language,
        },
        { fetchImpl },
      );
      writeWav(join(raw, `${l.key}.wav`), r.pcm, ELEVEN_RATE);
      if (r.words) writeFileSync(join(raw, `${l.key}.words.json`), JSON.stringify(r.words));
    }
    log?.(`   elevenlabs: ${eleven.length} line(s), ${chars} characters (paid)`);
  }
  // Recordings: converted as they are.
  for (const l of by('recording')) {
    if (!l.take || !existsSync(l.take)) throw new Error(`${l.beat}: no recording at ${l.take}`);
    run(tool('ffmpeg'), [
      '-y',
      '-loglevel',
      'error',
      '-i',
      l.take,
      '-ac',
      '1',
      '-ar',
      String(RATE),
      '-c:a',
      'pcm_s16le',
      join(raw, `${l.key}.wav`),
    ]);
  }
}

/** Pitch, resample, trim to the speech, level. Returns { pcm, shiftMs }. */
function finish(rawWav, l, dir) {
  const tmp = join(dir, `${l.key}.post.wav`);
  const pitch = l.d.pitch
    ? `rubberband=pitch=${(2 ** (l.d.pitch / 12)).toFixed(5)}:formant=preserved,`
    : '';
  run(tool('ffmpeg'), [
    '-y',
    '-loglevel',
    'error',
    '-i',
    rawWav,
    '-af',
    `${pitch}aresample=${RATE}`,
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    tmp,
  ]);
  const { pcm } = readWav(tmp);
  const st = speechStats(pcm, RATE);
  const a = Math.max(0, Math.round(((st.speechStart - LEAD_MS) / 1000) * RATE));
  const b = Math.min(pcm.length, Math.round(((st.speechEnd + TAIL_MS) / 1000) * RATE));
  const cut = pcm.subarray(a, Math.max(a + 1, b));
  const levelled = levelSpeech(cut, RATE, { targetDb: -20 + l.d.volume, ceilingDb: -1 });
  return { pcm: levelled, shiftMs: (a / RATE) * 1000 };
}

/** Times on spoken words -> times on the script's words (pronunciations can split a word). */
function toScriptWords(spokenTimed, sp) {
  const out = sp.shown.map((text) => ({ text, start: null, end: null }));
  spokenTimed.forEach((w, j) => {
    const i = sp.from[j];
    if (i == null) return;
    const o = out[i];
    o.start = o.start == null ? w.start : Math.min(o.start, w.start);
    o.end = o.end == null ? w.end : Math.max(o.end, w.end);
  });
  for (let i = 0; i < out.length; i++)
    if (out[i].start == null) {
      const prev = out[i - 1]?.end ?? 0;
      out[i].start = prev;
      out[i].end = prev;
    }
  return out.map((w) => ({ text: w.text, start: Math.round(w.start), end: Math.round(w.end) }));
}

function rhubarb(wav, text, language, dir, key) {
  const txt = join(dir, `${key}.txt`);
  const json = join(dir, `${key}.cues.json`);
  writeFileSync(txt, text);
  const recognizer = (language ?? 'en').toLowerCase().startsWith('en')
    ? 'pocketSphinx'
    : 'phonetic';
  run(tool('rhubarb'), [
    '-q',
    '-r',
    recognizer,
    '-f',
    'json',
    '-o',
    json,
    '--dialogFile',
    txt,
    wav,
  ]);
  return JSON.parse(readFileSync(json, 'utf8')).mouthCues.map((c) => ({
    start: c.start,
    end: c.end,
    value: c.value,
  }));
}

/**
 * Make (or reuse) every line. opts: { cacheDir, faces: Set of speakers with a
 * mouth, fetchImpl (tests), log, paidAllowed (defaults to the voice.json switch) }.
 */
export async function generateDialogue(sb, opts = {}) {
  const cacheDir = opts.cacheDir;
  mkdirSync(cacheDir, { recursive: true });
  const paidAllowed = opts.paidAllowed ?? !elevenBlocked();
  const planned = planLines(sb, { paidAllowed });
  const blocked = planned.filter((l) => l.voice.blocked);
  if (blocked.length)
    throw new Error(
      `${blocked.map((l) => `${l.beat} (${l.speaker})`).join(', ')}: ${elevenBlocked() ?? 'voice not available'}; give the character a "fallback" voice to test locally`,
    );
  const metaFile = (l) => join(cacheDir, `${l.key}.json`);
  const wavFile = (l) => join(cacheDir, `${l.key}.wav`);
  const needsLips = (l) => l.speaker !== 'narrator' && (opts.faces?.has(l.speaker) ?? true);
  const oldMeta = (l) =>
    existsSync(metaFile(l)) ? JSON.parse(readFileSync(metaFile(l), 'utf8')) : null;
  const cached = (l) => {
    if (!l.key || !existsSync(wavFile(l))) return null;
    const m = oldMeta(l);
    if (!m || m.v !== TIMING_VERSION) return null;
    return needsLips(l) && !m.cues ? null : m;
  };
  const speaking = planned.filter((l) => l.key);
  const todo = speaking.filter((l) => !cached(l));
  // Audio that exists only needs new timings; only lines with no audio are synthesised.
  const make = todo.filter((l) => !existsSync(wavFile(l)));
  const report = {
    lines: speaking.length,
    cached: speaking.length - todo.length,
    generated: make.length,
    retimed: todo.length - make.length,
    providers: {},
    paidCharacters: 0,
    fallbacks: [],
    estimated: [],
  };
  for (const l of speaking)
    report.providers[l.voice.engine] = (report.providers[l.voice.engine] ?? 0) + 1;
  for (const l of speaking)
    if (l.voice.fallbackFor)
      report.fallbacks.push(`${l.beat}: ${l.voice.fallbackFor} is off, using ${l.voice.engine}`);
  report.paidCharacters = make
    .filter((l) => l.voice.engine === 'elevenlabs')
    .reduce((n, l) => n + l.spoken.text.length, 0);

  if (todo.length)
    await withScratch(async (dir) => {
      await synthesise(make, dir, opts);
      const finished = todo.map((l) => {
        let pcm;
        let native = null;
        if (make.includes(l)) {
          const r = finish(join(dir, `${l.key}.wav`), l, dir);
          pcm = r.pcm;
          writeWav(wavFile(l), pcm, RATE);
          const nf = join(dir, `${l.key}.words.json`);
          if (existsSync(nf))
            native = readJsonFile(nf).map((w) => ({
              text: w.text,
              start: w.start - r.shiftMs,
              end: w.end - r.shiftMs,
            }));
        } else {
          pcm = readWav(wavFile(l)).pcm; // re-timing a line that already exists
          native = oldMeta(l)?.native ?? null;
        }
        const st = speechStats(pcm, RATE);
        const gaps = pauses(pcm, RATE);
        let spokenTimed = null;
        let method = null;
        if (native && l.d.pitch === 0) {
          // Measured by the voice itself (Windows speech, ElevenLabs).
          spokenTimed = snapToSpeech(timeWords(native, l.spoken.text), gaps);
          method = 'measured';
        }
        return { l, pcm, st, gaps, spokenTimed, method, native };
      });
      // Forced alignment for the rest (Piper, recordings, pitched lines).
      const rest = finished.filter((f) => !f.spokenTimed);
      if (rest.length && whisperAvailable()) {
        const res = whisperAlign(
          rest.map((f) => ({
            wav16: to16k(wavFile(f.l), dir, f.l.key),
            spoken: f.l.spoken.text,
            language: f.l.voice.language,
            pauses: f.gaps,
            stats: f.st,
          })),
        );
        rest.forEach((f, i) => {
          f.spokenTimed = res[i].words;
          f.method = res[i].method;
          f.matched = res[i].matched;
          f.heard = res[i].heard;
        });
      }
      for (const f of finished) {
        if (!f.spokenTimed) {
          f.spokenTimed = estimateWords(f.l.spoken.text, f.st);
          f.method = 'estimated';
        }
        // The last word lasts until the speech stops (aligners mark its end early),
        // and no word is shorter than 60 ms.
        const last = f.spokenTimed.at(-1);
        if (last && f.st.speechEnd - last.end < 700) last.end = Math.max(last.end, f.st.speechEnd);
        // Measured by the voice: trusted as is. Aligned or estimated: no word squeezed to nothing.
        if (f.method !== 'measured') f.spokenTimed = balanceWords(f.spokenTimed);
        // Every word inside the measured speech (a voice may report the end of its file).
        for (const w of f.spokenTimed) {
          w.end = Math.min(Math.max(w.end, w.start + 60), f.st.speechEnd);
          w.start = Math.max(0, Math.min(w.start, w.end - 30));
        }
        const l = f.l;
        const meta = {
          v: TIMING_VERSION,
          key: l.key,
          beat: l.beat,
          speaker: l.speaker,
          text: l.text,
          spoken: l.spoken.text,
          engine: l.voice.engine,
          fallbackFor: l.voice.fallbackFor ?? null,
          identity: l.identity,
          delivery: l.d,
          seconds: +(f.pcm.length / RATE).toFixed(3),
          speechStart: Math.round(f.st.speechStart),
          speechEnd: Math.round(f.st.speechEnd),
          peakDb: +f.st.peakDb.toFixed(2),
          speechRmsDb: +f.st.speechRmsDb.toFixed(2),
          words: toScriptWords(f.spokenTimed, l.spoken),
          timing: f.method,
          native: f.native,
          aligner: f.method === 'aligned' ? ALIGNER : null,
          matched: f.matched ?? null,
          heard: f.heard ?? null,
          cues: needsLips(l)
            ? rhubarb(wavFile(l), l.spoken.text, l.voice.language, dir, l.key)
            : null,
        };
        writeFileSync(metaFile(l), `${JSON.stringify(meta, null, 2)}\n`);
      }
    });

  const lines = {};
  for (const l of speaking) {
    const m = cached(l);
    if (!m) throw new Error(`${l.beat}: line audio was not made`);
    if (m.timing === 'estimated') report.estimated.push(l.beat);
    lines[l.beat] = { ...m, file: wavFile(l), voice: l.voice };
  }
  return { lines, report, planned };
}
