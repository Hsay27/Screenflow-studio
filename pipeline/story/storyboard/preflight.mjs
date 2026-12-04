/**
 * Checks a storyboard before anything is rendered. Every problem the renderer
 * would hit (or quietly get wrong) should be found here, in a second, with a
 * fix:
 *
 *   schema        the JSON matches storyboard.v1.schema.json
 *   assets        environments, props, items, music, SFX, VFX, lighting and
 *                 clips exist in the library and suit the game
 *   characters    every name resolves to a built, current cast member of the
 *                 game; no near-duplicate names; voices installed
 *   staging       marks, targets and camera subjects exist; speakers and
 *                 actors are in the scene
 *   actions       only actions the director can perform, with what they need;
 *                 expressions only on rigs that have a face
 *   fidelity      every spoken line of the script is in the storyboard, word
 *                 for word, in order (or listed in cuts / marked as an edit)
 *   continuity    inventory, look, voice, relationships and locations agree
 *                 with earlier scenes and episodes
 *   length        Shorts fit, shots are not endless
 *
 *   preflight(sb, catalog, { script?, bible? }) -> { ok, errors, warnings, infos, issues }
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sha256Text } from '../library/registry.mjs';
import { compatible } from './catalog.mjs';
import { walk } from './continuity.mjs';
import { validate } from './jsonschema.mjs';
import { spokenLines } from './lex.mjs';
import { finish as advance, endPositions, plan, sceneWorld, schedule } from './timing.mjs';
import { PAID, effectiveVoice, voiceIdentity } from '../voice/delivery.mjs';
import { ACTIONS, EMOTIONS, levenshtein, norm } from './vocab.mjs';

export const SCHEMA = JSON.parse(
  readFileSync(fileURLToPath(new URL('./storyboard.v1.schema.json', import.meta.url)), 'utf8'),
);

/** What to use instead of an action the director cannot perform. */
const INSTEAD = {
  dance: 'cheer',
  celebrate: 'cheer',
  laugh: 'cheer (with emotion happy)',
  climb: 'jump (to a mark)',
  fly: 'jump',
  fall: 'jump',
  swim: 'walk_to',
  crawl: 'walk_to',
  sneak: 'walk_to',
  hug: 'walk_to (to the other character) + cheer',
  sit: 'idle',
  sleep: 'idle (with emotion neutral)',
  eat: 'idle',
  drink: 'idle',
  build: 'swing',
  craft: 'swing',
  knock: 'swing',
  kick: 'swing',
  punch: 'swing',
  throw: 'swing',
  push: 'swing',
  open: 'swing',
  read: 'think',
  write: 'think',
  nod: 'talk',
  shrug: 'think',
  cry: 'emote (sad)',
  hide: 'walk_to (behind a mark)',
};

const AUDIO_KINDS = { music: 'music', sfx: 'sfx', vfx: 'vfx', ambience: 'ambience' };

export function preflight(sb, catalog, { script = null, bible = null } = {}) {
  const issues = [];
  const add = (level, code, where, message, fix) =>
    issues.push({ level, code, where, message, ...(fix ? { fix } : {}) });

  // ---- schema first: later checks assume the shape
  for (const e of validate(SCHEMA, sb)) add('error', 'schema', e.path, e.message);
  if (issues.length) return finish(issues);

  const game = sb.game;
  const profile = catalog.profiles[game];
  if (!profile) {
    add(
      'error',
      'unknown-game',
      'game',
      `no game profile "${game}"`,
      `use one of: ${Object.keys(catalog.profiles).join(', ')}`,
    );
    return finish(issues);
  }

  const asset = (id, where, kinds, label = 'asset') => {
    const r = catalog.assets[id];
    if (!r) {
      add(
        'error',
        'missing-asset',
        where,
        `${label} ${id} is not in the library`,
        'pick one from pnpm story:board catalog, or build/import it first',
      );
      return null;
    }
    if (kinds && !kinds.includes(r.kind))
      add('error', 'wrong-kind', where, `${id} is a ${r.kind}, expected ${kinds.join(' or ')}`);
    if (!compatible(catalog, id, game))
      add(
        'error',
        'incompatible-asset',
        where,
        `${id} is for ${r.games.join(', ')}, not ${game}`,
        `use a ${game} asset or add the game to the profile's "borrows"`,
      );
    return r;
  };

  // ---- characters
  const chars = new Map(sb.characters.map((c) => [c.id, c]));
  const allowedGames = new Set([game, ...(profile.borrows ?? [])]);
  const names = sb.characters.map((c) => c.name);
  for (const c of sb.characters) {
    const where = `characters/${c.id}`;
    if (!c.cast) {
      const near = Object.values(catalog.sheets)
        .filter((s) => allowedGames.has(s.game))
        .map((s) => ({ s, d: levenshtein(s.name ?? s.id, c.name) }))
        .sort((a, b) => a.d - b.d)[0];
      if (near && near.d <= 2)
        add(
          'error',
          'character-typo',
          where,
          `"${c.name}" is not a character; did you mean ${near.s.name}?`,
          `rename "${c.name}" to "${near.s.name}" in the script or storyboard`,
        );
      else
        add(
          'error',
          'character-no-cast',
          where,
          `${c.name} has no character sheet, so there is no model, rig or voice for them`,
          `add pipeline/story/library/cast/${c.id}.json for ${game} and run pnpm story:assets cast build ${c.id}`,
        );
      continue;
    }
    const id = c.cast.replace(/^cast\./, '');
    const sheet = catalog.sheets[id];
    const rec = catalog.assets[c.cast];
    if (!sheet) add('error', 'character-no-cast', where, `no character sheet for ${c.cast}`);
    else if (!allowedGames.has(sheet.game))
      add(
        'error',
        'cast-wrong-game',
        where,
        `${c.name} is a ${sheet.game} character; this story is ${game}`,
      );
    if (!rec)
      add(
        'error',
        'cast-not-built',
        where,
        `${c.cast} has not been built`,
        `pnpm story:assets cast build ${id}`,
      );
    else {
      const st = catalog.cast[id];
      if (st?.state === 'stale')
        add(
          'warning',
          'cast-stale',
          where,
          `${c.cast} is out of date (${st.reasons.join('; ')})`,
          `pnpm story:assets cast build ${id}`,
        );
      if (c.appearance?.version && c.appearance.version !== rec.version)
        add(
          'warning',
          'appearance-changed',
          where,
          `${c.name} was planned with ${c.cast} v${c.appearance.version}; the library now has v${rec.version}`,
          'check the new turnaround, then update appearance.version',
        );
    }
    for (const other of names)
      if (other !== c.name && levenshtein(other, c.name) <= 1 && other.length > 2)
        add(
          'error',
          'character-inconsistent',
          where,
          `"${c.name}" and "${other}" look like the same character spelt two ways`,
          'use one spelling everywhere',
        );
    const v = c.voice;
    if (v?.engine === 'piper') {
      const model = catalog.voices[v.model ?? 'voice-libritts'];
      if (!model)
        add(
          'error',
          'voice-missing',
          where,
          `voice model ${v.model} is not installed`,
          `scripts/install-story-tools.ps1 -Only ${v.model}`,
        );
      else if ((v.speaker ?? 0) >= model.speakers)
        add(
          'error',
          'voice-missing',
          where,
          `${v.model} has ${model.speakers} speakers; ${v.speaker} is out of range`,
        );
    }
  }
  // ---- voices as they will actually be used (ElevenLabs falls back while it is off)
  const sys = catalog.system ?? {};
  const paidAllowed = sys.paidAllowed ?? false;
  const exists = sys.exists ?? (() => true);
  const usedVoice = (v) => effectiveVoice(v, { paidAllowed });
  const checkVoice = (v, where, who) => {
    if (!v) return;
    if (PAID.has(v.engine) && !paidAllowed) {
      if (v.fallback)
        add(
          'info',
          'paid-voice-off',
          where,
          `${who} uses the ${v.fallback.engine} fallback while ElevenLabs is off (no paid requests)`,
        );
      else
        add(
          'error',
          'paid-voice-off',
          where,
          `${who} speaks with ElevenLabs, which is off (paid)`,
          'add a local "fallback" voice for testing, or switch ElevenLabs on in ~/.screenflow/voice.json',
        );
    }
    const u = usedVoice(v);
    if (u.engine === 'sapi') {
      if (sys.sapiVoices && !sys.sapiVoices.length)
        add(
          'error',
          'voice-missing',
          where,
          `${who} uses Windows speech, which is not available here`,
          'use piper',
        );
      else if (u.voice && sys.sapiVoices && !sys.sapiVoices.some((x) => x.name === u.voice))
        add(
          'error',
          'voice-missing',
          where,
          `Windows voice "${u.voice}" is not installed`,
          `installed: ${sys.sapiVoices.map((x) => x.name).join(', ')}`,
        );
      else if (
        !u.voice &&
        u.language &&
        sys.sapiVoices &&
        !sys.sapiVoices.some((x) =>
          x.culture.toLowerCase().startsWith(u.language.toLowerCase().split('-')[0]),
        )
      )
        add('error', 'voice-missing', where, `no Windows voice speaks ${u.language}`);
    }
    if (u.engine === 'piper' && u !== v && !catalog.voices[u.model ?? 'voice-libritts'])
      add('error', 'voice-missing', where, `voice model ${u.model} is not installed`);
    if (['piper', 'recording'].includes(u.engine) && sys.aligner === false)
      add(
        'warning',
        'no-aligner',
        where,
        `${who}'s word timings will be estimated: the forced aligner (whisper.cpp) is not installed`,
        'scripts/install-story-tools.ps1 -Only whisper,whisper-model',
      );
  };
  for (const c of sb.characters) checkVoice(c.voice, `characters/${c.id}`, c.name);
  checkVoice(sb.narrator?.voice, 'narrator', 'The narrator');
  // Recordings: every line of a character with recorded takes needs its file.
  for (const s2 of sb.scenes)
    for (const sh of s2.shots)
      for (const b of sh.beats) {
        if (!b.text) continue;
        const v = usedVoice(
          b.kind === 'narration'
            ? sb.narrator?.voice
            : sb.characters.find((c) => c.id === b.character)?.voice,
        );
        if (v?.engine !== 'recording') continue;
        const f = b.take ?? (v.takes ? `${v.takes.replace(/[\\/]+$/, '')}/${b.id}.wav` : null);
        if (!f || !exists(f))
          add(
            'error',
            'take-missing',
            b.id,
            `no recording for ${b.id}${f ? ` at ${f}` : ''}`,
            'record it, or set beat.take',
          );
      }
  const voiceKey = (v) => (v ? voiceIdentity(usedVoice(v)) : null);
  const speaking = new Set(
    sb.scenes.flatMap((s) =>
      s.shots.flatMap((sh) =>
        sh.beats.filter((b) => b.kind === 'dialogue').map((b) => b.character),
      ),
    ),
  );
  const voices = new Map();
  for (const c of sb.characters.filter((x) => speaking.has(x.id) && x.voice)) {
    const k = voiceKey(c.voice);
    if (voices.has(k))
      add(
        'warning',
        'voice-shared',
        `characters/${c.id}`,
        `${c.name} and ${voices.get(k)} have the same voice`,
        'give each speaking character a different speaker',
      );
    voices.set(k, c.name);
  }
  if (sb.narrator?.voice && voices.has(voiceKey(sb.narrator.voice)))
    add(
      'warning',
      'voice-shared',
      'narrator',
      `the narrator sounds like ${voices.get(voiceKey(sb.narrator.voice))}`,
    );

  // ---- items and locations
  for (const [id, it] of Object.entries(sb.items ?? {}))
    if (it.asset)
      asset(it.asset, `items/${id}`, ['prop', 'weapon', 'tool', 'accessory'], 'item model');
  const locs = new Map(sb.locations.map((l) => [l.id, l]));
  for (const l of sb.locations) {
    asset(l.environment, `locations/${l.id}`, ['environment', 'map', 'building'], 'environment');
    if (catalog.assets[l.environment] && !catalog.environments[l.environment])
      add(
        'warning',
        'no-marks',
        `locations/${l.id}`,
        `${l.environment} has no named marks in its profile; use [x, y, z] positions`,
      );
  }

  // ---- scenes
  const allBeatIds = new Set();
  for (const s of sb.scenes) {
    const loc = locs.get(s.location);
    if (!loc)
      add(
        'error',
        'unknown-location',
        `${s.id}/location`,
        `location "${s.location}" is not in locations[]`,
      );
    const env = catalog.environments[loc?.environment] ?? { marks: {} };
    const marks = Object.keys(env.marks ?? {});
    const inScene = new Set(s.cast.map((c) => c.character));
    const propIds = new Set((s.props ?? []).map((p) => p.id));
    const place = (p, where, what = 'place') => {
      if (Array.isArray(p) || p === 'camera' || env.marks?.[p] || inScene.has(p) || propIds.has(p))
        return true;
      const near = marks
        .map((m) => ({ m, d: levenshtein(m, String(p)) }))
        .sort((a, b) => a.d - b.d)[0];
      add(
        'error',
        'unknown-mark',
        where,
        `${what} "${p}" is not a mark, character or prop in ${s.id}${near && near.d <= 3 ? ` (did you mean ${near.m}?)` : ''}`,
        `marks here: ${marks.join(', ') || 'none'}`,
      );
      return false;
    };
    if (s.lighting && !catalog.assets[`shared.lighting.${s.lighting}`])
      add(
        'error',
        'missing-asset',
        `${s.id}/lighting`,
        `lighting preset "${s.lighting}" does not exist`,
        'use day, golden_hour, overcast, night, studio, neon_dusk, dungeon or interior_warm',
      );
    if (s.music) asset(s.music.id, `${s.id}/music`, [AUDIO_KINDS.music], 'music');
    if (s.ambience && s.ambience !== 'none')
      asset(s.ambience, `${s.id}/ambience`, [AUDIO_KINDS.ambience], 'ambience');
    for (const p of s.props ?? []) {
      asset(
        p.asset,
        `${s.id}/props/${p.id}`,
        ['prop', 'weapon', 'tool', 'accessory', 'building', 'character', 'model'],
        'prop',
      );
      if (p.at !== undefined) place(p.at, `${s.id}/props/${p.id}`);
    }
    const seen = new Set();
    for (const c of s.cast) {
      const where = `${s.id}/cast/${c.character}`;
      if (seen.has(c.character))
        add('error', 'duplicate-cast', where, `${c.character} is placed twice in ${s.id}`);
      seen.add(c.character);
      if (!chars.has(c.character))
        add('error', 'unknown-character', where, `"${c.character}" is not in characters[]`);
      place(c.at, where, 'start position');
      if (typeof c.facing === 'string') place(c.facing, where, 'facing target');
      if (c.holding && !sb.items?.[c.holding])
        add('error', 'unknown-item', where, `item "${c.holding}" is not in items{}`);
    }
    const faceless = new Set(
      s.cast
        .map((c) => c.character)
        .filter((id) => !(catalog.assets[`cast.${id}`]?.rig?.faceUnit > 0)),
    );
    let lastLine = 0;
    for (const sh of s.shots) {
      const cam = sh.camera;
      const subj =
        Array.isArray(cam.subject) && typeof cam.subject[0] === 'number'
          ? [cam.subject]
          : [cam.subject].flat();
      for (const x of subj) place(x, `${sh.id}/camera`, 'camera subject');
      if (cam.move === 'follow' && !(typeof cam.subject === 'string' && inScene.has(cam.subject)))
        add(
          'warning',
          'follow-needs-character',
          `${sh.id}/camera`,
          'a follow camera needs one character as its subject; it will stay static',
        );
      if (cam.preset === 'over_shoulder') {
        if (!cam.over || !inScene.has(cam.over))
          add(
            'warning',
            'over-shoulder-needs-over',
            `${sh.id}/camera`,
            'an over-the-shoulder shot needs "over": the character whose shoulder it looks past',
            'add camera.over (a character in the scene); without it the shot is a plain close-up',
          );
        else if (cam.over === cam.subject)
          add(
            'error',
            'self-target',
            `${sh.id}/camera`,
            'over_shoulder looks past the subject itself',
          );
      }
      if (
        ['first_person', 'third_person', 'tracking'].includes(cam.preset) &&
        !(typeof cam.subject === 'string' && inScene.has(cam.subject))
      )
        add(
          'warning',
          'preset-needs-character',
          `${sh.id}/camera`,
          `a ${cam.preset} camera needs one character as its subject`,
        );
      let shotSec = 0;
      for (const b of sh.beats) {
        allBeatIds.add(b.id);
        if (!b.id.startsWith(`${sh.id}.`))
          add('error', 'bad-id', b.id, `beat ${b.id} is inside shot ${sh.id}`);
        shotSec += b.duration?.actual ?? b.duration?.estimate ?? 0;
        if (b.kind === 'dialogue') {
          if (!b.character) add('error', 'no-speaker', b.id, 'dialogue needs a character');
          else if (!chars.has(b.character))
            add(
              'error',
              'unknown-character',
              b.id,
              `speaker "${b.character}" is not in characters[]`,
            );
          else if (!inScene.has(b.character))
            add(
              'error',
              'speaker-not-in-scene',
              b.id,
              `${b.character} speaks but is not placed in ${s.id}`,
              `add ${b.character} to ${s.id}.cast (or make the line narration/off-screen)`,
            );
          if (!b.text) add('error', 'empty-line', b.id, 'dialogue has no text');
        }
        if (b.kind === 'narration' && !sb.narrator?.voice)
          add(
            'warning',
            'no-narrator-voice',
            b.id,
            'narration without narrator.voice; it will be silent',
          );
        if (b.emotion && b.character && faceless.has(b.character))
          add(
            'warning',
            'no-face',
            b.id,
            `${b.character}'s rig has no face; the "${b.emotion}" expression will not show`,
            'act it with a clip (cheer, think...) instead',
          );
        if (b.source?.line) {
          if (b.text && b.source.line < lastLine)
            add(
              'warning',
              'reordered',
              b.id,
              `line ${b.source.line} now plays after line ${lastLine}`,
            );
          if (b.text) lastLine = Math.max(lastLine, b.source.line);
        }
        for (const a of b.actions ?? []) {
          const where = `${b.id}/${a.do}`;
          const spec = ACTIONS[a.do];
          if (!spec) {
            add(
              'error',
              'unsupported-action',
              where,
              `"${a.verb ?? a.do}" (${a.who}) is not an action the renderer can perform`,
              INSTEAD[a.do]
                ? `use ${INSTEAD[a.do]}`
                : `use one of: ${Object.keys(ACTIONS).join(', ')}`,
            );
            continue;
          }
          if (!inScene.has(a.who))
            add('error', 'actor-not-in-scene', where, `${a.who} acts but is not placed in ${s.id}`);
          for (const need of spec.needs ?? [])
            if (a[need] === undefined)
              add('error', 'action-incomplete', where, `${a.do} needs "${need}"`);
          if (a.to !== undefined) place(a.to, where, 'destination');
          if (a.target !== undefined) place(a.target, where, 'target');
          if (a.item && !sb.items?.[a.item])
            add('error', 'unknown-item', where, `item "${a.item}" is not in items{}`);
          if (spec.clip && !catalog.clips.includes(spec.clip))
            add(
              'error',
              'missing-clip',
              where,
              `clip ${spec.clip} is not in the library`,
              'pnpm story:assets build --game shared',
            );
          if (a.emotion && !EMOTIONS.includes(a.emotion))
            add('error', 'unknown-emotion', where, `emotion "${a.emotion}"`);
          if ((a.do === 'emote' || a.emotion) && faceless.has(a.who))
            add(
              'warning',
              'no-face',
              where,
              `${a.who}'s rig has no face; the expression will not show`,
            );
          if (a.do === 'give' && typeof a.target === 'string' && !inScene.has(a.target))
            add(
              'error',
              'actor-not-in-scene',
              where,
              `${a.who} gives to ${a.target}, who is not in ${s.id}`,
            );
          if (a.to === a.who || a.target === a.who)
            add('error', 'self-target', where, `${a.who} ${a.do} to themselves`);
          if (spec.use) {
            const id = a.to ?? a.target;
            const all = env.interactives ?? {};
            const it = all[id];
            if (id !== undefined && it?.kind !== spec.use) {
              const have = Object.entries(all)
                .filter(([, x]) => x.kind === spec.use)
                .map(([k]) => k);
              add(
                'error',
                'no-interactive',
                where,
                `${a.do} needs a ${spec.use}; "${id}" is not one in ${loc?.environment ?? s.location}`,
                have.length
                  ? `${spec.use}s here: ${have.join(', ')}`
                  : `this environment has no ${spec.use}`,
              );
            }
          }
          if (
            (a.do === 'punch' || a.do === 'kick') &&
            typeof a.target === 'string' &&
            !inScene.has(a.target)
          )
            add(
              'warning',
              'hits-nothing',
              where,
              `${a.who} ${a.do}es at ${a.target}, which is not a character: nobody reacts`,
            );
        }
        for (const x of b.sfx ?? []) asset(x.id, `${b.id}/sfx`, [AUDIO_KINDS.sfx], 'sound effect');
        for (const x of b.vfx ?? []) {
          asset(x.id, `${b.id}/vfx`, [AUDIO_KINDS.vfx], 'visual effect');
          if (x.on !== undefined) place(x.on, `${b.id}/vfx`, 'effect position');
        }
      }
      if (shotSec > 14)
        add('info', 'long-shot', sh.id, `shot runs ${shotSec.toFixed(1)} s; consider a cut`);
    }
  }

  // ---- fidelity to the script
  if (script !== null) {
    if (sha256Text(script) !== sb.source.sha256)
      add(
        'warning',
        'script-changed',
        'source',
        'the script changed after this storyboard was drafted',
        'redraft, or check the new lines are in the storyboard',
      );
    const lines = spokenLines(script);
    const beats = sb.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.beats)).filter((b) => b.text);
    const cuts = new Map((sb.cuts ?? []).map((c) => [c.line, c.reason]));
    const used = new Set();
    for (const l of lines) {
      const b =
        beats.find((x) => x.source?.line === l.line) ??
        beats.find((x) => !used.has(x.id) && norm(x.text) === l.norm);
      if (!b) {
        if (!cuts.has(l.line))
          add(
            'error',
            'dropped-line',
            `script line ${l.line}`,
            `"${l.text}" (${l.speaker}) is missing from the storyboard`,
            'put it back, or list it in cuts[] with a reason',
          );
        continue;
      }
      used.add(b.id);
      if (norm(b.text) !== l.norm)
        add(
          b.edit ? 'warning' : 'error',
          b.edit ? 'edited-line' : 'changed-line',
          b.id,
          `line ${l.line} reads "${b.text}" but the script says "${l.text}"${b.edit ? ` (edit: ${b.edit.reason})` : ''}`,
          b.edit ? undefined : "use the script's words, or add edit.reason",
        );
      const who =
        l.speaker === 'NARRATOR'
          ? null
          : (sb.characters.find((c) =>
              [c.name, c.id, ...(c.aliases ?? [])].some(
                (n) => n.toLowerCase() === l.speaker.toLowerCase(),
              ),
            )?.id ?? l.speaker.toLowerCase());
      const got = b.kind === 'narration' ? null : b.character;
      if (who !== got)
        add(
          'error',
          'speaker-changed',
          b.id,
          `line ${l.line} is ${l.speaker}'s; the storyboard gives it to ${got ?? 'the narrator'}`,
        );
    }
    for (const b of beats)
      if (!used.has(b.id) && !(b.source?.line && lines.some((l) => l.line === b.source.line)))
        add(
          'warning',
          'added-line',
          b.id,
          `"${b.text}" is not in the script`,
          'remove it, or add it to the script first',
        );
    for (const [line] of cuts)
      if (!lines.some((l) => l.line === line))
        add(
          'warning',
          'bad-cut',
          `cuts/${line}`,
          `line ${line} is not a spoken line of the script`,
        );
  }

  // ---- what characters can do from where they are
  for (const s of sb.scenes) {
    if (!catalog.environments[sb.locations.find((l) => l.id === s.location)?.environment]) continue;
    const world = sceneWorld(sb, s, catalog);
    for (const sh of s.shots)
      for (const b of sh.beats)
        for (const a of b.actions ?? []) {
          if (!ACTIONS[a.do] || !world.pos.has(a.who)) continue;
          const where = `${b.id}/${a.do}`;
          const st = world.state.get(a.who)?.kind;
          if (a.do === 'stand_up' && st !== 'sit')
            add('warning', 'not-sitting', where, `${a.who} stands up but is not sitting`);
          if (a.do === 'get_up' && st !== 'lie')
            add('warning', 'not-lying', where, `${a.who} gets up but was not knocked down`);
          if ((ACTIONS[a.do].travel || a.do === 'climb') && st)
            add(
              'error',
              'still-down',
              where,
              `${a.who} ${a.do.replace(/_/g, ' ')}s while ${st === 'sit' ? 'sitting' : 'lying down'}`,
              st === 'sit' ? 'add stand_up first' : 'add get_up first',
            );
          const pl = plan(a, world);
          if (a.do === 'fall' && pl.to && world.pos.get(a.who)[2] < pl.to[2] - 0.05)
            add(
              'error',
              'falls-up',
              where,
              `${a.who} would fall upwards to ${a.to}`,
              'use climb or jump',
            );
          advance(a, world, pl);
        }
  }

  // ---- continuity
  for (const i of walk(sb, bible).issues) issues.push(i);
  // Two characters cannot start on the same spot (they would be inside each other).
  for (const s of sb.scenes) {
    const start = [...endPositions(sb, s, catalog).start];
    for (let i = 0; i < start.length; i++)
      for (let j = i + 1; j < start.length; j++) {
        const [a, p] = start[i];
        const [b, q] = start[j];
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.6)
          add(
            'warning',
            'same-spot',
            `${s.id}/cast/${b}`,
            `${a} and ${b} start on the same spot`,
            'give one of them another mark or a position',
          );
      }
  }
  // The next scene at the same place starts where the last one ended.
  for (let k = 1; k < sb.scenes.length; k++) {
    const prev = sb.scenes[k - 1];
    const next = sb.scenes[k];
    if (prev.location !== next.location) continue;
    // A change of light (day to night, sun to rain) is a time cut: people have moved.
    const hourOf = (s) => s.world?.hourEnd ?? s.world?.hour ?? null;
    if (
      prev.timeOfDay !== next.timeOfDay ||
      (hourOf(prev) != null &&
        next.world?.hour != null &&
        Math.abs(next.world.hour - hourOf(prev)) > 0.5)
    )
      continue;
    const end = endPositions(sb, prev, catalog).end;
    const start = endPositions(sb, next, catalog).start;
    for (const [who, p] of start) {
      const q = end.get(who);
      if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) > 1.5)
        add(
          'warning',
          'position-jump',
          `${next.id}/cast/${who}`,
          `${who} ended ${prev.id} at [${q.map((v) => v.toFixed(1))}] but starts ${next.id} at [${p.map((v) => v.toFixed(1))}] in the same place`,
          'start them where they were, or show the move (or a time cut) in the script',
        );
    }
  }
  // Someone standing between the camera and the subject: the scheduler turns
  // the camera; say so, and warn when no angle is clear.
  if (!issues.some((i) => i.level === 'error')) {
    let blocked = [];
    try {
      blocked = schedule(sb, catalog).blocked;
    } catch (e) {
      add(
        'error',
        'schedule-failed',
        'scenes',
        `the shot schedule could not be built: ${e.message}`,
      );
    }
    for (const b of blocked) {
      const who = b.by.join(' and ');
      if (b.to == null)
        add(
          'warning',
          'camera-blocked',
          b.shot,
          `${who} stands between the camera and the subject from every angle tried`,
          'move someone, frame both, or pick a wider shot',
        );
      else
        add(
          'info',
          'camera-turned',
          b.shot,
          `${who} stood in the way at ${b.from}°, so the camera turns to ${b.to}°`,
          'set the angle yourself if you want a different one',
        );
    }
  }

  // ---- length and Shorts
  const total = sb.estimates?.actualSeconds ?? sb.estimates?.seconds;
  if (total != null) {
    if (sb.format === 'short' && total > 180)
      add(
        'error',
        'too-long',
        'estimates',
        `${total.toFixed(0)} s is over the 3-minute Shorts limit`,
      );
    else if (sb.format === 'short' && total > 60)
      add(
        'warning',
        'long-short',
        'estimates',
        `${total.toFixed(0)} s; most Shorts land under 60 s`,
      );
    if (sb.format === 'episode' && total < 60)
      add('info', 'short-episode', 'estimates', `only ${total.toFixed(0)} s for an episode`);
  }
  for (const sh of sb.shorts ?? []) {
    if (!allBeatIds.has(sh.from) || !allBeatIds.has(sh.to))
      add(
        'error',
        'bad-short',
        `shorts/${sh.id}`,
        `Short ${sh.id} points at beats that do not exist (${sh.from} .. ${sh.to})`,
      );
    if (sh.seconds && sh.seconds > 60)
      add('warning', 'bad-short', `shorts/${sh.id}`, `Short ${sh.id} is ${sh.seconds} s`);
  }
  return finish(issues);
}

function finish(issues) {
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  const infos = issues.filter((i) => i.level === 'info');
  return { ok: errors.length === 0, errors, warnings, infos, issues };
}

/** Plain-text report, one issue per line, errors first. */
export function formatReport(r) {
  const out = [];
  for (const i of [...r.errors, ...r.warnings, ...r.infos]) {
    const tag = i.level === 'error' ? 'ERROR' : i.level === 'warning' ? 'warn ' : 'info ';
    out.push(
      `${tag} ${i.code.padEnd(22)} ${i.where}: ${i.message}${i.fix ? `\n       fix: ${i.fix}` : ''}`,
    );
  }
  out.push(
    `${r.ok ? 'OK' : 'NOT READY'}: ${r.errors.length} error(s), ${r.warnings.length} warning(s), ${r.infos.length} note(s)`,
  );
  return out.join('\n');
}
