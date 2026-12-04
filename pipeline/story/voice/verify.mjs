/**
 * Dialogue checks on what was actually made: the delivered sound track, the
 * line files and the subtitle cues.
 *
 *   overlap        two lines heard at once (speech intervals closer than 80 ms)
 *   clipped        digital clipping (peak above -0.5 dBFS), a line cut by its
 *                  scene end or by the end of the track, a line with no tail
 *                  (the voice stopped mid-word)
 *   speaker        a line made with another character's voice, a caption
 *                  credited to the wrong speaker, two characters sounding the same
 *   placement      where the line really is in the delivered track (found by
 *                  cross-correlation) differs from the plan by more than 40 ms
 *   subtitle       a cue that starts more than 150 ms away from its first word
 *                  in the delivered track, ends before its last word, or
 *                  overlaps another cue
 *   lipsync        mouth cues running past the line
 *   estimated      lines whose word timings were estimated, not measured
 *
 * verifyDialogue(input) -> { ok, errors: [...], warnings: [...], measured }
 * input: { events: [{ beat, speaker, at, file, meta, sceneEnd }],
 *          expected: { beat: { speaker, identity } }, cues, mix: { pcm, sampleRate } }
 */
import { readWav } from '../../tts/wav.mjs';

const DECIM = 8000; // correlation rate

function decimate(pcm, rate, to = DECIM) {
  const k = rate / to;
  const out = new Float32Array(Math.floor(pcm.length / k));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * k);
    const b = Math.max(a + 1, Math.floor((i + 1) * k));
    let s = 0;
    for (let j = a; j < b; j++) s += pcm[j];
    out[i] = s / (b - a) / 32768;
  }
  return out;
}

/** Offset (s) of `line` inside `mix` near `expect` (s), searching +-`range` s. */
export function locate(line, mix, expect, range = 0.3) {
  const n = line.length;
  const c0 = Math.round((expect - range) * DECIM);
  const c1 = Math.round((expect + range) * DECIM);
  let best = { lag: null, score: -Infinity };
  let le = 0;
  for (let i = 0; i < n; i++) le += line[i] * line[i];
  for (let lag = c0; lag <= c1; lag++) {
    if (lag < 0 || lag + n > mix.length) continue;
    let dot = 0;
    let me = 0;
    for (let i = 0; i < n; i += 2) {
      const m = mix[lag + i];
      dot += line[i] * m;
      me += m * m;
    }
    const score = dot / Math.sqrt(le * me + 1e-12);
    if (score > best.score) best = { lag, score };
  }
  return best.lag == null ? null : { at: best.lag / DECIM, score: best.score };
}

export function verifyDialogue({ events, expected, cues, mix, trackSeconds }) {
  const errors = [];
  const warnings = [];
  const add = (list, check, where, message) => list.push({ check, where, message });
  const measured = {};
  const mixD = mix ? decimate(mix.pcm, mix.sampleRate) : null;
  const ev = [...events].sort((a, b) => a.at - b.at);

  for (const e of ev) {
    const m = e.meta;
    const speech = [e.at + m.speechStart / 1000, e.at + m.speechEnd / 1000];
    e.speech = speech;
    // Clipping and cut-offs.
    if (m.peakDb > -0.5)
      add(errors, 'clipped', e.beat, `${e.beat}: peak ${m.peakDb} dBFS (clipping)`);
    if (e.at + m.seconds > e.sceneEnd + 1e-3)
      add(
        errors,
        'clipped',
        e.beat,
        `${e.beat}: the line runs ${((e.at + m.seconds - e.sceneEnd) * 1000).toFixed(0)} ms past the end of its scene`,
      );
    if (trackSeconds != null && speech[1] > trackSeconds)
      add(errors, 'clipped', e.beat, `${e.beat}: the track ends before the line does`);
    if (m.seconds * 1000 - m.speechEnd < 40)
      add(
        errors,
        'clipped',
        e.beat,
        `${e.beat}: no silence after the last word: the voice may have been cut off`,
      );
    // Speaker.
    const want = expected[e.beat];
    if (!want) add(errors, 'speaker', e.beat, `${e.beat}: audio for a beat that has no line`);
    else {
      if (m.speaker !== want.speaker)
        add(
          errors,
          'speaker',
          e.beat,
          `${e.beat}: made for ${m.speaker}, but the line is ${want.speaker}'s`,
        );
      if (m.identity !== want.identity)
        add(
          errors,
          'speaker',
          e.beat,
          `${e.beat}: voice ${m.identity}, but ${want.speaker} speaks with ${want.identity}`,
        );
    }
    // Mouth shapes stay inside the line.
    const lastCue = m.cues?.at(-1);
    if (lastCue && lastCue.start > m.seconds + 0.02)
      add(errors, 'lipsync', e.beat, `${e.beat}: mouth cues run past the end of the line`);
    if (m.timing === 'estimated')
      add(
        warnings,
        'estimated',
        e.beat,
        `${e.beat}: word timings were estimated (no voice timings, alignment failed or unavailable)`,
      );
    // Where the line really is in the delivered track.
    if (mixD) {
      const { pcm, sampleRate } = readWav(e.file);
      const hit = locate(decimate(pcm, sampleRate), mixD, e.at);
      e.found = hit?.at ?? null;
      measured[e.beat] = hit
        ? { at: +hit.at.toFixed(3), plannedAt: +e.at.toFixed(3), score: +hit.score.toFixed(2) }
        : null;
      if (!hit || hit.score < 0.5)
        add(
          errors,
          'placement',
          e.beat,
          `${e.beat}: the line cannot be found in the delivered track (score ${hit ? hit.score.toFixed(2) : 'none'})`,
        );
      else if (Math.abs(hit.at - e.at) > 0.04)
        add(
          errors,
          'placement',
          e.beat,
          `${e.beat}: heard at ${hit.at.toFixed(3)} s, planned at ${e.at.toFixed(3)} s`,
        );
    }
  }
  // Two lines at once.
  for (let i = 1; i < ev.length; i++) {
    const a = ev[i - 1];
    const b = ev[i];
    if (b.speech[0] < a.speech[1] + 0.08)
      add(
        errors,
        'overlap',
        b.beat,
        `${a.beat} (${a.speaker}) and ${b.beat} (${b.speaker}) are heard at the same time (${((a.speech[1] - b.speech[0]) * 1000).toFixed(0)} ms)`,
      );
  }
  // Characters that sound the same.
  const ids = new Map();
  for (const [beat, w] of Object.entries(expected)) {
    if (!ids.has(w.identity)) ids.set(w.identity, new Set());
    ids.get(w.identity).add(w.speaker);
    void beat;
  }
  for (const [id, who] of ids)
    if (who.size > 1 && id !== 'none')
      add(
        warnings,
        'speaker',
        [...who].join(','),
        `${[...who].join(' and ')} share one voice (${id})`,
      );
  // Subtitles against the speech as delivered.
  const byBeat = new Map(ev.map((e) => [e.beat, e]));
  cues.forEach((c, i) => {
    const e = byBeat.get(c.beat);
    const where = `cue ${i + 1}`;
    if (e && expected[c.beat] && c.speaker !== expected[c.beat].speaker)
      add(
        errors,
        'speaker',
        where,
        `${where} is credited to ${c.speaker}, the line is ${expected[c.beat].speaker}'s`,
      );
    if (i > 0 && c.start < cues[i - 1].end)
      add(errors, 'subtitle', where, `${where} starts before cue ${i} ends`);
    if (c.end < c.words.at(-1).end - 1e-3)
      add(errors, 'subtitle', where, `${where} disappears before "${c.words.at(-1).text}" is said`);
    if (e) {
      // The first word as heard: its time in the line plus where the line really is.
      const shift = (e.found ?? e.at) - e.at;
      const heard = c.words[0].start + shift;
      if (Math.abs(c.start - heard) > 0.15)
        add(
          errors,
          'subtitle',
          where,
          `${where} ("${c.words[0].text}") shows at ${c.start.toFixed(2)} s, the word is heard at ${heard.toFixed(2)} s`,
        );
      if (c.start < e.speech[0] - 0.15 || c.words.at(-1).end > e.speech[1] + 0.15 + shift)
        add(errors, 'subtitle', where, `${where} is outside its line's speech`);
    }
  });
  return { ok: !errors.length, errors, warnings, measured };
}
