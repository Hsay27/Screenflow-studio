/**
 * Story continuity: a series "bible" that remembers, across scenes and
 * episodes, each character's look (cast asset version and sheet hash), voice,
 * relationships, inventory and where they were last seen; the locations used;
 * and what happened.
 *
 * Bible file: ~/.screenflow/stories/series/<series>/bible.json
 *
 *   walk(sb, bible)     replay a storyboard scene by scene; returns issues and the end state
 *   commit(sb, bible)   record a finished episode (after its render was approved)
 *   applyBible(sb, bible) start a new episode's characters from the bible (inventory, relationships)
 *   bibleBefore(bible, ep) the bible as it stood before episode ep
 *   recap(bible)        short text summary for whoever writes the next episode
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SF_HOME } from '../tools.mjs';
import { ACTIONS } from './vocab.mjs';

// SCREENFLOW_STORIES moves the outputs and series bibles (for tests and trials).
export const STORIES = process.env.SCREENFLOW_STORIES || join(SF_HOME, 'stories');
export const biblePath = (series, root = STORIES) => join(root, 'series', series, 'bible.json');

export const emptyBible = (series) => ({
  schema: 'screenflow.story-bible',
  version: 1,
  series,
  episodes: [],
  characters: {},
  locations: {},
  items: {},
  events: [],
  snapshots: {},
});

/**
 * The bible as it stood before episode `ep` (state after the latest earlier
 * episode), so re-checking an episode never compares it with itself.
 */
export function bibleBefore(bible, ep = Infinity) {
  const prev = Object.keys(bible.snapshots ?? {})
    .map(Number)
    .filter((n) => n < ep)
    .sort((a, b) => b - a)[0];
  if (prev === undefined) return { ...emptyBible(bible.series), episodes: [] };
  const snap = bible.snapshots[prev];
  return {
    ...bible,
    episodes: bible.episodes.filter((e) => e.episode <= prev),
    events: bible.events.filter((e) => e.episode <= prev),
    characters: snap.characters,
    locations: snap.locations,
    items: snap.items,
  };
}

export function loadBible(series, root = STORIES) {
  const f = biblePath(series, root);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : emptyBible(series);
}

export function saveBible(bible, root = STORIES) {
  const f = biblePath(bible.series, root);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `${JSON.stringify(bible, null, 2)}\n`);
  return f;
}

const issue = (level, code, where, message, fix) => ({
  level,
  code,
  where,
  message,
  ...(fix ? { fix } : {}),
});

/** Start a new episode where the last one ended: inventory and relationships from the bible. */
export function applyBible(sb, bible) {
  const notes = [];
  for (const c of sb.characters) {
    const b = bible.characters[c.id];
    if (!b) continue;
    c.inventory = [...(b.inventory ?? [])];
    if (b.inventory?.length) {
      for (const it of b.inventory) if (bible.items[it]) sb.items[it] ??= bible.items[it];
      notes.push(
        `${c.name} starts with ${b.inventory.join(', ')} (from episode ${b.lastSeen?.episode ?? '?'})`,
      );
    }
    if (b.relationships && Object.keys(b.relationships).length)
      c.relationships = { ...b.relationships, ...(c.relationships ?? {}) };
  }
  // A character who still holds an item at the end of the last episode holds it again.
  for (const s of sb.scenes)
    for (const c of s.cast) {
      const inv = sb.characters.find((x) => x.id === c.character)?.inventory ?? [];
      if (!c.holding && inv.length) c.holding = inv[0];
      if (c.holding && !inv.includes(c.holding)) delete c.holding;
    }
  return notes;
}

/**
 * Replay the storyboard against the bible. Issues:
 *   errors   - holding/giving/dropping an item the character does not have
 *   warnings - look or voice changed since the last episode, a relationship
 *              contradicts the bible without a scene saying it changed, a
 *              location now points at a different environment
 */
export function walk(sb, bible) {
  const issues = [];
  const inv = new Map();
  const rel = new Map();
  for (const c of sb.characters) {
    const b = bible?.characters?.[c.id];
    const start = c.inventory ?? [];
    if (b) {
      const was = [...(b.inventory ?? [])].sort().join(',');
      if (was !== [...start].sort().join(','))
        issues.push(
          issue(
            'warning',
            'inventory-mismatch',
            `characters/${c.id}`,
            `${c.name} ended episode ${b.lastSeen?.episode ?? '?'} with [${was}] but starts this one with [${[...start].sort().join(',')}]`,
            'start from the bible (pnpm story:board draft applies it) or explain the change in a continuity event',
          ),
        );
      const look = c.appearance ?? {};
      if (b.appearance?.version && look.version && b.appearance.version !== look.version)
        issues.push(
          issue(
            'warning',
            'appearance-changed',
            `characters/${c.id}`,
            `${c.name} looked like ${c.cast} v${b.appearance.version} in episode ${b.lastSeen?.episode}; now v${look.version}`,
            'if the new look is intended, note it in a scene continuity event; otherwise rebuild the old version',
          ),
        );
      else if (
        b.appearance?.sheetSha256 &&
        look.sheetSha256 &&
        b.appearance.sheetSha256 !== look.sheetSha256
      )
        issues.push(
          issue(
            'warning',
            'appearance-changed',
            `characters/${c.id}`,
            `${c.name}'s character sheet changed since episode ${b.lastSeen?.episode}`,
          ),
        );
      if (b.voice && c.voice && JSON.stringify(b.voice) !== JSON.stringify(c.voice))
        issues.push(
          issue(
            'warning',
            'voice-changed',
            `characters/${c.id}`,
            `${c.name} spoke with ${JSON.stringify(b.voice)} before; now ${JSON.stringify(c.voice)}`,
            'keep one voice per character across episodes',
          ),
        );
    }
    inv.set(c.id, new Set(start));
    rel.set(c.id, { ...(b?.relationships ?? {}) });
  }
  // Relationships stated in the storyboard must agree with the bible unless a scene changes them.
  const changed = new Set(
    sb.scenes.flatMap((s) => (s.continuity?.relationships ?? []).map((r) => `${r.a}>${r.b}`)),
  );
  for (const c of sb.characters)
    for (const [other, is] of Object.entries(c.relationships ?? {})) {
      const was = bible?.characters?.[c.id]?.relationships?.[other];
      if (was && was !== is && !changed.has(`${c.id}>${other}`))
        issues.push(
          issue(
            'warning',
            'relationship-changed',
            `characters/${c.id}`,
            `${c.name} -> ${other}: was "${was}", now "${is}" with no scene that changes it`,
            'add {a, b, is} to the scene continuity.relationships where it changes',
          ),
        );
    }
  for (const l of sb.locations) {
    const b = bible?.locations?.[l.id];
    if (b && b.environment !== l.environment)
      issues.push(
        issue(
          'warning',
          'location-moved',
          `locations/${l.id}`,
          `"${l.id}" was ${b.environment} in episode ${b.firstSeen?.episode}; now ${l.environment}`,
        ),
      );
  }

  const has = (who, item) => inv.get(who)?.has(item);
  for (const s of sb.scenes) {
    for (const c of s.cast)
      if (c.holding && !has(c.character, c.holding))
        issues.push(
          issue(
            'error',
            'item-not-owned',
            `${s.id}/cast/${c.character}`,
            `${c.character} holds "${c.holding}" at the start of ${s.id} but does not have it`,
            `give it in the character's starting inventory or add a pick_up before ${s.id}`,
          ),
        );
    for (const sh of s.shots)
      for (const b of sh.beats)
        for (const a of b.actions ?? []) {
          const kind = ACTIONS[a.do]?.inventory;
          if (!a.item || !inv.has(a.who)) continue;
          if (kind === 'gain') {
            if (has(a.who, a.item))
              issues.push(
                issue(
                  'info',
                  'item-already-owned',
                  b.id,
                  `${a.who} picks up "${a.item}" but already has it`,
                ),
              );
            inv.get(a.who).add(a.item);
          } else if (kind === 'give' || kind === 'lose' || a.do === 'hold') {
            if (!has(a.who, a.item))
              issues.push(
                issue(
                  'error',
                  'item-not-owned',
                  b.id,
                  `${a.who} ${a.do === 'hold' ? 'holds' : a.do === 'give' ? 'gives away' : 'drops'} "${a.item}" but does not have it`,
                ),
              );
            if (kind) inv.get(a.who).delete(a.item);
            if (kind === 'give' && typeof a.target === 'string' && inv.has(a.target))
              inv.get(a.target).add(a.item);
          }
        }
    for (const r of s.continuity?.relationships ?? [])
      rel.set(r.a, { ...(rel.get(r.a) ?? {}), [r.b]: r.is });
  }
  return {
    issues,
    state: {
      inventory: Object.fromEntries([...inv].map(([k, v]) => [k, [...v].sort()])),
      relationships: Object.fromEntries(rel),
    },
  };
}

/** Record a finished episode in the bible (replaces an earlier commit of the same episode). */
export function commit(sb, bible, { at = new Date().toISOString() } = {}) {
  const ep = sb.episode ?? (bible.episodes.at(-1)?.episode ?? 0) + 1;
  const { state } = walk(sb, null);
  const b = structuredClone(bible);
  b.episodes = b.episodes.filter((e) => e.episode !== ep);
  b.events = b.events.filter((e) => e.episode !== ep);
  const events = sb.scenes.flatMap((s) =>
    (s.continuity?.events ?? []).map((text) => ({ episode: ep, scene: s.id, text })),
  );
  b.episodes.push({
    episode: ep,
    storyboard: sb.id,
    title: sb.title,
    committedAt: at,
    scenes: sb.scenes.length,
    events: events.length,
  });
  b.episodes.sort((x, y) => x.episode - y.episode);
  b.events.push(...events);
  for (const [id, it] of Object.entries(sb.items ?? {})) b.items[id] = it;
  for (const l of sb.locations) {
    const firstScene = sb.scenes.find((s) => s.location === l.id)?.id;
    b.locations[l.id] ??= {
      name: l.name,
      environment: l.environment,
      firstSeen: { episode: ep, scene: firstScene },
    };
    b.locations[l.id].environment = l.environment;
  }
  for (const c of sb.characters) {
    const lastScene = [...sb.scenes]
      .reverse()
      .find((s) => s.cast.some((x) => x.character === c.id));
    const prev = b.characters[c.id] ?? {};
    b.characters[c.id] = {
      name: c.name,
      cast: c.cast,
      personality: c.personality || prev.personality || '',
      appearance: c.appearance ?? prev.appearance ?? null,
      voice: c.voice ?? prev.voice ?? null,
      relationships: {
        ...(prev.relationships ?? {}),
        ...(c.relationships ?? {}),
        ...(state.relationships[c.id] ?? {}),
      },
      inventory: state.inventory[c.id] ?? prev.inventory ?? [],
      firstSeen: prev.firstSeen ?? {
        episode: ep,
        scene: sb.scenes.find((s) => s.cast.some((x) => x.character === c.id))?.id,
      },
      lastSeen: lastScene
        ? { episode: ep, scene: lastScene.id, location: lastScene.location }
        : prev.lastSeen,
    };
  }
  b.snapshots = { ...(b.snapshots ?? {}) };
  for (const k of Object.keys(b.snapshots)) if (Number(k) > ep) delete b.snapshots[k];
  b.snapshots[ep] = structuredClone({
    characters: b.characters,
    locations: b.locations,
    items: b.items,
  });
  return b;
}

/** "Previously on ...": what the next episode's writer (or Claude) should know. */
export function recap(bible) {
  if (!bible.episodes.length) return `${bible.series}: no episodes recorded yet.`;
  const lines = [`Series ${bible.series}: ${bible.episodes.length} episode(s).`];
  for (const e of bible.episodes) {
    lines.push(`Episode ${e.episode}: ${e.title}`);
    for (const ev of bible.events.filter((x) => x.episode === e.episode))
      lines.push(`  - ${ev.text}`);
  }
  lines.push('Characters now:');
  for (const [id, c] of Object.entries(bible.characters)) {
    const rel = Object.entries(c.relationships ?? {})
      .map(([o, r]) => `${o}: ${r}`)
      .join('; ');
    lines.push(
      `  ${c.name} (${id}) — ${c.cast ?? 'no cast'} v${c.appearance?.version ?? '?'}; has [${(c.inventory ?? []).join(', ')}]` +
        `${rel ? `; ${rel}` : ''}; last seen ep ${c.lastSeen?.episode} ${c.lastSeen?.scene} at ${c.lastSeen?.location}`,
    );
  }
  lines.push(
    `Locations: ${Object.entries(bible.locations)
      .map(([id, l]) => `${id} (${l.environment})`)
      .join(', ')}`,
  );
  return lines.join('\n');
}
