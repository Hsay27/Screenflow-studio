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
 *       --clips also writes one MP4 per scene and clips/edit-plan.json for
 *       the editor (pnpm story:edit).
 *   pnpm story:board voices <file.board.json> [--out dir]
 *       Dialogue only, before any animation: every line spoken (Windows
 *       speech, Piper, ElevenLabs when switched on, or your recordings),
 *       timed word by word, lip-synced, mixed with effects, music and
 *       ambience, subtitled, and checked (overlaps, clipping, speakers,
 *       subtitle timing). Cached: unchanged lines are never made again.
 *   pnpm story:board commit <file.board.json>
 *       Record the episode in its series bible (continuity for the next one).
 *   pnpm story:board bible <series> [--json]
 *       What the series remembers so far.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import {
  audioStage,
  checkBoard as check,
  dialogueStage,
  renderBoard,
} from './storyboard/pipeline.mjs';
import { formatReport } from './storyboard/preflight.mjs';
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
      ![
        '--stills',
        '--json',
        '--no-lipsync',
        '--force',
        '--write',
        '--clips',
        '--no-subtitles',
      ].includes(argv[i - 1])
    ),
);

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);
const repoRel = (p) => {
  const r = resolve(p);
  return r.startsWith(REPO) ? r.slice(REPO.length + 1).replace(/\\/g, '/') : r.replace(/\\/g, '/');
};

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

async function cmdVoices() {
  const file = positional[1];
  const sb = readJson(file);
  const catalog = loadCatalog();
  const report = check(sb, file, catalog);
  console.log(formatReport(report));
  if (!report.ok) {
    process.exitCode = 1;
    return;
  }
  const out = resolve(opt('out', join(STORIES, sb.id, 'voices')));
  mkdirSync(out, { recursive: true });
  const t0 = Date.now();
  const lap = (msg) => console.log(`-- ${msg} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  const lines = await dialogueStage(sb, catalog, lap);
  estimate(sb, catalog, lines);
  const plan = schedule(sb, catalog, { fps: 24, lines });
  lap(`schedule: ${plan.seconds.toFixed(1)} s`);
  const { wav, subs, verdict } = audioStage(sb, plan, lines, out, { width: 1280, height: 720 });
  lap(`sound track ${wav}; subtitles ${subs.files.vtt}`);
  process.exitCode = verdict.ok ? 0 : 1;
}

async function cmdRender() {
  const file = positional[1];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const sb = readJson(file);
  const out = resolve(opt('resume') ?? opt('out', join(STORIES, sb.id, stamp)));
  if (opt('resume') && !existsSync(join(out, 'manifest.json')))
    throw new Error(`--resume ${out}: no manifest.json there (not an earlier render)`);
  const t0 = Date.now();
  const lap = (msg) => console.log(`-- ${msg} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  const r = await renderBoard({
    file,
    sb,
    out,
    quality: opt('quality', 'animatic'),
    only: opt('scene')?.split(','),
    force: flag('force'),
    stills: flag('stills'),
    clips: flag('clips'),
    subtitles: !flag('no-subtitles'),
    lap,
  });
  console.log(formatReport(r.report));
  if (r.stage === 'check') {
    console.error('\nNot rendering: fix the errors above first (nothing was rendered).');
    process.exitCode = 1;
    return;
  }
  if (r.failed?.length) {
    const scenes = r.failed.length < r.plan.scenes.length ? ` --scene ${r.failed.join(',')}` : '';
    console.error(
      `\nScenes not rendered: ${r.failed.join(', ')}. Fix them, then render only those:\n` +
        `  pnpm story:board render ${file} --resume ${out}${scenes}` +
        '\n(--force renders a scene despite QA errors.) The other scenes are kept.',
    );
  }
  if (!r.ok) process.exitCode = 1;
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
    case 'voices':
      return cmdVoices();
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
