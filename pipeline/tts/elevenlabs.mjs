/**
 * ElevenLabs text-to-speech with character timestamps. PAID: every call to
 * elevenSpeak bills the account. narrate.mjs calls it only with
 * `--provider elevenlabs`; the story engine only when ElevenLabs is enabled
 * in ~/.screenflow/voice.json (pipeline/story/voice/config.mjs).
 *
 * Key: ELEVENLABS_API_KEY, or ~/.screenflow/elevenlabs.key.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { wordsFromChars } from './wav.mjs';

export const ELEVEN_RATE = 24000;
const API = 'https://api.elevenlabs.io/v1';

export function elevenKeyPath() {
  return join(process.env.SCREENFLOW_HOME || join(homedir(), '.screenflow'), 'elevenlabs.key');
}

export function elevenApiKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY.trim();
  const f = elevenKeyPath();
  if (existsSync(f)) return readFileSync(f, 'utf8').trim();
  throw new Error(
    'No ElevenLabs API key: set ELEVENLABS_API_KEY or create ~/.screenflow/elevenlabs.key',
  );
}

export const elevenHasKey = () => {
  try {
    return Boolean(elevenApiKey());
  } catch {
    return false;
  }
};

/** Voice id for a name or id (listing voices is free, but it needs the key). */
export async function elevenVoiceId(nameOrId, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${API}/voices`, { headers: { 'xi-api-key': elevenApiKey() } });
  if (!res.ok) throw new Error(`ElevenLabs voices: ${res.status} ${await res.text()}`);
  const { voices } = await res.json();
  if (!voices?.length) throw new Error('No voices available on this ElevenLabs account');
  const v = nameOrId
    ? voices.find(
        (x) => x.voice_id === nameOrId || x.name.toLowerCase().startsWith(nameOrId.toLowerCase()),
      )
    : voices[0];
  if (!v)
    throw new Error(
      `Voice "${nameOrId}" not found. Available: ${voices.map((x) => x.name).join(', ')}`,
    );
  return v.voice_id;
}

/**
 * One line -> { pcm: Int16Array @ 24 kHz, sampleRate, words: [{text,start,end}] ms }.
 * settings: { speed, stability, similarity, style, model, language }.
 */
export async function elevenSpeak(text, voiceId, settings = {}, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(
    `${API}/text-to-speech/${voiceId}/with-timestamps?output_format=pcm_${ELEVEN_RATE}`,
    {
      method: 'POST',
      headers: { 'xi-api-key': elevenApiKey(), 'content-type': 'application/json' },
      body: JSON.stringify({
        text,
        model_id: settings.model ?? 'eleven_multilingual_v2',
        ...(settings.language ? { language_code: settings.language.split('-')[0] } : {}),
        voice_settings: {
          stability: settings.stability ?? 0.5,
          similarity_boost: settings.similarity ?? 0.8,
          style: settings.style ?? 0.15,
          use_speaker_boost: true,
          speed: settings.speed ?? 1,
        },
      }),
    },
  );
  if (!res.ok) throw new Error(`ElevenLabs TTS: ${res.status} ${await res.text()}`);
  const j = await res.json();
  const buf = Buffer.from(j.audio_base64, 'base64');
  const pcm = new Int16Array(Math.floor(buf.length / 2));
  for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(i * 2);
  const a = j.alignment ?? j.normalized_alignment;
  return {
    pcm,
    sampleRate: ELEVEN_RATE,
    words: a
      ? wordsFromChars(a.characters, a.character_start_times_seconds, a.character_end_times_seconds)
      : null,
  };
}
