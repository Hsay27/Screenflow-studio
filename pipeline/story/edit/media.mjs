/**
 * FFmpeg preprocessing for what the editor cannot do itself yet:
 * transitions between clips (docs/NOT_DONE.md: only a fade at the very start
 * and end exists). Each transition becomes its own short clip: the last
 * `seconds` of scene A blended with the first `seconds` of scene B (picture
 * with xfade, sound with acrossfade), the same size, frame rate and codecs as
 * the scenes.
 *
 * Also: branding (a channel's name, colours, logo, title and end cards).
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ffprobe, mediaSeconds, run, tool } from '../tools.mjs';
import { XFADE } from './timeline.mjs';

/** Width, height, frame rate and duration of a video (ffprobe). */
export function probe(file) {
  const r = run(ffprobe(), [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_type,width,height,r_frame_rate,sample_rate,channels:format=duration',
    '-of',
    'json',
    file,
  ]);
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const [n, d] = (v?.r_frame_rate ?? '0/1').split('/').map(Number);
  return {
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    fps: d ? n / d : 0,
    seconds: Number(j.format?.duration ?? 0),
    audio: a ? { rate: Number(a.sample_rate), channels: a.channels } : null,
  };
}

/** One transition clip between scene files a and b. Returns its path and length. */
export function makeTransition(a, b, kind, seconds, out) {
  const pa = probe(a);
  const fps = Math.round(pa.fps) || 24;
  const d = seconds.toFixed(3);
  const start = Math.max(0, pa.seconds - seconds).toFixed(3);
  const norm = `fps=${fps},scale=${pa.width}:${pa.height},setsar=1,format=yuv420p,settb=AVTB`;
  run(tool('ffmpeg'), [
    '-y',
    '-loglevel',
    'error',
    '-ss',
    start,
    '-t',
    d,
    '-i',
    a,
    '-ss',
    '0',
    '-t',
    d,
    '-i',
    b,
    '-filter_complex',
    `[0:v]${norm}[va];[1:v]${norm}[vb];[va][vb]xfade=transition=${XFADE[kind] ?? 'fade'}:duration=${d}:offset=0[v];` +
      `[0:a]aresample=48000[aa];[1:a]aresample=48000[ab];[aa][ab]acrossfade=d=${d}[aout]`,
    '-map',
    '[v]',
    '-map',
    '[aout]',
    '-r',
    String(fps),
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-preset',
    'medium',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-t',
    d,
    '-movflags',
    '+faststart',
    out,
  ]);
  return { file: out, seconds: +mediaSeconds(out).toFixed(3) };
}

// ----------------------------------------------------------------- branding
export const DEFAULT_BRAND = {
  channel: 'Story Lab',
  colors: { background: '#0b0b12', accent: '#facc15', text: '#ffffff' },
  /** A square PNG (transparent background works best), or null. */
  logo: null,
  titleSeconds: 3,
  endSeconds: 3.5,
  endCard: { title: 'Thanks for watching', subtitle: 'New episodes every week' },
  /** The channel name in a corner of every scene. */
  watermark: true,
  music: { volume: 0.3, fadeInMs: 800, fadeOutMs: 1500 },
  captions: { preset: 'karaoke', fontSize: 46, position: 'bottom' },
  /** Shorts: caption size, music level, hook length (s), the closing line (or null). */
  shorts: {
    captionSize: 72,
    musicVolume: 0.22,
    hookSeconds: 2.5,
    endText: 'Full episode on the channel',
  },
};

/** The channel's branding: ~/.screenflow/brand.json (or a --brand file, or an object) over the defaults. */
export function loadBrand(
  file = join(process.env.SCREENFLOW_HOME || join(homedir(), '.screenflow'), 'brand.json'),
) {
  const mine =
    file && typeof file === 'object'
      ? file
      : file && existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : {};
  return {
    ...DEFAULT_BRAND,
    ...mine,
    colors: { ...DEFAULT_BRAND.colors, ...(mine.colors ?? {}) },
    endCard: { ...DEFAULT_BRAND.endCard, ...(mine.endCard ?? {}) },
    music: { ...DEFAULT_BRAND.music, ...(mine.music ?? {}) },
    captions: { ...DEFAULT_BRAND.captions, ...(mine.captions ?? {}) },
    shorts: { ...DEFAULT_BRAND.shorts, ...(mine.shorts ?? {}) },
  };
}

/** A simple round logo (accent disc with a dark ring) for tests and brand-less channels. */
export function makeLogo(out, accent = '#facc15') {
  mkdirSync(join(out, '..'), { recursive: true });
  const hex = accent.replace('#', '0x');
  run(tool('ffmpeg'), [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=${hex}:s=256x256,format=rgba`,
    '-vf',
    // Alpha: a disc of radius 120 with a darker ring between 96 and 108.
    "geq=r='if(between(hypot(X-128,Y-128),96,108),30,r(X,Y))':g='if(between(hypot(X-128,Y-128),96,108),30,g(X,Y))':b='if(between(hypot(X-128,Y-128),96,108),40,b(X,Y))':a='if(lt(hypot(X-128,Y-128),120),255,0)'",
    '-frames:v',
    '1',
    out,
  ]);
  return out;
}
