// Tests for the script-to-storyboard engine: pnpm story:test
// No Blender, library or voices needed: the catalog is built by hand.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { catalogFrom, loadProfiles } from './catalog.mjs';
import { applyBible, bibleBefore, commit, emptyBible, recap, walk } from './continuity.mjs';
import { validate } from './jsonschema.mjs';
import { lex, spoken, spokenLines } from './lex.mjs';
import { draft, findInteractive } from './parse.mjs';
import { SCHEMA, formatReport, preflight } from './preflight.mjs';
import { audioGroups } from './render.mjs';
import { parseSignalstats, sceneHash, scenesToRender, templateFor } from './scenes.mjs';
import { suggestShorts } from './shorts.mjs';
import {
  blockers,
  cameraDistance,
  clearAzimuth,
  doorHandleInside,
  estimate,
  groupBlockers,
  schedule,
} from './timing.mjs';
import { ACTIONS, EMOTION_BODY } from './vocab.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const profiles = loadProfiles();
const SHA = 'a'.repeat(64);

/** A catalog like the real one: the repo's profiles, a few cast members and shared assets. */
function fakeCatalog() {
  const assets = {};
  const add = (id, kind, games, extra = {}) =>
    (assets[id] = {
      id,
      version: 1,
      kind,
      name: id,
      games,
      files: [],
      license: { spdx: 'CC0-1.0' },
      ...extra,
    });
  for (const p of Object.values(profiles))
    for (const id of Object.keys(p.environments ?? {})) add(id, 'environment', [p.id]);
  // Every clip an action plays, plus the ones the schedule adds on its own.
  for (const c of new Set([
    ...Object.values(ACTIONS).map((x) => x.clip),
    ...Object.values(EMOTION_BODY),
    'take',
    'land',
    'lie',
    'sit',
  ]))
    if (c) add(`shared.anim.${c}`, 'animation', ['*']);
  for (const l of [
    'day',
    'golden_hour',
    'night',
    'overcast',
    'studio',
    'neon_dusk',
    'dungeon',
    'interior_warm',
  ])
    add(`shared.lighting.${l}`, 'lighting', ['*']);
  for (const s of [
    'block-break',
    'block-place',
    'chime',
    'pop',
    'magic',
    'impact',
    'click',
    'whoosh',
    'stylized-shot',
    'footstep-grass',
    'footstep-stone',
  ])
    add(`shared.sfx.${s}`, 'sfx', ['*']);
  for (const m of ['calm-loop', 'adventure-loop', 'tension-loop'])
    add(`shared.music.${m}`, 'music', ['*']);
  for (const v of [
    'sparkles',
    'fire',
    'smoke_puff',
    'dust_burst',
    'glow_orb',
    'block_break',
    'muzzle_flash',
  ])
    add(`shared.vfx.${v}`, 'vfx', ['*']);
  add('minecraft.prop.pickaxe', 'tool', ['minecraft']);
  add('minecraft.prop.sword', 'weapon', ['minecraft']);
  add('fantasy.prop.lantern', 'prop', ['fantasy']);
  const sheets = {
    kip: {
      id: 'kip',
      game: 'minecraft',
      name: 'Kip',
      personality: 'Curious',
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 200 },
      _sha256: SHA,
    },
    nova: {
      id: 'nova',
      game: 'minecraft',
      name: 'Nova',
      props: { grip: 'minecraft.prop.pickaxe' },
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 92 },
      _sha256: SHA,
    },
    rex: {
      id: 'rex',
      game: 'roblox',
      name: 'Rex',
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 310 },
      _sha256: SHA,
    },
    pip: {
      id: 'pip',
      game: 'roblox',
      name: 'Pip',
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 45 },
      _sha256: SHA,
    },
    dot: {
      id: 'dot',
      game: 'generic',
      name: 'Dot',
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 1 },
      _sha256: SHA,
    },
    fig: {
      id: 'fig',
      game: 'generic',
      name: 'Fig',
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 7 },
      _sha256: SHA,
    },
    sam: {
      id: 'sam',
      game: 'generic',
      name: 'Sam',
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 180 },
      _sha256: SHA,
    },
    mira: {
      id: 'mira',
      game: 'generic',
      name: 'Mira',
      voice: { engine: 'piper', model: 'voice-libritts', speaker: 33 },
      _sha256: SHA,
    },
  };
  const cast = {};
  for (const s of Object.values(sheets)) {
    add(`cast.${s.id}`, 'character', [s.game], {
      rig: { height: 1.8, faceUnit: s.id === 'fig' ? 0 : 0.05 },
    });
    cast[s.id] = { id: s.id, state: 'current', version: 1, reasons: [] };
  }
  return catalogFrom({
    assets,
    sheets,
    cast,
    profiles,
    voices: { 'voice-libritts': { speakers: 904 } },
  });
}

const MC = `# The Diamond Problem
Game: Minecraft
Format: short
Series: Kip and Nova
Episode: 1

## Scene 1: The meadow at sunset

Kip runs to the clearing.

KIP: (excited) Nova! I found a diamond!
NOVA: Kip. That's a wool block.

Nova gives the pickaxe to Kip. [SFX: pop]

KIP: (happy) My first pickaxe!
Kip swings at the block. [SHORT: first block]
NARRATOR: And that is how Kip became a miner.
`;

const beatsOf = (sb) => sb.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.beats));
const codes = (r) => r.issues.map((i) => i.code);

// ----------------------------------------------------------------- lexing
test('lex reads every dialogue style, narration, cues and stage directions', () => {
  const t = lex(`# T
Game: roblox
## Characters
- Rex: loud (aka Rexy)
## Scene 1
REX: (smug) Watch this!
Pip (worried): Careful.
**Rex:** Too late.
> The crowd went quiet.
NARRATOR: Later...
PIP
(whispering)
He did it.

Rex jumps. [SFX: whoosh]
`);
  const d = t.filter((x) => x.type === 'dialogue');
  assert.deepEqual(
    d.map((x) => [x.speaker, x.text]),
    [
      ['REX', 'Watch this!'],
      ['Pip', 'Careful.'],
      ['Rex', 'Too late.'],
      ['PIP', 'He did it.'],
    ],
  );
  assert.deepEqual(d[0].directions, ['smug']);
  assert.deepEqual(d[3].directions, ['whispering']);
  assert.deepEqual(
    t.filter((x) => x.type === 'narration').map((x) => x.text),
    ['The crowd went quiet.', 'Later...'],
  );
  assert.equal(t.find((x) => x.type === 'meta').value, 'roblox');
  assert.equal(t.find((x) => x.type === 'character').about, 'loud (aka Rexy)');
  // The cue on the action's line comes after the action.
  const last = t.slice(-2).map((x) => x.type);
  assert.deepEqual(last, ['action', 'cue']);
});

test('spoken text drops stage directions but keeps every word', () => {
  assert.equal(spoken('(excited) Nova! *waves* I found it!'), 'Nova! I found it!');
  assert.equal(spoken('Fine. (sighs) Hold this.'), 'Fine. Hold this.');
});

// ----------------------------------------------------------------- drafting
test('a Minecraft script becomes a valid storyboard with its lines verbatim', () => {
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(MC, cat, { path: 'mc.md' });
  assert.deepEqual(validate(SCHEMA, sb), []);
  assert.equal(sb.game, 'minecraft');
  assert.deepEqual(
    [sb.format, sb.aspect, sb.series, sb.episode],
    ['short', '9:16', 'kip-and-nova', 1],
  );
  assert.deepEqual(
    sb.characters.map((c) => [c.id, c.cast]),
    [
      ['kip', 'cast.kip'],
      ['nova', 'cast.nova'],
    ],
  );
  const texts = beatsOf(sb)
    .filter((b) => b.text)
    .map((b) => b.text);
  assert.deepEqual(
    texts,
    spokenLines(MC).map((l) => l.text),
  );
  const acts = beatsOf(sb).flatMap((b) => b.actions ?? []);
  assert.deepEqual(
    acts.find((a) => a.do === 'run_to'),
    { do: 'run_to', who: 'kip', verb: 'runs', to: 'path_center' },
  );
  assert.deepEqual(
    acts.find((a) => a.do === 'give'),
    { do: 'give', who: 'nova', verb: 'gives', target: 'kip', item: 'pickaxe' },
  );
  // Nova starts with her pickaxe; the [SFX: pop] belongs to the give, not the line before it.
  assert.deepEqual(sb.characters.find((c) => c.id === 'nova').inventory, ['pickaxe']);
  const give = beatsOf(sb).find((b) => b.actions?.some((a) => a.do === 'give'));
  assert.deepEqual(give.sfx, [{ id: 'shared.sfx.pop', at: 0 }]);
  assert.equal(beatsOf(sb).find((b) => b.text === 'Nova! I found a diamond!').emotion, 'happy');
  assert.equal(beatsOf(sb).find((b) => b.highlight).highlight, 'first block');
  // Two characters never start on the same mark.
  const at = sb.scenes[0].cast.map((c) => c.at);
  assert.equal(new Set(at).size, at.length);
  assert.ok(preflight(sb, cat, { script: MC }).ok);
});

test('the game is recognised from words and names when the script does not say', () => {
  const cat = fakeCatalog();
  assert.equal(draft('# X\nREX: The obby is open!\n', cat).storyboard.game, 'roblox');
  assert.equal(draft('# X\nKIP: Where is the creeper?\n', cat).storyboard.game, 'minecraft');
  assert.equal(draft('# X\nDOT: Hello.\n', cat).storyboard.game, 'generic');
});

// ----------------------------------------------------------------- checks
test('the checks catch missing characters, typos, unsupported actions and missing assets', () => {
  const cat = fakeCatalog();
  const script = `# Trouble
Game: minecraft
## Scene 1: Meadow
KIP: Hi!
KIPP: Hello?
STEVE: Who are you?
Kip does a victory dance.
Kip walks to the volcano.
[SFX: dragon roar]
`;
  const { storyboard: sb } = draft(script, cat, { path: 't.md' });
  const r = preflight(sb, cat, { script });
  assert.ok(!r.ok);
  const msg = (code) =>
    r.errors
      .filter((e) => e.code === code)
      .map((e) => e.message)
      .join(' | ');
  assert.match(msg('character-typo'), /did you mean Kip/);
  assert.match(msg('character-no-cast'), /Steve has no character sheet/);
  assert.match(msg('unsupported-action'), /victory dance/);
  assert.match(r.errors.find((e) => e.code === 'unsupported-action').fix, /cheer/);
  assert.match(msg('missing-asset'), /shared\.sfx\.dragon-roar/);
  assert.ok(codes(r).includes('character-inconsistent'));
});

test('unknown marks, absent speakers and missing clip targets are found before rendering', () => {
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(MC, cat, { path: 'mc.md' });
  const s = sb.scenes[0];
  s.cast.find((c) => c.character === 'kip').at = 'volcano';
  s.cast = s.cast.filter((c) => c.character !== 'nova');
  beatsOf(sb).find((b) => b.actions?.some((a) => a.do === 'run_to')).actions[0].to = 'cotage_door';
  const r = preflight(sb, cat);
  assert.ok(codes(r).includes('unknown-mark'));
  assert.ok(r.errors.some((e) => /did you mean cottage_door/.test(e.message)));
  assert.ok(codes(r).includes('speaker-not-in-scene'));
  assert.ok(codes(r).includes('actor-not-in-scene'));

  // Two characters placed on one spot.
  const { storyboard: sb2 } = draft(MC, cat, { path: 'mc.md' });
  for (const c of sb2.scenes[0].cast) c.at = 'pond';
  assert.ok(codes(preflight(sb2, cat)).includes('same-spot'));
});

test('fidelity: dropped, changed and invented lines are reported; cuts and edits need a reason', () => {
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(MC, cat, { path: 'mc.md' });
  const beats = beatsOf(sb).filter((b) => b.text);
  beats[0].text = 'Nova! I found a huge diamond!';
  const sh = sb.scenes[0].shots.find((x) => x.beats.includes(beats[1]));
  sh.beats = sh.beats.filter((b) => b !== beats[1]);
  if (!sh.beats.length) sb.scenes[0].shots = sb.scenes[0].shots.filter((x) => x !== sh);
  delete beats[2].source;
  beats[2].text = 'A line nobody wrote.';
  let r = preflight(sb, cat, { script: MC });
  assert.ok(codes(r).includes('changed-line'));
  assert.ok(codes(r).includes('dropped-line'));
  assert.ok(codes(r).includes('added-line'));
  // The invented line replaced "My first pickaxe!", so that script line is dropped too.
  assert.deepEqual(
    r.errors.filter((e) => e.code === 'dropped-line').map((e) => e.where),
    [`script line ${beats[1].source.line}`, `script line ${spokenLines(MC)[2].line}`],
  );
  beats[0].edit = { reason: 'punchier for the Short' };
  sb.cuts = [
    { line: beats[1].source.line, reason: 'repeats the joke' },
    { line: spokenLines(MC)[2].line, reason: 'replaced by a new line' },
  ];
  r = preflight(sb, cat, { script: MC });
  assert.ok(!codes(r).includes('changed-line') && codes(r).includes('edited-line'));
  assert.ok(!codes(r).includes('dropped-line'));
});

test('schema errors stop the checks with a path to the problem', () => {
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(MC, cat);
  sb.scenes[0].shots[0].camera.size = 'giant';
  delete sb.title;
  sb.extra = 1;
  const r = preflight(sb, cat);
  const where = r.errors.map((e) => e.where);
  assert.ok(where.includes('/scenes/0/shots/0/camera/size'));
  assert.ok(where.includes('/extra'));
  assert.ok(r.errors.some((e) => /missing required "title"/.test(e.message)));
});

test('the JSON Schema validator handles the keywords the schema uses', () => {
  const s = {
    type: 'object',
    required: ['a'],
    additionalProperties: false,
    properties: {
      a: { enum: ['x', 'y'] },
      b: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 2 },
      c: { oneOf: [{ type: 'string', pattern: '^k' }, { type: 'number' }] },
      d: { $ref: '#/$defs/n' },
    },
    $defs: { n: { type: ['number', 'null'], exclusiveMinimum: 0 } },
  };
  assert.deepEqual(validate(s, { a: 'x', b: [1, 2], c: 'kip', d: null }), []);
  const e = validate(s, { a: 'z', b: [0, 1, 2], c: 'nova', d: 0, q: 1 }).map((x) => x.path);
  assert.deepEqual(e.sort(), ['/a', '/b', '/b/0', '/c', '/d', '/q'].sort());
});

// ----------------------------------------------------------------- continuity
test('continuity: items must be owned; the bible carries inventory, look and voice across episodes', () => {
  const cat = fakeCatalog();
  const { storyboard: ep1 } = draft(MC, cat, { path: 'mc.md' });
  assert.deepEqual(walk(ep1, null).state.inventory, { kip: ['pickaxe'], nova: [] });
  let bible = commit(ep1, emptyBible('kip-and-nova'), { at: 'T' });
  assert.deepEqual(bible.characters.kip.inventory, ['pickaxe']);
  assert.match(recap(bible), /Kip \(kip\).*has \[pickaxe\]/);

  // Episode 2: Nova tries to give the pickaxe again, but Kip has it now.
  const ep2Script = MC.replace('Episode: 1', 'Episode: 2');
  const { storyboard: ep2 } = draft(ep2Script, cat, { path: 'mc2.md' });
  const prior = bibleBefore(bible, 2);
  applyBible(ep2, prior);
  assert.deepEqual(ep2.characters.find((c) => c.id === 'kip').inventory, ['pickaxe']);
  let r = walk(ep2, prior);
  assert.ok(
    r.issues.some(
      (i) => i.code === 'item-not-owned' && /nova gives away "pickaxe"/.test(i.message),
    ),
  );

  // A new look or voice for the same character is flagged.
  ep2.characters[0].appearance.version = 9;
  ep2.characters[0].voice = { engine: 'piper', model: 'voice-libritts', speaker: 3 };
  ep2.characters[0].relationships = { nova: 'rival' };
  bible.characters.kip.relationships = { nova: 'best friend' };
  bible = commit(ep1, bible, { at: 'T' }); // re-committing episode 1 replaces it
  bible.snapshots[1].characters.kip.relationships = { nova: 'best friend' };
  r = walk(ep2, bibleBefore(bible, 2));
  const c = r.issues.map((i) => i.code);
  assert.ok(
    c.includes('appearance-changed') &&
      c.includes('voice-changed') &&
      c.includes('relationship-changed'),
  );
  assert.equal(bible.episodes.length, 1);
  // Checking episode 1 again compares with the state before it: nothing.
  assert.equal(bibleBefore(bible, 1).episodes.length, 0);
});

// ----------------------------------------------------------------- timing, schedule, Shorts
test('estimates come from words and walking distance; the schedule is frame-accurate', () => {
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(MC, cat);
  const total = estimate(sb, cat);
  assert.ok(total > 10 && total < 40, `total ${total}`);
  const run = beatsOf(sb).find((b) => b.actions?.some((a) => a.do === 'run_to'));
  assert.ok(run.duration.estimate >= 0.6 && run.duration.estimate < 4);
  const plan = schedule(sb, cat, {
    fps: 24,
    lines: { [beatsOf(sb).find((b) => b.text).id]: { seconds: 5, file: 'x.wav' } },
  });
  assert.equal(plan.scenes.length, 1);
  const s = plan.scenes[0];
  assert.equal(s.shots[0].start, 1);
  for (let i = 1; i < s.shots.length; i++) assert.equal(s.shots[i].start, s.shots[i - 1].end);
  assert.equal(s.shots.at(-1).end - 1, s.frames);
  // The measured 5 s line is 5 s long (plus a small tail).
  const first = plan.beats[beatsOf(sb).find((b) => b.text).id];
  assert.ok(first.end - first.start >= 5 && first.end - first.start < 5.6);
  // Kip runs, then the give moves the pickaxe from Nova's hand to Kip's.
  assert.ok(s.tracks.kip.base.some(([c]) => c === 'run'));
  assert.ok(
    s.tracks.nova.drops.length === 1 &&
      s.tracks.kip.holds.some(([, a]) => a === 'minecraft.prop.pickaxe'),
  );
  assert.ok(s.audio.some((a) => a.id === 'shared.sfx.footstep-grass'));
});

test('nobody stands between the camera and its subject: the camera turns, and the check says so', () => {
  // Geometry: subject at the origin, camera in front (-Y), 3 m away.
  assert.deepEqual(blockers([0, 0, 0], 0, 3, [['b', [0, -1.5, 0]]]), ['b']);
  assert.deepEqual(blockers([0, 0, 0], 0, 3, [['b', [1.2, -1.5, 0]]]), []); // beside the line
  assert.deepEqual(blockers([0, 0, 0], 0, 3, [['b', [0, -4, 0]]]), []); // behind the camera
  assert.deepEqual(blockers([0, 0, 0], 0, 3, [['b', [0, 1.5, 0]]]), []); // behind the subject
  const hiddenBy = (a) => blockers([0, 0, 0], a, 3, [['b', [0, -1.5, 0]]]);
  const turned = clearAzimuth(0, hiddenBy);
  assert.ok(turned !== 0 && hiddenBy(turned).length === 0);
  // A group: b stands right in front of a, so a is hidden in a two-shot from the front.
  assert.deepEqual(
    groupBlockers(
      [
        ['a', [0, 1, 0]],
        ['b', [0, 0, 0]],
      ],
      0,
      6,
      [],
    ),
    ['b'],
  );
  assert.deepEqual(
    groupBlockers(
      [
        ['a', [-1, 0, 0]],
        ['b', [1, 0, 0]],
      ],
      0,
      6,
      [],
    ),
    [],
  );
  assert.ok(
    cameraDistance({ size: 'closeup' }, 1.8, '9:16') >
      cameraDistance({ size: 'closeup' }, 1.8, '16:9'),
  );

  // In a storyboard: Nova's close-up with Kip right in front of her.
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(MC, cat);
  const s1 = sb.scenes[0];
  s1.cast = [
    { character: 'nova', at: [0, 0, 0], facing: 0 },
    { character: 'kip', at: [0, -1.2, 0], facing: 180 },
  ];
  for (const sh of s1.shots) for (const b of sh.beats) b.actions = [];
  s1.shots[0].camera = { size: 'closeup', subject: 'nova', angle: 'front' };
  const plan = schedule(sb, cat);
  const hit = plan.blocked.find((b) => b.shot === s1.shots[0].id);
  assert.ok(hit && hit.by.includes('kip') && hit.to != null, JSON.stringify(plan.blocked));
  assert.equal(plan.scenes[0].shots[0].camera.azim, hit.to);
  const report = preflight(sb, cat);
  assert.ok(
    report.issues.some((i) => i.code === 'camera-turned' && i.where === s1.shots[0].id),
    formatReport(report),
  );
});

test('Shorts: the marked moment is included and every window fits 58 s', () => {
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(MC, cat);
  estimate(sb, cat);
  const shorts = suggestShorts(sb);
  assert.ok(shorts.length >= 1);
  const ids = beatsOf(sb).map((b) => b.id);
  const marked = beatsOf(sb).find((b) => b.highlight).id;
  assert.ok(
    shorts.some(
      (x) => ids.indexOf(x.from) <= ids.indexOf(marked) && ids.indexOf(marked) <= ids.indexOf(x.to),
    ),
  );
  for (const x of shorts) assert.ok(x.seconds <= 58 && x.reason);
});

// ----------------------------------------------------------------- the repo's own profiles and stories
test('every environment in the game profiles has marks with 3-number positions', () => {
  let n = 0;
  for (const p of Object.values(profiles))
    for (const env of Object.values(p.environments ?? {})) {
      assert.ok(Object.keys(env.marks).length >= 3);
      for (const m of Object.values(env.marks)) {
        assert.ok(Array.isArray(m.at) && m.at.length === 3 && m.at.every(Number.isFinite));
        n++;
      }
    }
  assert.ok(n >= 30);
});

test('the three example stories draft cleanly enough to check (refined boards are valid)', () => {
  const cat = fakeCatalog();
  for (const f of [
    'minecraft-diamond-problem',
    'roblox-obby-showdown',
    'adventure-lantern-keepers',
    'minecraft-race-to-the-lookout',
    'roblox-obby-rematch',
    'generic-lantern-night',
    'generic-firefly-count',
  ]) {
    const text = readFileSync(join(here, '..', 'stories', `${f}.md`), 'utf8');
    const { storyboard: sb } = draft(text, cat, { path: `${f}.md` });
    assert.deepEqual(validate(SCHEMA, sb), [], f);
    // Every spoken line of the script is in the draft, word for word.
    assert.deepEqual(
      beatsOf(sb)
        .filter((b) => b.text)
        .map((b) => b.text),
      spokenLines(text).map((l) => l.text),
      f,
    );
    const board = JSON.parse(readFileSync(join(here, '..', 'stories', `${f}.board.json`), 'utf8'));
    assert.deepEqual(validate(SCHEMA, board), [], `${f}.board.json`);
    assert.equal(
      board.plan.interpreter,
      'claude-code',
      `${f}.board.json should be the refined board`,
    );
  }
});

test('episode 2 of the example series needs episode 1 in the bible (the pickaxe changed hands)', () => {
  const cat = fakeCatalog();
  const read = (f) => readFileSync(join(here, '..', 'stories', f), 'utf8');
  const ep2 = read('minecraft-pickaxe-returns.md');
  // Alone, Kip cannot give back a pickaxe he never received.
  const alone = draft(ep2, cat, { path: 'ep2.md' }).storyboard;
  assert.ok(preflight(alone, cat).errors.some((e) => e.code === 'item-not-owned'));
  // After the refined episode 1 is committed, he starts episode 2 holding it.
  const ep1 = JSON.parse(read('minecraft-diamond-problem.board.json'));
  const bible = bibleBefore(commit(ep1, emptyBible('kip-and-nova')), 2);
  const sb = draft(ep2, cat, { path: 'ep2.md' }).storyboard;
  applyBible(sb, bible);
  assert.equal(sb.characters.find((c) => c.id === 'kip').inventory?.[0], 'pickaxe');
  const r = preflight(sb, cat, { bible });
  assert.deepEqual(r.errors, [], formatReport(r));
  assert.match(recap(bible), /Nova gave Kip her pickaxe/);
});

// ----------------------------------------------------------------- animation engine (phase 2)
const readBoard = (f) =>
  JSON.parse(readFileSync(join(here, '..', 'stories', `${f}.board.json`), 'utf8'));

test('the draft reads seats, ladders, doors, getting up, falls, laughs, weather and camera presets', () => {
  const cat = fakeCatalog();
  const text = `# Rematch
Game: Roblox
Format: episode

## Scene 1: The park in the rain

[CAMERA: tracking shot on Pip]
Pip sits on the bench.

[CAMERA: over-the-shoulder shot]
REX: Rematch!

Pip stands up. Rex punches Pip. Pip is knocked down. Pip gets up. Pip laughs.

Rex climbs the truss. Pip opens the house door.
`;
  const { storyboard: sb } = draft(text, cat, { path: 't.md' });
  const acts = beatsOf(sb)
    .flatMap((b) => b.actions ?? [])
    .map((a) => [a.who, a.do, a.to ?? a.target ?? ''].join(' ').trim());
  assert.deepEqual(acts, [
    'pip sit bench',
    'pip stand_up',
    'rex punch pip',
    'pip knock_down',
    'pip get_up',
    'pip emote',
    'rex climb truss',
    'pip open_door house_door',
  ]);
  assert.equal(sb.scenes[0].world.weather, 'rain');
  const cams = sb.scenes[0].shots.map((sh) => sh.camera);
  assert.equal(cams[0].preset, 'tracking');
  const ots = cams.find((c) => c.preset === 'over_shoulder');
  assert.equal(ots.subject, 'rex');
  assert.equal(ots.over, 'pip', 'the listener is the shoulder');
  // The only interactive of its kind is found without being named.
  const env = cat.environments['generic.env.backyard'];
  assert.equal(findInteractive(env, 'sits down', 'seat'), 'bench');
  assert.equal(findInteractive(env, 'opens the cabin door', 'door'), 'cabin_door');
  assert.equal(findInteractive(env, 'climbs', 'door'), 'cabin_door');
});

test('"the stone block" is a noun, and a heading that names a place keeps the same location', () => {
  const cat = fakeCatalog();
  const text = `# Lookout
Game: Generic
Format: episode

## Scene 1: The backyard

Mira mines the stone block by the path.

## Scene 2: The lookout at night

Mira climbs the ladder.
`;
  const { storyboard: sb } = draft(text, cat, { path: 't.md' });
  const acts = beatsOf(sb).flatMap((b) => b.actions ?? []);
  assert.deepEqual(
    acts.map((a) => a.do),
    ['mine', 'climb'],
  );
  assert.equal(sb.scenes[0].location, sb.scenes[1].location, 'the lookout is in the backyard');
  assert.equal(acts[1].to, 'ladder');
});

test('a door is opened from the side the character stands on, and swings away from them', () => {
  const cat = fakeCatalog();
  const plan = schedule(readBoard('generic-lantern-night'), cat, { fps: 24 });
  const door = plan.scenes[0].doors[0];
  assert.equal(door.object, 'gen_door');
  assert.equal(door.angle, -90, 'Mira starts inside the cabin: the door swings out');
  const D = cat.environments['generic.env.backyard'].interactives.cabin_door;
  const inside = doorHandleInside(D);
  assert.ok(
    inside[1] > D.hinge[1] && D.handle[1] < D.hinge[1],
    'the inside handle is behind the door',
  );
  assert.equal(inside[2], D.handle[2]);
  const r2 = (p) => p.map((v) => Math.round(v * 100) / 100);
  assert.deepEqual(r2(plan.scenes[0].tracks.mira.reach[0][3]), r2(inside), 'she reaches for it');
});

test('climbing, sitting, knock-downs and looks behind become frames, keys and turns', () => {
  const cat = fakeCatalog();
  const [s1, s2] = schedule(readBoard('generic-lantern-night'), cat, { fps: 24 }).scenes;
  // Sam sits: a seat pin and a sit clip. Mira climbs to the deck of the lookout.
  assert.ok(s1.tracks.sam.pin.length === 1 && s1.tracks.sam.full.some(([c]) => c === 'sit_down'));
  const climb = s2.tracks.mira.moves.find((m) => m[4] === 'climb');
  assert.ok(climb && Math.abs(climb[3][2] - 2.5) < 1e-6, 'up to the deck');
  // From the deck Mira looks at Sam, who is behind her: the body turns first.
  const sh = s2.shots.find((x) => x.camera.preset === 'first_person');
  const turn = s2.tracks.mira.yaw.filter(([f]) => f >= sh.start && f <= sh.start + 12);
  assert.ok(turn.length >= 2 && Math.abs(turn.at(-1)[1] - turn[0][1]) > 60, JSON.stringify(turn));
  // Roblox: a punch makes Pip react, he is knocked down and gets up.
  const rb = schedule(readBoard('roblox-obby-rematch'), cat, { fps: 24 }).scenes[1];
  assert.ok(rb.tracks.rex.full.some(([c]) => c === 'punch'));
  const pip = rb.tracks.pip.full.map(([c]) => c);
  assert.ok(
    pip.includes('hit_react') && pip.includes('knockdown') && pip.includes('get_up'),
    pip.join(),
  );
});

test('the checks know who is sitting or lying, what can be used, and that over-the-shoulder needs a shoulder', () => {
  const cat = fakeCatalog();
  const base = readBoard('roblox-obby-rematch');
  const r = preflight(base, cat);
  assert.deepEqual(r.errors, [], formatReport(r));
  assert.ok(!codes(r).includes('position-jump'), 'day to rain is a time cut');
  const variant = (fn) => {
    const sb = structuredClone(base);
    fn(sb);
    return codes(preflight(sb, cat));
  };
  const s2beats = (sb) => sb.scenes[1].shots.flatMap((sh) => sh.beats);
  // Standing up without sitting down first.
  assert.ok(
    variant((sb) => (s2beats(sb)[0].actions = [{ do: 'wave', who: 'pip' }])).includes(
      'not-sitting',
    ),
  );
  // Climbing while seated.
  assert.ok(
    variant((sb) => s2beats(sb)[0].actions.push({ do: 'climb', who: 'pip', to: 'truss' })).includes(
      'still-down',
    ),
  );
  // Opening a bench.
  assert.ok(
    variant(
      (sb) => (s2beats(sb)[1].actions = [{ do: 'open_door', who: 'rex', target: 'bench' }]),
    ).includes('no-interactive'),
  );
  // An over-the-shoulder shot without a shoulder.
  assert.ok(
    variant((sb) => delete sb.scenes[1].shots[1].camera.over).includes('over-shoulder-needs-over'),
  );
  // The same light in both scenes: people must start where they stopped.
  assert.ok(
    variant((sb) => {
      sb.scenes[1].timeOfDay = sb.scenes[0].timeOfDay;
      delete sb.scenes[1].world;
      delete sb.scenes[0].world;
    }).includes('position-jump'),
  );
});

test('scenes render on their own: unchanged ones are reused, changed or failed ones render again', () => {
  const settings = { render: { width: 640 }, step: 2, stills: true };
  const plan = {
    scenes: [
      { id: 's1', a: 1 },
      { id: 's2', a: 2 },
    ],
  };
  const hash = (id) =>
    sceneHash(
      plan.scenes.find((x) => x.id === id),
      settings,
      'E',
    );
  const why = (manifest, opts = {}) =>
    Object.fromEntries(
      scenesToRender(plan, manifest, settings, 'E', { out: '.', ...opts }).map((t) => [
        t.spec.id,
        t.why,
      ]),
    );
  assert.deepEqual(why({ scenes: {} }), { s1: 'new', s2: 'new' });
  const done = {
    scenes: {
      s1: { hash: hash('s1'), rendered: true },
      s2: { hash: hash('s2'), rendered: true },
    },
  };
  assert.deepEqual(why(done), {}, 'nothing changed');
  assert.deepEqual(why(done, { only: ['s2'] }), { s2: 'asked for' });
  assert.deepEqual(why(done, { force: true }), { s1: 'forced', s2: 'forced' });
  const failed = structuredClone(done);
  failed.scenes.s2 = { hash: hash('s2'), rendered: false, error: 'boom' };
  assert.deepEqual(why(failed), { s2: 'failed last time' });
  assert.notEqual(
    sceneHash(plan.scenes[0], settings, 'E'),
    sceneHash(plan.scenes[0], settings, 'F'),
    'engine edits count',
  );
  plan.scenes[0].a = 9;
  assert.deepEqual(why(done), { s1: 'changed' });
});

test('frame checks read ffmpeg signalstats; a missing template is reported as none', () => {
  const stats = parseSignalstats(
    [
      'frame:0    pts:0',
      'lavfi.signalstats.YMIN=16',
      'lavfi.signalstats.YAVG=17.2',
      'lavfi.signalstats.YMAX=20',
      'frame:1    pts:1',
      'lavfi.signalstats.YMIN=30',
      'lavfi.signalstats.YAVG=90',
      'lavfi.signalstats.YMAX=210',
    ].join('\n'),
  );
  assert.deepEqual(stats, [
    { YMIN: 16, YAVG: 17.2, YMAX: 20 },
    { YMIN: 30, YAVG: 90, YMAX: 210 },
  ]);
  assert.equal(templateFor({ game: 'minecraft' }, join(here, 'no-such-library')), null);
});

test('looping music gets its own input per use; effects share one input', () => {
  const g = audioGroups([
    { file: 'm.wav', at: 0, music: 5 },
    { file: 'hit.wav', at: 1 },
    { file: 'm.wav', at: 9, music: 4 },
    { file: 'hit.wav', at: 2 },
  ]);
  assert.deepEqual(
    g.map((x) => [x.file, x.loop, x.uses.length]),
    [
      ['m.wav', true, 1],
      ['hit.wav', false, 2],
      ['m.wav', true, 1],
    ],
  );
});

// ----------------------------------------------------------------- dialogue (phase 3)
test('a direction in a line becomes beat.direction; the words stay exactly as written', () => {
  const cat = fakeCatalog();
  const { storyboard: sb } = draft(
    `# T
Game: Generic

## Scene 1: The backyard

MIRA: (whispering) Shh. Don't move.
SAM: (scared, slowly) Is it still there?
`,
    cat,
    { path: 't.md' },
  );
  const [a, b] = beatsOf(sb);
  assert.equal(a.direction, 'whispering');
  assert.equal(a.text, "Shh. Don't move.");
  assert.equal(b.emotion, 'scared');
  assert.equal(b.direction, 'scared, slowly');
});

test('measured words drive heads and listeners; captions carry the words on the voice clock', () => {
  const cat = fakeCatalog();
  const sb = readBoard('generic-firefly-count');
  const beat = (id) => sb.scenes[0].shots.flatMap((x) => x.beats).find((x) => x.id === id);
  const lineOf = (id, words) => ({
    seconds: 2.2,
    file: `${id}.wav`,
    words,
    cues: [{ start: 0, value: 'X' }],
  });
  const lines = {
    [beat('s1.sh2.b1').id]: lineOf('s1.sh2.b1', [
      { text: 'Sam!', start: 60, end: 400 },
      { text: 'The', start: 600, end: 700 },
      { text: 'fireflies', start: 700, end: 1200 },
      { text: 'are', start: 1200, end: 1300 },
      { text: 'back.', start: 1300, end: 1700 },
    ]),
    [beat('s1.sh5.b1').id]: lineOf('s1.sh5.b1', [
      { text: 'Mira,', start: 60, end: 400 },
      { text: 'is', start: 400, end: 500 },
      { text: 'it', start: 500, end: 600 },
      { text: 'still', start: 600, end: 900 },
      { text: 'there?', start: 900, end: 1500 },
    ]),
  };
  const plan = schedule(sb, cat, { fps: 24, lines });
  const s = plan.scenes[0];
  // Stressed words dip the speaker's head; a question tilts it.
  assert.ok(s.tracks.mira.add.some(([c]) => c === 'emphasis'));
  assert.ok(s.tracks.sam.add.some(([c]) => c === 'head_tilt'));
  // The listener nods at the end of a statement and mirrors a happy line.
  assert.ok(s.tracks.sam.add.some(([c]) => c === 'small_nod'));
  assert.ok(s.tracks.sam.expressions.some(([, e]) => e === 'happy'));
  // Captions and voice share one clock.
  const cap = s.captions.find((c) => c.beat === 's1.sh2.b1');
  const voice = s.audio.find((a) => a.beat === 's1.sh2.b1');
  assert.equal(cap.audioAt, Math.round(voice.at * 1e4) / 1e4);
  assert.equal(cap.words.length, 5);
  assert.equal(voice.speaker, 'mira');
  // Night-time and backyard ambience; sitting rustles.
  assert.equal(s.ambience.id, 'shared.ambience.meadow');
  assert.ok(s.audio.some((a) => a.id === 'shared.sfx.cloth'));
});

test('a single on someone speaking is shot from the side they talk to, on the audience side', () => {
  const cat = fakeCatalog();
  const sb = readBoard('generic-firefly-count');
  const s = schedule(sb, cat, { fps: 24 }).scenes[0];
  const sh = s.shots.find((x) => x.id === 's1.sh4'); // Mira's whispered line, a medium close single
  const mira = sb.scenes[0].cast.find((c) => c.character === 'mira').at;
  const look = (Math.atan2(3 - mira[1], -3 - mira[0]) * 180) / Math.PI + 90; // towards Sam on the bench
  const diff = ((((sh.camera.azim - look) % 360) + 540) % 360) - 180;
  assert.ok(
    Math.abs(Math.abs(diff) - 35) < 1,
    `camera ${sh.camera.azim}°, look ${look.toFixed(1)}°`,
  );
  assert.ok(
    Math.cos((sh.camera.azim * Math.PI) / 180) > 0,
    'the camera is on the audience (-Y) side',
  );
});

test('voice checks: ElevenLabs off, missing recordings, voices that are not installed', () => {
  const sb = readBoard('generic-firefly-count');
  const sys = {
    sapiVoices: [{ name: 'Microsoft Zira Desktop', culture: 'en-US' }],
    paidAllowed: false,
    aligner: true,
    exists: () => false,
  };
  const cat = { ...fakeCatalog(), system: sys };
  // Sam is written for ElevenLabs with a local fallback: a note, no error.
  let r = preflight(sb, cat);
  assert.deepEqual(r.errors, [], formatReport(r));
  assert.ok(r.infos.some((i) => i.code === 'paid-voice-off'));
  // Without a fallback the render must not start.
  const noFallback = structuredClone(sb);
  delete noFallback.characters.find((c) => c.id === 'sam').voice.fallback;
  assert.ok(codes(preflight(noFallback, cat)).includes('paid-voice-off'));
  assert.ok(preflight(noFallback, cat).errors.some((e) => e.code === 'paid-voice-off'));
  // Switched on, ElevenLabs itself is used (no note).
  r = preflight(sb, { ...cat, system: { ...sys, paidAllowed: true } });
  assert.ok(!r.infos.some((i) => i.code === 'paid-voice-off'));
  // A Windows voice that is not installed.
  const hazel = structuredClone(sb);
  hazel.characters.find((c) => c.id === 'mira').voice.voice = 'Microsoft David Desktop';
  assert.ok(preflight(hazel, cat).errors.some((e) => e.code === 'voice-missing'));
  // Recordings: every line needs its take.
  const takes = structuredClone(sb);
  takes.characters.find((c) => c.id === 'mira').voice = { engine: 'recording', takes: 'C:/takes' };
  const missing = preflight(takes, cat).errors.filter((e) => e.code === 'take-missing');
  assert.equal(missing.length, 3, 'Mira has three lines');
  // No aligner: Piper timings would be estimated.
  assert.ok(
    codes(preflight(sb, { ...cat, system: { ...sys, aligner: false } })).includes('no-aligner'),
  );
});
