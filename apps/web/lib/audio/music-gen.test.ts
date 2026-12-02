import { describe, expect, it } from 'vitest';
import { MUSIC_MOODS, composeTrack } from './music-gen';

describe('composeTrack', () => {
  it('composes every mood to the requested length with beats at the tempo', () => {
    for (const m of MUSIC_MOODS) {
      const t = composeTrack(m.id, 30, 3);
      expect(t.events.length).toBeGreaterThan(20);
      expect(Math.max(...t.events.map((e) => e.t))).toBeLessThan(30);
      expect(t.beats[1]! - t.beats[0]!).toBeCloseTo(60 / m.bpm, 6);
      expect(t.events.every((e) => e.vel > 0 && e.vel <= 1 && e.dur > 0)).toBe(true);
    }
  });

  it('is deterministic per seed and varies between seeds', () => {
    const a = JSON.stringify(composeTrack('lofi', 20, 1));
    expect(JSON.stringify(composeTrack('lofi', 20, 1))).toBe(a);
    expect(JSON.stringify(composeTrack('lofi', 20, 2))).not.toBe(a);
  });

  it('has drums in beat moods and none in the cinematic intro', () => {
    expect(composeTrack('hiphop', 10).events.some((e) => e.note === 'snare')).toBe(true);
    expect(composeTrack('cinematic', 10).events.some((e) => e.note === 'snare')).toBe(false);
  });

  it('ambient bed has no melody or rhythm, and corporate no plucky arpeggio', () => {
    const amb = composeTrack('ambient', 40, 3);
    expect(amb.events.length).toBeGreaterThan(0);
    expect(amb.events.every((e) => e.voice === 'pad' || e.voice === 'bass')).toBe(true);
    const corp = composeTrack('corporate', 40, 3);
    expect(corp.events.some((e) => e.voice === 'pluck')).toBe(false);
    expect(corp.events.filter((e) => e.note === 'snare')).toHaveLength(0);
  });
});
