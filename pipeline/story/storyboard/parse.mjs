/**
 * Script -> draft storyboard, with rules only (no language model). It keeps
 * every spoken line word for word, resolves characters to cast sheets, picks
 * locations, marks, lighting and music from the profile's vocabulary, turns
 * action prose into supported actions, and drafts shots. The draft is meant to
 * be read and improved in a Claude Code session (/storyboard), then checked.
 *
 *   draft(scriptText, catalog, { path, game? }) -> { storyboard, notes[] }
 */
import { sha256Text } from '../library/registry.mjs';
import { compatible, environmentsFor, sheetsFor } from './catalog.mjs';
import { DIRECTION_WORDS } from '../voice/delivery.mjs';
import { lex } from './lex.mjs';
import {
  ACTIONS,
  ANGLE_WORDS,
  ELEVATION_WORDS,
  MOODS,
  MOVE_WORDS,
  NOT_VERBS,
  PRESET_WORDS,
  SFX_WORDS,
  SHOT_WORDS,
  TIME_OF_DAY,
  VERBS,
  VFX_WORDS,
  WEATHER_WORDS,
  emotionOf,
  slug,
} from './vocab.mjs';

const GAME_HINTS = [
  [/\b(minecraft|creeper|enderman|nether|pickaxe|diamond|villager|crafting|voxel)\b/i, 'minecraft'],
  [/\b(roblox|obby|studs?|baseplate|noob|robux|tycoon)\b/i, 'roblox'],
  [/\b(operator|squad|rifle|tactical|breach|recon|compound)\b/i, 'tactical'],
  [/\b(castle|knight|sword|dragon|wizard|mage|kingdom|spell)\b/i, 'fantasy'],
];
const TRAVEL_PREP =
  /\b(?:to|towards?|into|onto|at|over to|up to|back to|down to|across(?: to)?|through|past|near|by|from)\s+(?:the\s+|a\s+|an\s+|his\s+|her\s+|their\s+)?([\w' -]+)/i;
const DETERMINER = /^(the|a|an|his|her|their|its|this|that|some)$/i;
const PRONOUN = /^(?:(?:then|and|so|now),?\s+)?(he|she|they|it|both|the two)\b/i;
// "does a victory dance" -> dance
const LIGHT_VERB = /^(does|do|did|performs|makes|busts|pulls|gives|takes|has)$/;

function guessGame(text, catalog, meta) {
  if (meta.game) return slug(meta.game);
  for (const [re, g] of GAME_HINTS) if (re.test(text) && catalog.profiles[g]) return g;
  // A known character name settles it.
  for (const s of Object.values(catalog.sheets))
    if (new RegExp(`\\b${s.name}\\b`).test(text)) return s.game;
  return 'generic';
}

/** Longest alias that appears in `text` -> mark id (or null). */
export function findMark(env, text) {
  if (!env || !text) return null;
  const t = ` ${text.toLowerCase()} `;
  let best = null;
  for (const [id, m] of Object.entries(env.marks)) {
    for (const a of [id.replace(/_/g, ' '), ...(m.aliases ?? [])]) {
      const re = new RegExp(`\\b${a.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`);
      if (re.test(t) && (!best || a.length > best.len)) best = { id, len: a.length };
    }
  }
  return best?.id ?? null;
}

/**
 * The interactive (door, seat, ladder) of one kind named in `text`, by id or
 * alias; when none is named and the environment has exactly one of that
 * kind, that one ("sits down" -> the only bench).
 */
export function findInteractive(env, text, kind) {
  const all = Object.entries(env?.interactives ?? {}).filter(([, x]) => x.kind === kind);
  if (!all.length) return null;
  const t = ` ${String(text ?? '').toLowerCase()} `;
  let best = null;
  for (const [id, x] of all)
    for (const a of [id.replace(/_/g, ' '), ...(x.aliases ?? [])]) {
      const re = new RegExp(`\\b${a.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`);
      if (re.test(t) && (!best || a.length > best.len)) best = { id, len: a.length };
    }
  return best?.id ?? (all.length === 1 ? all[0][0] : null);
}

/**
 * The environment a scene is in: its own names count most, then the places
 * in it (marks, doors, ladders: "the lookout" is in the backyard). On a tie
 * the scene stays where the last one was.
 */
function pickEnvironment(envs, text, prev = null) {
  let best = null;
  const t = text.toLowerCase();
  const has = (a) =>
    new RegExp(`\\b${a.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t);
  for (const e of envs) {
    const places = [
      ...Object.entries(e.marks ?? {}).flatMap(([id, m]) => [
        id.replace(/_/g, ' '),
        ...(m.aliases ?? []),
      ]),
      ...Object.entries(e.interactives ?? {}).flatMap(([id, x]) => [
        id.replace(/_/g, ' '),
        ...(x.aliases ?? []),
      ]),
    ];
    const score =
      2 * (e.aliases ?? []).filter(has).length +
      new Set(places.filter(has)).size +
      (e === prev ? 0.5 : 0);
    if (!best || score > best.score) best = { env: e, score };
  }
  return best?.env ?? null;
}

const firstMatch = (table, text) => {
  for (const row of table) if (row[0].test(text)) return row.slice(1);
  return null;
};

/** Library asset whose id or name best matches free text ("block break" -> shared.sfx.block-break). */
export function matchAsset(catalog, kind, text, game) {
  const want = String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);
  let best = null;
  for (const r of Object.values(catalog.assets)) {
    if (r.kind !== kind || (game && !compatible(catalog, r.id, game))) continue;
    const have = `${r.id} ${r.name}`.toLowerCase();
    const score = want.filter((w) => have.includes(w)).length;
    if (score && (!best || score > best.score)) best = { id: r.id, score };
  }
  return best?.id ?? null;
}

/**
 * Build the character index: cast sheets of the game, plus names the script
 * introduces. Returns { byName: Map(lowercase name -> id), list: [...] }.
 */
function characters(tokens, catalog, game) {
  const list = [];
  const byName = new Map();
  const add = (c) => {
    list.push(c);
    for (const n of [c.name, c.id, ...(c.aliases ?? [])]) byName.set(n.toLowerCase(), c.id);
    return c;
  };
  const fromSheet = (s) => {
    const rec = catalog.assets[`cast.${s.id}`];
    return {
      id: s.id,
      name: s.name ?? s.id,
      cast: `cast.${s.id}`,
      personality: s.personality ?? '',
      appearance: {
        summary: s.description ?? '',
        ...(rec ? { version: rec.version } : {}),
        sheetSha256: s._sha256,
        ...(rec?.files?.some((f) => f.role === 'preview')
          ? { turnaround: `cast.${s.id}/turnaround.png` }
          : {}),
      },
      voice: s.voice ?? { engine: 'piper', model: 'voice-libritts', speaker: 0 },
      inventory: [],
    };
  };
  const sheets = sheetsFor(catalog, game);
  const mentioned = (name) =>
    tokens.some((t) => t.type === 'dialogue' && t.speaker.toLowerCase() === name.toLowerCase()) ||
    tokens.some(
      (t) =>
        (t.type === 'action' || t.type === 'scene' || t.type === 'character') &&
        new RegExp(`\\b${name}\\b`, 'i').test(t.text ?? t.name),
    );
  for (const s of sheets) if (mentioned(s.name ?? s.id)) add(fromSheet(s));
  // Characters section: personality and aliases ("Kip: explorer (aka Kipper)").
  for (const t of tokens.filter((x) => x.type === 'character')) {
    const aka = [...t.about.matchAll(/\baka\s+([\w' -]+?)(?:[),;]|$)/gi)].map((m) => m[1].trim());
    const about = t.about.replace(/\(?\baka\s+[\w' -]+\)?/gi, '').trim();
    let c = list.find(
      (x) => x.name.toLowerCase() === t.name.toLowerCase() || x.id === slug(t.name),
    );
    if (!c) {
      const s = Object.values(catalog.sheets).find(
        (x) => (x.name ?? '').toLowerCase() === t.name.toLowerCase(),
      );
      c = add(
        s
          ? fromSheet(s)
          : { id: slug(t.name), name: t.name, cast: null, personality: '', inventory: [] },
      );
    }
    if (about) c.personality = about;
    if (aka.length) {
      c.aliases = [...(c.aliases ?? []), ...aka];
      for (const a of aka) byName.set(a.toLowerCase(), c.id);
    }
  }
  // Speakers nobody has a sheet for: kept, flagged by the checks.
  for (const t of tokens.filter((x) => x.type === 'dialogue')) {
    if (byName.has(t.speaker.toLowerCase())) continue;
    const s = Object.values(catalog.sheets).find(
      (x) => (x.name ?? '').toLowerCase() === t.speaker.toLowerCase(),
    );
    add(
      s
        ? fromSheet(s)
        : {
            id: slug(t.speaker),
            name: t.speaker[0] + t.speaker.slice(1).toLowerCase(),
            cast: null,
            personality: '',
            inventory: [],
          },
    );
  }
  return { list, byName };
}

/** Character ids mentioned in a sentence, in order, with their word positions. */
function mentions(sentence, byName) {
  const out = [];
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const taken = new Set();
  for (const n of names) {
    const re = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    for (const m of sentence.matchAll(re)) {
      if ([...Array(n.length).keys()].some((k) => taken.has(m.index + k))) continue;
      for (let k = 0; k < n.length; k++) taken.add(m.index + k);
      out.push({ id: byName.get(n), index: m.index, end: m.index + n.length });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Item nouns the library knows (pickaxe, sword, torch, coin, chest ...). */
function itemNouns(catalog, game) {
  const nouns = new Map();
  for (const r of Object.values(catalog.assets)) {
    if (!['prop', 'weapon', 'tool'].includes(r.kind) || !compatible(catalog, r.id, game)) continue;
    const last = r.id.split('.').pop().replace(/-/g, ' ');
    for (const w of new Set([last, last.split(' ').pop()])) if (!nouns.has(w)) nouns.set(w, r.id);
  }
  return nouns;
}

function findItem(sentence, nouns) {
  const t = sentence.toLowerCase();
  for (const [noun, asset] of [...nouns].sort((a, b) => b[0].length - a[0].length)) {
    const m = t.match(new RegExp(`\\b((?:[a-z]+\\s)?)${noun}s?\\b`));
    if (m) {
      const adj = m[1].trim();
      const keepAdj =
        adj && !/^(the|a|an|his|her|their|my|your|its|of|old|new|up|down|that|this)$/.test(adj);
      const name = keepAdj ? `${adj} ${noun}` : noun;
      return { id: slug(name), name, asset };
    }
  }
  return null;
}

/** Actions in one sentence of prose. */
function sentenceActions(sentence, ctx) {
  const { byName, env, prevSubjects, nouns, items } = ctx;
  const found = [];
  const ms = mentions(sentence, byName);
  let subjects = [];
  if (ms.length && ms[0].index < 3) {
    subjects = [ms[0].id];
    // "Kip and Nova run ..." -> both
    const second = ms[1];
    if (second && /^\s*(and|&)\s*$/.test(sentence.slice(ms[0].end, second.index)))
      subjects.push(second.id);
  } else if (PRONOUN.test(sentence.trim()) && prevSubjects.length) subjects = prevSubjects;
  else if (ms.length) subjects = [ms[0].id];
  if (!subjects.length) return { actions: [], subjects: prevSubjects };

  const after = ms.length
    ? sentence.slice(ms.find((m) => m.id === subjects.at(-1))?.end ?? 0)
    : sentence;
  const wordsAfter = after.split(/[^A-Za-z'-]+/).filter(Boolean);
  let sawVerb = false;
  for (let i = 0; i < wordsAfter.length; i++) {
    const w = wordsAfter[i].toLowerCase();
    const next = (wordsAfter[i + 1] ?? '').toLowerCase();
    // "stands up", "gets up" (from a seat it is standing up, from the ground getting up),
    // "is knocked down", "falls over", "laughs".
    const phrase =
      /^(stand|stands|stood)$/.test(w) && next === 'up'
        ? 'stand_up'
        : /^(get|gets|got|picks)$/.test(w) && next === 'up' && w !== 'picks'
          ? 'get_up'
          : /^(look|looks|looked|glances)$/.test(w) && next === 'around'
            ? 'look_around'
            : /^(knocked|knocks)$/.test(w) && /^(down|over|out)$/.test(next)
              ? 'knock_down'
              : /^(falls|fell|topples|collapses)$/.test(w) && /^(over|down)$/.test(next)
                ? 'knock_down'
                : /^(laugh|laughs|laughing|giggles|chuckles)$/.test(w)
                  ? 'laugh'
                  : null;
    if (phrase) {
      for (const who of subjects) {
        if (phrase === 'laugh') {
          found.push({ do: 'emote', who, emotion: 'happy', verb: w });
          continue;
        }
        let kind = phrase;
        const st = ctx.state?.get(who);
        if (kind === 'get_up' && st === 'sit') kind = 'stand_up';
        if (kind === 'stand_up' && st === 'lie') kind = 'get_up';
        found.push({ do: kind, who, verb: `${w} ${next}` });
        ctx.state?.set(who, kind === 'knock_down' ? 'lie' : null);
      }
      sawVerb = true;
      if (phrase !== 'laugh') i += 1;
      continue;
    }
    // "looks worried", "seems happy": a description of a feeling, not a turn.
    if (/^(look|looks|seem|seems|feel|feels)$/.test(w) && emotionOf(wordsAfter[i + 1] ?? ''))
      continue;
    const hit = VERBS.find(([re]) => re.test(w));
    // "the stone block", "a wave": a noun after an article, not a verb.
    if (
      hit &&
      (DETERMINER.test(wordsAfter[i - 1] ?? '') ||
        (DETERMINER.test(wordsAfter[i - 2] ?? '') &&
          !VERBS.some(([re]) => re.test(wordsAfter[i - 1].toLowerCase()))))
    )
      continue;
    const emo = emotionOf(w);
    if (
      emo &&
      /^(looks?|seems?|feels?|is|are|gets?|grows?)$/.test(wordsAfter[i - 1]?.toLowerCase() ?? '')
    ) {
      for (const who of subjects) found.push({ do: 'emote', who, emotion: emo, verb: w });
      continue;
    }
    if (
      !hit &&
      i === 0 &&
      LIGHT_VERB.test(w) &&
      /^(a|an|the|his|her|their|some)$/i.test(wordsAfter[1] ?? '')
    ) {
      const phrase = [];
      for (const x of wordsAfter.slice(2, 5)) {
        if (/^(on|in|at|to|with|for|from|by|near|and|then)$/i.test(x)) break;
        phrase.push(x.toLowerCase());
      }
      const noun = phrase.at(-1);
      if (noun) {
        const v = VERBS.find(([re]) => re.test(noun) || re.test(`${noun}s`));
        for (const who of subjects)
          found.push(
            v
              ? { do: v[1], who, verb: `${w} ${phrase.join(' ')}` }
              : { do: noun, who, verb: `${w} a ${phrase.join(' ')}` },
          );
        sawVerb = true;
        i += 1 + phrase.length;
        continue;
      }
    }
    if (!hit) {
      // The first word after the subject is its verb; an unknown one is an unsupported action.
      if (
        !sawVerb &&
        i === 0 &&
        /^[a-z]+(s|es)$/.test(wordsAfter[i]) &&
        !NOT_VERBS.has(w) &&
        !w.endsWith('ly') &&
        !emotionOf(w)
      )
        for (const who of subjects)
          found.push({
            do: w
              .replace(/(ies)$/, 'y')
              .replace(/(ches|shes|sses|xes)$/, (s) => s.slice(0, -2))
              .replace(/([^s])s$/, '$1'),
            who,
            verb: w,
          });
      if (byName.has(w) || /^(and|then|before|after)$/.test(w)) sawVerb = false;
      continue;
    }
    sawVerb = true;
    let kind = hit[1];
    const rest = wordsAfter.slice(i + 1).join(' ');
    if (kind === 'pick_up' && !/^(up|the|a|an|his|her)\b/i.test(rest) && w.startsWith('pick'))
      continue;
    if (kind === 'turn_to' && /^(around)\b/i.test(rest) && !TRAVEL_PREP.test(rest))
      kind = 'turn_to';
    if (kind === 'walk_to' && /^(look|looks)$/.test(w)) continue;
    for (const who of subjects) {
      const a = { do: kind, who, verb: w };
      const spec = ACTIONS[kind];
      const wantsPlace =
        spec.travel ||
        spec.use ||
        spec.needs?.includes('to') ||
        spec.needs?.includes('target') ||
        ['turn_to', 'point', 'give', 'listen', 'mine', 'push'].includes(kind);
      if (spec.use) {
        // "opens the cottage door", "sits on the bench", "climbs the ladder"
        const it = findInteractive(
          env,
          rest.split(/\b(then|while|before|after|and)\b/)[0],
          spec.use,
        );
        if (it) a[spec.needs?.includes('to') ? 'to' : 'target'] = it;
      } else if (wantsPlace) {
        const prep = rest.match(TRAVEL_PREP);
        const phrase = prep ? prep[1] : rest;
        const targetChar = mentions(
          phrase.split(/\b(and|then|while|before|after)\b/)[0],
          byName,
        ).find((m) => m.id !== who);
        const mark = findMark(env, phrase.split(/\b(then|while|before|after)\b/)[0]);
        if (kind === 'give') {
          if (targetChar) a.target = targetChar.id;
        } else if (spec.travel || spec.needs?.includes('to')) {
          if (targetChar) a.to = targetChar.id;
          else if (mark) a.to = mark;
        } else if (targetChar) a.target = targetChar.id;
        else if (mark) a.target = mark;
        else if (kind === 'turn_to') a.target = 'camera';
      }
      if (ACTIONS[kind].needs?.includes('item')) {
        const it = findItem(rest, nouns);
        if (it) {
          items[it.id] ??= { name: it.name, asset: it.asset };
          a.item = it.id;
        }
      }
      if (kind === 'jump') {
        const mark = findMark(env, rest.split(/\b(then|while)\b/)[0]);
        if (mark) a.to = mark;
      }
      found.push(a);
      if (kind === 'sit') ctx.state?.set(who, 'sit');
      else if (kind === 'knock_down') ctx.state?.set(who, 'lie');
    }
    // "runs to the cottage and waves": keep reading for more verbs.
  }
  // A travel verb with no destination: leave it out of the draft but say so.
  return { actions: found, subjects };
}

function cueSfx(catalog, game, value) {
  const fromWords = firstMatch(SFX_WORDS, value)?.[0];
  return matchAsset(catalog, 'sfx', value, game) ?? fromWords ?? `shared.sfx.${slug(value)}`;
}
function cueVfx(catalog, game, value) {
  return (
    matchAsset(catalog, 'vfx', value, game) ??
    firstMatch(VFX_WORDS, value)?.[0] ??
    `shared.vfx.${slug(value)}`
  );
}

function cameraFromText(text, byName) {
  const cam = {};
  const size = firstMatch(SHOT_WORDS, text);
  if (size) cam.size = size[0];
  const move = firstMatch(MOVE_WORDS, text);
  if (move) cam.move = move[0];
  const angle = firstMatch(ANGLE_WORDS, text);
  if (angle) cam.angle = angle[0];
  const elev = firstMatch(ELEVATION_WORDS, text);
  if (elev) cam.elevation = elev[0];
  const preset = firstMatch(PRESET_WORDS, text);
  if (preset) {
    cam.preset = preset[0];
    // "over Nova's shoulder": the shoulder is Nova's, the subject is whoever speaks.
    const over = /\bover\s+(\w+)'s\s+shoulder\b/i.exec(text);
    if (over && byName.has(over[1].toLowerCase())) cam.over = byName.get(over[1].toLowerCase());
  }
  const who = mentions(text, byName)
    .map((m) => m.id)
    .filter((id) => id !== cam.over);
  if (who.length) cam.subject = who.length === 1 ? who[0] : [...new Set(who)];
  return cam;
}

/** Split action prose into sentences, keeping the line number. */
const sentences = (text) =>
  text
    .split(/(?<=[.!?])\s+(?=[A-Z"“])/)
    .map((s) => s.trim())
    .filter(Boolean);

export function draft(scriptText, catalog, { path = 'script.md', game: forceGame } = {}) {
  const tokens = lex(scriptText);
  const notes = [];
  const meta = {};
  for (const t of tokens.filter((x) => x.type === 'meta')) meta[t.key] = t.value;
  const title =
    meta.title ??
    tokens.find((t) => t.type === 'title')?.text ??
    path.replace(/^.*[\\/]|\.\w+$/g, '');
  const game = forceGame ?? guessGame(scriptText, catalog, meta);
  if (!catalog.profiles[game])
    notes.push(`game "${game}" has no profile; the checks will stop here`);
  const envs = environmentsFor(catalog, game);
  const { list: chars, byName } = characters(tokens, catalog, game);
  const format = /short/i.test(meta.format ?? '')
    ? 'short'
    : /episode/i.test(meta.format ?? '')
      ? 'episode'
      : null;
  const items = {};
  const nouns = itemNouns(catalog, game);

  // Starting inventory: what each cast sheet holds (props.grip).
  for (const c of chars) {
    const grip = catalog.sheets[c.id]?.props?.grip;
    if (grip) {
      const name = grip.split('.').pop().replace(/-/g, ' ');
      const id = slug(name);
      items[id] ??= { name, asset: grip };
      c.inventory = [...new Set([...(c.inventory ?? []), id])];
    }
  }

  // Group tokens into scenes (a script without headings is one scene).
  const groups = [];
  for (const t of tokens) {
    if (t.type === 'scene') groups.push({ heading: t, tokens: [] });
    else if (['dialogue', 'narration', 'action', 'cue'].includes(t.type)) {
      if (!groups.length) groups.push({ heading: null, tokens: [] });
      groups.at(-1).tokens.push(t);
    }
  }

  const locations = new Map();
  let prevEnv = null;
  const scenes = groups.map((g, si) => {
    const sid = `s${si + 1}`;
    const head = g.heading?.text ?? '';
    const bodyText = g.tokens.map((t) => t.text ?? t.value ?? '').join(' ');
    const env = pickEnvironment(envs, `${head} ${bodyText}`, prevEnv) ?? envs[0] ?? null;
    prevEnv = env;
    if (!env) notes.push(`${sid}: no environment available for ${game}`);
    const locName =
      head.replace(/^scene\s*\d+\s*[:.\-—]*\s*/i, '').replace(/^(INT|EXT)[./\s]+/i, '') ||
      env?.name ||
      'Location';
    // The same environment as an earlier scene is the same location.
    const locId = env
      ? ([...locations.values()].find((l) => l.environment === env.id)?.id ??
        slug(
          env.aliases?.find((a) => new RegExp(`\\b${a}`, 'i').test(`${head} ${bodyText}`)) ??
            env.id.split('.').pop(),
        ))
      : 'unknown';
    if (!locations.has(locId))
      locations.set(locId, {
        id: locId,
        name: env?.name ?? locName,
        environment: env?.id ?? 'unknown.env.none',
        description: '',
      });
    const tod = firstMatch(TIME_OF_DAY, head) ??
      firstMatch(TIME_OF_DAY, bodyText.slice(0, 200)) ?? ['day', 'day'];
    const mood = firstMatch(MOODS, `${head} ${bodyText}`);
    const scene = {
      id: sid,
      title: locName,
      source: {
        line: g.heading?.line ?? g.tokens[0]?.line ?? 1,
        end: g.tokens.at(-1)?.line ?? g.heading?.line ?? 1,
      },
      location: locId,
      timeOfDay: tod[0],
      lighting: tod[1],
      mood: mood[0],
      music: { id: mood[1], volume: 0.25 },
      props: [],
      cast: [],
      shots: [],
      continuity: { events: [], relationships: [] },
    };
    // "Rematch in the rain", "fireflies at dusk": weather from the heading.
    const world = {};
    for (const [re, w] of WEATHER_WORDS)
      if (re.test(head)) {
        if (w.weather)
          world.weather = world.weather ? [].concat(world.weather, w.weather) : w.weather;
        if (w.fog) world.fog = Math.max(world.fog ?? 0, w.fog);
      }
    if (Object.keys(world).length) scene.world = world;

    // ---- beats
    const beats = [];
    let prevSubjects = [];
    const state = new Map(); // who is sitting or lying, so "gets up" means the right thing
    let pendingCam = null;
    let pendingShort = null;
    const present = new Set();
    const firstMove = new Map();
    const firstPlace = new Map(); // "Pip waves from the lawn": where someone is first seen
    for (const t of g.tokens) {
      if (t.type === 'cue') {
        const last = beats.at(-1);
        if (t.cue === 'SFX' || t.cue === 'SOUND') {
          const b = last ?? null;
          const id = cueSfx(catalog, game, t.value);
          if (b) (b.sfx ??= []).push({ id, at: 0 });
          else
            pendingCam = {
              ...(pendingCam ?? {}),
              _sfx: [...(pendingCam?._sfx ?? []), { id, at: 0 }],
            };
        } else if (t.cue === 'VFX' || t.cue === 'FX') {
          const id = cueVfx(catalog, game, t.value);
          const on = mentions(t.value, byName)[0]?.id ?? findMark(env, t.value) ?? undefined;
          if (last) (last.vfx ??= []).push({ id, ...(on ? { on } : {}), at: 0 });
        } else if (t.cue === 'MUSIC') {
          const mm = firstMatch(MOODS, t.value);
          const id = matchAsset(catalog, 'music', t.value, game) ?? mm?.[1];
          if (/\b(none|off|silence|stop)\b/i.test(t.value)) scene.music = null;
          else if (id) {
            scene.music = { id, volume: 0.25 };
            if (mm) scene.mood = mm[0];
          }
        } else if (t.cue === 'CAMERA' || t.cue === 'SHOT') {
          const cam = { ...cameraFromText(t.value, byName), _new: true };
          // On the same line as a beat it frames that beat; on its own line, the next one.
          if (last && last.source?.line === t.line) last._cam = { ...(last._cam ?? {}), ...cam };
          else pendingCam = { ...(pendingCam ?? {}), ...cam };
        } else if (t.cue === 'SHORT') {
          if (last && last.source?.line === t.line)
            last.highlight = t.value || 'marked in the script';
          else pendingShort = t.value || 'marked in the script';
        } else if (t.cue === 'PAUSE')
          beats.push({
            kind: 'pause',
            source: { line: t.line },
            duration: { estimate: Number(t.value.replace(/[^\d.]/g, '')) || 1 },
            _cam: pendingCam,
          });
        else if (t.cue === 'NOTE') notes.push(`${sid} line ${t.line}: ${t.value}`);
        continue;
      }
      if (t.type === 'dialogue' || t.type === 'narration') {
        const who = t.type === 'dialogue' ? byName.get(t.speaker.toLowerCase()) : null;
        if (who) present.add(who);
        const b = {
          kind: t.type,
          ...(who ? { character: who } : {}),
          text: t.text,
          source: { line: t.line, ...(t.end ? { end: t.end } : {}) },
        };
        const acts = [];
        for (const d of t.directions ?? []) {
          for (const w of d.split(/[^A-Za-z'-]+/)) {
            const e = emotionOf(w);
            if (e && !b.emotion) b.emotion = e;
            const v = VERBS.find(([re]) => re.test(w.toLowerCase()));
            if (
              v &&
              who &&
              !['talk', 'idle'].includes(v[1]) &&
              !ACTIONS[v[1]].travel &&
              !ACTIONS[v[1]].needs
            )
              acts.push({ do: v[1], who, verb: w.toLowerCase() });
          }
        }
        // How it is said: "(whispering)", "(slowly, under her breath)" -> beat.direction.
        const said = (t.directions ?? []).filter((d) => DIRECTION_WORDS.some(([re]) => re.test(d)));
        if (said.length) b.direction = said.join(', ');
        if (
          who &&
          !b.emotion &&
          /!\s*$/.test(t.text) &&
          /\b(wow|whoa|what|no way|yes|woo)\b/i.test(t.text)
        )
          b.emotion = 'surprised';
        if (acts.length) b.actions = acts;
        if (pendingShort) {
          b.highlight = pendingShort;
          pendingShort = null;
        }
        b._cam = pendingCam;
        pendingCam = null;
        beats.push(b);
        prevSubjects = who ? [who] : prevSubjects;
        continue;
      }
      // action prose: one beat per sentence that does something
      for (const s of sentences(t.text)) {
        const r = sentenceActions(s, { byName, env, prevSubjects, nouns, items, state });
        prevSubjects = r.subjects;
        for (const m of mentions(s, byName)) present.add(m.id);
        const b = { kind: 'action', description: s, source: { line: t.line } };
        if (r.actions.length) b.actions = r.actions;
        for (const a of r.actions)
          if (ACTIONS[a.do]?.travel && !firstMove.has(a.who)) firstMove.set(a.who, a);
        for (const a of r.actions)
          if (!ACTIONS[a.do]?.travel && !firstMove.has(a.who) && !firstPlace.has(a.who)) {
            const m = s.match(
              /\b(?:from|at|by|near|beside|on|in front of)\s+(?:the\s+)?([\w' -]+)/i,
            );
            const mark = m && findMark(env, m[1]);
            if (mark) firstPlace.set(a.who, mark);
          }
        const sfx = SFX_WORDS.filter(([re]) => re.test(s)).map(([, id]) => ({ id, at: 0 }));
        const vfx = VFX_WORDS.filter(([re]) => re.test(s)).map(([, id]) => {
          const on =
            r.actions.find((a) => a.do === 'swing')?.who ??
            mentions(s, byName)[0]?.id ??
            findMark(env, s);
          return { id, ...(on ? { on } : {}), at: 0 };
        });
        if (sfx.length) b.sfx = sfx.slice(0, 2);
        if (vfx.length) b.vfx = vfx.slice(0, 1);
        if (pendingShort) {
          b.highlight = pendingShort;
          pendingShort = null;
        }
        if (!r.actions.length && !sfx.length && !vfx.length) {
          // Pure description: attach it to the previous beat rather than make a silent one.
          const prev = beats.at(-1);
          if (prev && prev.kind === 'action') {
            prev.description = `${prev.description} ${s}`;
            continue;
          }
        }
        b._cam = pendingCam;
        pendingCam = null;
        beats.push(b);
      }
    }
    for (const b of beats)
      for (const a of b.actions ?? []) {
        if (ACTIONS[a.do]?.travel && !a.to) {
          a.to = env?.marks.center ? 'center' : (Object.keys(env?.marks ?? {})[1] ?? 'center');
          notes.push(
            `${sid} line ${b.source.line}: "${a.verb}" has no destination in the script; drafted to ${a.to}`,
          );
        }
        if (ACTIONS[a.do]?.inventory && !a.item)
          notes.push(`${sid} line ${b.source.line}: "${a.verb}" names no item the library knows`);
      }

    // ---- blocking: where each character starts
    const marks = Object.keys(env?.marks ?? {});
    const ids = [...present].filter((id) => chars.find((c) => c.id === id));
    // Nobody starts where someone else is heading, or where someone is first seen.
    const taken = new Set([...[...firstMove.values()].map((a) => a.to), ...firstPlace.values()]);
    const centerMarks = marks.filter(
      (m) => !/door|gate|spawn|entry|wings|path_west/.test(m) && !taken.has(m),
    );
    const used = new Set();
    const free = (list) => list.find((m) => !used.has(m));
    // Characters with a known first place go first, so others do not take it.
    const order = [...ids].sort((a, b) => firstPlace.has(b) - firstPlace.has(a));
    for (const id of order) {
      const mv = firstMove.get(id);
      let at;
      if (firstPlace.has(id) && !used.has(firstPlace.get(id))) at = firstPlace.get(id);
      else if (
        mv &&
        ['enter', 'walk_to', 'run_to'].includes(mv.do) &&
        beats.findIndex((b) => b.actions?.includes(mv)) <= 1
      )
        at =
          free(
            marks.filter((m) => m !== mv.to && /path|spawn|entry|gate|wings|front_left/.test(m)),
          ) ?? free(marks.filter((m) => m !== mv.to));
      at ??= free(centerMarks) ?? free(marks.filter((m) => !taken.has(m))) ?? 'center';
      used.add(at);
      const others = ids.filter((x) => x !== id);
      const holding = chars.find((c) => c.id === id)?.inventory?.[0];
      scene.cast.push({
        character: id,
        at,
        facing: others.length ? others[0] : 'camera',
        ...(holding ? { holding } : {}),
      });
    }

    // ---- shots
    let shot = null;
    let lastSpeaker = null;
    const newShot = (camera) => {
      shot = { id: `${sid}.sh${scene.shots.length + 1}`, camera, beats: [] };
      scene.shots.push(shot);
    };
    const group = ids.length > 1 ? ids : (ids[0] ?? Object.keys(env?.marks ?? {})[0] ?? [0, 0, 0]);
    for (const b of beats) {
      const cam = b._cam;
      delete b._cam;
      const mover = b.actions?.find((a) => ACTIONS[a.do]?.travel || (a.do === 'jump' && a.to));
      const speaker = b.kind === 'dialogue' ? b.character : null;
      let want = null;
      if (cam?._new || cam?.size) {
        const { _new, _sfx, ...c } = cam;
        want = {
          size: c.size ?? 'medium',
          subject: c.subject ?? speaker ?? mover?.who ?? group,
          ...c,
        };
        if (_sfx) b.sfx = [...(b.sfx ?? []), ..._sfx];
      } else if (!shot)
        want = {
          size: 'wide',
          subject: group,
          angle: 'front',
          world: true,
          move: 'dolly_in',
          amount: 0.1,
        };
      else if (mover && shot.camera.subject !== mover.who)
        want = { size: 'full', subject: mover.who, angle: 'three_quarter_left', move: 'static' };
      else if (speaker && speaker !== lastSpeaker) {
        const strong = ['surprised', 'scared', 'angry'].includes(b.emotion);
        want = {
          size: strong ? 'closeup' : 'medium_close',
          subject: speaker,
          angle: scene.shots.length % 2 ? 'three_quarter_left' : 'three_quarter_right',
          move: 'static',
        };
      } else if (b.kind === 'narration' && shot.beats.length > 2)
        want = {
          size: 'wide',
          subject: group,
          angle: 'front',
          world: true,
          move: 'orbit',
          amount: 20,
        };
      else if (shot.beats.length >= 4)
        want = {
          ...shot.camera,
          angle: shot.camera.angle === 'front' ? 'three_quarter_left' : 'front',
        };
      if (want?.preset === 'over_shoulder' && !want.over) {
        const subj = typeof want.subject === 'string' ? want.subject : speaker;
        const other = ids.find((id) => id !== subj);
        if (subj && other) Object.assign(want, { subject: subj, over: other });
      }
      if (want) newShot(want);
      shot.beats.push(b);
      if (speaker) lastSpeaker = speaker;
    }
    scene.shots.forEach((sh, k) =>
      sh.beats.forEach((b, j) => Object.assign(b, { id: `${sid}.sh${k + 1}.b${j + 1}` })),
    );
    // Field order for readability.
    scene.shots = scene.shots.map((sh) => ({
      id: sh.id,
      camera: sh.camera,
      beats: sh.beats.map(({ id, kind, ...rest }) => ({ id, kind, ...rest })),
    }));
    return scene;
  });

  const hasNarration = scenes.some((s) =>
    s.shots.some((sh) => sh.beats.some((b) => b.kind === 'narration')),
  );
  const storyboard = {
    schema: 'screenflow.storyboard',
    version: 1,
    id: slug(meta.series ? `${meta.series}-${meta.episode ?? 1}-${title}` : title),
    title,
    ...(meta.logline ? { logline: meta.logline } : {}),
    game,
    ...(meta.series ? { series: slug(meta.series) } : {}),
    ...(meta.episode ? { episode: Number(meta.episode) } : {}),
    format: format ?? 'short',
    aspect:
      meta.aspect === '16:9' || meta.aspect === '9:16'
        ? meta.aspect
        : (format ?? 'short') === 'short'
          ? '9:16'
          : '16:9',
    source: { path, sha256: sha256Text(scriptText), lines: scriptText.split(/\r?\n/).length },
    plan: { interpreter: 'heuristic', draftedAt: new Date().toISOString(), revisions: [], notes },
    ...(hasNarration
      ? { narrator: { voice: { engine: 'piper', model: 'voice-libritts', speaker: 52 } } }
      : {}),
    characters: chars,
    items,
    locations: [...locations.values()],
    scenes,
    cuts: [],
    shorts: [],
  };
  if (!format)
    notes.push(
      'no Format in the script; drafted as a short (9:16). Add "Format: episode" for 16:9',
    );
  return { storyboard, notes };
}
