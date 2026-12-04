// Tests for the YouTube production workflow (pnpm story:test). Pure: no Blender,
// no editor, no FFmpeg; the storyboards are the real ones in pipeline/story/stories.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadCatalog } from '../storyboard/catalog.mjs';
import { checkBoard } from '../storyboard/pipeline.mjs';
import { estimate } from '../storyboard/timing.mjs';
import {
  chapters,
  clock,
  credits,
  hashtagsFor,
  longDescription,
  shortText,
  srt,
  tagsFor,
  titleIdeas,
} from './metadata.mjs';
import { classifyBeat, highlights, pickShorts } from './moments.mjs';
import { parseRange, renderFor } from './presets.mjs';
import { jobSettings } from './queue.mjs';
import { MIN_RUN, focusOf, reframeVertical, runsOf, verticalCamera } from './reframe.mjs';
import { shortWindow } from './shorts.mjs';
import { thumbText, thumbnailBoard, thumbnailConcepts } from './thumbnails.mjs';

const BOARD = new URL('../stories/e2e-production.board.json', import.meta.url);
const LANTERN = new URL('../stories/adventure-lantern-keepers.board.json', import.meta.url);
const load = (u) => JSON.parse(readFileSync(u, 'utf8'));
const catalog = loadCatalog();
const estimated = (u) => {
  const sb = load(u);
  estimate(sb, catalog);
  return sb;
};

// ------------------------------------------------------------ presets
test('parseRange reads "6-8", "7" and arrays, and refuses nonsense', () => {
  assert.deepEqual(parseRange('6-8'), [6, 8]);
  assert.deepEqual(parseRange('7'), [7, 7]);
  assert.deepEqual(parseRange('20–60'), [20, 60]);
  assert.deepEqual(parseRange([3, 5]), [3, 5]);
  assert.throws(() => parseRange('8-6'), /smaller/);
  assert.throws(() => parseRange('six'), /range/);
});

test('renderFor: delivery sizes and frame rates per preset', () => {
  const profile = {
    threads: 4,
    final: { engine: 'EEVEE', width: 1280, height: 720, fps: 24, samples: 64 },
  };
  const longHigh = renderFor('high', 'long', profile);
  assert.deepEqual(
    [longHigh.render.width, longHigh.render.height, longHigh.render.fps],
    [1920, 1080, 30],
  );
  assert.equal(longHigh.exportResolution, '1080p');
  const shortHigh = renderFor('high', 'short', profile);
  assert.deepEqual(
    [shortHigh.render.width, shortHigh.render.height, shortHigh.render.fps],
    [1080, 1920, 60],
  );
  const shortDraft = renderFor('draft', 'short', profile);
  assert.deepEqual(
    [shortDraft.render.width, shortDraft.render.height, shortDraft.step],
    [360, 640, 4],
  );
  assert.equal(shortDraft.exportResolution, '720p');
  assert.equal(renderFor('standard', 'long', profile).render.samples, 16);
  assert.throws(() => renderFor('ultra', 'long', profile), /quality/);
});

test('jobSettings: per-episode flags over the defaults', () => {
  const s = jobSettings({ minutes: '10-12', shorts: '6', preview: 'standard' }, {});
  assert.deepEqual(s.minutes, [10, 12]);
  assert.deepEqual(s.shorts, [6, 6]);
  assert.equal(s.preview, 'standard');
  assert.equal(s.final, 'high');
  assert.deepEqual(s.shortSeconds, [20, 60]);
  assert.equal(jobSettings({ minutes: 'any' }, {}).minutes, null);
  assert.throws(() => jobSettings({ final: 'ultra' }, {}), /final/);
});

// ------------------------------------------------------------ moments
test('classifyBeat finds twists, emotions, jokes and action, with reasons', () => {
  const twist = classifyBeat({
    kind: 'dialogue',
    text: 'It was you all along!',
    emotion: 'surprised',
  });
  assert.ok(twist.categories.twist >= 4);
  assert.ok(twist.why.some((w) => /all along|surprised/.test(w)));
  const sad = classifyBeat({
    kind: 'dialogue',
    text: "I'm sorry.",
    emotion: 'sad',
    direction: 'whispering',
  });
  assert.ok(sad.categories.emotional >= 4);
  const funny = classifyBeat({ kind: 'action', actions: [{ do: 'facepalm', who: 'sam' }] });
  assert.ok(funny.categories.funny > 0);
  const action = classifyBeat({
    kind: 'action',
    actions: [{ do: 'jump', who: 'sam' }],
    vfx: [{ id: 'shared.vfx.sparkles' }],
  });
  assert.ok(action.categories.action >= 3);
  const plain = classifyBeat({
    kind: 'action',
    actions: [{ do: 'walk_to', who: 'sam', to: 'lamp' }],
  });
  assert.deepEqual(plain.categories, {});
});

test('pickShorts: 3-5 complete moments of 20-60 s, no overlap, strong openings', () => {
  const sb = estimated(BOARD);
  const r = pickShorts(sb, null, { count: [3, 5], seconds: [20, 60] });
  assert.ok(r.enough, r.note);
  assert.ok(r.shorts.length >= 3 && r.shorts.length <= 5);
  for (const s of r.shorts) {
    assert.ok(s.seconds >= 20 && s.seconds <= 60, `${s.id} ${s.seconds}s`);
    assert.ok(['twist', 'emotional', 'funny', 'action'].includes(s.kind));
    assert.ok(s.reasons.length > 0);
  }
  for (let i = 1; i < r.shorts.length; i++) assert.ok(r.shorts[i].start >= r.shorts[i - 1].end);
  // The twist in scene 3 is found and is its own Short.
  assert.ok(r.shorts.some((s) => s.kind === 'twist' && s.scenes.includes('s3')));
});

test('pickShorts says so when an episode has too few good moments', () => {
  const sb = estimated(LANTERN);
  const r = pickShorts(sb, null, { count: [3, 5], seconds: [20, 60] });
  assert.equal(r.enough, false);
  assert.match(r.note, /only \d good moment/);
});

test('pickShorts never ends a Short on a question that is answered next', () => {
  const sb = estimated(BOARD);
  const beats = sb.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.beats));
  for (const s of pickShorts(sb, null).shorts) {
    const last = beats.find((b) => b.id === s.to);
    const next = beats[beats.indexOf(last) + 1];
    assert.ok(!(/\?\s*$/.test(last.text ?? '') && next?.text), `${s.id} ends on "${last.text}"`);
  }
});

// ------------------------------------------------------------ reframing
test('runsOf cuts on the speaker and merges runs too short to read', () => {
  const b = (id, character, s) => ({
    id,
    kind: 'dialogue',
    character,
    text: 'x',
    duration: { estimate: s },
  });
  // A quick line between two of Sam's stays on Sam.
  const runs = runsOf([b('1', 'sam', 2), b('2', 'mira', 0.5), b('3', 'sam', 2), b('4', 'mira', 2)]);
  assert.deepEqual(
    runs.map((r) => [r.who, r.beats.map((x) => x.id).join('')]),
    [
      ['sam', '123'],
      ['mira', '4'],
    ],
  );
  for (const r of runs) assert.ok(r.beats.reduce((t, x) => t + x.duration.estimate, 0) >= MIN_RUN);
  // Otherwise a short run joins a neighbour, which then frames both people.
  const two = runsOf([b('1', 'sam', 2), b('2', 'mira', 0.5), b('3', 'kip', 2)]);
  assert.equal(two.length, 2);
  assert.deepEqual(two[0].both.sort(), ['mira', 'sam']);
});

test('verticalCamera: talking close, travel followed, big action full', () => {
  assert.equal(focusOf({ kind: 'dialogue', character: 'sam' }), 'sam');
  assert.deepEqual(
    verticalCamera('sam', [{ kind: 'dialogue', character: 'sam' }], {}).size,
    'medium_close',
  );
  assert.equal(
    verticalCamera('sam', [{ kind: 'dialogue', character: 'sam', emotion: 'scared' }], {}).size,
    'closeup',
  );
  assert.deepEqual(
    verticalCamera('sam', [{ kind: 'action', actions: [{ do: 'run_to', who: 'sam' }] }], {}),
    { size: 'full', subject: 'sam', move: 'follow' },
  );
  assert.equal(
    verticalCamera('sam', [{ kind: 'action', actions: [{ do: 'jump', who: 'sam' }] }], {}).size,
    'full',
  );
  assert.equal(
    verticalCamera(null, [], { size: 'wide', subject: 'sam', preset: 'establishing' }).size,
    'full',
  );
});

test('reframeVertical keeps every beat in order, maps ids, and passes the checks', () => {
  const sb = load(BOARD);
  const { board, beatMap } = reframeVertical(sb);
  assert.equal(board.aspect, '9:16');
  const before = sb.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.beats));
  const after = board.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.beats));
  assert.equal(after.length, before.length);
  before.forEach((b, i) => {
    assert.equal(beatMap[b.id], after[i].id);
    assert.equal(after[i].text, b.text);
  });
  for (const s of board.scenes)
    s.shots.forEach((sh, k) => {
      assert.equal(sh.id, `${s.id}.sh${k + 1}`);
      if (k) assert.notDeepEqual(sh.camera, s.shots[k - 1].camera, `${sh.id} repeats the framing`);
    });
  const report = checkBoard(board, BOARD.pathname.replace(/^\/([A-Za-z]:)/, '$1'), catalog);
  assert.deepEqual(report.errors, []);
});

test('shortWindow: frames to render and clip seconds per scene, with steps', () => {
  const plan = {
    fps: 60,
    beats: { a: { scene: 's1', start: 8, end: 10 }, b: { scene: 's2', start: 13, end: 15 } },
    scenes: [
      { id: 's1', offsetSeconds: 0, frames: 720 },
      { id: 's2', offsetSeconds: 12, frames: 600 },
      { id: 's3', offsetSeconds: 22, frames: 300 },
    ],
  };
  const w = shortWindow(plan, 'a', 'b', 4);
  assert.deepEqual(Object.keys(w.frames), ['s1', 's2']);
  assert.equal(w.frames.s1[0], Math.floor(7.85 * 60) + 1);
  assert.equal(w.frames.s1[1] <= 720, true);
  assert.equal((w.frames.s1[1] - w.frames.s1[0]) % 4, 0);
  assert.equal(w.frames.s2[0], 1);
  assert.ok(Math.abs(w.seconds.s2[1] - 3.6) < 1e-9); // 15 + 0.6 tail - 12
  assert.ok(Math.abs(w.seconds.s1[0] - (w.frames.s1[0] - 1) / 60) < 1e-9);
});

// ------------------------------------------------------------ metadata
test('chapters follow the real cut and YouTube rules', () => {
  const timeline = [
    { kind: 'title', start: 0, seconds: 3 },
    { kind: 'scene', scene: 's1', title: 'The yard', start: 3, seconds: 40 },
    { kind: 'transition', scene: 's2', start: 43, seconds: 0.8 },
    { kind: 'scene', scene: 's2', title: 'Night', start: 43.8, seconds: 30 },
    { kind: 'scene', scene: 's3', title: 'Tiny', start: 73.8, seconds: 5 },
    { kind: 'scene', scene: 's4', title: 'Dawn', start: 78.8, seconds: 30 },
    { kind: 'end', start: 108.8, seconds: 3.5 },
  ];
  const c = chapters(timeline);
  assert.ok(c.ok);
  assert.deepEqual(
    c.chapters.map((x) => [x.at, x.title]),
    [
      [0, 'The yard'],
      [43, 'Night'],
      [78.8, 'Dawn'],
    ],
  );
  assert.equal(chapters(timeline.slice(0, 2)).ok, false);
  assert.equal(clock(78.8), '1:18');
  assert.equal(clock(3725), '1:02:05');
});

test('titles, tags, hashtags and descriptions stay within YouTube limits', () => {
  const sb = estimated(BOARD);
  const h = highlights(sb, null);
  const titles = titleIdeas(sb, h);
  assert.ok(titles.length >= 3);
  for (const t of titles) assert.ok(t.length <= 100, t);
  assert.ok(titles.some((t) => t.includes(sb.title)));
  const tags = tagsFor(sb, h);
  const cost = tags.reduce((n, t, i) => n + t.length + (t.includes(' ') ? 2 : 0) + (i ? 1 : 0), 0);
  assert.ok(cost <= 500);
  assert.ok(tags.includes('Backyard Club'));
  const hashtags = hashtagsFor(sb);
  assert.ok(hashtags.length >= 3 && hashtags.length <= 5);
  for (const x of hashtags) assert.match(x, /^#\S+$/);
  assert.equal(hashtagsFor(sb, { short: true })[0], '#Shorts');
  const d = longDescription(sb, {
    chapterList: [
      { at: 0, title: 'A' },
      { at: 30, title: 'B' },
      { at: 60, title: 'C' },
    ],
    highlights: h,
    creditLines: ['Voices: LibriTTS-R, CC BY 4.0 (Piper)'],
    hashtags,
    channel: 'Story Lab',
  });
  assert.match(d, /0:00 A\n0:30 B\n1:00 C/);
  assert.match(d, /Credits\nVoices: LibriTTS-R/);
  assert.ok(d.length <= 5000);
});

test('Minecraft and Roblox descriptions carry the fan-content notice', () => {
  const sb = { ...estimated(BOARD), game: 'minecraft' };
  const d = longDescription(sb, { highlights: {}, hashtags: [] });
  assert.match(d, /NOT AN OFFICIAL MINECRAFT PRODUCT/);
  assert.match(tagsFor(sb, {}).join(','), /minecraft animation/);
});

test('credits list only the attributions of assets the board uses, and the voices', () => {
  const sb = { characters: [{ id: 'fig', cast: 'cast.fig' }], scenes: [] };
  const c = credits(sb, catalog, { a: { engine: 'piper' }, b: { engine: 'sapi' } });
  assert.ok(c.some((x) => /RiggedFigure/.test(x)));
  assert.ok(c.some((x) => /LibriTTS-R/.test(x)));
  assert.deepEqual(credits({ characters: [], scenes: [] }, catalog, {}), []);
});

test('Short text: #Shorts titles from real lines, the full episode named', () => {
  const sb = estimated(BOARD);
  const s = pickShorts(sb, null).shorts.find((x) => x.kind === 'twist');
  const t = shortText(sb, s, { longTitle: sb.title, creditLines: [], channel: 'Story Lab' });
  for (const x of t.titles) {
    assert.ok(x.length <= 100);
    assert.match(x, /#Shorts$/);
  }
  assert.match(t.description, /From the full episode "The Night the Lamps Went Out" on Story Lab/);
});

test('srt: numbered cues in time order with speakers', () => {
  const text = srt([
    { start: 61.5, end: 63, text: 'Second', speaker: 'Sam' },
    { start: 1, end: 2.25, text: 'First', speaker: 'Mira' },
  ]);
  assert.equal(
    text,
    '1\n00:00:01,000 --> 00:00:02,250\nMira: First\n\n2\n00:01:01,500 --> 00:01:03,000\nSam: Second\n',
  );
});

// ------------------------------------------------------------ thumbnails
test('thumbnail concepts: different moments, faces framed, words never invented', () => {
  const sb = estimated(BOARD);
  const concepts = thumbnailConcepts(sb, highlights(sb, null));
  assert.equal(concepts.length, 3);
  assert.equal(new Set(concepts.map((c) => c.beat)).size, 3);
  const spoken = sb.scenes
    .flatMap((s) => s.shots.flatMap((sh) => sh.beats.map((b) => b.text ?? '')))
    .join(' ')
    .toUpperCase();
  for (const c of concepts) {
    assert.ok(['closeup', 'medium_close'].includes(c.camera.size));
    const fromStory =
      c.text === 'PLOT TWIST' ||
      sb.title
        .toUpperCase()
        .replace(/[^\w ]/g, '')
        .includes(c.text.replace(/[^\w ]/g, '')) ||
      c.text.split(' ').every((w) => spoken.includes(w.replace(/[^\w']/g, '')));
    assert.ok(fromStory, `"${c.text}" is not from the story`);
  }
  assert.equal(thumbText({ use: 'line', line: 'It was you!', kind: 'twist' }, sb), 'IT WAS YOU!');
  const board = thumbnailBoard(sb, concepts[0]);
  const shot = board.scenes
    .flatMap((s) => s.shots)
    .find((sh) => sh.beats.some((b) => b.id === concepts[0].beat));
  assert.equal(shot.camera.size, concepts[0].camera.size);
});
