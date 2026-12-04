// Tests for the dialogue and audio system: pnpm story:test
// No voices, aligner or Blender needed: everything here is pure or uses fakes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { levelSpeech, speechStats, wordsFromChars } from '../../tts/wav.mjs';
import {
  balanceWords,
  numberWords,
  snapToSpeech,
  spellNumbers,
  timeWords,
} from '../../tts/words.mjs';
import { ambienceFor } from '../storyboard/timing.mjs';
import { estimateWords, pauses, wordsFromWhisper } from './align.mjs';
import { elevenBlocked, elevenEnabled } from './config.mjs';
import { delivery, effectiveVoice, lineKey, spokenText, voiceIdentity } from './delivery.mjs';
import { generateDialogue, planLines } from './dialogue.mjs';
import { subtitleCues, toAss, toSrt, toVtt } from './subtitles.mjs';
import { verifyDialogue } from './verify.mjs';

// ----------------------------------------------------------------- words
test('timings land on the script words: punctuation, aliases, numbers, split words', () => {
  // Windows speech drops punctuation; the script keeps it.
  const t = timeWords(
    [
      { text: 'Race', start: 100, end: 400 },
      { text: 'you', start: 400, end: 500 },
      { text: 'Nova', start: 1600, end: 2000 },
    ],
    'Race you, Nova!',
  );
  assert.deepEqual(
    t.map((w) => [w.text, w.start, w.end]),
    [
      ['Race', 100, 400],
      ['you,', 400, 500],
      ['Nova!', 1600, 2000],
    ],
  );
  // An aligner hears "look out" for "lookout" and digits for numbers.
  const heard = spellNumbers([
    { text: 'the', start: 0, end: 100 },
    { text: 'look', start: 100, end: 300 },
    { text: 'out', start: 300, end: 500 },
    { text: '42', start: 600, end: 1000 },
  ]);
  const w = timeWords(heard, 'the lookout forty-two');
  assert.equal(w[1].start, 100);
  assert.equal(w[1].end, 500);
  assert.ok(w[2].matched && w[2].start === 600 && w[2].end === 1000);
  assert.equal(numberWords(42), 'forty-two');
  assert.equal(numberWords(1905), 'one thousand nine hundred five');
  // A script word nobody said gets the gap between its neighbours.
  const gap = timeWords(
    [
      { text: 'one', start: 0, end: 200 },
      { text: 'three', start: 600, end: 900 },
    ],
    'one two three',
  );
  assert.ok(gap[1].start >= 200 && gap[1].end <= 600 && !gap[1].matched);
});

test('word edges snap to pauses, squeezed words get time back, estimates cover the speech', () => {
  const snapped = snapToSpeech(
    [
      { text: 'a', start: 0, end: 900 },
      { text: 'b', start: 1000, end: 1500 },
    ],
    [[500, 1050]],
  );
  assert.equal(snapped[0].end, 500, 'a word does not run on into the pause');
  assert.equal(snapped[1].start, 1050, 'nor start inside it');
  const balanced = balanceWords([
    { text: 'Mira,', start: 0, end: 60 },
    { text: 'is', start: 60, end: 500 },
  ]);
  assert.ok(balanced[0].end - balanced[0].start >= 180, JSON.stringify(balanced));
  assert.equal(balanced[1].end, 500, 'the line still ends where it did');
  const est = estimateWords('one two three', { speechStart: 100, speechEnd: 1300 });
  assert.equal(est[0].start, 100);
  assert.ok(est.at(-1).end <= 1300);
});

test('whisper.cpp JSON becomes words that end where DTW says', () => {
  const json = {
    transcription: [
      {
        tokens: [
          { text: '[_BEG_]', offsets: { from: 0, to: 0 }, t_dtw: -1 },
          { text: ' Race', offsets: { from: 0, to: 300 }, t_dtw: 42 },
          { text: ' look', offsets: { from: 300, to: 600 }, t_dtw: 80 },
          { text: 'out', offsets: { from: 600, to: 900 }, t_dtw: 140 },
          { text: ',', offsets: { from: 900, to: 900 }, t_dtw: 141 },
        ],
      },
    ],
  };
  const w = wordsFromWhisper(json);
  assert.deepEqual(
    w.map((x) => [x.text, x.start, x.end]),
    [
      ['Race', 0, 420],
      ['lookout,', 420, 1410],
    ],
  );
});

test('pauses, speech level and levelling are measured from the samples', () => {
  const sr = 8000;
  const pcm = new Int16Array(sr); // 1 s: tone, 0.4 s silence, tone
  for (let i = 0; i < sr; i++)
    pcm[i] =
      i < 0.3 * sr || i > 0.7 * sr ? Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / sr)) : 0;
  const p = pauses(pcm, sr);
  assert.equal(p.length, 1);
  assert.ok(Math.abs(p[0][0] - 300) <= 10 && Math.abs(p[0][1] - 700) <= 20, JSON.stringify(p));
  const st = speechStats(pcm, sr);
  assert.ok(st.speechStart === 0 && Math.abs(st.speechEnd - 1000) <= 10);
  const out = levelSpeech(pcm, sr, { targetDb: -20 });
  assert.ok(Math.abs(speechStats(out, sr).speechRmsDb + 20) < 0.5);
  assert.deepEqual(
    wordsFromChars(
      ['H', 'i', ' ', 'm', 'e'],
      [0, 0.1, 0.2, 0.3, 0.4],
      [0.1, 0.2, 0.3, 0.4, 0.5],
    ).map((x) => [x.text, x.start, x.end]),
    [
      ['Hi', 0, 200],
      ['me', 300, 500],
    ],
  );
});

// ----------------------------------------------------------------- delivery
test('delivery: emotion and direction change speed, pitch and volume; pronunciations keep the script', () => {
  const v = { engine: 'sapi', rate: 1, pitch: 0 };
  const happy = delivery(v, { emotion: 'happy' });
  const sad = delivery(v, { emotion: 'sad' });
  assert.ok(happy.rate > 1 && happy.pitch > 0 && sad.rate < 1 && sad.volume < 0);
  const whisper = delivery(v, { direction: 'whispering' });
  assert.ok(whisper.volume <= -8 && whisper.rate < 1);
  assert.equal(delivery({ engine: 'sapi', rate: 3 }).rate, 1.6, 'clamped');
  assert.equal(
    delivery({ ...v, emotions: { happy: { rate: 0.9 } } }, { emotion: 'happy' }).rate,
    0.9,
    'a character can override an emotion',
  );
  const sp = spokenText('Mira, is it still there?', { Mira: 'Mee ra' });
  assert.equal(sp.text, 'Mee ra, is it still there?');
  assert.deepEqual(sp.from, [0, 0, 1, 2, 3, 4], 'both spoken words come from "Mira,"');
  assert.equal(sp.shown[0], 'Mira,');
});

test('voice identity and cache keys: same sound, same key; any change, a new one', () => {
  const v = { engine: 'piper', model: 'voice-libritts', speaker: 500 };
  const d = delivery(v);
  const k = lineKey({ voice: v, text: 'Hello.', d });
  assert.equal(k, lineKey({ voice: { ...v }, text: 'Hello.', d: { ...d } }));
  assert.notEqual(k, lineKey({ voice: v, text: 'Hello!', d }));
  assert.notEqual(k, lineKey({ voice: { ...v, speaker: 501 }, text: 'Hello.', d }));
  assert.notEqual(k, lineKey({ voice: v, text: 'Hello.', d: { ...d, rate: 1.1 } }));
  assert.notEqual(k, lineKey({ voice: v, text: 'Hello.', d, take: 'abc' }));
  assert.equal(voiceIdentity(v), 'piper:voice-libritts#500:0');
  assert.notEqual(voiceIdentity(v), voiceIdentity({ ...v, speaker: 3 }));
});

// ----------------------------------------------------------------- the paid switch
const ELEVEN_SAM = {
  engine: 'elevenlabs',
  voice: 'Adam',
  fallback: { engine: 'piper', model: 'voice-libritts', speaker: 500 },
};
const board = (samVoice) => ({
  characters: [{ id: 'sam', name: 'Sam', voice: samVoice }],
  scenes: [
    {
      shots: [{ beats: [{ id: 's1.sh1.b1', kind: 'dialogue', character: 'sam', text: 'Hi.' }] }],
    },
  ],
});

test('ElevenLabs is off until switched on: no key or setting is enough on its own', () => {
  assert.equal(elevenEnabled({}, {}), false);
  assert.equal(elevenEnabled({ elevenlabs: { enabled: true } }, {}), true);
  assert.equal(elevenEnabled({}, { SCREENFLOW_ELEVENLABS: '1' }), true);
  assert.match(
    elevenBlocked({}, {}, () => true),
    /off \(paid\)/,
  );
  assert.match(
    elevenBlocked({ elevenlabs: { enabled: true } }, {}, () => false),
    /no API key/,
  );
  assert.equal(
    elevenBlocked({ elevenlabs: { enabled: true } }, {}, () => true),
    null,
  );
  // Off: the fallback speaks; with no fallback the voice is blocked.
  assert.equal(effectiveVoice(ELEVEN_SAM).engine, 'piper');
  assert.equal(effectiveVoice(ELEVEN_SAM).fallbackFor, 'elevenlabs');
  assert.equal(effectiveVoice({ engine: 'elevenlabs' }).blocked, true);
  assert.equal(effectiveVoice(ELEVEN_SAM, { paidAllowed: true }).engine, 'elevenlabs');
  const planned = planLines(board(ELEVEN_SAM));
  assert.equal(planned[0].voice.engine, 'piper');
});

test('no paid request is ever sent while ElevenLabs is off', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new Error('network must not be used');
  };
  await assert.rejects(
    generateDialogue(board({ engine: 'elevenlabs', voice: 'Adam' }), {
      cacheDir: `${process.env.TEMP ?? '/tmp'}/sf-voice-test-${process.pid}`,
      paidAllowed: false,
      fetchImpl,
    }),
    /fallback/,
  );
  assert.equal(calls, 0);
});

// ----------------------------------------------------------------- subtitles
const LINES = [
  {
    beat: 'b1',
    speaker: 'mira',
    name: 'Mira',
    at: 1.0,
    end: 4.0,
    words: [
      { text: 'Sam!', start: 60, end: 400 },
      { text: 'The', start: 1200, end: 1300 },
      { text: 'fireflies', start: 1300, end: 1800 },
      { text: 'are', start: 1800, end: 1900 },
      { text: 'back.', start: 1900, end: 2300 },
    ],
  },
  {
    beat: 'b2',
    speaker: 'sam',
    name: 'Sam',
    at: 3.5,
    end: 6.0,
    words: [
      { text: 'Forty-two?', start: 60, end: 700 },
      { text: 'Wow.', start: 900, end: 1200 },
    ],
  },
];

test('subtitle cues follow the words: one speaker each, no overlaps, never before a word ends', () => {
  const cues = subtitleCues(LINES);
  assert.deepEqual(
    cues.map((c) => [c.speaker, c.text]),
    [
      ['mira', 'Sam!'],
      ['mira', 'The fireflies are back.'],
      ['sam', 'Forty-two?'],
      ['sam', 'Wow.'],
    ],
  );
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].start >= cues[i - 1].end, `cue ${i}`);
  for (const c of cues) assert.ok(c.end >= c.words.at(-1).end - 1e-9);
  assert.ok(Math.abs(cues[1].start - 2.2) < 1e-9, 'a cue starts with its first word');
  const vtt = toVtt(cues);
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /<v Mira>The <00:00:02.300>fireflies/);
  const ass = toAss(cues);
  assert.match(ass, /Dialogue: 0,0:00:02.20,/);
  assert.match(ass, /\{\\kf50\}fireflies/);
  assert.match(toSrt(cues), /Sam: Forty-two\?/);
});

test('the dialogue checks catch overlap, clipping, the wrong voice and late subtitles', () => {
  const meta = (speaker, identity, extra = {}) => ({
    speaker,
    identity,
    seconds: 2,
    speechStart: 60,
    speechEnd: 1800,
    peakDb: -3,
    cues: [{ start: 0.1, value: 'B' }],
    timing: 'aligned',
    ...extra,
  });
  const expected = {
    b1: { speaker: 'mira', identity: 'sapi:Zira:0' },
    b2: { speaker: 'sam', identity: 'piper:voice-libritts#500:0' },
  };
  const good = [
    {
      beat: 'b1',
      speaker: 'mira',
      at: 1,
      meta: meta('mira', 'sapi:Zira:0', { seconds: 2.5, speechEnd: 2350 }),
      sceneEnd: 10,
    },
    {
      beat: 'b2',
      speaker: 'sam',
      at: 3.5,
      meta: meta('sam', 'piper:voice-libritts#500:0', { seconds: 1.4, speechEnd: 1250 }),
      sceneEnd: 10,
    },
  ];
  const cues = subtitleCues(LINES);
  const ok = verifyDialogue({ events: good, expected, cues });
  assert.deepEqual(ok.errors, []);
  const checks = (r) => r.errors.map((e) => e.check);
  // b2 starts while b1 is still speaking.
  const over = verifyDialogue({ events: [good[0], { ...good[1], at: 2.0 }], expected, cues: [] });
  assert.ok(checks(over).includes('overlap'));
  // Clipping, a line cut by its scene end, no tail after the last word.
  const clip = verifyDialogue({
    events: [
      {
        ...good[0],
        meta: meta('mira', 'sapi:Zira:0', { peakDb: -0.1, speechEnd: 1990 }),
        sceneEnd: 2.5,
      },
    ],
    expected,
    cues: [],
  });
  assert.equal(checks(clip).filter((c) => c === 'clipped').length, 3);
  // Sam's line made with Mira's voice.
  const wrong = verifyDialogue({
    events: [{ ...good[1], meta: meta('sam', 'sapi:Zira:0') }],
    expected,
    cues: [],
  });
  assert.ok(checks(wrong).includes('speaker'));
  // A cue shown half a second before its word; a cue credited to the wrong speaker.
  const late = structuredClone(cues);
  late[1].start -= 0.5;
  late[2].speaker = 'mira';
  const sub = verifyDialogue({ events: good, expected, cues: late });
  assert.ok(sub.errors.some((e) => e.check === 'subtitle' && /shows at/.test(e.message)));
  assert.ok(sub.errors.some((e) => e.check === 'speaker' && /credited/.test(e.message)));
  // Two characters with one voice.
  const same = verifyDialogue({
    events: [],
    expected: { b1: expected.b1, b2: { speaker: 'sam', identity: 'sapi:Zira:0' } },
    cues: [],
  });
  assert.ok(same.warnings.some((w) => w.check === 'speaker'));
});

// ----------------------------------------------------------------- ambience
test('ambience comes from the scene, the weather, the hour, then the environment', () => {
  const env = { ambience: 'shared.ambience.meadow' };
  assert.equal(ambienceFor({}, env).id, 'shared.ambience.meadow');
  assert.equal(ambienceFor({ world: { weather: 'rain' } }, env).id, 'shared.ambience.rain');
  assert.equal(ambienceFor({ lighting: 'night' }, env).id, 'shared.ambience.night');
  assert.equal(ambienceFor({ world: { hour: 19, hourEnd: 21 } }, env).id, 'shared.ambience.night');
  assert.equal(ambienceFor({ ambience: 'none' }, env), null);
  assert.equal(
    ambienceFor({ ambience: 'shared.ambience.indoor' }, env).id,
    'shared.ambience.indoor',
  );
  assert.equal(
    ambienceFor({ lighting: 'night' }, { ambience: 'shared.ambience.indoor' }).id,
    'shared.ambience.indoor',
  );
});

test('subtitle cues split inside a line never overlap when the aligner overlaps words', () => {
  // Measured in a real render: "Sam..." ended 30 ms after "it's" started.
  const cues = subtitleCues([
    {
      beat: 'b1',
      speaker: 'mira',
      name: 'Mira',
      at: 40,
      end: 43,
      words: [
        { text: 'Sam...', start: 633, end: 768 },
        { text: "it's", start: 738, end: 900 },
        { text: 'moving.', start: 900, end: 1733 },
      ],
    },
  ]);
  assert.ok(cues.length >= 2, 'the pause after "Sam..." splits the line');
  for (let i = 1; i < cues.length; i++)
    assert.ok(cues[i].start >= cues[i - 1].end, `cue ${i + 1} starts before cue ${i} ends`);
});
