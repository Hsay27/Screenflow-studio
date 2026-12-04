/**
 * What gets delivered and how hard Blender works for it.
 *
 * Delivery (what you upload): long-form 1920x1080 16:9 at 30 fps, Shorts
 * 1080x1920 9:16 at 60 fps, both H.264 + AAC MP4. Previews are exported at
 * 720p, finals at 1080p, always at the delivery frame rate.
 *
 * Quality presets (how the frames are rendered):
 *   draft     EEVEE, small, 4 samples, every 2nd frame (long) / 4th (Shorts):
 *             minutes, for checking story, timing, framing and sound
 *   standard  EEVEE 1280x720 (720x1280), 16 samples, every frame
 *   high      this PC's final profile (pnpm story:hardware) at full delivery
 *             size, every frame
 *
 * Job settings (per episode, from `produce add` flags over
 * ~/.screenflow/production/settings.json over these defaults):
 *   minutes [6, 8]   long-form length target (checked, never padded)
 *   shorts [3, 5]    how many Shorts, when enough good moments exist
 *   shortSeconds [20, 60]
 *   preview 'draft'  quality of the preview pass
 *   final 'high'     quality of the final pass (after the previews pass checks)
 *   review false     true: stop after the previews until `produce approve`
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { renderProfile } from '../assets.mjs';

export const SF_HOME = process.env.SCREENFLOW_HOME || join(homedir(), '.screenflow');
export const PRODUCTION_HOME = process.env.SCREENFLOW_PRODUCTION || join(SF_HOME, 'production');

export const DELIVERY = {
  long: { aspect: '16:9', width: 1920, height: 1080, fps: 30 },
  short: { aspect: '9:16', width: 1080, height: 1920, fps: 60 },
};

export const QUALITIES = ['draft', 'standard', 'high'];

export const DEFAULT_SETTINGS = {
  minutes: [6, 8],
  shorts: [3, 5],
  shortSeconds: [20, 60],
  preview: 'draft',
  final: 'high',
  review: false,
};

/** Production defaults: ~/.screenflow/production/settings.json over the built-in ones. */
export function loadSettings(file = join(PRODUCTION_HOME, 'settings.json')) {
  const mine = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return { ...DEFAULT_SETTINGS, ...mine };
}

/** "6-8" -> [6, 8]; "7" -> [7, 7]; [a, b] stays. */
export function parseRange(v, name = 'range') {
  if (Array.isArray(v)) return v.map(Number);
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:[-–]\s*(\d+(?:\.\d+)?))?\s*$/.exec(String(v));
  if (!m) throw new Error(`${name}: "${v}" is not a number or a range like 6-8`);
  const a = Number(m[1]);
  const b = m[2] != null ? Number(m[2]) : a;
  if (b < a) throw new Error(`${name}: ${v} (the second number must not be smaller)`);
  return [a, b];
}

/**
 * Render settings for a quality and a format ('long' | 'short').
 * -> { render: { engine, width, height, fps, samples, ... }, step, exportResolution }
 */
export function renderFor(quality, kind, profile = renderProfile()) {
  if (!QUALITIES.includes(quality))
    throw new Error(`quality "${quality}": use ${QUALITIES.join(', ')}`);
  const d = DELIVERY[kind];
  const portrait = d.height > d.width;
  const size = (w, h) => (portrait ? { width: h, height: w } : { width: w, height: h });
  const threads = profile.threads;
  if (quality === 'draft')
    return {
      render: { engine: 'EEVEE', ...size(640, 360), fps: d.fps, samples: 4, threads },
      step: kind === 'short' ? 4 : 2,
      exportResolution: '720p',
    };
  if (quality === 'standard')
    return {
      render: { engine: 'EEVEE', ...size(1280, 720), fps: d.fps, samples: 16, threads },
      step: 1,
      exportResolution: '720p',
    };
  const f = profile.final;
  return {
    render: { ...f, ...size(1920, 1080), fps: d.fps, threads },
    step: 1,
    exportResolution: '1080p',
  };
}
