/**
 * Voice settings that belong to the person, not the story:
 * ~/.screenflow/voice.json (never in the repo).
 *
 *   {
 *     "elevenlabs": { "enabled": false, "maxCharactersPerRun": 2000 }
 *   }
 *
 * ElevenLabs is PAID and OFF until "enabled" is true here (or
 * SCREENFLOW_ELEVENLABS=1 for one run). While it is off, a character whose
 * voice is ElevenLabs speaks with its `fallback` voice (local and free), or
 * the check refuses to render. No request of any kind is sent to ElevenLabs
 * while it is off.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { elevenHasKey } from '../../tts/elevenlabs.mjs';
import { SF_HOME } from '../tools.mjs';

export const VOICE_CONFIG = join(SF_HOME, 'voice.json');

export function voiceConfig(file = VOICE_CONFIG) {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e.message}`);
  }
}

/** Is ElevenLabs switched on by the person? (The key alone is not enough.) */
export function elevenEnabled(cfg = voiceConfig(), env = process.env) {
  return env.SCREENFLOW_ELEVENLABS === '1' || cfg.elevenlabs?.enabled === true;
}

/** Why ElevenLabs cannot be used right now, or null when it can. */
export function elevenBlocked(cfg = voiceConfig(), env = process.env, hasKey = elevenHasKey) {
  if (!elevenEnabled(cfg, env))
    return `ElevenLabs is off (paid). Turn it on in ${VOICE_CONFIG}: {"elevenlabs": {"enabled": true}}`;
  if (!hasKey())
    return 'ElevenLabs is on but there is no API key (ELEVENLABS_API_KEY or ~/.screenflow/elevenlabs.key)';
  return null;
}

/** Characters one run may send to ElevenLabs (a spending guard). */
export const elevenBudget = (cfg = voiceConfig()) => cfg.elevenlabs?.maxCharactersPerRun ?? 2000;
