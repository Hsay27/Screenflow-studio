"""Reusable animation clips on the canonical skeleton. Pure Python (no bpy).

A clip is data: {"id", "fps", "frames", "loop", "tracks": {bone: [[frame, [rx, ry, rz]], ...]},
"root": [[frame, [x, y, z]], ...]}. Rotations are degrees in the character
frame (see skeleton.py), relative to the I-pose rest:
  rx > 0 swings a hanging limb backward, rx < 0 forward (and leans the spine
  or head forward); ry > 0 raises the RIGHT arm out sideways, ry < 0 the LEFT;
  rz turns around the vertical axis.
`root` offsets the hips in metres for a character whose hips are 1 m high
(scaled to the real hip height when applied). Travel along a path is done by
the scene, not the clip.

The library saves each clip as JSON (shared.anim.<id>) so they can be
versioned, checked and reused like any other asset.
"""
import math

from . import moves as _moves


def _k(*pairs):
    return [[f, list(v)] for f, v in pairs]


def walk(frames=24):
    h = frames // 2
    q = frames // 4
    t = {
        "thigh.L": _k((0, (-25, 0, 0)), (h, (22, 0, 0)), (frames, (-25, 0, 0))),
        "thigh.R": _k((0, (22, 0, 0)), (h, (-25, 0, 0)), (frames, (22, 0, 0))),
        "shin.L": _k((0, (5, 0, 0)), (q, (8, 0, 0)), (h, (10, 0, 0)), (h + q, (45, 0, 0)), (frames, (5, 0, 0))),
        "shin.R": _k((0, (10, 0, 0)), (q, (45, 0, 0)), (h, (5, 0, 0)), (h + q, (8, 0, 0)), (frames, (10, 0, 0))),
        "foot.L": _k((0, (-10, 0, 0)), (h, (15, 0, 0)), (frames, (-10, 0, 0))),
        "foot.R": _k((0, (15, 0, 0)), (h, (-10, 0, 0)), (frames, (15, 0, 0))),
        "upper_arm.L": _k((0, (20, 0, 0)), (h, (-20, 0, 0)), (frames, (20, 0, 0))),
        "upper_arm.R": _k((0, (-20, 0, 0)), (h, (20, 0, 0)), (frames, (-20, 0, 0))),
        "forearm.L": _k((0, (-10, 0, 0)), (h, (-25, 0, 0)), (frames, (-10, 0, 0))),
        "forearm.R": _k((0, (-25, 0, 0)), (h, (-10, 0, 0)), (frames, (-25, 0, 0))),
        "chest": _k((0, (3, 0, -4)), (h, (3, 0, 4)), (frames, (3, 0, -4))),
        "hips": _k((0, (0, 0, 4)), (h, (0, 0, -4)), (frames, (0, 0, 4))),
    }
    root = _k((0, (0, 0, 0)), (q, (0, 0, 0.03)), (h, (0, 0, 0)), (h + q, (0, 0, 0.03)), (frames, (0, 0, 0)))
    return {"id": "walk", "fps": 24, "frames": frames, "loop": True, "tracks": t, "root": root,
            "notes": "In place; pair with ~1.4 m/s path travel per metre of hip height."}


def run(frames=16):
    h, q = frames // 2, frames // 4
    t = {
        "thigh.L": _k((0, (-50, 0, 0)), (h, (35, 0, 0)), (frames, (-50, 0, 0))),
        "thigh.R": _k((0, (35, 0, 0)), (h, (-50, 0, 0)), (frames, (35, 0, 0))),
        "shin.L": _k((0, (20, 0, 0)), (q, (15, 0, 0)), (h, (40, 0, 0)), (h + q, (95, 0, 0)), (frames, (20, 0, 0))),
        "shin.R": _k((0, (40, 0, 0)), (q, (95, 0, 0)), (h, (20, 0, 0)), (h + q, (15, 0, 0)), (frames, (40, 0, 0))),
        "upper_arm.L": _k((0, (45, 0, -5)), (h, (-50, 0, -5)), (frames, (45, 0, -5))),
        "upper_arm.R": _k((0, (-50, 0, 5)), (h, (45, 0, 5)), (frames, (-50, 0, 5))),
        "forearm.L": _k((0, (-70, 0, 0)), (frames, (-70, 0, 0))),
        "forearm.R": _k((0, (-70, 0, 0)), (frames, (-70, 0, 0))),
        "chest": _k((0, (12, 0, -6)), (h, (12, 0, 6)), (frames, (12, 0, -6))),
        "head": _k((0, (-8, 0, 0)), (frames, (-8, 0, 0))),
    }
    root = _k((0, (0, 0, 0.02)), (q, (0, 0, 0.07)), (h, (0, 0, 0.02)), (h + q, (0, 0, 0.07)), (frames, (0, 0, 0.02)))
    return {"id": "run", "fps": 24, "frames": frames, "loop": True, "tracks": t, "root": root,
            "notes": "In place; pair with ~3.5 m/s travel per metre of hip height."}


def idle(frames=72):
    h = frames // 2
    t = {
        "chest": _k((0, (0, 0, 0)), (h, (-2, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (h, (2, 0, 3)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, -4, 0)), (h, (2, -5, 0)), (frames, (0, -4, 0))),
        "upper_arm.R": _k((0, (0, 4, 0)), (h, (2, 5, 0)), (frames, (0, 4, 0))),
        "forearm.L": _k((0, (-6, 0, 0)), (frames, (-6, 0, 0))),
        "forearm.R": _k((0, (-6, 0, 0)), (frames, (-6, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (h, (0, 0, -0.008)), (frames, (0, 0, 0)))
    return {"id": "idle", "fps": 24, "frames": frames, "loop": True, "tracks": t, "root": root}


def wave(frames=48):
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (8, (-10, 150, 0)), (frames - 8, (-10, 150, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (8, (0, 0, 20)), (14, (0, 0, -25)), (20, (0, 0, 20)), (26, (0, 0, -25)),
                        (32, (0, 0, 20)), (38, (0, 0, -25)), (frames - 4, (0, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (10, (0, 0, -8)), (frames - 8, (0, 0, -8)), (frames, (0, 0, 0))),
    }
    return {"id": "wave", "fps": 24, "frames": frames, "loop": False, "tracks": t, "root": []}


def talk(frames=48):
    t = {
        "upper_arm.L": _k((0, (-10, -12, 0)), (12, (-25, -20, 0)), (30, (-15, -10, 0)), (frames, (-10, -12, 0))),
        "upper_arm.R": _k((0, (-15, 10, 0)), (18, (-30, 18, 0)), (36, (-12, 12, 0)), (frames, (-15, 10, 0))),
        "forearm.L": _k((0, (-40, 0, 0)), (12, (-65, 0, 0)), (30, (-45, 0, 0)), (frames, (-40, 0, 0))),
        "forearm.R": _k((0, (-45, 0, 0)), (18, (-70, 0, 0)), (36, (-40, 0, 0)), (frames, (-45, 0, 0))),
        "head": _k((0, (0, 0, 0)), (10, (5, 0, 4)), (20, (0, 0, 0)), (34, (6, 0, -4)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (24, (2, 0, 3)), (frames, (0, 0, 0))),
    }
    return {"id": "talk", "fps": 24, "frames": frames, "loop": True, "tracks": t, "root": []}


def point(frames=36):
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (8, (-85, 10, 0)), (frames - 6, (-85, 10, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (8, (-5, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (8, (0, 0, -10)), (frames - 6, (0, 0, -10)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (8, (0, 0, -12)), (frames - 6, (0, 0, -12)), (frames, (0, 0, 0))),
    }
    return {"id": "point", "fps": 24, "frames": frames, "loop": False, "tracks": t, "root": []}


def cheer(frames=32):
    h = frames // 2
    t = {
        "upper_arm.L": _k((0, (-10, -160, 0)), (h, (-10, -140, 0)), (frames, (-10, -160, 0))),
        "upper_arm.R": _k((0, (-10, 160, 0)), (h, (-10, 140, 0)), (frames, (-10, 160, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (h, (-20, 0, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (h, (-20, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (-12, 0, 0)), (frames, (-12, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (h // 2, (0, 0, 0.12)), (h, (0, 0, 0)), (h + h // 2, (0, 0, 0.12)), (frames, (0, 0, 0)))
    return {"id": "cheer", "fps": 24, "frames": frames, "loop": True, "tracks": t, "root": root}


def jump(frames=30):
    t = {
        "thigh.L": _k((0, (0, 0, 0)), (6, (-45, 0, 0)), (11, (5, 0, 0)), (18, (-30, 0, 0)), (24, (-40, 0, 0)), (frames, (0, 0, 0))),
        "thigh.R": _k((0, (0, 0, 0)), (6, (-45, 0, 0)), (11, (5, 0, 0)), (18, (-30, 0, 0)), (24, (-40, 0, 0)), (frames, (0, 0, 0))),
        "shin.L": _k((0, (0, 0, 0)), (6, (80, 0, 0)), (11, (0, 0, 0)), (18, (50, 0, 0)), (24, (70, 0, 0)), (frames, (0, 0, 0))),
        "shin.R": _k((0, (0, 0, 0)), (6, (80, 0, 0)), (11, (0, 0, 0)), (18, (50, 0, 0)), (24, (70, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (6, (40, 0, 0)), (11, (-150, -20, 0)), (20, (-60, -30, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (6, (40, 0, 0)), (11, (-150, 20, 0)), (20, (-60, 30, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (6, (25, 0, 0)), (11, (-5, 0, 0)), (24, (15, 0, 0)), (frames, (0, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (6, (0, 0, -0.25)), (11, (0, 0, 0.1)), (15, (0, 0, 0.55)), (20, (0, 0, 0.1)),
              (24, (0, 0, -0.2)), (frames, (0, 0, 0)))
    return {"id": "jump", "fps": 24, "frames": frames, "loop": False, "tracks": t, "root": root}


def think(frames=48):
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (10, (-40, 10, 0)), (frames - 8, (-40, 10, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (10, (-120, 0, 0)), (frames - 8, (-120, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (10, (-25, -5, 0)), (frames - 8, (-25, -5, 0)), (frames, (0, 0, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (10, (-80, 0, 25)), (frames - 8, (-80, 0, 25)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (12, (-6, 8, -10)), (frames - 8, (-6, 8, -10)), (frames, (0, 0, 0))),
    }
    return {"id": "think", "fps": 24, "frames": frames, "loop": False, "tracks": t, "root": []}


def aim(frames=24):
    """Two-handed aim (rifle) held: right hand at the grip, left hand forward."""
    t = {
        "upper_arm.R": _k((0, (-70, 25, 0)), (frames, (-70, 25, 0))),
        "forearm.R": _k((0, (-60, 0, 40)), (frames, (-60, 0, 40))),
        "upper_arm.L": _k((0, (-80, -5, 0)), (frames, (-80, -5, 0))),
        "forearm.L": _k((0, (-20, 0, -30)), (frames, (-20, 0, -30))),
        "chest": _k((0, (5, 0, 0)), (frames, (5, 0, 0))),
        "head": _k((0, (5, 0, 0)), (frames, (5, 0, 0))),
    }
    return {"id": "aim", "fps": 24, "frames": frames, "loop": True, "tracks": t, "root": []}


def swing(frames=24):
    """One-handed overhead weapon swing (sword, pickaxe, tool)."""
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (8, (-170, 20, 0)), (13, (-30, 5, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (8, (-30, 0, 0)), (13, (-10, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (8, (-8, 0, -15)), (13, (15, 0, 10)), (frames, (0, 0, 0))),
    }
    return {"id": "swing", "fps": 24, "frames": frames, "loop": False, "tracks": t, "root": []}


ALL = {f.__name__: f for f in (idle, walk, run, wave, talk, point, cheer, jump, think, aim, swing)}
ALL.update(_moves.ALL)


def get(clip_id):
    c = ALL[clip_id]()
    for k, v in _moves.BASIC_META.get(clip_id, {}).items():
        c.setdefault(k, v)
    c.setdefault("layer", "base" if c.get("loop") else "full")
    return c


def info(clip_id):
    """Metadata only (layer, additive, free, reach, contact, release, pin, frames, loop)."""
    c = get(clip_id)
    return {k: c.get(k) for k in ("id", "frames", "loop", "layer", "additive", "free", "ground", "reach", "contact", "release", "pin", "emotion")}


EMOTION_BODY = _moves.EMOTION_BODY


# ----------------------------------------------------------------- sampling
def _ease(u):
    return u * u * (3 - 2 * u)


def sample_track(keys, frame, length, loop):
    """Linear-in-time, eased value of a key list at `frame` (clip-local)."""
    if not keys:
        return None
    if loop and length > 0:
        frame = frame % length
    if frame <= keys[0][0]:
        return keys[0][1]
    for (f0, v0), (f1, v1) in zip(keys, keys[1:]):
        if f0 <= frame <= f1:
            u = 0.0 if f1 == f0 else _ease((frame - f0) / (f1 - f0))
            return [a + (b - a) * u for a, b in zip(v0, v1)]
    return keys[-1][1]


def weight_at(p, frame):
    """Blend weight of a placement at a frame: fades in after start, out before end."""
    fade = p.get("fade", 0)
    fi, fo = p.get("fade_in", fade), p.get("fade_out", fade)
    w = p.get("weight", 1.0)
    if fi:
        w *= min(1.0, (frame - p["start"] + 1) / fi)
    if fo:
        w *= min(1.0, (p["end"] - frame) / fo)
    return max(0.0, w)


def local_frame(p, frame):
    """Clip-local frame for a placement: starts at offset, plays at rate."""
    return p.get("offset", 0) + (frame - p["start"]) * p.get("rate", 1.0)


def pose_at(placements, frame):
    """Layered clip timeline -> ({bone: [rx, ry, rz]}, [x, y, z] root offset).

    placements: [{"clip": clip, "start": f, "end": f, "layer": n, "fade": frames}]
    plus optional fade_in / fade_out (override fade), rate (playback speed),
    offset (clip frame to start from), weight (0..1) and additive. For each
    bone the highest active layer that has a track wins (an upper-body wave
    over a walk); fades blend between a clip and what is below it. Additive
    placements (or clips marked additive) add their rotations on top instead.
    """
    bones, root, root_layer = {}, [0.0, 0.0, 0.0], -1
    for p in sorted(placements, key=lambda p: p.get("layer", 0)):
        if not (p["start"] <= frame < p["end"]):
            continue
        c = p["clip"]
        local = local_frame(p, frame)
        w = weight_at(p, frame)
        add = p.get("additive", c.get("additive", False))
        for bone, keys in c["tracks"].items():
            v = sample_track(keys, local, c["frames"], c["loop"])
            below = bones.get(bone, [0.0, 0.0, 0.0])
            bones[bone] = [b + a * w for a, b in zip(v, below)] if add else [b + (a - b) * w for a, b in zip(v, below)]
        if c.get("root"):
            v = sample_track(c["root"], local, c["frames"], c["loop"])
            if add:
                root = [b + a * w for a, b in zip(v, root)]
            elif p.get("layer", 0) >= root_layer:
                root = [b + (a - b) * w for a, b in zip(v, root)]
                root_layer = p.get("layer", 0)
    return bones, root


def support(placements, frame):
    """(lock, body) at a frame. lock: how much the feet are held on the ground
    (0 while a clip that leaves it plays: jump, fall, climb); body: how much
    the whole body counts as resting on the floor (lying down)."""
    free = body = 0.0
    for p in placements:
        if p["start"] <= frame < p["end"]:
            w = weight_at(p, frame)
            if p["clip"].get("free"):
                free = max(free, w)
            if p["clip"].get("ground") == "body":
                body = max(body, w)
    return 1.0 - min(1.0, free), min(1.0, body)


def natural_speed(clip, leg=1.0):
    """Ground speed (m/s per metre of leg) at which a looping gait clip's feet do
    not slide: the swing of the thigh moves the foot ~2*leg*sin(range/2) per
    half cycle."""
    keys = clip["tracks"].get("thigh.L")
    if not keys or not clip.get("loop"):
        return 0.0
    xs = [v[0] for _, v in keys]
    stride = 2 * leg * math.sin(math.radians(max(xs) - min(xs)) / 2)
    return 2 * stride / (clip["frames"] / clip.get("fps", 24))


def deg(v):
    return [math.radians(x) for x in v]
