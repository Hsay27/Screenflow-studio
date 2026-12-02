/**
 * Royalty-free music, composed and rendered locally — nothing downloaded,
 * nothing licensed. Five moods creators use under talking/tutorial videos.
 *
 * `composeTrack` (pure) decides the notes; `renderTrack` (browser) synthesizes
 * them with an OfflineAudioContext into a WAV the editor uses as music.
 */
export type MusicMood = 'ambient' | 'lofi' | 'upbeat' | 'corporate' | 'cinematic' | 'hiphop';

export const MUSIC_MOODS: { id: MusicMood; label: string; bpm: number; description: string }[] = [
  {
    id: 'ambient',
    label: 'Soft ambient bed',
    bpm: 68,
    description:
      'Pads only, no melody or drums — sits under a voiceover (product demos, explainers)',
  },
  {
    id: 'lofi',
    label: 'Lo-fi chill',
    bpm: 82,
    description: 'Warm keys, soft drums — talking heads, vlogs',
  },
  {
    id: 'upbeat',
    label: 'Upbeat pop',
    bpm: 118,
    description: 'Bright and energetic — reels, launches',
  },
  {
    id: 'corporate',
    label: 'Clean corporate',
    bpm: 100,
    description: 'Gentle keys and a light pulse — SaaS demos, tutorials',
  },
  {
    id: 'cinematic',
    label: 'Cinematic',
    bpm: 70,
    description: 'Slow pads and swells — stories, brand videos',
  },
  {
    id: 'hiphop',
    label: 'Hip-hop beat',
    bpm: 90,
    description: 'Boom-bap groove — edgy creator content',
  },
];

export interface NoteEvent {
  /** Seconds. */
  t: number;
  dur: number;
  /** MIDI note, or a drum name. */
  note: number | 'kick' | 'snare' | 'hat';
  vel: number;
  voice: 'pad' | 'keys' | 'pluck' | 'bass' | 'drum';
}

export interface ComposedTrack {
  mood: MusicMood;
  bpm: number;
  seconds: number;
  /** Beat times (s) — handy for cutting on the beat. */
  beats: number[];
  events: NoteEvent[];
}

const PROGRESSIONS: Record<MusicMood, number[][]> = {
  // Chords as semitone offsets from the key root (4 chords, one per bar).
  ambient: [
    [0, 7, 14, 16],
    [5, 12, 16, 21],
    [9, 16, 19, 24],
    [7, 14, 17, 23],
  ],
  lofi: [
    [2, 5, 9, 12],
    [7, 11, 14, 17],
    [0, 4, 7, 11],
    [9, 12, 16, 19],
  ],
  upbeat: [
    [0, 4, 7],
    [7, 11, 14],
    [9, 12, 16],
    [5, 9, 12],
  ],
  corporate: [
    [0, 4, 7, 11],
    [5, 9, 12, 16],
    [9, 12, 16, 19],
    [7, 11, 14, 17],
  ],
  cinematic: [
    [0, 3, 7],
    [8, 12, 15],
    [3, 7, 10],
    [10, 14, 17],
  ],
  hiphop: [
    [0, 3, 7, 10],
    [5, 8, 12, 15],
    [3, 7, 10, 14],
    [7, 10, 14, 17],
  ],
};

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 10000) / 10000;
  };
}

export function composeTrack(mood: MusicMood, seconds: number, seed = 1): ComposedTrack {
  const spec = MUSIC_MOODS.find((m) => m.id === mood)!;
  const bpm = spec.bpm;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const r = rng(seed * 7919 + mood.length);
  const root = 48 + Math.floor(r() * 7); // C3..F#3
  const prog = PROGRESSIONS[mood];
  const events: NoteEvent[] = [];
  const beats: number[] = [];
  const bars = Math.ceil(seconds / bar) + 1;
  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    const chord = prog[b % prog.length]!.map((x) => root + x);
    const intro = b === 0;
    for (let k = 0; k < 4; k++) beats.push(t0 + k * beat);
    if (mood === 'ambient') {
      // One chord every 2 bars, slow swell; a low sustained root. No melody, no rhythm.
      if (b % 2 === 0) {
        const c = prog[(b / 2) % prog.length]!.map((x) => root + x);
        c.forEach((n) =>
          events.push({ t: t0, dur: bar * 2.1, note: n + 12, vel: 0.15, voice: 'pad' }),
        );
        events.push({ t: t0, dur: bar * 2, note: c[0]! - 12, vel: 0.16, voice: 'bass' });
      }
      continue;
    }
    // Harmony
    if (mood === 'cinematic' || mood === 'lofi')
      chord.forEach((n) =>
        events.push({
          t: t0,
          dur: bar * 1.02,
          note: n + 12,
          vel: mood === 'cinematic' ? 0.22 : 0.16,
          voice: mood === 'cinematic' ? 'pad' : 'keys',
        }),
      );
    if (mood === 'upbeat' || mood === 'hiphop')
      chord.forEach((n) =>
        events.push({ t: t0, dur: bar * 0.95, note: n + 12, vel: 0.1, voice: 'pad' }),
      );
    if (mood === 'upbeat') {
      // Arpeggio / plucks on 8ths
      for (let i = 0; i < 8; i++) {
        const n = chord[i % chord.length]! + 24;
        events.push({
          t: t0 + i * (beat / 2),
          dur: beat * 0.45,
          note: n,
          vel: 0.13 + r() * 0.04,
          voice: 'pluck',
        });
      }
    }
    if (mood === 'corporate') {
      // Warm pad + soft keys on quarter notes in a low register (no plucky 8th-note arpeggio
      // — it fights the voiceover and gets repetitive).
      chord.forEach((n) =>
        events.push({ t: t0, dur: bar * 1.02, note: n + 12, vel: 0.08, voice: 'pad' }),
      );
      for (let i = 0; i < 4; i++)
        events.push({
          t: t0 + i * beat,
          dur: beat * 0.9,
          note: chord[i % chord.length]! + 12,
          vel: 0.07 + r() * 0.02,
          voice: 'keys',
        });
    }
    if (mood === 'lofi' && b % 2 === 1)
      for (let i = 0; i < 3; i++)
        events.push({
          t: t0 + beat * (1.5 + i),
          dur: beat * 0.8,
          note: chord[(i + 1) % chord.length]! + 24,
          vel: 0.08,
          voice: 'keys',
        });
    // Bass
    const bassNote = chord[0]! - 12;
    if (mood !== 'cinematic')
      for (const k of mood === 'hiphop'
        ? [0, 1.75, 2.5]
        : mood === 'upbeat'
          ? [0, 1, 2, 3]
          : [0, 2, 2.75])
        events.push({
          t: t0 + k * beat,
          dur: beat * 0.8,
          note: bassNote,
          vel: 0.32,
          voice: 'bass',
        });
    else events.push({ t: t0, dur: bar, note: bassNote, vel: 0.25, voice: 'bass' });
    // Drums (none in the first bar of cinematic / lofi = soft intro)
    if (mood === 'cinematic') {
      if (b % 2 === 1)
        events.push({ t: t0 + beat * 3, dur: 0.3, note: 'kick', vel: 0.35, voice: 'drum' });
      continue;
    }
    if (intro && mood === 'lofi') continue;
    for (let k = 0; k < 4; k++) {
      const t = t0 + k * beat;
      const kick =
        mood === 'upbeat'
          ? true
          : mood === 'corporate'
            ? k === 0 || k === 2
            : k === 0 || (mood === 'hiphop' && k === 2.5);
      if (kick)
        events.push({
          t,
          dur: 0.25,
          note: 'kick',
          vel: mood === 'corporate' ? 0.22 : 0.55,
          voice: 'drum',
        });
      if ((k === 1 || k === 3) && mood !== 'corporate')
        events.push({ t, dur: 0.2, note: 'snare', vel: 0.32, voice: 'drum' });
      const swing = mood === 'lofi' || mood === 'hiphop' ? beat * 0.08 : 0;
      events.push({
        t,
        dur: 0.05,
        note: 'hat',
        vel: mood === 'corporate' ? 0.05 : 0.1,
        voice: 'drum',
      });
      if (mood !== 'corporate')
        events.push({ t: t + beat / 2 + swing, dur: 0.05, note: 'hat', vel: 0.07, voice: 'drum' });
    }
    if (mood === 'hiphop')
      events.push({ t: t0 + beat * 2.5, dur: 0.25, note: 'kick', vel: 0.5, voice: 'drum' });
  }
  return {
    mood,
    bpm,
    seconds,
    beats: beats.filter((t) => t < seconds),
    events: events.filter((e) => e.t < seconds),
  };
}

const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/** Browser only: synthesize a composed track to a 44.1 kHz stereo WAV blob. */
export async function renderTrack(track: ComposedTrack): Promise<Blob> {
  const rate = 44100;
  const ctx = new OfflineAudioContext(2, Math.ceil((track.seconds + 1.5) * rate), rate);
  const master = ctx.createGain();
  master.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  master.connect(comp).connect(ctx.destination);
  const lofiTone = ctx.createBiquadFilter();
  lofiTone.type = 'lowpass';
  lofiTone.frequency.value = track.mood === 'lofi' ? 2200 : 12000;
  lofiTone.connect(master);
  const noise = ctx.createBuffer(1, rate, rate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  const env = (g: GainNode, t: number, a: number, d: number, peak: number, release: number) => {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setTargetAtTime(0, t + Math.max(a, d - release), release / 3);
  };
  for (const e of track.events) {
    const g = ctx.createGain();
    g.connect(lofiTone);
    if (e.voice === 'drum') {
      if (e.note === 'kick') {
        const o = ctx.createOscillator();
        o.frequency.setValueAtTime(140, e.t);
        o.frequency.exponentialRampToValueAtTime(42, e.t + 0.18);
        env(g, e.t, 0.003, 0.22, e.vel, 0.12);
        o.connect(g);
        o.start(e.t);
        o.stop(e.t + 0.4);
      } else {
        const s = ctx.createBufferSource();
        s.buffer = noise;
        const f = ctx.createBiquadFilter();
        f.type = e.note === 'hat' ? 'highpass' : 'bandpass';
        f.frequency.value = e.note === 'hat' ? 7000 : 1800;
        env(g, e.t, 0.002, e.note === 'hat' ? 0.04 : 0.16, e.vel, e.note === 'hat' ? 0.03 : 0.1);
        s.connect(f).connect(g);
        s.start(e.t, Math.random() * 0.5);
        s.stop(e.t + 0.3);
      }
      continue;
    }
    const n = e.note as number;
    const oscs: OscillatorNode[] = [];
    const types: OscillatorType[] =
      e.voice === 'pad'
        ? ['sawtooth', 'sawtooth']
        : e.voice === 'bass'
          ? ['sine', 'triangle']
          : e.voice === 'pluck'
            ? ['triangle', 'square']
            : ['sine', 'triangle'];
    types.forEach((type, i) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = hz(n);
      o.detune.value = e.voice === 'pad' ? (i ? 9 : -9) : i ? 4 : 0;
      oscs.push(o);
    });
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value =
      e.voice === 'pad' ? 900 : e.voice === 'pluck' ? 3200 : e.voice === 'bass' ? 500 : 1800;
    const a = e.voice === 'pad' ? 0.6 : 0.005;
    const rel = e.voice === 'pad' ? 0.8 : e.voice === 'pluck' ? 0.15 : 0.35;
    env(g, e.t, a, e.dur, e.vel * (e.voice === 'pluck' ? 0.6 : 0.5), rel);
    for (const o of oscs) {
      o.connect(tone);
      o.start(e.t);
      o.stop(e.t + e.dur + rel * 2);
    }
    tone.connect(g);
  }
  // Gentle fade in/out.
  master.gain.setValueAtTime(0, 0);
  master.gain.linearRampToValueAtTime(0.8, 1.2);
  master.gain.setValueAtTime(0.8, Math.max(1.2, track.seconds - 1.5));
  master.gain.linearRampToValueAtTime(0, track.seconds + 0.5);
  const buf = await ctx.startRendering();
  return wavBlob(buf);
}

function wavBlob(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels;
  const n = buf.length;
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o: number, s: string) =>
    [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  data.setUint32(4, 36 + n * ch * 2, true);
  w(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, ch, true);
  data.setUint32(24, buf.sampleRate, true);
  data.setUint32(28, buf.sampleRate * ch * 2, true);
  data.setUint16(32, ch * 2, true);
  data.setUint16(34, 16, true);
  w(36, 'data');
  data.setUint32(40, n * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, chans[c]![i]!));
      data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  return new Blob([data.buffer], { type: 'audio/wav' });
}
