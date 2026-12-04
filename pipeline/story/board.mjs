#!/usr/bin/env node
/**
 * Script -> storyboard -> checks -> readable storyboard and animatic.
 *
 *   pnpm story:board draft <script.md> [--game g] [--out file.board.json]
 *       Rules-only first pass. Read and improve it in Claude Code (/storyboard).
 *   pnpm story:board check <file.board.json>
 *       Schema, assets, characters, actions, staging, fidelity to the script,
 *       continuity and length. Exit code 1 when anything would break a render.
 *   pnpm story:board catalog [--game g]
 *       What a game offers: cast, environments and marks, props, clips, audio.
 *   pnpm story:board render <file.board.json> [--stills] [--quality animatic|preview|final]
 *                            [--no-lipsync] [--out dir | --resume dir] [--scene id,id] [--force]
 *       Checks first and stops on errors. Then voices (Piper), lip sync
 *       (Rhubarb), one headless Blender run per scene (built from the style
 *       template, checked by engine/qa.py, saved as scenes/<id>.blend), a
 *       black/flat frame check, the video and storyboard.html.
 *       --resume dir renders only the scenes that changed, failed or are
 *       missing in an earlier run; --scene renders those scenes again;
 *       --force renders scenes even with QA errors.
 *   pnpm story:board commit <file.board.json>
 *       Record the episode in its series bible (continuity for the next one).
 *   pnpm story:board bible <series> [--json]
 *       What the series remembers so far.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blenderJob, renderProfile } from './assets.mjs';
import { describe, loadCatalog } from './storyboard/catalog.mjs';
import {
  STORIES,
  applyBible,
  bibleBefore,
  biblePath,
  commit,
  loadBible,
  recap,
  saveBible,
} from './storyboard/continuity.mjs';
import { draft } from './storyboard/parse.mjs';
import { formatReport, preflight } from './storyboard/preflight.mjs';
import {
  castPictures,
  encode,
  lipSync,
  mixAudio,
  stillFrames,
  thumbnails,
  voices,
  writeBoard,
} from './storyboard/render.mjs';
import {
  engineHash,
  frameCheck,
  qaLines,
  readManifest,
  scenesToRender,
  templateFor,
  writeManifest,
} from './storyboard/scenes.mjs';
import { suggestShorts } from './storyboard/shorts.mjs';
import { estimate, schedule } from './storyboard/timing.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(here, '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k) => argv.includes(`--${k}`);
const positional = argv.filter(
  (a, i) =>
    !a.startsWith('--') &&
    !(
      argv[i - 1]?.startsWith('--') &&
      !['--stills', '--json', '--no-lipsync', '--force', '--write'].includes(argv[i - 1])
    ),
);

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
const scriptPath = (sb, boardFile) => {
  const p = sb.source.path;
  for (const c of [isAbsolute(p) ? p : join(REPO, p), join(dirname(boardFile), p)])
    if (existsSync(c)) return c;
  return null;
};
const repoRel = (p) => {
  const r = resolve(p);
  return r.startsWith(REPO) ? r.slice(REPO.length + 1).replace(/\\/g, '/') : r.replace(/\\/g, '/');
};

/** Estimate, check against script and bible, print the report. */
function check(sb, boardFile, catalog) {
  estimate(sb, catalog);
  const sp = scriptPath(sb, boardFile);
  const script = sp ? readFileSync(sp, 'utf8') : null;
  // Compare with the series as it stood before this episode (never with itself).
  const bible = sb.series ? bibleBefore(loadBible(sb.series), sb.episode ?? Infinity) : null;
  const report = preflight(sb, catalog, { script, bible });
  if (!script)
    report.warnings.push({
      level: 'warning',
      code: 'no-script',
      where: 'source',
      message: `script ${sb.source.path} not found; fidelity not checked`,
    });
  return report;
}

function cmdDraft() {
  const file = positional[1];
  if (!file) throw new Error('usage: board draft <script.md> [--game g] [--out file.board.json]');
  const catalog = loadCatalog();
  const text = readFileSync(file, 'utf8');
  const { storyboard: sb, notes } = draft(text, catalog, {
    path: repoRel(file),
    game: opt('game'),
  });
  if (sb.series) {
    const bible = bibleBefore(loadBible(sb.series), sb.episode ?? Infinity);
    if (bible.episodes.length) {
      notes.push(...applyBible(sb, bible));
      notes.push(`continuity from ${biblePath(sb.series)}:\n${recap(bible)}`);
    }
  }
  estimate(sb, catalog);
  sb.shorts = suggestShorts(sb);
  const out = opt('out', file.replace(/\.(md|txt|markdown)$/i, '') + '.board.json');
  writeJson(out, sb);
  console.log(`draft: ${out}`);
  console.log(
    `  ${sb.game}, ${sb.format} ${sb.aspect}, ${sb.scenes.length} scene${sb.scenes.length === 1 ? '' : 's'}, ${sb.scenes.reduce((n, s) => n + s.shots.length, 0)} shots, ≈${sb.estimates.seconds.toFixed(1)} s`,
  );
  for (const n of notes) console.log(`  note: ${n}`);
  const report = check(sb, out, catalog);
  console.log(formatReport(report));
  console.log(
    '\nNext: improve the draft in Claude Code (/storyboard), then pnpm story:board check',
  );
}

function cmdCheck() {
  const file = positional[1];
  const sb = readJson(file);
  const catalog = loadCatalog();
  const report = check(sb, file, catalog);
  console.log(`${sb.title}: ≈${sb.estimates.seconds.toFixed(1)} s`);
  console.log(formatReport(report));
  if (flag('write')) writeJson(file, sb);
  process.exitCode = report.ok ? 0 : 1;
}

function cmdRender() {
  const file = positional[1];
  const sb = readJson(file);
  const catalog = loadCatalog();
  const report = check(sb, file, catalog);
  console.log(formatReport(report));
  if (!report.ok) {
    console.error('\nNot rendering: fix the errors above first (nothing was rendered).');
    process.exitCode = 1;
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resolve(opt('resume') ?? opt('out', join(STORIES, sb.id, stamp)));
  if (opt('resume') && !existsSync(join(out, 'manifest.json')))
    throw new Error(`--resume ${out}: no manifest.json there (not an earlier render)`);
  mkdirSync(out, { recursive: true });
  const t0 = Date.now();
  const lap = (msg) => console.log(`-- ${msg} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

  const lines = voices(sb, join(STORIES, '_voice-cache'));
  lap(`voices: ${Object.keys(lines).length} lines`);
  if (!flag('no-lipsync')) {
    const faces = new Set(
      sb.characters.filter((c) => catalog.assets[c.cast]?.rig?.faceUnit > 0).map((c) => c.id),
    );
    lipSync(sb, lines, faces);
    lap('lip sync');
  }
  estimate(sb, catalog, lines);
  const prof = renderProfile();
  const quality = opt('quality', 'animatic');
  const vertical = sb.aspect === '9:16';
  const base =
    quality === 'final'
      ? prof.final
      : quality === 'preview'
        ? prof
        : { engine: 'EEVEE', width: 640, height: 360, fps: 24, samples: 4 };
  const render = {
    ...base,
    threads: prof.threads,
    ...(vertical
      ? { width: Math.min(base.width, base.height), height: Math.max(base.width, base.height) }
      : {}),
  };
  const step = quality === 'animatic' ? 2 : 1;
  const plan = schedule(sb, catalog, { fps: render.fps, lines });
  sb.estimates.actualSeconds = plan.seconds;
  for (const s of sb.scenes) {
    const sp = plan.scenes.find((x) => x.id === s.id);
    s.duration.actual = +(sp.frames / plan.fps).toFixed(2);
    for (const sh of s.shots) {
      const shp = sp.shots.find((x) => x.id === sh.id);
      sh.duration.actual = +((shp.end - shp.start) / plan.fps).toFixed(2);
      for (const b of sh.beats)
        b.duration.actual = +(plan.beats[b.id].end - plan.beats[b.id].start).toFixed(2);
    }
  }
  sb.shorts = sb.shorts?.length ? sb.shorts : suggestShorts(sb, { times: plan.beats });
  for (const x of sb.shorts)
    if (plan.beats[x.from] && plan.beats[x.to])
      x.seconds = +(plan.beats[x.to].end - plan.beats[x.from].start).toFixed(1);
  writeJson(join(out, 'schedule.json'), plan);
  lap(
    `schedule: ${plan.seconds.toFixed(1)} s, ${plan.scenes.reduce((n, s) => n + s.shots.length, 0)} shots`,
  );

  const stills = flag('stills');
  const frames = join(out, 'frames');
  const allStills = stills ? stillFrames(plan) : null;
  const settings = { render, step, stills };
  const engine = engineHash();
  const manifest = readManifest(out);
  const only = opt('scene')?.split(',');
  for (const id of only ?? [])
    if (!plan.scenes.some((x) => x.id === id)) throw new Error(`--scene ${id}: no such scene`);
  const todo = scenesToRender(plan, manifest, settings, engine, {
    only,
    force: flag('force') && !only,
    out,
  });
  const reused = plan.scenes.filter((x) => !todo.some((t) => t.spec.id === x.id)).map((x) => x.id);
  if (reused.length) lap(`reusing ${reused.join(', ')} (unchanged)`);
  const job = { scenes: [] };
  for (const { spec, hash, why } of todo) {
    const t1 = Date.now();
    const entry = { hash, why, at: new Date().toISOString() };
    try {
      const r = blenderJob(
        {
          action: 'scene',
          scene: spec,
          out_dir: out,
          template: templateFor(spec),
          render,
          frame_step: step,
          seed: 7,
          fps: render.fps,
          force: flag('force'),
          ...(stills ? { stills: allStills[spec.id] ?? [] } : {}),
        },
        { echo: false },
      );
      job.scenes.push(r);
      Object.assign(entry, {
        rendered: r.rendered,
        qa: r.qa,
        device: r.device,
        buildSeconds: r.buildSeconds,
        renderSeconds: r.renderSeconds,
      });
      for (const t of r.turned ?? [])
        console.log(
          t.to == null
            ? `   ! ${t.shot}: ${t.by} blocks the camera from every angle tried`
            : `   camera ${t.shot}: ${t.by} was in the way, turned from ${t.from}° to ${t.to}°`,
        );
      const qaFile = join(out, 'scenes', `${spec.id}.qa.json`);
      if (existsSync(qaFile)) for (const l of qaLines(spec.id, readJson(qaFile))) console.log(l);
      if (r.rendered && !stills) {
        entry.frames = frameCheck(join(frames, spec.id));
        if (!entry.frames.ok) {
          entry.rendered = false;
          entry.error = `${entry.frames.black.length} black and ${entry.frames.flat.length} flat frames`;
          console.log(
            `   ✗ ${spec.id}: ${entry.error} (first: ${[...entry.frames.black, ...entry.frames.flat][0]})`,
          );
        }
      }
    } catch (e) {
      entry.rendered = false;
      entry.error = e.message.split('\n').slice(0, 30).join('\n');
      console.error(`   ✗ ${spec.id}: Blender failed\n${entry.error}`);
    }
    manifest.scenes[spec.id] = entry;
    manifest.engine = engine;
    manifest.storyboard = resolve(file);
    writeManifest(out, manifest);
    lap(
      `scene ${spec.id} (${why}): ${entry.rendered ? 'rendered' : 'NOT rendered'}` +
        `${entry.qa ? `, qa ${entry.qa.errors} errors ${entry.qa.warnings} warnings` : ''}` +
        ` in ${((Date.now() - t1) / 1000).toFixed(0)}s`,
    );
  }
  const failed = plan.scenes.filter((x) => !manifest.scenes[x.id]?.rendered).map((x) => x.id);
  if (failed.length) {
    console.error(
      `\nScenes not rendered: ${failed.join(', ')}. Fix them, then render only those:\n` +
        `  pnpm story:board render ${file} --resume ${out}${failed.length < plan.scenes.length ? ` --scene ${failed.join(',')}` : ''}` +
        `\n(--force renders a scene despite QA errors.) The other scenes are kept.`,
    );
    process.exitCode = 1;
    return;
  }
  const media = {};
  if (!stills) {
    const wav = join(out, 'animatic.wav');
    mixAudio(plan, wav);
    media.animatic = join(out, 'animatic.mp4');
    const enc = encode(plan, frames, wav, media.animatic, { step });
    lap(`animatic: ${enc.seconds} s at ${enc.fps} fps → ${media.animatic}`);
  }
  const thumbs = thumbnails(plan, frames, join(out, 'board'), { step, stills });
  const castImages = castPictures(sb, join(out, 'board', 'cast'));
  writeJson(join(out, 'storyboard.json'), sb);
  const doc = writeBoard(sb, out, { thumbs, times: plan.beats, report, media, castImages });
  writeJson(join(out, 'report.json'), {
    storyboard: resolve(file),
    out,
    quality,
    render,
    seconds: plan.seconds,
    estimateSeconds: sb.estimates.seconds,
    scenes: manifest.scenes,
    engine,
    checks: { errors: report.errors.length, warnings: report.warnings.length },
    elapsed_s: +((Date.now() - t0) / 1000).toFixed(1),
  });
  lap(`storyboard: ${doc.html}`);
}

function cmdCommit() {
  const file = positional[1];
  const sb = readJson(file);
  if (!sb.series) throw new Error('this storyboard has no "series"; nothing to remember it under');
  const catalog = loadCatalog();
  const report = check(sb, file, catalog);
  if (!report.ok) {
    console.log(formatReport(report));
    throw new Error('fix the errors before committing the episode to the series bible');
  }
  const bible = commit(sb, loadBible(sb.series));
  console.log(`saved ${saveBible(bible)}\n${recap(bible)}`);
}

async function main() {
  switch (positional[0]) {
    case 'draft':
      return cmdDraft();
    case 'check':
      return cmdCheck();
    case 'render':
      return cmdRender();
    case 'commit':
      return cmdCommit();
    case 'catalog':
      return console.log(JSON.stringify(describe(loadCatalog(), opt('game', 'generic')), null, 2));
    case 'bible': {
      const b = loadBible(positional[1] ?? '');
      return console.log(flag('json') ? JSON.stringify(b, null, 2) : recap(b));
    }
    default:
      console.log(
        readFileSync(fileURLToPath(import.meta.url), 'utf8')
          .split('*/')[0]
          .replace(/^#!.*\n\/\*\*?/, '')
          .replace(/^ \* ?/gm, ''),
      );
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
