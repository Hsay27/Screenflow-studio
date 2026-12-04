#!/usr/bin/env node
/**
 * Render the demo animation headless and encode it to MP4:
 *   Blender (demo_scene.py: moving character, environment, lights, moving
 *   camera) → PNG frames → offline narration (Windows SAPI or Piper) →
 *   FFmpeg H.264 + AAC MP4.
 *
 *   node pipeline/story/demo.mjs [--final] [--seconds 8] [--frames 1-24]
 *        [--tts sapi|piper|none] [--out <dir>]
 *
 * Render settings come from ~/.screenflow/tools/render-profile.json
 * (pipeline/story/hardware.mjs): the "preview" profile by default, "final"
 * with --final. Writes <out>/story-demo.mp4 and report.json.
 * Default <out>: ~/.screenflow/story-demo/<timestamp>/
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILE_PATH, chooseProfile, inspect } from './hardware.mjs';
import { SF_HOME, mediaSeconds, run, tool, toolInfo } from './tools.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const here = fileURLToPath(new URL('.', import.meta.url));
const repo = join(here, '..', '..');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = opt('out', join(SF_HOME, 'story-demo', stamp));
const framesDir = join(out, 'frames');
mkdirSync(framesDir, { recursive: true });

const profile = existsSync(PROFILE_PATH)
  ? JSON.parse(readFileSync(PROFILE_PATH, 'utf8'))
  : chooseProfile(inspect());
const r = args.includes('--final') ? profile.final : profile.preview;
const fps = r.fps;
const seconds = +opt('seconds', 8);
const range = opt('frames') ? opt('frames').split('-').map(Number) : null;
const tts = opt('tts', process.platform === 'win32' ? 'sapi' : 'piper');
const NARRATION = 'Everything here was built and rendered by a script. Nobody opened Blender.';
const report = {
  startedAt: new Date().toISOString(),
  out,
  render: r,
  threads: profile.threads,
  tts,
  steps: {},
};
const step = (name, fn) => {
  const t = Date.now();
  process.stdout.write(`-- ${name} … `);
  const result = fn();
  report.steps[name] = { ...result, elapsed_s: +((Date.now() - t) / 1000).toFixed(2) };
  console.log(`ok (${report.steps[name].elapsed_s}s)`);
  return result;
};

step('blender render', () => {
  const cfgPath = join(out, 'demo.json');
  writeFileSync(
    cfgPath,
    JSON.stringify({
      out_dir: framesDir,
      fps,
      width: r.width,
      height: r.height,
      seconds,
      engine: r.engine.toLowerCase(),
      samples: r.samples,
      threads: profile.threads,
      seed: 11,
      hdri: null,
      frame_range: range,
    }),
  );
  const { stdout, stderr } = run(
    tool('blender'),
    [
      '-b',
      '--factory-startup',
      '--python-exit-code',
      '1',
      '--python',
      join(here, 'blender', 'demo_scene.py'),
      '--',
      cfgPath,
    ],
    {
      quiet: true,
    },
  );
  const log = `${stdout}
${stderr}`;
  const line = log.split(/\r?\n/).find((l) => l.startsWith('DEMO_OK'));
  if (!line)
    throw new Error(`Blender did not finish:\n${log.split(/\r?\n/).slice(-25).join('\n')}`);
  const [, frames, secs, ...dev] = line.split(' ');
  return {
    frames: +frames,
    renderSeconds: +secs,
    secondsPerFrame: +(secs / frames).toFixed(3),
    device: dev.join(' '),
  };
});

let audio = null;
if (tts !== 'none') {
  step(`narration (${tts})`, () => {
    audio = join(out, 'narration.wav');
    if (tts === 'sapi') {
      run(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(repo, 'pipeline', 'say-win.ps1'),
          '-OutFile',
          audio,
          '-Text',
          NARRATION,
          '-SampleRate',
          '24000',
        ],
        {
          quiet: true,
        },
      );
    } else {
      const voice = toolInfo('voice-libritts').path;
      run(tool('piper'), ['--model', voice, '--speaker', '200', '--output_file', audio], {
        input: NARRATION,
        quiet: true,
      });
    }
    const len = mediaSeconds(audio);
    if (len + 0.6 > seconds)
      console.warn(`
   warning: narration is ${len.toFixed(1)} s, the video ${seconds} s: the end is cut`);
    return { file: audio, seconds: +len.toFixed(2) };
  });
}

const mp4 = join(out, 'story-demo.mp4');
step('ffmpeg encode', () => {
  const first = readdirSync(framesDir)
    .filter((f) => f.endsWith('.png'))
    .sort()[0];
  if (!first) throw new Error('no frames rendered');
  const start = parseInt(first.match(/(\d+)/)[1], 10);
  const a = [
    '-y',
    '-v',
    'error',
    '-framerate',
    String(fps),
    '-start_number',
    String(start),
    '-i',
    join(framesDir, 'f_%04d.png'),
  ];
  if (audio)
    a.push(
      '-i',
      audio,
      '-filter_complex',
      '[1:a]adelay=600|600,apad[a]',
      '-map',
      '0:v',
      '-map',
      '[a]',
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-shortest',
    );
  const e = profile.encoder ?? { codec: 'libx264', crf: 18, preset: 'medium', pixFmt: 'yuv420p' };
  a.push(
    '-c:v',
    e.codec,
    '-crf',
    String(e.crf),
    '-preset',
    e.preset,
    '-pix_fmt',
    e.pixFmt,
    '-movflags',
    '+faststart',
    mp4,
  );
  run(tool('ffmpeg'), a, { quiet: true });
  return { file: mp4, seconds: +mediaSeconds(mp4).toFixed(2), bytes: statSync(mp4).size };
});

report.finishedAt = new Date().toISOString();
report.versions = { blender: toolInfo('blender').version, ffmpeg: toolInfo('ffmpeg').version };
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`\n${mp4}`);
