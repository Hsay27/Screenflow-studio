/**
 * 16-bit PCM WAV reading and writing, and the small measurements the voice
 * pipeline needs (duration, peak, speech level). Shared by narrate.mjs and
 * pipeline/story/voice.
 */
import { readFileSync, writeFileSync } from 'node:fs';

/** { pcm: Int16Array, sampleRate, channels } from a PCM16 WAV file or buffer. */
export function readWav(fileOrBuffer) {
  const b = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : readFileSync(fileOrBuffer);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('not a WAV file');
  let p = 12;
  let sampleRate = 0;
  let channels = 1;
  let bits = 16;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') {
      channels = b.readUInt16LE(p + 10);
      sampleRate = b.readUInt32LE(p + 12);
      bits = b.readUInt16LE(p + 22);
    } else if (id === 'data') {
      if (bits !== 16) throw new Error(`only 16-bit PCM is supported (got ${bits}-bit)`);
      const n = Math.floor(Math.min(size, b.length - p - 8) / 2);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = b.readInt16LE(p + 8 + i * 2);
      return { pcm, sampleRate, channels };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

/** Bytes of a PCM16 WAV. */
export function wavBuffer(pcm, sampleRate, channels = 1) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0);
  hdr.writeUInt32LE(36 + data.length, 4);
  hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(channels, 22);
  hdr.writeUInt32LE(sampleRate, 24);
  hdr.writeUInt32LE(sampleRate * 2 * channels, 28);
  hdr.writeUInt16LE(2 * channels, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36);
  hdr.writeUInt32LE(data.length, 40);
  return Buffer.concat([hdr, data]);
}

export const writeWav = (file, pcm, sampleRate, channels = 1) =>
  writeFileSync(file, wavBuffer(pcm, sampleRate, channels));

/**
 * Speech measurements: peak (dBFS), active-speech RMS (dBFS, over 50 ms
 * windows louder than -40 dBFS) and where speech starts and ends (ms).
 */
export function speechStats(pcm, sampleRate, { floorDb = -40 } = {}) {
  const win = Math.max(1, Math.round(sampleRate * 0.01));
  const floor = 10 ** (floorDb / 20) * 32768;
  let peak = 0;
  let sum = 0;
  let n = 0;
  let first = -1;
  let last = -1;
  for (let i = 0; i < pcm.length; i += win) {
    let e = 0;
    const end = Math.min(pcm.length, i + win);
    for (let j = i; j < end; j++) {
      const v = pcm[j];
      e += v * v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    const rms = Math.sqrt(e / (end - i));
    if (rms > floor) {
      sum += e;
      n += end - i;
      if (first < 0) first = i;
      last = end;
    }
  }
  const db = (x) => (x > 0 ? 20 * Math.log10(x / 32768) : -Infinity);
  return {
    seconds: pcm.length / sampleRate,
    peakDb: db(peak),
    speechRmsDb: n ? db(Math.sqrt(sum / n)) : -Infinity,
    speechStart: first < 0 ? 0 : (first / sampleRate) * 1000,
    speechEnd: last < 0 ? 0 : (last / sampleRate) * 1000,
  };
}

/**
 * Bring speech to `targetDb` (active-speech RMS) with a peak limiter at
 * `ceilingDb`. Returns a new Int16Array.
 */
export function levelSpeech(pcm, sampleRate, { targetDb = -20, ceilingDb = -1 } = {}) {
  const st = speechStats(pcm, sampleRate);
  if (!Number.isFinite(st.speechRmsDb)) return Int16Array.from(pcm);
  const gain = 10 ** ((targetDb - st.speechRmsDb) / 20);
  const ceil = 32768 * 10 ** (ceilingDb / 20);
  const rel = 1 - Math.exp(-1 / (0.08 * sampleRate));
  const out = new Int16Array(pcm.length);
  let g = 1;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] * gain;
    const need = Math.abs(v) > ceil ? ceil / Math.abs(v) : 1;
    g = Math.min(need, g + (1 - g) * rel);
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * g)));
  }
  return out;
}

/** Characters with start and end times (s) -> words [{text, start, end}] in ms. */
export function wordsFromChars(chars, starts, ends) {
  const words = [];
  let cur = null;
  chars.forEach((c, i) => {
    if (/\s/.test(c)) {
      if (cur) words.push(cur);
      cur = null;
      return;
    }
    if (!cur) cur = { text: '', start: starts[i] * 1000, end: ends[i] * 1000 };
    cur.text += c;
    cur.end = ends[i] * 1000;
  });
  if (cur) words.push(cur);
  return words;
}
