/**
 * Thumbnails: concepts from the episode's strongest moments, each rendered
 * by Blender as a real frame of that moment (a camera moved in on the
 * characters' faces), then finished with FFmpeg: contrast and colour, a
 * vignette, two to four big words, the channel logo. 1280x720 JPEG under
 * 2 MB (YouTube's limit).
 *
 *   thumbnailConcepts(sb, highlights, times)  -> up to 3 concepts, explained
 *   thumbnailBoard(sb, concept)              -> the board with the thumbnail camera
 *   composeThumbnail(still, concept, out, brand)
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { run, tool } from '../tools.mjs';

const FONTS = ['impact.ttf', 'ariblk.ttf', 'arialbd.ttf'];

export function fontFile() {
  const dirs =
    process.platform === 'win32'
      ? ['C:/Windows/Fonts']
      : [
          '/System/Library/Fonts/Supplemental',
          '/Library/Fonts',
          '/usr/share/fonts/truetype/msttcorefonts',
        ];
  for (const d of dirs) for (const f of FONTS) if (existsSync(join(d, f))) return join(d, f);
  return null;
}

const words = (s) =>
  (s ?? '')
    .replace(/[^\p{L}\p{N}'?! ]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

/**
 * Two to four words for the picture, never invented: a short line spoken in
 * the moment, else the episode title, else "PLOT TWIST" for a detected twist.
 */
export function thumbText(concept, sb) {
  const line = words(concept.line);
  const title = words(sb.title);
  if (concept.use !== 'title' && line.length >= 2 && line.length <= 4)
    return line.join(' ').toUpperCase();
  if (title.length <= 4) return title.join(' ').toUpperCase();
  if (concept.kind === 'twist') return 'PLOT TWIST';
  return title.slice(0, 4).join(' ').toUpperCase();
}

/**
 * Up to `count` concepts, from different moments (and kinds, when possible).
 * highlights: moments.highlights(); times: plan.beats (measured seconds).
 */
export function thumbnailConcepts(sb, highlights, { count = 3 } = {}) {
  const beatInfo = {};
  for (const s of sb.scenes)
    for (const sh of s.shots)
      for (const b of sh.beats) beatInfo[b.id] = { scene: s, shot: sh, beat: b };
  const pool = [];
  for (const kind of ['twist', 'emotional', 'funny', 'action'])
    for (const h of highlights[kind] ?? []) pool.push({ ...h, kind });
  pool.sort((a, b) => b.score - a.score);
  const picked = [];
  const seen = new Set();
  // First pass: one per kind; second: the rest by score.
  for (const pass of [true, false])
    for (const h of pool) {
      if (picked.length >= count) break;
      if (seen.has(h.beat)) continue;
      if (pass && picked.some((p) => p.kind === h.kind)) continue;
      seen.add(h.beat);
      picked.push(h);
    }
  // A story with no strong moments still gets a thumbnail: its first line.
  if (!picked.length) {
    const first =
      sb.scenes[0]?.shots[0]?.beats.find((b) => b.text) ?? sb.scenes[0]?.shots[0]?.beats[0];
    if (first)
      picked.push({
        beat: first.id,
        scene: sb.scenes[0].id,
        at: 0,
        line: first.text ?? null,
        character: first.character ?? null,
        emotion: first.emotion ?? null,
        kind: 'moment',
        why: ['opening'],
      });
  }
  return picked.map((h, k) => {
    const info = beatInfo[h.beat];
    const cast = new Set((info?.scene.cast ?? []).map((c) => c.id ?? c.character).filter(Boolean));
    const who = h.character ?? [...cast][0] ?? null;
    const other = [...cast].find((c) => c !== who);
    // Faces fill a thumbnail: a close two-shot when someone else is there, else a close-up.
    const pair = k !== 1 && other;
    const concept = {
      id: `thumb-${k + 1}`,
      kind: h.kind,
      beat: h.beat,
      scene: h.scene,
      at: h.at,
      line: h.line,
      characters: pair ? [who, other] : [who].filter(Boolean),
      emotion: h.emotion,
      camera: pair
        ? { size: 'medium_close', subject: [who, other], angle: 'front', move: 'static' }
        : {
            size: 'closeup',
            subject: who ?? info?.shot.camera.subject,
            angle: 'three_quarter_left',
            move: 'static',
          },
      use: k === 0 ? 'title' : 'line',
      grade: ['warm', 'cool', 'punch'][k % 3],
      why: h.why,
    };
    concept.text = thumbText(concept, sb);
    return concept;
  });
}

/**
 * The board to render a concept's still from: the shot that holds the
 * moment gets the thumbnail camera; everything else stays, so the frame is
 * the real moment (positions, expressions, light).
 */
export function thumbnailBoard(sb, concept) {
  const board = structuredClone(sb);
  board.id = `${sb.id}-${concept.id}`;
  board.aspect = '16:9';
  board.shorts = [];
  for (const s of board.scenes)
    for (const sh of s.shots)
      if (sh.beats.some((b) => b.id === concept.beat)) {
        const { preset, over, side, ...cam } = sh.camera;
        void preset;
        void over;
        void side;
        sh.camera = { ...cam, ...concept.camera };
      }
  return board;
}

const GRADES = {
  warm: 'eq=contrast=1.12:saturation=1.35:gamma_r=1.04:gamma_b=0.96',
  cool: 'eq=contrast=1.15:saturation=1.25:gamma_r=0.97:gamma_b=1.05',
  punch: 'eq=contrast=1.22:saturation=1.45',
};

/** still (PNG) -> 1280x720 JPEG with grade, vignette, text and logo. */
export function composeThumbnail(still, concept, out, brand = {}) {
  mkdirSync(dirname(out), { recursive: true });
  const font = fontFile();
  const textFile = `${out}.txt`;
  const text = concept.text;
  // Two lines when long, so the words stay huge.
  const ws = text.split(' ');
  const lines =
    ws.length >= 3
      ? [
          ws.slice(0, Math.ceil(ws.length / 2)).join(' '),
          ws.slice(Math.ceil(ws.length / 2)).join(' '),
        ]
      : [text];
  writeFileSync(textFile, lines.join('\n'));
  const size = lines.length > 1 ? 118 : 132;
  const ff = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:');
  const accent = (brand.colors?.accent ?? '#facc15').replace('#', '0x');
  const filters = [
    'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720',
    GRADES[concept.grade] ?? GRADES.punch,
    'vignette=PI/5',
    // A dark band behind the words keeps them readable on any picture.
    'drawbox=x=0:y=0:w=iw:h=ih*0.36:color=black@0.35:t=fill',
    font
      ? `drawtext=fontfile='${ff(font)}':textfile='${ff(textFile)}':fontsize=${size}:fontcolor=${concept.kind === 'twist' || concept.kind === 'action' ? accent : 'white'}:borderw=9:bordercolor=black:line_spacing=-8:x=(w-text_w)/2:y=34`
      : null,
  ].filter(Boolean);
  const args = ['-y', '-loglevel', 'error', '-i', still];
  let graph = `[0:v]${filters.join(',')}[v]`;
  if (brand.logo && existsSync(brand.logo)) {
    args.push('-i', brand.logo);
    graph += ';[1:v]scale=150:-1[l];[v][l]overlay=W-w-28:H-h-24[v]';
  }
  args.push('-filter_complex', graph, '-map', '[v]', '-frames:v', '1', '-q:v', '3', out);
  run(tool('ffmpeg'), args);
  const bytes = statSync(out).size;
  return {
    file: out,
    bytes,
    text,
    font: font ? font.split(/[\\/]/).pop() : null,
    underLimit: bytes < 2 * 1024 * 1024,
  };
}
