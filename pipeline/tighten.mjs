#!/usr/bin/env node
/**
 * Removes awkward silent gaps from an edit: wherever the voiceover is silent
 * AND nothing important happens on screen (no click, no scene change), the
 * video is cut. Clicks/scene changes inside a gap keep ~0.7s before / 0.9s
 * after them; 0.25s of breathing room stays next to speech; a short tail is
 * kept for the outro fade.
 *
 *   node tighten.mjs <base-script.json> <base-run.captions.json> <events.json> > tight.json
 */
import { readFileSync } from 'node:fs';

const [scriptPath, runPath, eventsPath] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
const run = JSON.parse(readFileSync(runPath, 'utf8'));
const events = JSON.parse(readFileSync(eventsPath, 'utf8'));
const SCENE_CHANGES = script.sceneChangesSourceMs ?? [];
const PAD = 250;
const BEFORE = 700;
const AFTER = 900;
const MIN_CUT = 500;
const TAIL = 1200;

const D = script.outputDurationMs;
const clips = script.clips.map(([s, e, o]) => ({ s, e, o }));
const srcToOut = (t) => {
  for (const c of clips) if (t >= c.s && t <= c.e) return c.o + (t - c.s);
  return null;
};

// Important moments on the output timeline.
const moments = [
  ...events.clicks
    .filter((c) => c.phase === 'down' && c.y >= 0 && c.y <= 1 && c.x >= 0 && c.x <= 1)
    .map((c) => c.t),
  ...SCENE_CHANGES,
]
  .map(srcToOut)
  .filter((t) => t !== null)
  .sort((a, b) => a - b);

// Silent gaps between voiceover segments (+ the tail after the last line).
const segs = run.segments;
const gaps = [];
for (let i = 0; i < segs.length - 1; i++) gaps.push([segs[i].end, segs[i + 1].start]);
gaps.push([segs[segs.length - 1].end + TAIL, D + PAD]);

const removals = [];
for (const [a, b] of gaps) {
  let pieces = [[a + PAD, b - PAD]];
  for (const m of moments) {
    const keep = [m - BEFORE, m + AFTER];
    pieces = pieces.flatMap(([x, y]) => {
      if (keep[1] <= x || keep[0] >= y) return [[x, y]];
      const out = [];
      if (keep[0] > x) out.push([x, keep[0]]);
      if (keep[1] < y) out.push([keep[1], y]);
      return out;
    });
  }
  for (const [x, y] of pieces)
    if (y - x >= MIN_CUT) removals.push([Math.round(x), Math.round(Math.min(y, D))]);
}

// Snap cut edges to nearby clip boundaries so no sub-0.4s sliver (a visible
// flash) is left between two cuts.
const SNAP = 400;
const bounds = clips.flatMap((c) => [c.o, c.o + (c.e - c.s)]);
const quiet = (x, y) => !moments.some((m) => m > x && m < y);
for (const r of removals) {
  for (const b of bounds) {
    if (b > r[1] && b - r[1] <= SNAP && quiet(r[1], b)) r[1] = b;
    if (b < r[0] && r[0] - b <= SNAP && quiet(b, r[0])) r[0] = b;
  }
}

// Apply output-range removals to the clip list.
let cur = clips.map((c) => ({ s: c.s, e: c.e }));
for (const [x, y] of [...removals].sort((p, q) => q[0] - p[0])) {
  let acc = 0;
  const next = [];
  for (const c of cur) {
    const len = c.e - c.s;
    const cs = acc;
    const ce = acc + len;
    acc = ce;
    if (y <= cs || x >= ce) {
      next.push(c);
      continue;
    }
    if (x - cs >= 1) next.push({ s: c.s, e: c.s + (x - cs) });
    if (ce - y >= 1) next.push({ s: c.e - (ce - y), e: c.e });
  }
  cur = next.filter((c) => c.e - c.s >= 50);
}
const removedBefore = (t) =>
  removals.reduce((n, [x, y]) => n + (y <= t ? y - x : x < t ? t - x : 0), 0);
let acc = 0;
const newClips = cur.map((c) => {
  const r = [Math.round(c.s), Math.round(c.e), acc];
  acc += c.e - c.s;
  return r;
});
const newD = Math.round(acc);
const segments = script.segments.map((seg, i) => {
  const start = Math.round(segs[i].start - removedBefore(segs[i].start));
  return { ...seg, start, maxEnd: start + (seg.maxEnd - seg.start) };
});

const removed = removals.reduce((n, [x, y]) => n + y - x, 0);
console.error(
  `removed ${removals.length} silent gap(s), ${(removed / 1000).toFixed(1)}s total: ${removals.map(([x, y]) => `${(x / 1000).toFixed(1)}–${(y / 1000).toFixed(1)}s`).join(', ')}\n` +
    `duration ${(D / 1000).toFixed(1)}s → ${(newD / 1000).toFixed(1)}s`,
);
process.stdout.write(
  JSON.stringify(
    {
      ...script,
      outputDurationMs: newD,
      clips: newClips,
      segments,
      tightenedFrom: { removals, baseDurationMs: D },
    },
    null,
    2,
  ),
);
