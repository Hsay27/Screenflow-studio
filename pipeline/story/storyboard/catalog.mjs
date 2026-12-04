/**
 * What is available to a storyboard: library assets, cast sheets, game
 * profiles (with their environments' named marks) and installed voices.
 * Everything the checks need is in one plain object, so tests can build a
 * catalog by hand with catalogFrom().
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIB, castStatus, scan, sha256Text } from '../library/registry.mjs';
import { sapiVoices } from '../../tts/sapi.mjs';
import { SF_HOME } from '../tools.mjs';
import { whisperAvailable } from '../voice/align.mjs';
import { elevenBlocked } from '../voice/config.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
export const STORY_DIR = join(here, '..');
export const GAMES_DIR = join(STORY_DIR, 'games');
export const CAST_DIR = join(STORY_DIR, 'library', 'cast');

/** LibriTTS-R has 904 speakers; other Piper voices have one. */
const VOICE_SPEAKERS = { 'voice-libritts': 904 };

export function loadProfiles(dir = GAMES_DIR) {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((g) => existsSync(join(dir, g, 'profile.json')))
      .map((g) => [g, JSON.parse(readFileSync(join(dir, g, 'profile.json'), 'utf8'))]),
  );
}

export function loadSheets(dir = CAST_DIR) {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const text = readFileSync(join(dir, f), 'utf8');
        const sheet = JSON.parse(text);
        return [sheet.id, { ...sheet, _text: text, _sha256: sha256Text(text) }];
      }),
  );
}

function loadVoices() {
  const file = join(SF_HOME, 'tools', 'tools.json');
  if (!existsSync(file)) return {};
  const tools = JSON.parse(readFileSync(file, 'utf8').trimStart()).tools ?? {};
  return Object.fromEntries(
    Object.entries(tools)
      .filter(([id]) => id.startsWith('voice-'))
      .map(([id, t]) => [id, { path: t.path, speakers: VOICE_SPEAKERS[id] ?? 1 }]),
  );
}

/** The real catalog from disk (library in ~/.screenflow, sheets and profiles in the repo). */
export function loadCatalog({ lib = LIB } = {}) {
  const assets = Object.fromEntries(scan(lib).map((r) => [r.id, r]));
  const sheets = loadSheets();
  const cast = Object.fromEntries(
    Object.values(sheets).map((s) => [s.id, castStatus(s._text, lib)]),
  );
  return catalogFrom({
    assets,
    sheets,
    cast,
    profiles: loadProfiles(),
    voices: loadVoices(),
    system: voiceSystem(),
  });
}

/**
 * Build a catalog from parts. assets: {id: record}; sheets: {id: sheet};
 * cast: {id: castStatus}; profiles: {game: profile.json}; voices: {id: {speakers}}.
 */
export function catalogFrom({
  assets = {},
  sheets = {},
  cast = {},
  profiles = {},
  voices = {},
  system = {},
}) {
  const environments = {};
  for (const [game, p] of Object.entries(profiles))
    for (const [id, env] of Object.entries(p.environments ?? {})) {
      // Every seat, ladder and door is also a mark (its approach point), so
      // "walks to the bench" works like any other mark.
      const marks = { ...(env.marks ?? {}) };
      for (const [iid, it] of Object.entries(env.interactives ?? {}))
        marks[iid] ??= { at: it.front ?? it.base ?? it.at, aliases: it.aliases ?? [] };
      environments[id] = { ...env, marks, id, game };
    }
  const clips = Object.keys(assets)
    .filter((id) => id.startsWith('shared.anim.'))
    .map((id) => id.slice('shared.anim.'.length));
  return { assets, sheets, cast, profiles, voices, environments, clips, system };
}

/**
 * What this machine can do for voices: installed Windows voices, whether
 * ElevenLabs is switched on (paid), whether the forced aligner is installed.
 */
export function voiceSystem() {
  let voices = [];
  try {
    voices = sapiVoices();
  } catch {
    voices = [];
  }
  return {
    sapiVoices: voices,
    paidAllowed: !elevenBlocked(),
    aligner: whisperAvailable(),
    exists: existsSync,
  };
}

/** Can an asset be used in a story for `game`? (its games list, "*", or a profile it borrows from) */
export function compatible(catalog, assetId, game) {
  const rec = catalog.assets[assetId];
  if (!rec) return false;
  const ok = new Set([game, '*', ...(catalog.profiles[game]?.borrows ?? [])]);
  return rec.games.some((g) => ok.has(g));
}

/** Cast sheets for a game, plus those of profiles it borrows from. */
export function sheetsFor(catalog, game) {
  const ok = new Set([game, ...(catalog.profiles[game]?.borrows ?? [])]);
  return Object.values(catalog.sheets).filter((s) => ok.has(s.game));
}

/** Environments a game may use, own first. */
export function environmentsFor(catalog, game) {
  const ok = [game, ...(catalog.profiles[game]?.borrows ?? [])];
  return ok.flatMap((g) => Object.values(catalog.environments).filter((e) => e.game === g));
}

/** A one-screen summary of what a game offers, for the person or agent writing the storyboard. */
export function describe(catalog, game) {
  const p = catalog.profiles[game];
  if (!p)
    throw new Error(`no game profile ${game}; have ${Object.keys(catalog.profiles).join(', ')}`);
  const kinds = (k) =>
    Object.values(catalog.assets)
      .filter((r) => r.kind === k && compatible(catalog, r.id, game))
      .map((r) => r.id);
  return {
    game,
    name: p.name,
    borrows: p.borrows ?? [],
    cast: sheetsFor(catalog, game).map((s) => ({
      id: s.id,
      name: s.name,
      game: s.game,
      personality: s.personality ?? null,
      description: s.description ?? null,
      voice: s.voice ?? null,
      built: catalog.cast[s.id]?.state ?? 'unknown',
    })),
    environments: environmentsFor(catalog, game).map((e) => ({
      id: e.id,
      aliases: e.aliases,
      marks: Object.fromEntries(Object.entries(e.marks).map(([k, m]) => [k, m.at])),
      interactives: Object.fromEntries(
        Object.entries(e.interactives ?? {}).map(([k, x]) => [k, x.kind]),
      ),
    })),
    props: [...kinds('prop'), ...kinds('weapon'), ...kinds('tool')],
    clips: catalog.clips,
    lighting: kinds('lighting').map((id) => id.split('.').pop()),
    sfx: kinds('sfx'),
    music: kinds('music'),
    ambience: kinds('ambience'),
    vfx: kinds('vfx'),
    voices: catalog.voices,
  };
}
