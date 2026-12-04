/**
 * Original procedural sound effects and music loops, synthesised in plain
 * JavaScript (seeded, so every build is byte-identical) and written as 16-bit
 * WAV files. They are saved to the library as shared.sfx.* and shared.music.*.
 */
import { writeFileSync } from 'node:fs';

export const SR = 44100;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const buf = (sec) => new Float32Array(Math.round(sec * SR));
const midi = (n) => 440 * 2 ** ((n - 69) / 12);

/** Add a voice: f(t) is the waveform value at time t (s), env(t) its envelope. */
function add(b, t0, dur, f, env) {
  const i0 = Math.round(t0 * SR);
  const n = Math.min(Math.round(dur * SR), b.length - i0);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    b[i0 + i] += f(t) * env(t);
  }
}

const decay =
  (k, attack = 0.004) =>
  (t) =>
    Math.min(1, t / attack) * Math.exp(-k * t);

function noise(seed, colour = 'white') {
  const r = rng(seed);
  let last = 0;
  return () => {
    const w = r() * 2 - 1;
    if (colour === 'brown') {
      last = (last + 0.02 * w) / 1.02;
      return last * 3.5;
    }
    if (colour === 'pink') {
      last = 0.9 * last + 0.1 * w;
      return last * 2.5;
    }
    return w;
  };
}

/** One-pole low-pass / high-pass filters, in place. */
function lowpass(b, hz) {
  const a = 1 - Math.exp((-2 * Math.PI * hz) / SR);
  let y = 0;
  for (let i = 0; i < b.length; i++) b[i] = y += a * (b[i] - y);
  return b;
}
function highpass(b, hz) {
  const a = Math.exp((-2 * Math.PI * hz) / SR);
  let y = 0;
  let x0 = 0;
  for (let i = 0; i < b.length; i++) {
    const x = b[i];
    y = a * (y + x - x0);
    x0 = x;
    b[i] = y;
  }
  return b;
}

function normalize(b, peak = 0.89) {
  let m = 0;
  for (const v of b) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < b.length; i++) b[i] *= peak / m;
  return b;
}

// ----------------------------------------------------------------- sound effects
const pluck = (b, t0, f, amp, k = 3, dur = 1.5) =>
  add(
    b,
    t0,
    dur,
    (t) => amp * (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t)),
    decay(k),
  );

export const SFX = {
  'footstep-grass': {
    desc: 'Soft step on grass or dirt',
    make: (seed) => {
      const b = buf(0.18);
      const n = noise(seed, 'brown');
      add(b, 0, 0.18, n, decay(28, 0.006));
      return lowpass(b, 1100);
    },
  },
  'footstep-stone': {
    desc: 'Hard step on stone or wood',
    make: (seed) => {
      const b = buf(0.14);
      const n = noise(seed, 'pink');
      add(b, 0, 0.14, n, decay(45, 0.002));
      add(b, 0, 0.1, (t) => 0.5 * Math.sin(2 * Math.PI * 140 * t), decay(50));
      return highpass(lowpass(b, 3500), 200);
    },
  },
  whoosh: {
    desc: 'Swing or fast movement',
    make: (seed) => {
      const b = buf(0.5);
      const n = noise(seed, 'pink');
      add(b, 0, 0.5, n, (t) => Math.sin((Math.PI * t) / 0.5) ** 2);
      return highpass(lowpass(b, 2400), 300);
    },
  },
  impact: {
    desc: 'Heavy hit or landing',
    make: (seed) => {
      const b = buf(0.6);
      add(b, 0, 0.6, (t) => Math.sin(2 * Math.PI * (40 + 80 * Math.exp(-18 * t)) * t), decay(7));
      add(b, 0, 0.2, noise(seed), decay(30));
      return lowpass(b, 2500);
    },
  },
  click: {
    desc: 'UI click or button',
    make: () => {
      const b = buf(0.05);
      add(b, 0, 0.05, (t) => Math.sin(2 * Math.PI * 2200 * t), decay(120, 0.0005));
      return b;
    },
  },
  chime: {
    desc: 'Success or reward chime',
    make: () => {
      const b = buf(1.4);
      pluck(b, 0, midi(84), 0.5, 4);
      pluck(b, 0.09, midi(88), 0.4, 4);
      pluck(b, 0.18, midi(91), 0.35, 3.5);
      return b;
    },
  },
  magic: {
    desc: 'Spell or sparkle shimmer',
    make: (seed) => {
      const b = buf(1.2);
      add(
        b,
        0,
        1.2,
        (t) =>
          Math.sin(2 * Math.PI * (500 * t + 450 * t * t)) *
          (0.6 + 0.4 * Math.sin(2 * Math.PI * 13 * t)),
        (t) => Math.min(1, t / 0.08) * Math.exp(-2.2 * t),
      );
      const r = rng(seed);
      for (let i = 0; i < 9; i++)
        pluck(b, 0.05 + i * 0.1, midi(84 + Math.floor(r() * 12)), 0.15, 8, 0.4);
      return b;
    },
  },
  'stylized-shot': {
    desc: 'Cartoon blaster shot (not a real weapon recording)',
    make: (seed) => {
      const b = buf(0.45);
      add(
        b,
        0,
        0.45,
        (t) => Math.sin(2 * Math.PI * (900 * Math.exp(-9 * t) + 120) * t),
        decay(9, 0.001),
      );
      add(b, 0, 0.12, noise(seed), decay(40, 0.001));
      return lowpass(b, 6000);
    },
  },
  'block-place': {
    desc: 'Placing a block',
    make: (seed) => {
      const b = buf(0.25);
      add(b, 0, 0.25, (t) => Math.sin(2 * Math.PI * 170 * t), decay(26));
      add(b, 0, 0.08, noise(seed, 'pink'), decay(60));
      return lowpass(b, 2200);
    },
  },
  'block-break': {
    desc: 'Breaking a block (crunch)',
    make: (seed) => {
      const b = buf(0.4);
      const n = noise(seed);
      for (let k = 0; k < 4; k++) add(b, k * 0.045, 0.2, n, decay(35, 0.001));
      return highpass(lowpass(b, 2600), 150);
    },
  },
  pop: {
    desc: 'Pick-up or appear pop',
    make: () => {
      const b = buf(0.2);
      add(b, 0, 0.2, (t) => Math.sin(2 * Math.PI * (300 + 1400 * t) * t), decay(18, 0.002));
      return b;
    },
  },
};

// ----------------------------------------------------------------- music loops
/** Chords as MIDI notes; each loop is 4 bars of 4 beats. */
export const MUSIC = {
  'calm-loop': {
    desc: 'Calm, friendly loop for exploring and talking',
    bpm: 84,
    chords: [
      [60, 64, 67, 71],
      [57, 60, 64, 67],
      [53, 57, 60, 64],
      [55, 59, 62, 65],
    ],
    drums: false,
    arp: [0, 2, 1, 3, 2, 1, 3, 2],
  },
  'adventure-loop': {
    desc: 'Upbeat loop for action and travel',
    bpm: 118,
    chords: [
      [57, 60, 64],
      [53, 57, 60],
      [48, 52, 55],
      [55, 59, 62],
    ],
    drums: true,
    arp: [0, 1, 2, 1, 0, 1, 2, 1],
  },
  'tension-loop': {
    desc: 'Low, pulsing loop for suspense',
    bpm: 96,
    chords: [
      [45, 48, 52],
      [45, 48, 53],
      [44, 47, 52],
      [45, 48, 51],
    ],
    drums: 'pulse',
    arp: [0, 0, 1, 0, 0, 2, 0, 1],
  },
};

function music(spec, seed) {
  const beat = 60 / spec.bpm;
  const bar = beat * 4;
  const b = buf(bar * 4);
  const hats = noise(seed);
  spec.chords.forEach((ch, ci) => {
    const t0 = ci * bar;
    // Pad: soft detuned sines under the whole bar.
    for (const n of ch)
      for (const det of [-0.12, 0.12])
        add(
          b,
          t0,
          bar,
          (t) => 0.07 * Math.sin(2 * Math.PI * midi(n + det) * t),
          (t) => Math.min(1, t / 0.4) * Math.min(1, (bar - t) / 0.3),
        );
    // Bass on beats 1 and 3.
    for (const k of [0, 2])
      add(
        b,
        t0 + k * beat,
        beat * 1.8,
        (t) => 0.22 * Math.sin(2 * Math.PI * midi(ch[0] - 12) * t),
        decay(2.2, 0.01),
      );
    // Eighth-note arpeggio an octave up.
    spec.arp.forEach((idx, k) =>
      pluck(b, t0 + (k * beat) / 2, midi(ch[idx % ch.length] + 12), 0.09, 6, 0.6),
    );
    if (spec.drums === true)
      for (let k = 0; k < 4; k++) {
        const tb = t0 + k * beat;
        add(
          b,
          tb,
          0.35,
          (t) => 0.5 * Math.sin(2 * Math.PI * (45 + 90 * Math.exp(-25 * t)) * t),
          decay(9),
        );
        add(b, tb + beat / 2, 0.06, hats, decay(70, 0.001));
        if (k % 2) add(b, tb, 0.2, hats, decay(22, 0.001));
      }
    if (spec.drums === 'pulse')
      for (let k = 0; k < 8; k++)
        add(
          b,
          t0 + (k * beat) / 2,
          0.3,
          (t) => 0.3 * Math.sin(2 * Math.PI * 50 * t),
          decay(10, 0.01),
        );
  });
  // Notes are cut at the loop end (the pad fades out), so the file loops without a click.
  return { samples: b, seconds: bar * 4, bars: 4 };
}

export function makeSfx(name, seed = 7) {
  return normalize(SFX[name].make(seed), 0.89);
}
export function makeMusic(name, seed = 7) {
  const m = music(MUSIC[name], seed);
  normalize(m.samples, 0.7);
  return m;
}

/** 16-bit mono PCM WAV. */
export function wavBytes(samples) {
  const n = samples.length;
  const out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + n * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(SR, 24);
  out.writeUInt32LE(SR * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++)
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return out;
}

export const writeWav = (path, samples) => writeFileSync(path, wavBytes(samples));
