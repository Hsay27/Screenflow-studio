#!/usr/bin/env node
/**
 * End-to-end check of the story toolchain with real outputs:
 *   Piper (two voices) → FFmpeg dialogue track → Rhubarb mouth cues →
 *   Poly Haven CC0 sky → Blender render (original voxel style) → FFmpeg MP4.
 *
 *   node pipeline/story/smoke_test.mjs [--engine eevee|cycles] [--samples 32]
 *        [--width 1280 --height 720] [--seconds-only 2] [--out <dir>] [--no-hdri]
 *
 * Writes <out>/story-smoke.mp4, captions.json (SOURCE-time captions for the
 * add_captions tool) and report.json (versions, timings, measured results).
 * Default <out>: ~/.screenflow/story-smoke/<timestamp>/
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SF_HOME, ffprobe, mediaSeconds, run, tool, toolInfo } from './tools.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (k) => args.includes(`--${k}`);
const here = fileURLToPath(new URL('.', import.meta.url));
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = opt('out', join(SF_HOME, 'story-smoke', stamp));
const framesDir = join(out, 'frames');
mkdirSync(framesDir, { recursive: true });
const engine = opt('engine', 'eevee');
const fps = 24;
const report = { startedAt: new Date().toISOString(), out, engine, steps: {} };
const step = async (name, fn) => {
  const t = Date.now();
  process.stdout.write(`-- ${name} … `);
  const result = await fn();
  report.steps[name] = { ...result, elapsed_s: +((Date.now() - t) / 1000).toFixed(2) };
  console.log(`ok (${report.steps[name].elapsed_s}s)`);
  return result;
};

// An original exchange; characters and lines are made up for the test. LibriTTS-R
// speakers chosen by measured pitch: 200 ≈ 123 Hz (low), 60 ≈ 256 Hz (high).
const cast = {
  max: {
    voice: 'voice-libritts',
    speaker: 200,
    shirt: '#2e7dd7',
    pants: '#30307a',
    skin: '#c68863',
    hair: '#4a2f1b',
    start: [-5.5, -1],
    mark: [-0.9, 0],
  },
  zoe: {
    voice: 'voice-libritts',
    speaker: 60,
    shirt: '#d7342e',
    pants: '#2a2a2a',
    skin: '#8d5524',
    hair: '#1b1b1b',
    start: [5.5, 1],
    mark: [0.9, 0],
  },
};
const script = [
  { speaker: 'max', text: "Did you see that map? There's a hidden mine under the hill!" },
  { speaker: 'zoe', text: 'Every map you find says that, Max.' },
  { speaker: 'max', text: 'This one has a big red X on it.' },
];

// 1. Voices -------------------------------------------------------------------
const lines = await step('piper', async () => {
  const res = [];
  script.forEach((l, i) => {
    const c = cast[l.speaker];
    const wav = join(out, `line${i + 1}.wav`);
    const a = ['--model', tool(c.voice), '--output_file', wav];
    if (c.speaker !== null) a.push('--speaker', String(c.speaker));
    run(tool('piper'), a, { input: l.text });
    writeFileSync(join(out, `line${i + 1}.txt`), l.text);
    res.push({ ...l, wav, seconds: mediaSeconds(wav) });
  });
  return {
    lines: res.map((l) => ({ speaker: l.speaker, seconds: +l.seconds.toFixed(2) })),
    _lines: res,
  };
});

// 2. Timeline: characters walk in (2 s), then lines with short pauses.
let t = 2.4;
const timed = lines._lines.map((l) => {
  const start = t;
  t += l.seconds + 0.35;
  return { ...l, start, end: start + l.seconds };
});
const duration = +(t + 0.9).toFixed(2);

await step('ffmpeg-dialogue', async () => {
  const dialogue = join(out, 'dialogue.wav');
  const inputs = timed.flatMap((l) => ['-i', l.wav]);
  const delays = timed
    .map((l, i) => `[${i}:a]aresample=48000,adelay=${Math.round(l.start * 1000)}:all=1[a${i}]`)
    .join(';');
  const mix = `${timed.map((_, i) => `[a${i}]`).join('')}amix=inputs=${timed.length}:normalize=0,apad[out]`;
  run(tool('ffmpeg'), [
    '-y',
    '-v',
    'error',
    ...inputs,
    '-filter_complex',
    `${delays};${mix}`,
    '-map',
    '[out]',
    '-t',
    String(duration),
    '-ac',
    '1',
    '-ar',
    '48000',
    dialogue,
  ]);
  return { file: dialogue, seconds: +mediaSeconds(dialogue).toFixed(2), expected: duration };
});

// 3. Lip sync -----------------------------------------------------------------
await step('rhubarb', async () => {
  const counts = [];
  timed.forEach((l, i) => {
    const json = join(out, `line${i + 1}.cues.json`);
    run(tool('rhubarb'), [
      '-q',
      '-f',
      'json',
      '-o',
      json,
      '--dialogFile',
      join(out, `line${i + 1}.txt`),
      l.wav,
    ]);
    l.cues = JSON.parse(readFileSync(json, 'utf8')).mouthCues.map((c) => ({
      start: c.start,
      value: c.value,
    }));
    counts.push(l.cues.length);
  });
  const shapes = [...new Set(timed.flatMap((l) => l.cues.map((c) => c.value)))].sort().join('');
  return { cuesPerLine: counts, shapesUsed: shapes };
});

// 4. Sky lighting from Poly Haven (CC0) ------------------------------------------
let hdri = null;
if (!flag('no-hdri')) {
  await step('polyhaven', async () => {
    const id = 'kloofendal_48d_partly_cloudy_puresky';
    const dir = join(SF_HOME, 'assets', 'polyhaven');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}_1k.hdr`);
    // Poly Haven asks API clients for a unique User-Agent; no personal data in it.
    const headers = { 'User-Agent': 'ScreenFlowStudio-story-tools/0.1' };
    const meta = await (await fetch(`https://api.polyhaven.com/files/${id}`, { headers })).json();
    const { url, md5 } = meta.hdri['1k'].hdr;
    if (!existsSync(file) || createHash('md5').update(readFileSync(file)).digest('hex') !== md5) {
      const res = await fetch(url, { headers });
      if (!res.ok) throw new Error(`Poly Haven download ${res.status}`);
      writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    }
    const got = createHash('md5').update(readFileSync(file)).digest('hex');
    if (got !== md5) throw new Error(`Poly Haven md5 mismatch ${got} != ${md5}`);
    hdri = file;
    return { asset: id, license: 'CC0', file, md5 };
  });
}

// 5. Render -------------------------------------------------------------------
const secondsOnly = opt('seconds-only', null);
const scene = {
  out_dir: framesDir,
  fps,
  width: Number(opt('width', 1280)),
  height: Number(opt('height', 720)),
  engine,
  samples: Number(opt('samples', engine === 'cycles' ? 32 : 32)),
  frame_range: secondsOnly ? [1, Math.round(Number(secondsOnly) * fps)] : null,
  duration_s: duration,
  hdri,
  seed: 7,
  characters: Object.entries(cast).map(([id, c]) => ({ id, ...c })),
  lines: timed.map((l) => ({ speaker: l.speaker, start: l.start, end: l.end, cues: l.cues })),
};
const sceneJson = join(out, 'scene.json');
writeFileSync(sceneJson, JSON.stringify(scene, null, 2));
const rendered = await step('blender', async () => {
  const r = run(tool('blender'), [
    '-b',
    '--factory-startup',
    '--python-exit-code',
    '1',
    '--python',
    join(here, 'blender', 'render_scene.py'),
    '--',
    sceneJson,
  ]);
  const okLine = r.stdout.split('\n').find((s) => s.startsWith('RENDER_OK'));
  if (!okLine)
    throw new Error(`Blender did not finish:\n${r.stdout.split('\n').slice(-30).join('\n')}`);
  const [, frames, secs, ...dev] = okLine.trim().split(' ');
  const pngs = readdirSync(framesDir).filter((f) => f.endsWith('.png')).length;
  return {
    frames: Number(frames),
    pngs,
    renderSeconds: Number(secs),
    perFrame: +(Number(secs) / Number(frames)).toFixed(3),
    device: dev.join(' '),
  };
});

// 6. Encode -------------------------------------------------------------------
await step('ffmpeg-encode', async () => {
  const mp4 = join(out, 'story-smoke.mp4');
  const seconds = rendered.frames / fps;
  run(tool('ffmpeg'), [
    '-y',
    '-v',
    'error',
    '-framerate',
    String(fps),
    '-start_number',
    '1',
    '-i',
    join(framesDir, 'f_%04d.png'),
    '-i',
    join(out, 'dialogue.wav'),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '18',
    '-preset',
    'medium',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-t',
    String(seconds),
    '-movflags',
    '+faststart',
    mp4,
  ]);
  const probe = JSON.parse(
    run(ffprobe(), ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mp4]).stdout,
  );
  const v = probe.streams.find((s) => s.codec_type === 'video');
  const a = probe.streams.find((s) => s.codec_type === 'audio');
  return {
    file: mp4,
    bytes: statSync(mp4).size,
    seconds: +Number(probe.format.duration).toFixed(2),
    video: `${v.codec_name} ${v.width}x${v.height} ${v.r_frame_rate} ${v.pix_fmt}`,
    audio: a ? `${a.codec_name} ${a.sample_rate} Hz ${a.channels} ch` : 'none',
  };
});

// Captions for ScreenFlow's add_captions (SOURCE ms = time in this video).
writeFileSync(
  join(out, 'captions.json'),
  JSON.stringify(
    timed.map((l) => ({
      start: Math.round(l.start * 1000),
      end: Math.round(l.end * 1000),
      text: `${l.speaker.toUpperCase()}: ${l.text}`,
    })),
    null,
    2,
  ),
);

report.tools = Object.fromEntries(
  ['blender', 'ffmpeg', 'rhubarb', 'piper', 'voice-libritts', 'mcprep'].map((id) => [
    id,
    toolInfo(id)?.version ?? 'missing',
  ]),
);
report.finishedAt = new Date().toISOString();
for (const s of Object.values(report.steps)) delete s._lines;
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
