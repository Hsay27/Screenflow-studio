#!/usr/bin/env node
/**
 * Render the sample scene of a game profile (or all of them) from library
 * assets and encode it with music and sound effects:
 *
 *   node pipeline/story/showcase.mjs [--game <id>|all] [--final] [--frames 1-48] [--out <dir>]
 *
 * Needs the library first: pnpm story:assets build && pnpm story:assets fetch && pnpm story:assets cast build
 * Writes <out>/<game>/showcase.mp4, contact.png (4 frames) and report.json.
 * Default <out>: ~/.screenflow/story-showcase/<timestamp>/
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { blenderJob, games, renderProfile } from './assets.mjs';
import { LIB, get } from './library/registry.mjs';
import { SF_HOME, run, tool } from './tools.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outRoot = opt('out', join(SF_HOME, 'story-showcase', stamp));
const which = opt('game', 'all');
const ids = which === 'all' ? games().map((g) => g.id) : which.split(',');
const prof = renderProfile();
const render = args.includes('--final') ? prof.final : prof;
const range = opt('frames') ? opt('frames').split('-').map(Number) : null;

/** Path of a library audio asset, or null when it was not built. */
const audioFile = (id) => {
  const r = get(id);
  const f = r?.files.find((x) => x.role === 'audio');
  return f ? join(LIB, id, f.path) : null;
};

function encode(dir, info) {
  const fps = info.fps ?? render.fps;
  const [fs, fe] = info.rendered;
  const seconds = (fe - fs + 1) / fps;
  const inputs = [
    '-framerate',
    String(fps),
    '-start_number',
    String(fs),
    '-i',
    join(dir, 'frames', 'f_%04d.png'),
  ];
  const filters = [];
  const mix = [];
  const music = info.audio?.music && audioFile(info.audio.music);
  let n = 1;
  if (music) {
    inputs.push('-stream_loop', '-1', '-i', music);
    filters.push(`[${n}:a]atrim=0:${seconds.toFixed(3)},volume=0.32[a${n}]`);
    mix.push(`[a${n}]`);
    n++;
  }
  for (const [id, frame] of info.audio?.sfx ?? []) {
    const f = audioFile(id);
    if (!f || frame < fs || frame > fe) continue;
    const ms = Math.round(((frame - fs) / fps) * 1000);
    inputs.push('-i', f);
    filters.push(`[${n}:a]adelay=${ms}:all=1,volume=0.8[a${n}]`);
    mix.push(`[a${n}]`);
    n++;
  }
  const out = join(dir, 'showcase.mp4');
  const enc = ['-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p'];
  if (mix.length) {
    const fade = Math.max(0, seconds - 0.6).toFixed(2);
    filters.push(
      `${mix.join('')}amix=inputs=${mix.length}:normalize=0:duration=longest,atrim=0:${seconds.toFixed(3)},afade=t=out:st=${fade}:d=0.6,alimiter=limit=0.9[aout]`,
    );
    run(tool('ffmpeg'), [
      '-y',
      '-loglevel',
      'error',
      ...inputs,
      '-filter_complex',
      filters.join(';'),
      '-map',
      '0:v',
      '-map',
      '[aout]',
      ...enc,
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-shortest',
      out,
    ]);
  } else run(tool('ffmpeg'), ['-y', '-loglevel', 'error', ...inputs.slice(0, 6), ...enc, out]);
  // Contact sheet: four frames spread over the clip.
  const pngs = readdirSync(join(dir, 'frames'))
    .filter((f) => f.endsWith('.png'))
    .sort();
  const pick = [0, 1, 2, 3].map(
    (k) => pngs[Math.min(pngs.length - 1, Math.round((k * (pngs.length - 1)) / 3))],
  );
  run(tool('ffmpeg'), [
    '-y',
    '-loglevel',
    'error',
    ...pick.flatMap((p) => ['-i', join(dir, 'frames', p)]),
    '-filter_complex',
    `${pick.map((_, i) => `[${i}]scale=640:-1[s${i}]`).join(';')};[s0][s1]hstack[top];[s2][s3]hstack[bot];[top][bot]vstack`,
    join(dir, 'contact.png'),
  ]);
  return {
    video: out,
    seconds: +seconds.toFixed(2),
    sfx: mix.length - (music ? 1 : 0),
    music: !!music,
  };
}

const report = { startedAt: new Date().toISOString(), out: outRoot, render, games: {} };
for (const id of ids) {
  const dir = join(outRoot, id);
  mkdirSync(join(dir, 'frames'), { recursive: true });
  process.stdout.write(`-- ${id}: render … `);
  const t = Date.now();
  const info = blenderJob(
    { action: 'showcase', game: id, out_dir: join(dir, 'frames'), render, frames: range, seed: 7 },
    { echo: false },
  );
  process.stdout.write(
    `${info.rendered[1] - info.rendered[0] + 1} frames in ${info.renderSeconds}s; encode … `,
  );
  const enc = encode(dir, info);
  // Credit every downloaded asset the scene used (CC BY requires it; CC0 is a courtesy).
  const credits = (info.credits ?? [])
    .map((a) => get(a))
    .filter(Boolean)
    .map((r) =>
      `${r.name}: ${r.attribution ?? 'no attribution required'} [${r.license.spdx}] ${r.source.url ?? ''}`.trim(),
    );
  if (credits.length) writeFileSync(join(dir, 'credits.txt'), `${credits.join('\n')}\n`);
  enc.credits = credits.length;
  report.games[id] = { ...info, ...enc, elapsed_s: +((Date.now() - t) / 1000).toFixed(1) };
  console.log(`ok → ${enc.video}`);
}
writeFileSync(join(outRoot, 'report.json'), JSON.stringify(report, null, 2));
console.log(`report: ${join(outRoot, 'report.json')}`);
