/**
 * YouTube text for an episode and its Shorts, built only from what is in the
 * storyboard and the finished edit (titles, lines, characters, measured
 * timeline). It is a solid first draft: run /produce in Claude Code to have
 * it rewritten with judgement, then check it before you upload.
 *
 *   chapters(timeline)            chapters from the real cut (YouTube rules:
 *                                 first at 0:00, at least 3, each >= 10 s)
 *   titleIdeas(sb, highlights)    up to 6 titles, <= 100 characters
 *   tagsFor / hashtagsFor         tags (<= 500 characters in all), 3-5 hashtags
 *   credits(sb, lines, catalog)   the credit lines the licences ask for
 *   longDescription / shortText   the descriptions
 *   srt(captions)                 a caption file for upload
 */

const GAMES = {
  minecraft: {
    name: 'Minecraft',
    disclaimer:
      'NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.',
  },
  roblox: {
    name: 'Roblox',
    disclaimer: 'Fan-made animation. Not affiliated with or endorsed by Roblox Corporation.',
  },
  fantasy: { name: null },
  tactical: { name: null },
  generic: { name: null },
};
export const gameName = (sb) => GAMES[sb.game]?.name ?? null;

/** The series as people read it: boards keep an id ("backyard-club" -> "Backyard Club"). */
export const seriesName = (sb) =>
  sb.series
    ? sb.series
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join(' ')
    : null;

/** 75.4 -> "1:15"; 3725 -> "1:02:05". */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * Chapters from the edit's timeline ([{ kind, title, start, seconds }]).
 * A transition belongs to the scene it leads into; the title card to the
 * first scene; the end card to the last. Chapters under 10 s join the one
 * before. -> { chapters: [{ at, title }], ok, note }
 */
export function chapters(timeline, { minSeconds = 10 } = {}) {
  const marks = [];
  for (const p of timeline) {
    if (p.kind === 'scene' || p.kind === 'transition') {
      const title =
        p.title ?? timeline.find((x) => x.kind === 'scene' && x.scene === p.scene)?.title;
      if (marks.at(-1)?.scene === p.scene) continue;
      marks.push({ at: p.start, title, scene: p.scene });
    }
  }
  if (!marks.length) return { chapters: [], ok: false, note: 'no scenes in the timeline' };
  marks[0].at = 0; // the title card opens the first chapter
  const end = timeline.reduce((m, p) => Math.max(m, p.start + p.seconds), 0);
  // A chapter shorter than minSeconds joins the one before it (the first one
  // takes in the next instead), until every chapter is long enough.
  const merged = [...marks];
  const length = (i) => (merged[i + 1]?.at ?? end) - merged[i].at;
  for (
    let i = merged.findIndex((_, k) => length(k) < minSeconds);
    i >= 0 && merged.length > 1;
    i = merged.findIndex((_, k) => length(k) < minSeconds)
  )
    merged.splice(i === 0 ? 1 : i, 1);
  const ok = merged.length >= 3;
  return {
    chapters: merged.map((m) => ({ at: +m.at.toFixed(3), title: m.title })),
    ok,
    note: ok
      ? `${merged.length} chapters`
      : `only ${merged.length} chapter${merged.length === 1 ? '' : 's'} of 10 s or more: YouTube needs 3, so none are listed`,
  };
}

export const chapterText = (list) => list.map((c) => `${clock(c.at)} ${c.title}`).join('\n');

const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);
const sentence = (t) => t.replace(/\s+/g, ' ').trim();

/** The best short line to quote: twist, then funny, emotional, action. */
export function quoteLine(highlights, max = 42) {
  for (const cat of ['twist', 'funny', 'emotional', 'action'])
    for (const h of highlights?.[cat] ?? [])
      if (h.line && h.line.length <= max && /[a-z]/i.test(h.line)) return { line: h.line, cat };
  return null;
}

/** Up to 6 titles, each <= 100 characters, best first. */
export function titleIdeas(sb, highlights, { characters = null } = {}) {
  const game = gameName(sb);
  const names = characters ?? sb.characters.map((c) => c.name);
  const series = seriesName(sb);
  const ep = series ? `${series}${sb.episode ? ` Ep. ${sb.episode}` : ''}` : null;
  const q = quoteLine(highlights);
  const has = (cat) => (highlights?.[cat] ?? []).length > 0;
  const out = [];
  if (q) out.push(`"${q.line}" | ${sb.title}`);
  out.push(ep ? `${sb.title} | ${ep}` : sb.title);
  if (game) out.push(`${sb.title} (${game} Animation)`);
  if (names.length >= 2) out.push(`${names[0]} and ${names[1]}: ${sb.title}`);
  if (has('twist')) out.push(`${sb.title} (Plot Twist)`);
  if (has('funny')) out.push(`${sb.title} | Funny ${game ? `${game} ` : ''}Animation`);
  if (has('emotional')) out.push(`${sb.title} | An Emotional ${game ? `${game} ` : ''}Story`);
  if (has('action')) out.push(`${sb.title} | ${game ? `${game} ` : ''}Action Animation`);
  return [...new Set(out.map((t) => clip(sentence(t), 100)))].slice(0, 6);
}

/** Tags, most specific first, <= 500 characters as YouTube counts them. */
export function tagsFor(sb, highlights, { extra = [] } = {}) {
  const game = gameName(sb);
  const g = game?.toLowerCase();
  const list = [
    sb.title,
    seriesName(sb),
    ...sb.characters.map((c) => c.name),
    g && `${g} animation`,
    g && `${g} story`,
    g,
    (highlights?.funny ?? []).length && (g ? `funny ${g} animation` : 'funny animation'),
    (highlights?.twist ?? []).length && 'plot twist',
    (highlights?.emotional ?? []).length && 'emotional story',
    (highlights?.action ?? []).length && 'action animation',
    'animated story',
    'gaming story',
    '3d animation',
    'animation',
    ...extra,
  ].filter((t) => typeof t === 'string' && t.trim());
  const out = [];
  let used = 0;
  for (const t of [...new Set(list.map((x) => x.trim()))]) {
    // YouTube counts the commas, and quotes around tags with spaces.
    const cost = t.length + (t.includes(' ') ? 2 : 0) + (out.length ? 1 : 0);
    if (used + cost > 500 || t.length > 100) continue;
    out.push(t);
    used += cost;
  }
  return out;
}

const tagWord = (s) =>
  s
    .replace(/[^\p{L}\p{N} ]+/gu, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');

/** 3-5 hashtags; the first three show above the title on YouTube. */
export function hashtagsFor(sb, { short = false } = {}) {
  const game = gameName(sb);
  const list = [
    short && 'Shorts',
    game && `${game}Animation`,
    sb.series && tagWord(seriesName(sb)),
    'Animation',
    'AnimatedStory',
    game,
  ].filter(Boolean);
  return [...new Set(list)].slice(0, 5).map((t) => `#${t}`);
}

/**
 * Credit lines the licences ask for: every catalog asset the board uses
 * (by id anywhere in it) with an attribution, and the voices that need one.
 */
export function credits(sb, catalog, lines = {}) {
  const used = new Set();
  const walk = (v) => {
    if (typeof v === 'string') {
      if (catalog.assets[v]) used.add(v);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(sb);
  const out = [];
  for (const id of [...used].sort()) {
    const a = catalog.assets[id];
    if (a.attribution) out.push(a.attribution);
  }
  const engines = new Set(Object.values(lines).map((l) => l.engine));
  if (engines.has('piper')) out.push('Voices: LibriTTS-R, CC BY 4.0 (Piper)');
  if (engines.has('elevenlabs')) out.push('Some voices made with ElevenLabs');
  return [...new Set(out)];
}

/** The long-form description. */
export function longDescription(sb, { chapterList, highlights, creditLines, hashtags, channel }) {
  const names = sb.characters.map((c) => c.name);
  const parts = [];
  parts.push(sentence(sb.logline ?? sb.title));
  const q = quoteLine(highlights, 80);
  if (q) parts.push(`"${q.line}"`);
  if (sb.series)
    parts.push(
      `${seriesName(sb)}${sb.episode ? `, episode ${sb.episode}` : ''}${channel ? ` · ${channel}` : ''}`,
    );
  if (chapterList?.length) parts.push(`Chapters\n${chapterText(chapterList)}`);
  if (names.length) parts.push(`Characters: ${names.join(', ')}`);
  if (creditLines?.length) parts.push(`Credits\n${creditLines.join('\n')}`);
  const disclaimer = GAMES[sb.game]?.disclaimer;
  if (disclaimer) parts.push(disclaimer);
  if (hashtags?.length) parts.push(hashtags.join(' '));
  return parts.join('\n\n');
}

/** Title ideas, description, tags and hashtags for one Short. */
export function shortText(sb, short, { longTitle, creditLines, channel }) {
  const game = gameName(sb);
  const line = short.hook && short.hook.length <= 60 ? short.hook : null;
  const peak = short.peak?.line && short.peak.line.length <= 60 ? short.peak.line : null;
  const label = short.kind === 'twist' ? 'Wait for it' : null;
  const titles = [
    line && `"${line}" #Shorts`,
    peak && peak !== line && `"${peak}" #Shorts`,
    label && `${label}… | ${sb.title} #Shorts`,
    `${sb.title}${short.sceneTitles?.[0] ? `: ${short.sceneTitles[0]}` : ''} #Shorts`,
    game && `${sb.title} (${game} Animation) #Shorts`,
  ].filter(Boolean);
  const hashtags = hashtagsFor(sb, { short: true });
  const description = [
    sentence(
      `${short.characters?.length ? short.characters.map((c) => sb.characters.find((x) => x.id === c)?.name ?? c).join(' and ') : 'A moment'} in ${short.sceneTitles?.join(' and ') ?? sb.title}.`,
    ),
    `From the full episode "${longTitle ?? sb.title}"${channel ? ` on ${channel}` : ''}.`,
    creditLines?.length ? `Credits: ${creditLines.join('; ')}` : null,
    GAMES[sb.game]?.disclaimer ?? null,
    hashtags.join(' '),
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    titles: [...new Set(titles.map((t) => clip(t, 100)))].slice(0, 4),
    description,
    hashtags,
    tags: tagsFor(sb, { [short.kind]: [1] }, { extra: ['shorts'] }).slice(0, 15),
  };
}

const srtTime = (s) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/** An .srt caption file from [{ start, end, text, speaker? }] (output seconds). */
export function srt(captions, { speakers = true } = {}) {
  return captions
    .filter((c) => c.end > c.start && c.text)
    .sort((a, b) => a.start - b.start)
    .map(
      (c, i) =>
        `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${speakers && c.speaker ? `${c.speaker}: ` : ''}${c.text}\n`,
    )
    .join('\n');
}
