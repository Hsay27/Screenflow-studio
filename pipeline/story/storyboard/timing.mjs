/**
 * Durations and the frame schedule.
 *
 *   estimate(sb, catalog)                 fills duration.estimate on beats, shots, scenes and sb.estimates
 *   schedule(sb, catalog, { fps, lines }) -> { scenes: [blender scene spec], seconds }
 *
 * `lines` maps a beat id to measured speech { seconds, file, cues } (Piper +
 * Rhubarb). Without it, speech lengths are estimated from word counts. The
 * scene specs are what blender/engine/director.py executes: positions in
 * metres, times in frames, every choice already made: which clip plays on
 * which layer, where a hand reaches (IK), what a head looks at, when a door
 * swings, who reacts to a hit.
 */
import {
  ACTIONS,
  ANGLES,
  BODY_CAMERAS,
  CAMERA_PRESETS,
  EMOTION_BODY,
  LINE_PAD_SECONDS,
  WORDS_PER_SECOND,
  words,
} from './vocab.mjs';

const HEIGHT = 1.8;
const MIN_ACTION_BEAT = 0.8;
const STOP_SHORT = 1.1; // metres a character stops before another character it walks to
const PROP_SHORT = 0.9; // ... and before a prop it walks to
const WALK = 1.4; // m/s for the short walks an action makes on its own (to a seat, a door, an item)
const G = 9.81;
const HOP = 1.8; // m/s upward as a character steps off a ledge
const LOOK_RANGE = 8; // metres: listeners further away do not turn to the speaker

export const speechEstimate = (text) =>
  text ? words(text) / WORDS_PER_SECOND + LINE_PAD_SECONDS : 0;

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const yawTo = (from, to) => (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI + 90;
const round = (v, k = 3) => Math.round(v * 10 ** k) / 10 ** k;
const r3 = (p) => p.map((v) => round(v));

/**
 * The background sound of a scene: its own `ambience` ("none" for silence),
 * else rain when it rains, crickets at night outdoors, else the environment's.
 */
export function ambienceFor(scene, env) {
  if (scene.ambience === 'none') return null;
  if (scene.ambience) return { id: scene.ambience, volume: 0.18 };
  const w = scene.world ?? {};
  const weather = [].concat(w.weather ?? []);
  if (weather.includes('rain')) return { id: 'shared.ambience.rain', volume: 0.22 };
  const hour = typeof (w.hourEnd ?? w.hour) === 'number' ? (w.hourEnd ?? w.hour) : null;
  const night =
    scene.lighting === 'night' ||
    scene.timeOfDay === 'night' ||
    (hour != null && (hour >= 20 || hour < 5));
  if (night && env?.outdoor !== false && env?.ambience !== 'shared.ambience.indoor')
    return { id: 'shared.ambience.night', volume: 0.2 };
  return env?.ambience ? { id: env.ambience, volume: 0.16 } : null;
}

/** The handle on the inside face of a door: the outside handle mirrored through the door. */
export function doorHandleInside(D) {
  if (!D.back) return D.handle;
  const n = [D.back[0] - D.front[0], D.back[1] - D.front[1]];
  const len = Math.hypot(n[0], n[1]) || 1;
  const [nx, ny] = [n[0] / len, n[1] / len];
  const off = (D.handle[0] - D.hinge[0]) * nx + (D.handle[1] - D.hinge[1]) * ny;
  return [D.handle[0] - 2 * off * nx, D.handle[1] - 2 * off * ny, D.handle[2]];
}

/** Where things are in one scene: marks, props, interactives and characters (as they move). */
export function sceneWorld(sb, scene, catalog) {
  const loc = sb.locations.find((l) => l.id === scene.location);
  const env = catalog.environments[loc?.environment] ?? { marks: {}, center: [0, 0, 0] };
  const pos = new Map();
  const yaw = new Map();
  const heights = new Map();
  const state = new Map(); // who -> { kind: 'sit' | 'lie', ... }
  const propOf = (id) => scene.props?.find((p) => p.id === id || p.item === id);
  const resolve = (place, from) => {
    if (Array.isArray(place)) return place;
    if (place === 'camera') return null;
    if (env.marks[place]) return env.marks[place].at;
    if (pos.has(place)) {
      const p = pos.get(place);
      if (!from) return p;
      const d = dist(from, p);
      if (d < 1e-3) return p;
      const k = Math.max(0, d - STOP_SHORT) / d;
      return [from[0] + (p[0] - from[0]) * k, from[1] + (p[1] - from[1]) * k, p[2]];
    }
    const prop = scene.props?.find((p) => p.id === place);
    if (prop) {
      const p = resolve(prop.at ?? 'center');
      if (!from || !p) return p;
      // Walk up to a prop, not into it.
      const d = dist(from, p);
      if (d < PROP_SHORT) return from;
      const k = (d - PROP_SHORT) / d;
      return [from[0] + (p[0] - from[0]) * k, from[1] + (p[1] - from[1]) * k, from[2]];
    }
    return null;
  };
  /** Exact position of a place (a prop's own spot, not the spot in front of it). */
  const spot = (place) => {
    const prop = typeof place === 'string' ? propOf(place) : null;
    return prop ? resolve(prop.at ?? 'center') : resolve(place);
  };
  const interactive = (id, kind) => {
    const all = env.interactives ?? {};
    const hit =
      all[id] ??
      Object.values(all).find((x) => x.mark === id || (x.aliases ?? []).includes(String(id)));
    return hit && (!kind || hit.kind === kind) ? hit : null;
  };
  for (const c of scene.cast) {
    const p = resolve(c.at) ?? env.center ?? [0, 0, 0];
    pos.set(c.character, [...p]);
    heights.set(c.character, catalog.assets[`cast.${c.character}`]?.rig?.height ?? HEIGHT);
  }
  for (const c of scene.cast) {
    const p = pos.get(c.character);
    let y = 0;
    if (typeof c.facing === 'number') y = c.facing;
    else if (c.facing && c.facing !== 'camera') {
      const t = resolve(c.facing);
      // Face the other character, cheated a little towards the camera (-Y).
      if (t) y = yawTo(p, t) * 0.7;
    }
    yaw.set(c.character, y);
  }
  return { env, pos, yaw, heights, state, resolve, spot, propOf, interactive };
}

/**
 * How an action plays from where its character is now (no side effects):
 * { sec, walk, approach, to, use, ... }. `approach` is a point the character
 * first walks to (a seat, a door, an item on the ground) taking `walk`
 * seconds; `sec` includes that walk.
 */
export function plan(a, world) {
  const spec = ACTIONS[a.do];
  if (!spec) return { sec: 0, walk: 0 };
  const from = world.pos.get(a.who);
  const out = { sec: 0, walk: 0, approach: null };
  const approachTo = (p, keep = 0, min = 0.35) => {
    if (!from || !p) return;
    const d = dist(from, p);
    if (d - keep < min) return;
    const k = keep ? (d - keep) / d : 1;
    out.approach = [
      from[0] + (p[0] - from[0]) * k,
      from[1] + (p[1] - from[1]) * k,
      keep ? from[2] : (p[2] ?? from[2]),
    ];
    out.walk = Math.max(0.5, dist(from, out.approach) / WALK);
  };
  if (spec.travel) {
    const to = from && world.resolve(a.to, from);
    out.to = to;
    out.sec = a.seconds ?? (from && to ? Math.max(0.6, dist(from, to) / spec.speed) : 1);
    return out;
  }
  const use = spec.use ? world.interactive(a.to ?? a.target, spec.use) : null;
  out.use = use;
  const own = a.seconds ?? spec.seconds ?? 0;
  switch (a.do) {
    case 'sit':
      if (use) approachTo(use.front);
      out.sec = out.walk + 1.25;
      break;
    case 'climb':
      if (use) {
        approachTo(use.base);
        out.height = Math.max(0.5, use.top[2] - use.base[2]);
        out.sec = out.walk + 0.25 + out.height / spec.speed + 0.6;
      } else out.sec = 1;
      break;
    case 'fall': {
      const to = world.resolve(a.to);
      out.to = to;
      const H = from && to ? Math.max(0, from[2] - to[2]) : 0;
      out.air = (HOP + Math.sqrt(HOP * HOP + 2 * G * H)) / G;
      out.sec = out.air + 0.6;
      break;
    }
    case 'open_door':
    case 'close_door':
      if (use) {
        // From inside (nearer the door's back point) it is pushed the other way.
        out.inside = !!(use.back && from && dist(from, use.back) < dist(from, use.front));
        approachTo(out.inside ? use.back : use.front);
      }
      out.sec = out.walk + own;
      break;
    case 'pick_up': {
      const prop = a.item && world.propOf(a.item);
      const p = prop ? world.spot(prop.id) : null;
      if (p && from && dist(from, p) > 0.85) approachTo(p, 0.5);
      out.prop = prop?.id ?? null;
      out.sec = out.walk + own;
      break;
    }
    case 'mine': {
      const p = a.target !== undefined ? world.spot(a.target) : null;
      if (p && from && dist(from, p) > 1.3) approachTo(p, 0.95);
      out.point = p;
      out.sec = out.walk + own;
      break;
    }
    case 'punch':
    case 'kick':
    case 'push': {
      const p = a.target !== undefined ? world.spot(a.target) : null;
      if (p && from && dist(from, p) > 1.4) approachTo(p, 0.95);
      out.point = p;
      out.sec = out.walk + own;
      break;
    }
    case 'place': {
      const p = a.to !== undefined ? world.spot(a.to) : null;
      if (p && from && dist(from, p) > 1.3) approachTo(p, 0.9);
      out.point = p;
      out.sec = out.walk + own;
      break;
    }
    case 'give': {
      const p = typeof a.target === 'string' ? world.pos.get(a.target) : null;
      if (p && from && dist(from, p) > 1.6) approachTo(p, 1.0);
      out.sec = out.walk + own;
      break;
    }
    default:
      out.sec = own;
  }
  return out;
}

/** Move the world on after an action (positions and sitting/lying states). */
export function finish(a, world, p) {
  if (p.approach) world.pos.set(a.who, [...p.approach]);
  const spec = ACTIONS[a.do];
  if (!spec) return;
  if (spec.travel && p.to) world.pos.set(a.who, [...p.to]);
  if (a.do === 'fall' && p.to) world.pos.set(a.who, [...p.to]);
  if (a.do === 'climb' && p.use) world.pos.set(a.who, [...(p.use.exit ?? p.use.top)]);
  if (a.do === 'jump' && a.to) {
    const to = world.resolve(a.to);
    if (to) world.pos.set(a.who, [...to]);
  }
  if (a.do === 'sit' && p.use) {
    world.pos.set(a.who, [...p.use.at]);
    world.state.set(a.who, { kind: 'sit', seat: p.use });
  }
  if (a.do === 'stand_up' && world.state.get(a.who)?.kind === 'sit') {
    world.pos.set(a.who, [...world.state.get(a.who).seat.front]);
    world.state.delete(a.who);
  }
  if (a.do === 'knock_down') world.state.set(a.who, { kind: 'lie' });
  if (a.do === 'get_up') world.state.delete(a.who);
}

/** Where each character is at the end of a scene (after every move). */
export function endPositions(sb, scene, catalog) {
  const world = sceneWorld(sb, scene, catalog);
  for (const sh of scene.shots)
    for (const b of sh.beats) for (const a of b.actions ?? []) finish(a, world, plan(a, world));
  return { start: sceneWorld(sb, scene, catalog).pos, end: world.pos };
}

/** Fill duration.estimate everywhere (no audio needed). Returns total seconds. */
export function estimate(sb, catalog, lines = {}) {
  let total = 0;
  let totalWords = 0;
  for (const scene of sb.scenes) {
    const world = sceneWorld(sb, scene, catalog);
    let sceneSec = 0;
    for (const shot of scene.shots) {
      let shotSec = 0;
      for (const b of shot.beats) {
        const speech =
          lines[b.id]?.seconds != null ? lines[b.id].seconds + 0.25 : speechEstimate(b.text);
        totalWords += b.text ? words(b.text) : 0;
        const chains = new Map();
        for (const a of b.actions ?? []) {
          const p = plan(a, world);
          const start = a.at ?? chains.get(a.who) ?? 0;
          chains.set(a.who, start + p.sec);
          finish(a, world, p);
        }
        const act = Math.max(0, ...chains.values());
        let sec =
          b.kind === 'pause'
            ? (b.duration?.estimate ?? 1)
            : Math.max(speech, act, b.kind === 'action' ? MIN_ACTION_BEAT : 0);
        sec = round(sec, 2);
        b.duration = {
          ...(b.duration ?? {}),
          estimate: sec,
          ...(lines[b.id] ? { actual: sec } : {}),
        };
        shotSec += sec;
      }
      shot.duration = { ...(shot.duration ?? {}), estimate: round(shotSec, 2) };
      sceneSec += shotSec;
    }
    scene.duration = { ...(scene.duration ?? {}), estimate: round(sceneSec, 2) };
    total += sceneSec;
  }
  sb.estimates = { ...(sb.estimates ?? {}), seconds: round(total, 2), words: totalWords };
  return sb.estimates.seconds;
}

/** Camera angle (degrees, world) for a shot whose subject faces `subjectYaw`. */
export function cameraAzimuth(camera, subjectYaw) {
  const a =
    typeof camera.angle === 'number' ? camera.angle : (ANGLES[camera.angle ?? 'front'] ?? 0);
  return camera.world || subjectYaw == null ? a : subjectYaw + a;
}

/** A shot's camera with its preset's defaults filled in (size, lens, move...). */
export function withPreset(camera) {
  const d = CAMERA_PRESETS[camera.preset];
  if (!d) return { ...camera };
  const out = { ...camera };
  for (const [k, v] of Object.entries(d)) if (out[k] === undefined) out[k] = v;
  return out;
}

// Mirrors blender/engine/presets.py SHOTS and director.py PORTRAIT_WIDEN, so
// the camera distance here is the one Blender will use.
const SHOT_FRAME = {
  extreme_wide: [20, 6.0],
  wide: [24, 3.0],
  full: [35, 1.35],
  medium: [50, 0.75],
  medium_close: [60, 0.5],
  closeup: [85, 0.32],
  extreme_closeup: [100, 0.16],
};
const PORTRAIT_WIDEN = { medium: 1.3, medium_close: 1.7, closeup: 2.0, extreme_closeup: 2.2 };

/**
 * Distance in metres from the subject (or the middle of a group) to the
 * camera. `points` (a group) widens the framing the way director.py does.
 */
export function cameraDistance(camera, height, aspect = '16:9', points = []) {
  const [lens0, frame] = SHOT_FRAME[camera.size] ?? SHOT_FRAME.medium;
  const lens = camera.lens ?? lens0;
  const portrait = aspect === '9:16';
  const ratio = portrait ? 9 / 16 : 16 / 9;
  const sensorV = portrait ? 36 : 36 / ratio;
  let h = height * (portrait ? (PORTRAIT_WIDEN[camera.size] ?? 1) : 1);
  if (points.length > 1) {
    const c = centreOf(points);
    const spread = Math.max(...points.map((p) => dist(p, c))) * 2;
    h = Math.max(h, (spread + 1.4) / (frame * Math.min(ratio, 1.6)));
  }
  return (h * frame * lens) / sensorV;
}

const centreOf = (pts) =>
  [0, 1, 2].map((k) => pts.reduce((s, p) => s + (p[k] ?? 0), 0) / pts.length);
const dirOf = (azim) => {
  const r = (azim * Math.PI) / 180;
  return [Math.sin(r), -Math.cos(r)]; // presets.py _dir: 0 = in front (-Y)
};

const HALF_WIDTH = 0.38; // metres, a character seen from the front or side
const OVERLAP = 0.8; // how much of the two widths may overlap before it counts as hiding

/**
 * The `others` ([id, position]) in front of `subject` as seen from a camera at
 * `cam` looking at `look`, covering most of it. Compared as angles, so someone
 * close to the camera hides more than someone close to the subject.
 */
function hiding(subject, cam, look, others) {
  const len = dist(look, cam);
  const u = [(look[0] - cam[0]) / len, (look[1] - cam[1]) / len]; // camera axis
  const view = (p) => {
    const v = [p[0] - cam[0], p[1] - cam[1]];
    const depth = v[0] * u[0] + v[1] * u[1];
    return { depth, angle: Math.atan2(v[1] * u[0] - v[0] * u[1], depth) };
  };
  const s = view(subject);
  const out = [];
  for (const [id, q] of others) {
    const o = view(q);
    if (o.depth < 0.3 || o.depth > s.depth - 0.25) continue; // behind the camera, or not in front of the subject
    if (Math.abs(o.angle - s.angle) < OVERLAP * (HALF_WIDTH / o.depth + HALF_WIDTH / s.depth))
      out.push(id);
  }
  return out;
}

/** The other characters hiding `at` from a camera `distance` away at world angle `azim`. */
export function blockers(at, azim, distance, others) {
  const d = dirOf(azim);
  return hiding(at, [at[0] + d[0] * distance, at[1] + d[1] * distance], at, others);
}

/**
 * Who hides someone in a shot. `members` ([id, position]) are framed together
 * around their middle; `others` are everyone else in the scene.
 */
export function groupBlockers(members, azim, distance, others) {
  const c = centreOf(members.map(([, p]) => p));
  const d = dirOf(azim);
  const cam = [c[0] + d[0] * distance, c[1] + d[1] * distance];
  const all = [...members, ...others];
  const out = new Set();
  for (const [id, p] of members)
    for (const b of hiding(
      p,
      cam,
      c,
      all.filter(([o]) => o !== id),
    ))
      out.add(b);
  return [...out];
}

const TRY_TURNS = [25, -25, 45, -45, 70, -70, 100, -100];

/** The angle closest to `azim` where `hiddenBy(angle)` finds nobody in the way, or null. */
export function clearAzimuth(azim, hiddenBy) {
  for (const turn of [0, ...TRY_TURNS]) if (!hiddenBy(azim + turn).length) return azim + turn;
  return null;
}

// Clip lengths and key frames the schedule times against (engine/moves.py, clips.py).
const CLIP = {
  pick_up: { frames: 32, reach: 14 },
  give: { frames: 36, reach: 14, release: 20 },
  take: { frames: 36, reach: 18 },
  drop: { frames: 24, release: 9 },
  place: { frames: 28, reach: 14 },
  mine: { frames: 18, contact: 11 },
  open_door: { frames: 36, reach: 12, contact: 14 },
  push: { frames: 30, reach: 12, contact: 14 },
  punch: { frames: 20, contact: 9 },
  kick: { frames: 26, contact: 12 },
  hit_react: { frames: 22 },
  knockdown: { frames: 36 },
  get_up: { frames: 40 },
  sit_down: { frames: 24 },
  stand_up: { frames: 24 },
  land: { frames: 16 },
  jump: { frames: 30 },
};

/**
 * Turn the storyboard into frame-accurate scene specs for the director.
 * opts.lines: { beatId: { seconds, file?, cues? } } measured speech.
 */
export function schedule(sb, catalog, { fps = 24, lines = {} } = {}) {
  const F = (sec) => Math.round(sec * fps);
  const k24 = fps / 24; // clip frames are authored at 24 fps
  const C = (frames) => Math.round(frames * k24);
  const specs = [];
  const beats = {}; // beat id -> { scene, start, end } in seconds from the start of the story
  const blocked = []; // shots whose camera was turned because someone stood in the way
  let offset = 0;
  const items = sb.items ?? {};
  for (const scene of sb.scenes) {
    const world = sceneWorld(sb, scene, catalog);
    const sceneCast = new Set(scene.cast.map((c) => c.character));
    const loc = sb.locations.find((l) => l.id === scene.location);
    const tracks = {};
    const track = (id) =>
      (tracks[id] ??= {
        keys: [],
        yaw: [],
        moves: [],
        fixed: [],
        base: [],
        full: [],
        upper: [],
        add: [],
        look: [],
        reach: [],
        pin: [],
        expressions: [],
        lines: [],
        holds: [],
        drops: [],
      });
    const baseSegs = new Map(); // who -> [[start, end, clip, opts]]
    const segs = (who) => baseSegs.get(who) ?? baseSegs.set(who, []).get(who);
    const open = new Map(); // who -> an open base segment (sitting, lying) waiting for its end
    const pins = new Map(); // who -> the open pin entry while sitting
    for (const c of scene.cast) {
      const t = track(c.character);
      t.keys.push([1, world.pos.get(c.character)]);
      t.yaw.push([1, round(world.yaw.get(c.character))]);
      t.expressions.push([1, c.emotion ?? 'neutral']);
      if (c.holding) t.holds.push([1, items[c.holding]?.asset ?? c.holding, c.holding]);
    }
    const shots = [];
    const captions = [];
    const vfx = [];
    const audio = [];
    const doors = [];
    const appear = [];
    const beatStart = {}; // beat id -> scene-local frame
    const addressedBy = new Map(); // dialogue beat -> who the speaker talks to
    const pickedUp = {}; // item -> frame it leaves the ground
    const removed = {}; // prop id -> frame it is mined away
    let frame = 1; // scene-local, 1-based
    const sfx = (id, f, volume = 0.8) => audio.push({ id, at: offset + (f - 1) / fps, volume });
    const footsteps = (f0, f1, step) => {
      if (!world.env.footsteps) return;
      for (let f = f0 + F(0.15); f < f1 - F(0.1); f += F(step))
        audio.push({ id: world.env.footsteps, at: offset + (f - 1) / fps, volume: 0.5 });
    };
    const turn = (who, y, f, n = 6) => {
      const t = track(who);
      const was = world.yaw.get(who) ?? 0;
      y = was + ((((y - was) % 360) + 540) % 360) - 180; // the short way round
      t.yaw.push([f, round(was)], [f + n, round(y)]);
      world.yaw.set(who, y);
    };
    /** Look at a point; past what a neck can turn (65°), the body turns first. */
    const lookAt = (who, tg, f0, f1) => {
      const from = world.pos.get(who);
      const p = typeof tg === 'string' ? world.pos.get(tg) : tg; // a character id or a point
      if (from && p) {
        const off = Math.abs(
          ((((yawTo(from, p) - (world.yaw.get(who) ?? 0)) % 360) + 540) % 360) - 180,
        );
        if (off > 65) face(who, p, f0, 10);
      }
      track(who).look.push([f0, f1, tg]);
    };
    const face = (who, p, f, n = 6) => {
      const from = world.pos.get(who);
      if (from && p && dist(from, p) > 0.05) turn(who, yawTo(from, p), f, n);
    };
    /** A walk of a character to `to` from frame f0 to f1 (keys, base clip, footsteps). */
    const walk = (who, to, f0, f1, clip = 'walk', kind = 'walk') => {
      const t = track(who);
      const from = world.pos.get(who);
      const y = round(yawTo(from, to));
      t.keys.push([f0, from], [f1, [...to]]);
      t.yaw.push([f0, round(world.yaw.get(who) ?? 0)], [Math.min(f1, f0 + 5), y]);
      t.moves.push([f0, f1, r3(from), r3(to), kind]);
      const sec = Math.max(1, f1 - f0) / fps;
      segs(who).push([f0, f1, clip, { speed: round(dist(from, to) / sec, 2) }]);
      world.pos.set(who, [...to]);
      world.yaw.set(who, y);
      footsteps(f0, f1, clip === 'walk' ? 0.5 : 0.3);
    };
    const target = (tgt) => {
      // A look/reach target the director understands: a character id, a prop id, or a point.
      if (typeof tgt === 'string' && world.pos.has(tgt)) return tgt;
      if (typeof tgt === 'string' && world.propOf(tgt)) return world.propOf(tgt).id;
      const p = tgt === undefined ? null : world.resolve(tgt);
      return p ? [p[0], p[1], (p[2] ?? 0) + 1.0] : null;
    };
    const upperBusy = (who, s, e) =>
      track(who).upper.some(([, a, b]) => a < e && b > s) ||
      track(who).full.some(([, a, b]) => a < e && b > s);
    const moving = (who, s, e) => (baseSegs.get(who) ?? []).some(([a, b]) => a < e && b > s);

    for (const shot of scene.shots) {
      const shotStart = frame;
      const camIn = withPreset(shot.camera);
      // The camera is placed where its subject is when the shot starts.
      const subj = camIn.subject;
      // Subjects: characters, marks, props or a point; a group is framed together.
      const names = Array.isArray(subj) && typeof subj[0] === 'string' ? subj : [subj];
      const subjIds = names.filter((s) => typeof s === 'string' && world.pos.has(s));
      const points = names
        .map((s) => (typeof s === 'string' ? (world.pos.get(s) ?? world.resolve(s)) : null))
        .filter(Boolean);
      // A wide shot of a place (a mark, a prop) shows the place and the people in it.
      if (
        /wide/.test(camIn.size) &&
        points.length &&
        !names.some((s) => world.pos.has(s) && sceneCast.has(s))
      )
        for (const id of sceneCast) points.push([...world.pos.get(id)]);
      const cam = {
        ...camIn,
        points: points.length
          ? points.map((p) => [...p])
          : [
              Array.isArray(subj) && typeof subj[0] === 'number'
                ? subj
                : (world.env.center ?? [0, 0, 0]),
            ],
        follow: subjIds.length === 1 && points.length === 1 ? subjIds[0] : null,
        subjects: subjIds,
        height: Math.max(HEIGHT * 0.6, ...subjIds.map((s) => world.heights.get(s))),
      };
      const posAtStart = new Map([...world.pos].map(([k, v]) => [k, [...v]]));
      for (const b of shot.beats) {
        const start = frame;
        beatStart[b.id] = start;
        const line = lines[b.id];
        const speech = line?.seconds ?? (b.text ? speechEstimate(b.text) - LINE_PAD_SECONDS : 0);
        const chains = new Map();
        for (const a of b.actions ?? []) {
          const spec = ACTIONS[a.do];
          if (!spec) continue;
          const t = track(a.who);
          const s0 = a.at ?? chains.get(a.who) ?? 0;
          const p = plan(a, world);
          chains.set(a.who, s0 + p.sec);
          const f0 = start + F(s0);
          const f1 = start + F(s0 + p.sec);
          // Walk to the seat, door or item first.
          let fa = f0;
          if (p.approach) {
            fa = f0 + F(p.walk);
            walk(a.who, p.approach, f0, fa);
          }
          const hold = F(a.seconds ?? spec.hold ?? spec.seconds ?? 1);
          if (spec.travel) {
            if (!p.to) continue;
            const clip = spec.clip;
            walk(a.who, p.to, f0, f1, clip);
          } else
            switch (a.do) {
              case 'turn_to': {
                const from = world.pos.get(a.who);
                const tgt = a.target === 'camera' || !a.target ? null : world.resolve(a.target);
                turn(a.who, tgt && from ? yawTo(from, tgt) * 0.85 : 0, f0, Math.max(4, F(0.4)));
                break;
              }
              case 'look_at': {
                const tg = target(a.target);
                if (tg) lookAt(a.who, tg, f0, f0 + hold);
                break;
              }
              case 'listen': {
                if (!upperBusy(a.who, f0, f0 + hold)) t.upper.push(['listen', f0, f0 + hold]);
                const tg = target(a.target);
                if (tg) lookAt(a.who, tg, f0, f0 + hold);
                break;
              }
              case 'emote': {
                t.expressions.push([f0, a.emotion]);
                const body = EMOTION_BODY[a.emotion];
                if (body) t.add.push([body, f0, f0 + hold, { fade: 8 }]);
                break;
              }
              case 'jump': {
                t.full.push(['jump', f0, f0 + C(30)]);
                if (a.to) {
                  const from = world.pos.get(a.who);
                  const to = world.resolve(a.to, null);
                  if (from && to) {
                    turn(a.who, yawTo(from, to), f0, 6);
                    t.keys.push([f0 + C(6), from], [f0 + C(20), to]);
                    t.moves.push([f0 + C(6), f0 + C(20), r3(from), r3(to), 'jump']);
                    world.pos.set(a.who, [...to]);
                  }
                }
                sfx('shared.sfx.whoosh', f0 + C(6), 0.6);
                sfx('shared.sfx.land', f0 + C(20), 0.55);
                break;
              }
              case 'fall': {
                // Step off, fall under gravity, land with bent knees.
                const from = world.pos.get(a.who);
                if (!from || !p.to) break;
                turn(a.who, yawTo(from, p.to), f0, 4);
                const T = p.air;
                const fl = f0 + F(T);
                for (let f = f0; f <= fl; f += 2) {
                  const s = Math.min(T, (f - f0) / fps);
                  const u = s / T;
                  t.keys.push([
                    f,
                    [
                      from[0] + (p.to[0] - from[0]) * u,
                      from[1] + (p.to[1] - from[1]) * u,
                      from[2] + HOP * s - 0.5 * G * s * s,
                    ],
                  ]);
                }
                t.keys.push([fl, [...p.to]]);
                t.fixed.push([f0 + 1, fl - 1]);
                t.moves.push([f0, fl, r3(from), r3(p.to), 'fall']);
                segs(a.who).push([f0, fl, 'fall', {}]);
                t.full.push(['land', fl - 1, fl - 1 + C(16)]);
                sfx('shared.sfx.land', fl, 0.7);
                world.pos.set(a.who, [...p.to]);
                break;
              }
              case 'climb': {
                const L = p.use;
                if (!L) break;
                turn(a.who, L.facing, fa, 6);
                const c0 = fa + 6;
                const c1 = c0 + F(p.height / spec.speed);
                const top = [L.base[0], L.base[1], L.top[2]];
                t.keys.push([c0, [...L.base]], [c1, top]);
                t.fixed.push([c0, c1]);
                t.moves.push([c0, c1, r3(L.base), r3(top), 'climb']);
                segs(a.who).push([c0, c1, 'climb', {}]);
                world.pos.set(a.who, top);
                const exit = L.exit ?? L.top;
                walk(a.who, exit, c1, c1 + F(0.6));
                for (let f = c0 + 8; f < c1; f += 16) sfx('shared.sfx.footstep-stone', f, 0.35);
                break;
              }
              case 'sit': {
                const S = p.use;
                if (!S) break;
                turn(a.who, S.facing, fa, 8);
                const s1 = fa + 4;
                t.full.push(['sit_down', s1, s1 + C(24)]);
                t.keys.push([s1 + 2, [...S.front]], [s1 + C(18), [...S.at]]);
                t.fixed.push([s1 + 2, s1 + C(18)]);
                const pin = [s1, null, S.height, C(18)];
                t.pin.push(pin);
                pins.set(a.who, pin);
                open.set(a.who, [s1 + C(22), null, 'sit', {}]);
                world.pos.set(a.who, [...S.at]);
                world.state.set(a.who, { kind: 'sit', seat: S });
                sfx('shared.sfx.cloth', s1 + C(8), 0.45);
                break;
              }
              case 'stand_up': {
                const st = world.state.get(a.who);
                t.full.push(['stand_up', f0, f0 + C(24)]);
                sfx('shared.sfx.cloth', f0 + C(4), 0.45);
                if (st?.kind === 'sit') {
                  const S = st.seat;
                  t.keys.push([f0 + 2, [...S.at]], [f0 + C(18), [...S.front]]);
                  t.fixed.push([f0 + 2, f0 + C(18)]);
                  const seg = open.get(a.who);
                  if (seg) {
                    seg[1] = f0 + C(18);
                    segs(a.who).push(seg);
                    open.delete(a.who);
                  }
                  const pin = pins.get(a.who);
                  if (pin) pin[1] = f0 + C(22);
                  pins.delete(a.who);
                  world.pos.set(a.who, [...S.front]);
                  world.state.delete(a.who);
                }
                break;
              }
              case 'knock_down': {
                t.full.push(['knockdown', f0, f0 + C(36)]);
                open.set(a.who, [f0 + C(30), null, 'lie', {}]);
                world.state.set(a.who, { kind: 'lie' });
                t.expressions.push([f0, a.emotion ?? 'surprised']);
                sfx('shared.sfx.thud', f0 + C(22), 0.8);
                break;
              }
              case 'get_up': {
                t.full.push(['get_up', f0, f0 + C(40)]);
                sfx('shared.sfx.cloth', f0 + C(10), 0.5);
                const seg = open.get(a.who);
                if (seg && seg[2] === 'lie') {
                  seg[1] = f0 + C(36);
                  segs(a.who).push(seg);
                  open.delete(a.who);
                }
                world.state.delete(a.who);
                break;
              }
              case 'punch':
              case 'kick': {
                const victim =
                  typeof a.target === 'string' && world.pos.has(a.target) ? a.target : null;
                if (p.point) face(a.who, p.point, fa - 2, 4);
                const cl = CLIP[a.do === 'punch' ? 'punch' : 'kick'];
                t.full.push([a.do === 'punch' ? 'punch' : 'kick', fa, fa + C(cl.frames)]);
                const hit = fa + C(cl.contact);
                if (victim) {
                  t.look.push([fa - 4, fa + C(cl.frames), victim]);
                  const v = track(victim);
                  const guarded = v.full.some(([c, s, e]) => c === 'block' && s <= hit && e > hit);
                  if (world.state.get(victim)?.kind !== 'lie') {
                    v.full.push(['hit_react', hit, hit + C(22), guarded ? { weight: 0.35 } : {}]);
                    if (!guarded) v.expressions.push([hit, 'surprised']);
                    v.look.push([hit, hit + C(30), a.who]);
                  }
                  sfx(
                    guarded ? 'shared.sfx.click' : 'shared.sfx.impact',
                    hit,
                    guarded ? 0.6 : 0.85,
                  );
                } else sfx('shared.sfx.whoosh', hit - 2, 0.5);
                break;
              }
              case 'push': {
                if (p.point) face(a.who, p.point, fa - 2, 4);
                t.full.push(['push', fa, fa + C(30)]);
                const tg = target(a.target);
                if (tg) t.reach.push([fa + 2, fa + C(24), 'both', tg, fa + C(12)]);
                break;
              }
              case 'pick_up': {
                const prop = p.prop;
                if (prop) face(a.who, world.spot(prop), fa - 2, 5);
                const cl = CLIP.pick_up;
                t.full.push(['pick_up', fa, fa + C(cl.frames)]);
                const grab = fa + C(cl.reach);
                if (prop) {
                  t.reach.push([fa + 2, fa + C(26), 'R', prop, grab]);
                  t.look.push([fa - 4, grab + 2, prop]);
                }
                if (a.item) {
                  t.holds.push([grab, items[a.item]?.asset ?? a.item, a.item]);
                  pickedUp[a.item] ??= grab;
                }
                sfx('shared.sfx.pop', grab, 0.6);
                break;
              }
              case 'drop': {
                t.upper.push(['drop', f0, f0 + C(24)]);
                if (a.item)
                  t.drops.push([
                    f0 + C(CLIP.drop.release),
                    items[a.item]?.asset ?? a.item,
                    a.item,
                    { fall: true },
                  ]);
                break;
              }
              case 'give': {
                const to = typeof a.target === 'string' ? a.target : null;
                if (!to || !tracks[to]) break;
                const pa = world.pos.get(a.who);
                const pb = world.pos.get(to);
                const h = Math.min(world.heights.get(a.who), world.heights.get(to));
                const mid = [
                  (pa[0] + pb[0]) / 2,
                  (pa[1] + pb[1]) / 2,
                  (pa[2] + pb[2]) / 2 + 0.58 * h,
                ];
                face(a.who, pb, fa - 2, 5);
                t.upper.push(['give', fa, fa + C(CLIP.give.frames)]);
                t.reach.push([fa + 2, fa + C(28), 'R', r3(mid), fa + C(CLIP.give.reach)]);
                t.look.push([fa, fa + C(36), to]);
                const r = track(to);
                r.upper.push(['take', fa + 4, fa + 4 + C(CLIP.take.frames)]);
                r.reach.push([fa + 6, fa + C(34), 'R', r3(mid), fa + C(20)]);
                r.look.push([fa, fa + C(40), a.who]);
                const swap = fa + C(CLIP.give.release);
                if (a.item) {
                  t.drops.push([swap, items[a.item]?.asset ?? a.item, a.item]);
                  r.holds.push([swap, items[a.item]?.asset ?? a.item, a.item]);
                }
                break;
              }
              case 'place': {
                if (p.point) face(a.who, p.point, fa - 2, 5);
                t.full.push(['place', fa, fa + C(CLIP.place.frames)]);
                const at = fa + C(CLIP.place.reach);
                if (p.point)
                  t.reach.push([
                    fa + 2,
                    fa + C(24),
                    'R',
                    r3([p.point[0], p.point[1], p.point[2] + 0.3]),
                    at,
                  ]);
                if (a.item && p.point) {
                  const asset = items[a.item]?.asset ?? a.item;
                  appear.push({ id: a.item, asset, at: r3(p.point), frame: at, yaw: 0, scale: 1 });
                  if (t.holds.some((h) => h[2] === a.item)) t.drops.push([at, asset, a.item]);
                }
                sfx('shared.sfx.block-place', at, 0.8);
                break;
              }
              case 'mine': {
                if (p.point) face(a.who, p.point, fa - 2, 5);
                const end = Math.max(fa + C(18), f1);
                t.full.push(['mine', fa, end]);
                const tg = typeof a.target === 'string' ? target(a.target) : null;
                if (tg) t.look.push([fa, end, tg]);
                let last = fa;
                for (let f = fa + C(11); f < end; f += C(18)) {
                  sfx('shared.sfx.impact', f, 0.35);
                  last = f;
                }
                sfx('shared.sfx.block-break', last, 0.9);
                if (p.point)
                  vfx.push({
                    id: 'shared.vfx.block_break',
                    at: r3(p.point),
                    char: null,
                    start: last,
                    end: last + F(1.2),
                  });
                const prop = typeof a.target === 'string' ? world.propOf(a.target) : null;
                if (prop) removed[prop.id] ??= last;
                break;
              }
              case 'open_door':
              case 'close_door': {
                const D = p.use;
                if (!D) break;
                const handle = p.inside ? doorHandleInside(D) : D.handle;
                face(a.who, handle, fa, 6);
                t.upper.push(['open_door', fa, fa + C(36)]);
                t.reach.push([fa + 2, fa + C(26), 'R', r3(handle), fa + C(12)]);
                t.look.push([fa, fa + C(20), r3(handle)]);
                const swing = fa + C(14);
                doors.push({
                  object: D.object,
                  hinge: D.hinge,
                  frame: swing,
                  angle: a.do === 'open_door' ? (p.inside ? -D.open : D.open) : 0,
                  frames: 16,
                });
                sfx('shared.sfx.click', swing - C(4), 0.5);
                sfx('shared.sfx.door-creak', swing, 0.6);
                break;
              }
              default: {
                // Gestures and other one-clip actions on their layer.
                const layer = spec.layer ?? 'upper';
                if (spec.clip && layer !== 'base' && a.do !== 'idle')
                  t[layer].push([spec.clip, f0, Math.max(f1, f0 + 8)]);
                if (a.do === 'swing') sfx('shared.sfx.whoosh', f0 + C(5), 0.6);
                if (['wave', 'point', 'beckon'].includes(a.do) && a.target !== undefined) {
                  const tg = target(a.target);
                  if (tg) t.look.push([f0, Math.max(f1, f0 + 8), tg]);
                }
              }
            }
          if (a.emotion && a.do !== 'emote') t.expressions.push([f0, a.emotion]);
        }
        const actSec = Math.max(0, ...chains.values());
        const sec =
          b.kind === 'pause'
            ? (b.duration?.estimate ?? 1)
            : Math.max(
                speech + (b.text ? 0.25 : 0),
                actSec,
                b.kind === 'action' ? MIN_ACTION_BEAT : 0,
              );
        const end = start + Math.max(1, F(sec));
        if (b.kind === 'dialogue' && b.character && tracks[b.character]) {
          const t = track(b.character);
          const lineEnd = start + F(speech) + 4;
          if (b.emotion) {
            t.expressions.push([start, b.emotion]);
            const body = EMOTION_BODY[b.emotion];
            if (body && ['scared', 'sad', 'angry'].includes(b.emotion))
              t.add.push([body, start, lineEnd, { fade: 8, weight: 0.45 }]); // a hint while talking, not a full cower
          }
          if (!upperBusy(b.character, start, end) && speech > 0.6)
            t.upper.push(['talk', start, lineEnd]);
          if (line?.cues)
            t.lines.push({ start: start + F(0.05), cues: line.cues, emotion: b.emotion ?? null });
          // The words move the head: a dip on stressed words, a tilt on a question.
          const wordFrame = (w) => start + F(0.05 + w.start / 1000);
          if (line?.words?.length) {
            let lastNod = -Infinity;
            for (const w of line.words) {
              const f = wordFrame(w);
              const bare = w.text.replace(/[^\p{L}\p{N}]/gu, '');
              if ((bare.length >= 6 || /!$/.test(w.text)) && f - lastNod > F(0.8)) {
                t.add.push(['emphasis', f, f + C(10), { fade: 2, weight: 0.8 }]);
                lastNod = f;
              }
            }
            const q = line.words.findLast((w) => /\?["”’)]*$/.test(w.text));
            if (q)
              t.add.push([
                'head_tilt',
                Math.max(start, wordFrame(q) - C(8)),
                Math.min(lineEnd + C(10), wordFrame(q) + C(30)),
                { fade: 6 },
              ]);
          }
          // The speaker talks to someone: who they address (a talk target) or the nearest other.
          const sp = world.pos.get(b.character);
          const addressed = (b.actions ?? []).find(
            (x) => x.who === b.character && x.target,
          )?.target;
          const others = [...sceneCast]
            .filter((id) => id !== b.character && world.pos.has(id))
            .map((id) => [id, dist(sp, world.pos.get(id))])
            .filter(([, d]) => d < LOOK_RANGE)
            .sort((x, y) => x[1] - y[1]);
          const listener =
            typeof addressed === 'string' && world.pos.has(addressed) ? addressed : others[0]?.[0];
          if (listener && !moving(b.character, start, lineEnd))
            t.look.push([start, lineEnd, listener]);
          if (listener) addressedBy.set(b.id, listener);
          // Everyone near turns their head to the speaker and listens, nods at
          // the end of a statement and mirrors a strong feeling on their face.
          const sentenceEnds = (line?.words ?? []).filter((w) => /[.!]["”’)]*$/.test(w.text));
          for (const [id] of others) {
            if (moving(id, start, lineEnd) || world.state.get(id)?.kind === 'lie') continue;
            const o = track(id);
            o.look.push([start + F(0.2), lineEnd + F(0.3), b.character]);
            if (!upperBusy(id, start, lineEnd) && speech > 1.2)
              o.upper.push(['listen', start, lineEnd, { fade: 8 }]);
            for (const w of sentenceEnds) {
              const f = start + F(0.05 + w.end / 1000) + C(3);
              if (f < lineEnd + C(12))
                o.add.push(['small_nod', f, f + C(18), { fade: 3, weight: 0.8 }]);
            }
            const react = {
              surprised: 'surprised',
              scared: 'surprised',
              happy: 'happy',
              sad: 'sad',
              angry: 'sad',
            }[b.emotion];
            if (react) {
              o.expressions.push([start + F(0.4), react]);
              o.expressions.push([lineEnd + F(0.6), 'neutral']);
            }
          }
        }
        if (b.text) {
          // The voice and its subtitle words share one clock: audioAt.
          const audioAt = offset + (start - 1 + F(0.05)) / fps;
          captions.push({
            beat: b.id,
            text: b.text,
            speaker: b.character ?? 'narrator',
            start,
            end: Math.max(start + F(1), start + F(speech) + 6),
            audioAt: round(audioAt, 4),
            endAt: round(offset + (end - 1) / fps, 4),
            words: line?.words ?? null,
          });
          if (line?.file)
            audio.push({
              file: line.file,
              at: audioAt,
              volume: 1.0,
              voice: true,
              beat: b.id,
              speaker: b.character ?? 'narrator',
            });
        }
        for (const s of b.sfx ?? [])
          audio.push({
            id: s.id,
            at: offset + (start - 1) / fps + (s.at ?? 0),
            volume: s.volume ?? 0.8,
          });
        for (const v of b.vfx ?? []) {
          const at = v.on ? world.resolve(v.on) : null;
          const f0 = start + F(v.at ?? 0);
          vfx.push({
            id: v.id,
            at: at ?? world.env.center ?? [0, 0, 0],
            char: typeof v.on === 'string' && world.pos.has(v.on) ? v.on : null,
            start: f0,
            end: f0 + F(v.seconds ?? Math.max(1.5, sec)),
          });
        }
        beats[b.id] = {
          scene: scene.id,
          start: round(offset + (start - 1) / fps),
          end: round(offset + (end - 1) / fps),
        };
        frame = end;
        // The angle is set from where the subject faces once the first beat has
        // played (a character often turns to someone as the shot opens).
        if (b === shot.beats[0]) {
          cam.azim = round(
            cameraAzimuth(
              camIn,
              subjIds.length === 1 && points.length === 1 ? world.yaw.get(subjIds[0]) : null,
            ),
            1,
          );
          // A single on someone talking to someone: framed from the side they look
          // to (shot / reverse shot), on the audience side of the line between them.
          const talkingTo =
            b.kind === 'dialogue' && subjIds.length === 1 && b.character === subjIds[0]
              ? addressedBy.get(b.id)
              : null;
          if (
            talkingTo &&
            typeof camIn.angle !== 'number' &&
            !camIn.world &&
            !BODY_CAMERAS.has(camIn.preset)
          ) {
            const look = yawTo(world.pos.get(b.character), world.pos.get(talkingTo));
            const off = Math.max(20, Math.abs(ANGLES[camIn.angle ?? 'front'] ?? 0) || 25);
            const side = (az) => Math.cos((az * Math.PI) / 180); // larger: nearer the audience (-Y)
            cam.azim = round(side(look + off) >= side(look - off) ? look + off : look - off, 1);
          }
          // Nobody may stand between the camera and its subject (or hide one of
          // a group), as the shot opens or once its first beat has played:
          // turn the camera round the subject until the view is clear.
          const group = subjIds.length > 1;
          if (
            !BODY_CAMERAS.has(camIn.preset) &&
            (group || (points.length === 1 && camIn.move !== 'follow'))
          ) {
            const distance = cameraDistance(camIn, cam.height, sb.aspect, group ? points : []);
            const hiddenBy = (azim) => {
              const out = new Set();
              for (const pos of [posAtStart, world.pos]) {
                const others = [...pos].filter(
                  ([id]) => !subjIds.includes(id) && sceneCast.has(id),
                );
                const hit = group
                  ? groupBlockers(
                      subjIds.map((id) => [id, pos.get(id)]),
                      azim,
                      distance,
                      others,
                    )
                  : blockers(
                      subjIds.length ? pos.get(subjIds[0]) : points[0],
                      azim,
                      distance,
                      others,
                    );
                for (const h of hit) out.add(h);
              }
              return [...out];
            };
            const hit = hiddenBy(cam.azim);
            if (hit.length) {
              const azim = clearAzimuth(cam.azim, hiddenBy);
              blocked.push({
                scene: scene.id,
                shot: shot.id,
                by: hit,
                from: cam.azim,
                to: azim == null ? null : round(azim, 1),
              });
              if (azim != null) cam.azim = round(azim, 1);
            }
          }
        }
      }
      shots.push({ id: shot.id, start: shotStart, end: frame, camera: cam });
    }
    const frames = frame - 1;
    // Base layer: idle between walks, sitting, lying and climbing; still-open states run to the end.
    for (const [who, seg] of open) {
      seg[1] = frames + 2;
      segs(who).push(seg);
    }
    for (const pin of pins.values()) pin[1] = frames + 40;
    for (const [id, t] of Object.entries(tracks)) {
      const list = (baseSegs.get(id) ?? []).sort((a, b) => a[0] - b[0]);
      let f = 1;
      for (const [s, e, clip, opts] of list) {
        if (s > f) t.base.push(['idle', f, s]);
        t.base.push([clip, Math.max(s, f), e, opts]);
        f = Math.max(f, e);
      }
      if (f < frames + 2) t.base.push(['idle', f, frames + 2]);
    }
    specs.push({
      id: scene.id,
      title: scene.title ?? scene.id,
      game: sb.game,
      environment: loc?.environment,
      center: world.env.center ?? [0, 0, 0],
      lighting: scene.lighting ?? 'day',
      world: scene.world ?? null,
      frames,
      fps,
      offsetSeconds: round(offset, 3),
      cast: scene.cast.map((c) => ({ id: c.character, asset: `cast.${c.character}` })),
      props: (scene.props ?? []).map((p) => ({
        id: p.id,
        asset: p.asset,
        at: world.resolve(p.at ?? 'center') ?? [0, 0, 0],
        yaw: p.yaw ?? 0,
        scale: p.scale ?? 1,
        // Gone when its beat starts (mined, broken) or when someone picks it up.
        hideAt:
          beatStart[p.removeAt] ?? removed[p.id] ?? (p.item ? pickedUp[p.item] : undefined) ?? null,
      })),
      tracks,
      doors,
      appear,
      shots,
      captions,
      vfx,
      music: scene.music ?? null,
      ambience: ambienceFor(scene, world.env),
      audio,
    });
    offset += frames / fps;
  }
  return { scenes: specs, beats, blocked, seconds: round(offset, 3), fps };
}
