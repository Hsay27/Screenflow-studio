// Tests for the story edit (pnpm story:test). Pure: no editor, no FFmpeg.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  captionsFor,
  expectedLines,
  layout,
  planTransitions,
  TRANSITION_SECONDS,
} from './timeline.mjs';
import { animationProblems } from './workflow.mjs';

const word = (text, start, end) => ({ text, start, end });
/** A scene of `seconds` with one caption of the given words (scene seconds). */
const scene = (seconds, words, extra = {}) => ({
  seconds,
  captions: words.length
    ? [{ start: words[0].start, end: words.at(-1).end, name: 'Mira', words }]
    : [],
  lines: words.length ? [{ beat: 'b1', speaker: 'mira', file: 'x.wav', at: words[0].start }] : [],
  ...extra,
});

test('planTransitions keeps the wanted length when speech is clear of the join', () => {
  const scenes = [
    scene(6, [word('Hi', 1, 1.5)]),
    scene(6, [word('Yes', 2, 2.4)], { transitionIn: 'dip' }),
  ];
  const [t] = planTransitions(scenes);
  assert.deepEqual(t, { into: 1, kind: 'dip', seconds: TRANSITION_SECONDS.dip, reason: null });
});

test('planTransitions shortens a transition to stay clear of words', () => {
  // Scene 1 speaks until 5.6 s of 6 s: 0.4 - 0.08 margin = 0.32 s of room.
  const scenes = [
    scene(6, [word('Hi', 5, 5.6)]),
    scene(6, [word('Yes', 2, 2.4)], { transitionIn: 'crossfade' }),
  ];
  const [t] = planTransitions(scenes);
  assert.equal(t.kind, 'crossfade');
  assert.equal(t.seconds, 0.32);
  assert.match(t.reason, /shortened/);
});

test('planTransitions turns a join with speech at the edge into a cut', () => {
  const scenes = [
    scene(6, [word('Hi', 5, 5.95)]),
    scene(6, [word('Yes', 0.05, 0.4)], { transitionIn: 'wipe' }),
  ];
  const [t] = planTransitions(scenes);
  assert.equal(t.kind, 'cut');
  assert.equal(t.seconds, 0);
  assert.match(t.reason, /cut/);
});

test('planTransitions: a scene with no transitionIn is a plain cut', () => {
  const [t] = planTransitions([scene(4, []), scene(4, [])]);
  assert.deepEqual(t, { into: 1, kind: 'cut', seconds: 0, reason: null });
});

test('layout: title, scenes trimmed around the transition, end card', () => {
  const scenes = [
    scene(6, [word('Hi', 1, 1.5)]),
    scene(5, [word('Yes', 2, 2.4)], { transitionIn: 'dip' }),
  ];
  const transitions = planTransitions(scenes); // dip 0.8 s into scene 2
  const src = {
    scenes: [0, 6000],
    transitions: [null, 20000],
    title: { start: 11000, ms: 3000 },
    end: { start: 14000, ms: 3500 },
  };
  const { clips, parts, outputMs, toOutput } = layout(scenes, transitions, src);
  assert.deepEqual(clips, [
    { start: 11000, end: 14000 }, // title
    { start: 0, end: 5200 }, // scene 1 without its last 0.8 s (in the blend)
    { start: 20000, end: 20800 }, // the blend
    { start: 6800, end: 11000 }, // scene 2 without its first 0.8 s
    { start: 14000, end: 17500 }, // end card
  ]);
  assert.deepEqual(
    parts.map((p) => [p.kind, p.outStart, p.ms]),
    [
      ['title', 0, 3000],
      ['scene', 3000, 5200],
      ['transition', 8200, 800],
      ['scene', 9000, 4200],
      ['end', 13200, 3500],
    ],
  );
  assert.equal(parts[2].style, 'dip');
  // Total: the scenes once each (the blend replaces 0.8 s of both) + cards.
  assert.equal(outputMs, 3000 + 6000 + 5000 - 800 + 3500);
  assert.equal(toOutput(0, 1), 4000); // inside scene 1
  assert.equal(toOutput(0, 5.5), 8500); // in the blend out of scene 1
  assert.equal(toOutput(1, 0.4), 8600); // the same blend, from scene 2's side
  assert.equal(toOutput(1, 2), 10200); // inside scene 2
});

test('captionsFor: SOURCE ms, speaker label sharing the first word start', () => {
  const scenes = [scene(4, [word('Sam,', 1, 1.3), word('look!', 1.35, 1.8)])];
  const [c] = captionsFor(scenes, { scenes: [10000] });
  assert.equal(c.text, 'MIRA: Sam, look!');
  assert.equal(c.start, 11000);
  assert.equal(c.end, 11800);
  assert.deepEqual(c.words, [
    { start: 11000, end: 11000 },
    { start: 11000, end: 11300 },
    { start: 11350, end: 11800 },
  ]);
  // One timing per word of the text, as the edit model requires.
  assert.equal(c.words.length, c.text.split(' ').length);
  const [plain] = captionsFor(scenes, { scenes: [0] }, { names: false });
  assert.equal(plain.text, 'Sam, look!');
  assert.equal(plain.words.length, 2);
});

test('expectedLines maps every line through the cut list', () => {
  const scenes = [
    scene(6, [word('Hi', 1, 1.5)]),
    scene(5, [word('Yes', 2, 2.4)], { transitionIn: 'dip' }),
  ];
  const { toOutput } = layout(scenes, planTransitions(scenes), {
    scenes: [0, 6000],
    transitions: [null, 20000],
    title: { start: 11000, ms: 3000 },
    end: null,
  });
  assert.deepEqual(
    expectedLines(scenes, toOutput).map((l) => l.at),
    [4, 10.2],
  );
  assert.deepEqual(
    expectedLines(scenes, toOutput, 26).map((l) => l.at),
    [4.026, 10.226],
  );
});

test('animationProblems names every screen-recording effect left on', () => {
  assert.deepEqual(
    animationProblems({
      zoom: { autoEnabled: false, segments: [] },
      cursor: { ripple: { enabled: false } },
      frame: { padding: 0, radius: 0 },
      audio: { sfx: { enabled: false } },
    }),
    [],
  );
  assert.deepEqual(
    animationProblems({
      zoom: { autoEnabled: true, segments: [{}] },
      cursor: { ripple: { enabled: true }, trail: { enabled: true } },
      frame: { padding: 0.08, radius: 18 },
      audio: { sfx: { enabled: true } },
    }),
    [
      'automatic zoom is on',
      'cursor ripple is on',
      'cursor trail is on',
      'frame padding 0.08',
      'rounded corners 18',
      'edit sound effects are on',
      '1 zooms',
    ],
  );
});
