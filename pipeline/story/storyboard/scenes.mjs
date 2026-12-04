/**
 * Render a storyboard one scene at a time, so a scene that fails (a Blender
 * error, a QA error, black frames) is fixed and rendered again on its own:
 *
 *   manifest.json   per scene: the hash of what was rendered (scene spec,
 *                   render settings, engine source), its QA result and frame
 *                   check. A scene whose hash is unchanged and whose frames
 *                   are on disk is not rendered again.
 *   scenes/<id>.blend      the built scene (open it in Blender to look around)
 *   scenes/<id>.qa.json    the visual checks from engine/qa.py
 *   frames/<id>/f_####.png
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIB, sha256Text } from '../library/registry.mjs';
import { run, tool } from '../tools.mjs';

const BLENDER_DIR = fileURLToPath(new URL('../blender', import.meta.url));
const GAMES_DIR = fileURLToPath(new URL('../games', import.meta.url));

/** Hash of every source file a Blender scene build depends on. */
export function engineHash() {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== '__pycache__') walk(p);
      } else if (e.name.endsWith('.py')) files.push(p);
    }
  };
  walk(BLENDER_DIR);
  walk(GAMES_DIR);
  files.sort();
  return sha256Text(files.map((f) => readFileSync(f, 'utf8')).join('\0')).slice(0, 16);
}

/** What makes a scene's frames what they are. */
export const sceneHash = (spec, settings, engine) =>
  sha256Text(JSON.stringify({ spec, settings, engine })).slice(0, 16);

/** The style template a scene starts from (shared.template.<style>), if built. */
export function templateFor(spec, lib = LIB) {
  const style = spec.world?.style ?? spec.game ?? 'generic';
  for (const s of [style, 'generic']) {
    const f = join(lib, `shared.template.${s}`, 'template.blend');
    if (existsSync(f)) return f;
  }
  return null;
}

export function readManifest(out) {
  const f = join(out, 'manifest.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { scenes: {} };
}

export function writeManifest(out, m) {
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(m, null, 2)}\n`);
}

/** Frame number of "f_0042.png" (names grow a digit past 9999, so sort by number). */
export const frameNumber = (f) => Number(/^f_(\d+)\.png$/.exec(f)?.[1] ?? NaN);
export const byFrame = (a, b) => frameNumber(a) - frameNumber(b);

export const framesOf = (dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /^f_\d+\.png$/.test(f))
        .sort(byFrame)
    : [];

/**
 * Which scenes to render: the ones asked for (`only`), plus any whose hash
 * changed or whose frames are missing. Returns [{ spec, hash, why }].
 */
export function scenesToRender(
  plan,
  manifest,
  settings,
  engine,
  { only = null, force = false, out },
) {
  const todo = [];
  for (const spec of plan.scenes) {
    const hash = sceneHash(spec, settings, engine);
    const had = manifest.scenes[spec.id];
    const frames = settings.stills ? null : framesOf(join(out, 'frames', spec.id));
    let why = null;
    if (only && !only.includes(spec.id)) {
      // Not asked for: render only if there is nothing to reuse.
      if (!had?.rendered || (frames && !frames.length)) why = 'no frames yet';
    } else if (force) why = 'forced';
    else if (!had) why = 'new';
    else if (had.hash !== hash) why = 'changed';
    else if (!had.rendered) why = had.error ? 'failed last time' : 'not rendered last time';
    else if (frames && !frames.length) why = 'frames missing';
    else if (only) why = 'asked for';
    if (why) todo.push({ spec, hash, why });
  }
  return todo;
}

/**
 * Black and flat frames: ffmpeg signalstats over a scene's frames.
 * Black: average luma under 18 (of 255). Flat: the brightest and darkest
 * pixels within 12 of each other (one colour fills the frame: a camera inside
 * a wall, missing environment, a failed render).
 */
export function frameCheck(dir, { stepFrames = 1 } = {}) {
  const frames = framesOf(dir);
  if (!frames.length) return { frames: 0, black: [], flat: [], ok: false, message: 'no frames' };
  const list = join(dir, '_frames.txt');
  const pick = frames.filter((_, i) => i % stepFrames === 0);
  writeFileSync(
    list,
    pick.map((f) => `file '${join(dir, f).replace(/\\/g, '/')}'\nduration 0.04`).join('\n'),
  );
  const r = run(tool('ffmpeg'), [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    list,
    '-vf',
    'signalstats,metadata=print:file=-',
    '-f',
    'null',
    '-',
  ]);
  const stats = parseSignalstats(r.stdout);
  const black = [];
  const flat = [];
  stats.forEach((s, i) => {
    const name = pick[i];
    if (!name) return;
    if (s.YAVG < 18) black.push(name);
    else if (s.YMAX - s.YMIN < 12) flat.push(name);
  });
  return {
    frames: frames.length,
    checked: stats.length,
    black,
    flat,
    ok: !black.length && !flat.length,
    lumaRange: stats.length
      ? [Math.min(...stats.map((s) => s.YAVG)), Math.max(...stats.map((s) => s.YAVG))].map((v) =>
          Math.round(v),
        )
      : null,
  };
}

/** ffmpeg metadata=print output -> [{ YAVG, YMIN, YMAX }] per frame. */
export function parseSignalstats(text) {
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('frame:')) {
      cur = {};
      out.push(cur);
      continue;
    }
    const m = /lavfi\.signalstats\.(YAVG|YMIN|YMAX)=([\d.]+)/.exec(line);
    if (m && cur) cur[m[1]] = Number(m[2]);
  }
  return out;
}

/** One line per QA problem, for the console. */
export function qaLines(id, qa) {
  if (!qa) return [];
  return [
    ...(qa.errors ?? []).map((m) => `   ✗ ${id}: ${m.message}`),
    ...(qa.warnings ?? []).map((m) => `   ! ${id}: ${m.message}`),
  ];
}
