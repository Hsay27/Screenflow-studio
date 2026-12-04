/**
 * Checks on the saved MP4, made from the file itself (FFmpeg decodes it):
 *
 *   format     H.264 video at the expected size and frame rate, AAC audio,
 *              duration within 0.2 s of the edit
 *   frames     title, every scene and the end card: not black, not one flat colour
 *   full-bleed each scene fills the frame like the rendered clip did (no
 *              screen-recording padding, background, zoom or cursor effects):
 *              the top three quarters of the frame match the clip's own frame
 *   captions   while someone speaks, the bottom of the frame differs from the
 *              clip (the caption is drawn)
 *   music      something is heard under the title card (only music plays there)
 *   dialogue   every spoken line is found in the exported sound within 60 ms
 *              of where the edit says it should be (cross-correlation)
 */
import { spawnSync } from 'node:child_process';
import { ffprobe, tool } from '../tools.mjs';
import { locate } from '../voice/verify.mjs';
import { probe } from './media.mjs';

const GRAB_W = 64;
const GRAB_H = 36;

function ffBuffer(args) {
  const r = spawnSync(tool('ffmpeg'), args, { maxBuffer: 512 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${String(r.stderr).slice(-400)}`);
  return r.stdout;
}

/** A small grey frame (64x36 bytes) of a video at a time (s). */
export function grab(file, seconds) {
  return new Uint8Array(
    ffBuffer([
      '-v',
      'error',
      '-ss',
      Math.max(0, seconds).toFixed(3),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      `scale=${GRAB_W}:${GRAB_H},format=gray`,
      '-f',
      'rawvideo',
      '-',
    ]),
  );
}

/** Mono 8 kHz samples (Float32, -1..1) of a file's sound. */
export function sound(file) {
  const b = ffBuffer(['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  const out = new Float32Array(Math.floor(b.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(i * 2) / 32768;
  return out;
}

const stats = (px) => {
  let sum = 0;
  let lo = 255;
  let hi = 0;
  for (const v of px) {
    sum += v;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return { mean: sum / px.length, range: hi - lo };
};

/** Mean absolute difference (0..255) of two grabs over rows [r0, r1). */
export function diff(a, b, r0 = 0, r1 = GRAB_H) {
  let s = 0;
  let n = 0;
  for (let y = r0; y < r1; y++)
    for (let x = 0; x < GRAB_W; x++) {
      s += Math.abs(a[y * GRAB_W + x] - b[y * GRAB_W + x]);
      n++;
    }
  return s / n;
}

const rmsDb = (x, a, b) => {
  let e = 0;
  let n = 0;
  for (let i = Math.max(0, a); i < Math.min(x.length, b); i++) {
    e += x[i] * x[i];
    n++;
  }
  return n ? 10 * Math.log10(e / n + 1e-12) : -Infinity;
};

/**
 * expect: { width, height, fps, seconds, parts: [{ kind, scene?, outStart, ms, from? }],
 *           scenes: [{ file }], lines: [{ beat, file, at }], speechAt: [{ scene, seconds, out }],
 *           captionBand: [top, bottom] (fractions of the height where captions are drawn) }
 */
export function validateExport(file, expect) {
  const errors = [];
  const measured = {};
  const add = (check, message) => errors.push({ check, message });
  // ---- format
  const p = probe(file);
  measured.format = p;
  const codecs = spawnSync(
    ffprobe(),
    ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file],
    {
      encoding: 'utf8',
    },
  )
    .stdout.trim()
    .split(/\r?\n/);
  if (!codecs.includes('h264')) add('format', `video codec ${codecs.join(', ')}, expected h264`);
  if (!codecs.includes('aac')) add('format', 'no AAC audio stream');
  if (p.width !== expect.width || p.height !== expect.height)
    add('format', `${p.width}x${p.height}, expected ${expect.width}x${expect.height}`);
  if (Math.abs(p.fps - expect.fps) > 0.05)
    add('format', `${p.fps.toFixed(2)} fps, expected ${expect.fps}`);
  if (Math.abs(p.seconds - expect.seconds) > 0.2)
    add('format', `${p.seconds.toFixed(2)} s, expected ${expect.seconds.toFixed(2)} s`);
  // ---- frames
  measured.frames = [];
  for (const part of expect.parts) {
    // A dip to black is black in its middle: look early in it instead.
    const at = part.style === 'dip' ? 0.15 : 0.5;
    const t = (part.outStart + part.ms * at) / 1000;
    const g = grab(file, t);
    const s = stats(g);
    const row = {
      kind: part.kind,
      scene: part.scene ?? null,
      at: +t.toFixed(2),
      mean: +s.mean.toFixed(1),
      range: s.range,
    };
    measured.frames.push(row);
    // Title and end cards are dark by design: only a flat (empty) card is wrong.
    if (s.mean < 12 && part.kind !== 'title' && part.kind !== 'end')
      add(
        'frames',
        `${part.kind}${part.scene != null ? ` ${part.scene + 1}` : ''} at ${t.toFixed(2)} s is black`,
      );
    else if (s.range < 10) add('frames', `${part.kind} at ${t.toFixed(2)} s is one flat colour`);
    if (part.kind === 'scene') {
      // The same moment in the rendered clip: the edit must show it full-frame.
      const local = (part.from + part.ms / 2) / 1000;
      const ref = grab(expect.scenes[part.scene].file, local);
      const top = diff(g, ref, 0, Math.round(GRAB_H * 0.75));
      row.matchTop = +top.toFixed(1);
      if (top > 14)
        add(
          'full-bleed',
          `scene ${part.scene + 1} at ${t.toFixed(2)} s differs from its clip (${top.toFixed(1)}/255): padding, zoom or effects?`,
        );
    }
  }
  // ---- captions: the bottom of the frame changes while someone speaks
  measured.captions = [];
  for (const s of expect.speechAt) {
    const g = grab(file, s.out);
    const ref = grab(expect.scenes[s.scene].file, s.seconds);
    const [b0, b1] = expect.captionBand ?? [0.78, 1];
    const bottom = diff(g, ref, Math.round(GRAB_H * b0), Math.round(GRAB_H * b1));
    measured.captions.push({ scene: s.scene, at: +s.out.toFixed(2), bottom: +bottom.toFixed(1) });
    if (bottom < 6)
      add('captions', `no caption drawn at ${s.out.toFixed(2)} s (scene ${s.scene + 1})`);
  }
  // ---- sound
  const mix = sound(file);
  const title = expect.parts.find((x) => x.kind === 'title');
  if (title) {
    const db = rmsDb(
      mix,
      Math.round((title.outStart / 1000 + 0.5) * 8000),
      Math.round(((title.outStart + title.ms) / 1000 - 0.2) * 8000),
    );
    measured.titleMusicDb = +db.toFixed(1);
    if (db < -50) add('music', `nothing heard under the title card (${db.toFixed(1)} dB)`);
  }
  measured.lines = [];
  for (const l of expect.lines) {
    const hit = locate(sound(l.file), mix, l.at, 0.3);
    const row = {
      beat: l.beat,
      expected: +l.at.toFixed(3),
      found: hit ? +hit.at.toFixed(3) : null,
      score: hit ? +hit.score.toFixed(2) : null,
    };
    measured.lines.push(row);
    if (!hit || hit.score < 0.35)
      add('dialogue', `${l.beat} not found in the exported sound (score ${row.score})`);
    else if (Math.abs(hit.at - l.at) > 0.06)
      add(
        'dialogue',
        `${l.beat} heard at ${hit.at.toFixed(3)} s, the edit puts it at ${l.at.toFixed(3)} s`,
      );
  }
  return { ok: !errors.length, errors, measured };
}
