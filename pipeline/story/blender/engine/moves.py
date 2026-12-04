"""More animation clips on the canonical skeleton (see clips.py for the
conventions). Pure Python (no bpy); merged into clips.ALL.

Conventions (character frame, degrees, relative to the I-pose):
  hanging limbs: rx < 0 forward/up in front, rx > 0 backward; ry > 0 moves a
  limb towards the character's right (-X), ry < 0 towards its left (+X).
  spine, chest, head: rx > 0 bends forward/down, rx < 0 back/up; rz > 0 turns
  to the character's left. forearm rx < 0 bends the elbow (hand up in front);
  shin rx > 0 bends the knee. root [x, y, z] in metres for 1 m hips; y < 0 is
  forward.

Clip metadata the director reads (all optional):
  layer     "base" (locomotion, loops), "full" (whole-body action over the
            base), "upper" (gesture over the base), "add" (added on top)
  additive  rotations are added to what is below instead of replacing it
  free      feet may leave the ground (no ground lock): jumps, falls, climbing
  reach     {"hand": "R"|"L"|"both", "frame": f}: the hand arrives here (IK target)
  contact   frame of a hit (fights) or a tool strike (mining)
  release   frame an object leaves the hand (drop, give)
  pin       "seat": the hips sit on a seat while this plays
  ground    "body": the lowest point of the whole body rests on the floor
            (lying down), not just the feet
"""


def _k(*pairs):
    return [[f, list(v)] for f, v in pairs]


def _c(cid, frames, tracks, root=None, loop=False, **meta):
    return {"id": cid, "fps": 24, "frames": frames, "loop": loop, "tracks": tracks, "root": root or [], **meta}


def mirror(clip, cid):
    """The same clip with left and right swapped (a left punch from a right punch)."""
    def side(b):
        return b[:-2] + (".R" if b.endswith(".L") else ".L") if b.endswith((".L", ".R")) else b
    tracks = {side(b): [[f, [v[0], -v[1], -v[2]]] for f, v in keys] for b, keys in clip["tracks"].items()}
    root = [[f, [-v[0], v[1], v[2]]] for f, v in clip.get("root", [])]
    out = {**clip, "id": cid, "tracks": tracks, "root": root}
    if isinstance(out.get("reach"), dict) and out["reach"].get("hand") in ("L", "R"):
        out["reach"] = {**out["reach"], "hand": "L" if out["reach"]["hand"] == "R" else "R"}
    return out


# ----------------------------------------------------------------- locomotion
def sprint(frames=12):
    h, q = frames // 2, frames // 4
    t = {
        "thigh.L": _k((0, (-65, 0, 0)), (h, (45, 0, 0)), (frames, (-65, 0, 0))),
        "thigh.R": _k((0, (45, 0, 0)), (h, (-65, 0, 0)), (frames, (45, 0, 0))),
        "shin.L": _k((0, (25, 0, 0)), (q, (20, 0, 0)), (h, (55, 0, 0)), (h + q, (115, 0, 0)), (frames, (25, 0, 0))),
        "shin.R": _k((0, (55, 0, 0)), (q, (115, 0, 0)), (h, (25, 0, 0)), (h + q, (20, 0, 0)), (frames, (55, 0, 0))),
        "upper_arm.L": _k((0, (60, 0, -8)), (h, (-70, 0, -8)), (frames, (60, 0, -8))),
        "upper_arm.R": _k((0, (-70, 0, 8)), (h, (60, 0, 8)), (frames, (-70, 0, 8))),
        "forearm.L": _k((0, (-85, 0, 0)), (frames, (-85, 0, 0))),
        "forearm.R": _k((0, (-85, 0, 0)), (frames, (-85, 0, 0))),
        "chest": _k((0, (20, 0, -8)), (h, (20, 0, 8)), (frames, (20, 0, -8))),
        "head": _k((0, (-12, 0, 0)), (frames, (-12, 0, 0))),
        "hips": _k((0, (0, 0, 6)), (h, (0, 0, -6)), (frames, (0, 0, 6))),
    }
    root = _k((0, (0, 0, 0.03)), (q, (0, 0, 0.1)), (h, (0, 0, 0.03)), (h + q, (0, 0, 0.1)), (frames, (0, 0, 0.03)))
    return _c("sprint", frames, t, root, loop=True, layer="base")


def fall(frames=16):
    h = frames // 2
    t = {
        "upper_arm.L": _k((0, (-30, -120, 0)), (h, (-70, -145, 0)), (frames, (-30, -120, 0))),
        "upper_arm.R": _k((0, (-70, 145, 0)), (h, (-30, 120, 0)), (frames, (-70, 145, 0))),
        "forearm.L": _k((0, (-30, 0, 0)), (frames, (-30, 0, 0))),
        "forearm.R": _k((0, (-30, 0, 0)), (frames, (-30, 0, 0))),
        "thigh.L": _k((0, (-45, 0, 0)), (h, (-10, 0, 0)), (frames, (-45, 0, 0))),
        "thigh.R": _k((0, (-10, 0, 0)), (h, (-45, 0, 0)), (frames, (-10, 0, 0))),
        "shin.L": _k((0, (60, 0, 0)), (h, (25, 0, 0)), (frames, (60, 0, 0))),
        "shin.R": _k((0, (25, 0, 0)), (h, (60, 0, 0)), (frames, (25, 0, 0))),
        "chest": _k((0, (-12, 0, 0)), (frames, (-12, 0, 0))),
        "head": _k((0, (10, 0, 0)), (frames, (10, 0, 0))),
    }
    return _c("fall", frames, t, loop=True, layer="base", free=True)


def land(frames=16):
    t = {
        "thigh.L": _k((0, (0, 0, 0)), (3, (-50, 0, 0)), (frames, (0, 0, 0))),
        "thigh.R": _k((0, (0, 0, 0)), (3, (-50, 0, 0)), (frames, (0, 0, 0))),
        "shin.L": _k((0, (0, 0, 0)), (3, (90, 0, 0)), (frames, (0, 0, 0))),
        "shin.R": _k((0, (0, 0, 0)), (3, (90, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (3, (25, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (3, (-25, -30, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (3, (-25, 30, 0)), (frames, (0, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (3, (0, 0, -0.2)), (frames, (0, 0, 0)))
    return _c("land", frames, t, root, layer="full")


def climb(frames=32):
    h = frames // 2
    t = {
        "upper_arm.L": _k((0, (-170, -5, 0)), (h, (-115, -5, 0)), (frames, (-170, -5, 0))),
        "upper_arm.R": _k((0, (-115, 5, 0)), (h, (-170, 5, 0)), (frames, (-115, 5, 0))),
        "forearm.L": _k((0, (-10, 0, 0)), (h, (-65, 0, 0)), (frames, (-10, 0, 0))),
        "forearm.R": _k((0, (-65, 0, 0)), (h, (-10, 0, 0)), (frames, (-65, 0, 0))),
        "thigh.L": _k((0, (-65, 0, 0)), (h, (-10, 0, 0)), (frames, (-65, 0, 0))),
        "thigh.R": _k((0, (-10, 0, 0)), (h, (-65, 0, 0)), (frames, (-10, 0, 0))),
        "shin.L": _k((0, (85, 0, 0)), (h, (20, 0, 0)), (frames, (85, 0, 0))),
        "shin.R": _k((0, (20, 0, 0)), (h, (85, 0, 0)), (frames, (20, 0, 0))),
        "chest": _k((0, (5, 0, 0)), (frames, (5, 0, 0))),
        "head": _k((0, (-15, 0, 0)), (frames, (-15, 0, 0))),
    }
    return _c("climb", frames, t, loop=True, layer="base", free=True)


# ----------------------------------------------------------------- sitting
def sit_down(frames=24):
    t = {
        "thigh.L": _k((0, (0, 0, 0)), (14, (-70, 0, 0)), (frames, (-90, 0, 0))),
        "thigh.R": _k((0, (0, 0, 0)), (14, (-70, 0, 0)), (frames, (-90, 0, 0))),
        "shin.L": _k((0, (0, 0, 0)), (14, (80, 0, 0)), (frames, (90, 0, 0))),
        "shin.R": _k((0, (0, 0, 0)), (14, (80, 0, 0)), (frames, (90, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (10, (25, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (12, (-30, -10, 0)), (frames, (-25, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (12, (-30, 10, 0)), (frames, (-25, 0, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (frames, (-50, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (frames, (-50, 0, 0))),
    }
    return _c("sit_down", frames, t, layer="full", pin="seat")


def sit(frames=96):
    h = frames // 2
    t = {
        "thigh.L": _k((0, (-90, 0, 0)), (frames, (-90, 0, 0))),
        "thigh.R": _k((0, (-90, 0, 0)), (frames, (-90, 0, 0))),
        "shin.L": _k((0, (90, 0, 0)), (frames, (90, 0, 0))),
        "shin.R": _k((0, (90, 0, 0)), (frames, (90, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (h, (3, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (h, (3, 0, 4)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (-25, 0, 0)), (frames, (-25, 0, 0))),
        "upper_arm.R": _k((0, (-25, 0, 0)), (frames, (-25, 0, 0))),
        "forearm.L": _k((0, (-50, 0, 0)), (frames, (-50, 0, 0))),
        "forearm.R": _k((0, (-50, 0, 0)), (frames, (-50, 0, 0))),
    }
    return _c("sit", frames, t, loop=True, layer="base", pin="seat")


def stand_up(frames=24):
    t = {
        "thigh.L": _k((0, (-90, 0, 0)), (10, (-60, 0, 0)), (frames, (0, 0, 0))),
        "thigh.R": _k((0, (-90, 0, 0)), (10, (-60, 0, 0)), (frames, (0, 0, 0))),
        "shin.L": _k((0, (90, 0, 0)), (10, (80, 0, 0)), (frames, (0, 0, 0))),
        "shin.R": _k((0, (90, 0, 0)), (10, (80, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (10, (30, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (-25, 0, 0)), (10, (-35, -10, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (-25, 0, 0)), (10, (-35, 10, 0)), (frames, (0, 0, 0))),
        "forearm.L": _k((0, (-50, 0, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (-50, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("stand_up", frames, t, layer="full", pin="seat")


# ----------------------------------------------------------------- conversation
def listen(frames=96):
    t = {
        "head": _k((0, (0, 0, 0)), (20, (6, 0, 4)), (30, (0, 0, 4)), (60, (5, 0, -3)), (70, (0, 0, -3)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (48, (0, 0, 2)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, -3, 0)), (48, (2, -4, 0)), (frames, (0, -3, 0))),
        "upper_arm.R": _k((0, (0, 3, 0)), (48, (2, 4, 0)), (frames, (0, 3, 0))),
    }
    return _c("listen", frames, t, loop=True, layer="upper")


def look_around(frames=60):
    t = {
        "head": _k((0, (0, 0, 0)), (15, (-3, 0, 45)), (35, (-3, 0, -45)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (15, (0, 0, 12)), (35, (0, 0, -12)), (frames, (0, 0, 0))),
    }
    return _c("look_around", frames, t, layer="upper")


def nod(frames=24):
    t = {"head": _k((0, (0, 0, 0)), (5, (14, 0, 0)), (10, (0, 0, 0)), (15, (12, 0, 0)), (frames, (0, 0, 0)))}
    return _c("nod", frames, t, layer="upper")


def shake_head(frames=30):
    t = {"head": _k((0, (0, 0, 0)), (6, (0, 0, 18)), (13, (0, 0, -18)), (20, (0, 0, 14)), (frames, (0, 0, 0)))}
    return _c("shake_head", frames, t, layer="upper")


def shrug(frames=32):
    t = {
        "upper_arm.L": _k((0, (0, 0, 0)), (8, (-20, -25, 0)), (22, (-20, -25, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (8, (-20, 25, 0)), (22, (-20, 25, 0)), (frames, (0, 0, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (8, (-75, 0, -30)), (22, (-75, 0, -30)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (8, (-75, 0, 30)), (22, (-75, 0, 30)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (10, (-4, 0, 6)), (22, (-4, 0, 6)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (8, (-4, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("shrug", frames, t, layer="upper")


def beckon(frames=40):
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (8, (-65, 10, 0)), (32, (-65, 10, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (8, (-20, 0, 0)), (14, (-95, 0, 0)), (20, (-20, 0, 0)), (26, (-95, 0, 0)),
                        (32, (-20, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (10, (-4, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("beckon", frames, t, layer="upper")


def clap(frames=36):
    out_l, in_l = (-55, -30, 0), (-55, 8, 0)
    out_r, in_r = (-55, 30, 0), (-55, -8, 0)
    t = {
        "upper_arm.L": _k((0, (0, 0, 0)), (6, out_l), (9, in_l), (12, out_l), (15, in_l), (18, out_l), (21, in_l),
                          (28, (-50, -20, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (6, out_r), (9, in_r), (12, out_r), (15, in_r), (18, out_r), (21, in_r),
                          (28, (-50, 20, 0)), (frames, (0, 0, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (6, (-50, 0, 0)), (28, (-50, 0, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (6, (-50, 0, 0)), (28, (-50, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("clap", frames, t, layer="upper")


def facepalm(frames=44):
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (12, (-120, -10, 0)), (34, (-120, -10, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (12, (-125, 0, 0)), (34, (-125, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (12, (20, 0, 0)), (34, (22, 0, 4)), (frames, (0, 0, 0))),
    }
    return _c("facepalm", frames, t, layer="upper")


def cross_arms(frames=48):
    t = {
        "upper_arm.L": _k((0, (-35, 25, 0)), (frames, (-35, 25, 0))),
        "upper_arm.R": _k((0, (-38, -25, 0)), (frames, (-38, -25, 0))),
        "forearm.L": _k((0, (-80, 40, 0)), (frames, (-80, 40, 0))),
        "forearm.R": _k((0, (-80, -40, 0)), (frames, (-80, -40, 0))),
        "head": _k((0, (0, 0, 0)), (24, (-3, 0, 3)), (frames, (0, 0, 0))),
    }
    return _c("cross_arms", frames, t, loop=True, layer="upper")


def hands_on_hips(frames=48):
    t = {
        "upper_arm.L": _k((0, (5, -35, 0)), (frames, (5, -35, 0))),
        "upper_arm.R": _k((0, (5, 35, 0)), (frames, (5, 35, 0))),
        "forearm.L": _k((0, (-20, 70, 0)), (frames, (-20, 70, 0))),
        "forearm.R": _k((0, (-20, -70, 0)), (frames, (-20, -70, 0))),
        "chest": _k((0, (-3, 0, 0)), (24, (-3, 0, 3)), (frames, (-3, 0, 0))),
    }
    return _c("hands_on_hips", frames, t, loop=True, layer="upper")


# ----------------------------------------------------------------- objects
def pick_up(frames=32):
    t = {
        "hips": _k((0, (0, 0, 0)), (12, (30, 0, 0)), (20, (30, 0, 0)), (frames, (0, 0, 0))),
        "thigh.L": _k((0, (0, 0, 0)), (12, (-50, 0, 0)), (20, (-50, 0, 0)), (frames, (0, 0, 0))),
        "thigh.R": _k((0, (0, 0, 0)), (12, (-50, 0, 0)), (20, (-50, 0, 0)), (frames, (0, 0, 0))),
        "shin.L": _k((0, (0, 0, 0)), (12, (55, 0, 0)), (20, (55, 0, 0)), (frames, (0, 0, 0))),
        "shin.R": _k((0, (0, 0, 0)), (12, (55, 0, 0)), (20, (55, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (12, (35, 0, 0)), (20, (35, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (12, (15, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (12, (-45, 5, 0)), (20, (-45, 5, 0)), (frames, (-30, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (12, (-10, 0, 0)), (frames, (-60, 0, 0))),
    }
    return _c("pick_up", frames, t, layer="full", reach={"hand": "R", "frame": 14})


def carry(frames=48):
    t = {
        "upper_arm.R": _k((0, (-30, 5, 0)), (24, (-32, 5, 0)), (frames, (-30, 5, 0))),
        "forearm.R": _k((0, (-70, 0, 0)), (frames, (-70, 0, 0))),
    }
    return _c("carry", frames, t, loop=True, layer="upper")


def drop(frames=24):
    t = {
        "upper_arm.R": _k((0, (-30, 5, 0)), (8, (-60, 5, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (-60, 0, 0)), (8, (-10, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (8, (8, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("drop", frames, t, layer="upper", release=9)


def give(frames=36):
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (12, (-75, 5, 0)), (24, (-75, 5, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (12, (-15, 0, 0)), (24, (-15, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (12, (8, 0, -5)), (24, (8, 0, -5)), (frames, (0, 0, 0))),
    }
    return _c("give", frames, t, layer="upper", reach={"hand": "R", "frame": 14}, release=22)


def take(frames=36):
    """The other side of a give: reach out, close the hand, bring it in."""
    c = give(frames)
    return {**c, "id": "take", "release": None, "reach": {"hand": "R", "frame": 18}}


def place(frames=28):
    t = {
        "hips": _k((0, (0, 0, 0)), (14, (15, 0, 0)), (frames, (0, 0, 0))),
        "thigh.L": _k((0, (0, 0, 0)), (14, (-25, 0, 0)), (frames, (0, 0, 0))),
        "thigh.R": _k((0, (0, 0, 0)), (14, (-25, 0, 0)), (frames, (0, 0, 0))),
        "shin.L": _k((0, (0, 0, 0)), (14, (30, 0, 0)), (frames, (0, 0, 0))),
        "shin.R": _k((0, (0, 0, 0)), (14, (30, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (14, (25, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (14, (-70, 5, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (14, (-5, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("place", frames, t, layer="full", reach={"hand": "R", "frame": 14}, release=14)


def mine(frames=18):
    t = {
        "upper_arm.R": _k((0, (-150, 15, 0)), (7, (-160, 15, 0)), (11, (-35, 5, 0)), (frames, (-150, 15, 0))),
        "forearm.R": _k((0, (-30, 0, 0)), (11, (-5, 0, 0)), (frames, (-30, 0, 0))),
        "chest": _k((0, (-5, 0, -10)), (11, (18, 0, 8)), (frames, (-5, 0, -10))),
        "upper_arm.L": _k((0, (-10, 0, 0)), (11, (-30, 0, 0)), (frames, (-10, 0, 0))),
        "head": _k((0, (5, 0, 0)), (11, (12, 0, 0)), (frames, (5, 0, 0))),
    }
    return _c("mine", frames, t, loop=True, layer="full", contact=11)


def open_door(frames=36):
    t = {
        "upper_arm.R": _k((0, (0, 0, 0)), (10, (-70, 5, 0)), (18, (-70, 5, 0)), (26, (-55, 5, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (10, (-20, 0, 0)), (18, (-30, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (10, (10, 0, -5)), (26, (5, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("open_door", frames, t, layer="upper", reach={"hand": "R", "frame": 12}, contact=14)


def push(frames=30):
    t = {
        "upper_arm.L": _k((0, (0, 0, 0)), (10, (-80, -5, 0)), (22, (-85, -5, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (10, (-80, 5, 0)), (22, (-85, 5, 0)), (frames, (0, 0, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (10, (-30, 0, 0)), (22, (-5, 0, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (10, (-30, 0, 0)), (22, (-5, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (10, (15, 0, 0)), (frames, (0, 0, 0))),
        "thigh.L": _k((0, (0, 0, 0)), (10, (-20, 0, 0)), (frames, (0, 0, 0))),
        "thigh.R": _k((0, (0, 0, 0)), (10, (15, 0, 0)), (frames, (0, 0, 0))),
    }
    return _c("push", frames, t, layer="full", reach={"hand": "both", "frame": 12}, contact=14)


# ----------------------------------------------------------------- fighting
def punch(frames=20):
    t = {
        "upper_arm.R": _k((0, (-40, 10, 0)), (5, (15, 10, 0)), (9, (-90, 5, 0)), (13, (-90, 5, 0)), (frames, (-40, 10, 0))),
        "forearm.R": _k((0, (-100, 0, 0)), (5, (-120, 0, 0)), (9, (-5, 0, 0)), (13, (-10, 0, 0)), (frames, (-100, 0, 0))),
        "upper_arm.L": _k((0, (-50, -10, 0)), (frames, (-50, -10, 0))),
        "forearm.L": _k((0, (-110, 0, 0)), (frames, (-110, 0, 0))),
        "chest": _k((0, (5, 0, 0)), (5, (5, 0, 20)), (9, (10, 0, -25)), (frames, (5, 0, 0))),
        "hips": _k((0, (0, 0, 0)), (5, (0, 0, 10)), (9, (0, 0, -10)), (frames, (0, 0, 0))),
        "thigh.L": _k((0, (-15, 0, 0)), (frames, (-15, 0, 0))),
        "thigh.R": _k((0, (10, 0, 0)), (frames, (10, 0, 0))),
        "shin.L": _k((0, (15, 0, 0)), (frames, (15, 0, 0))),
        "shin.R": _k((0, (15, 0, 0)), (frames, (15, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (9, (0, -0.08, 0)), (frames, (0, 0, 0)))
    return _c("punch", frames, t, root, layer="full", contact=9)


def kick(frames=26):
    t = {
        "thigh.R": _k((0, (0, 0, 0)), (8, (-30, 0, 0)), (12, (-85, 0, 0)), (16, (-85, 0, 0)), (frames, (0, 0, 0))),
        "shin.R": _k((0, (0, 0, 0)), (8, (90, 0, 0)), (12, (5, 0, 0)), (16, (10, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (12, (-15, 0, 0)), (frames, (0, 0, 0))),
        "hips": _k((0, (0, 0, 0)), (12, (-10, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (12, (-20, -45, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (12, (-20, 45, 0)), (frames, (0, 0, 0))),
    }
    return _c("kick", frames, t, layer="full", contact=12)


def block(frames=24):
    t = {
        "upper_arm.L": _k((0, (-105, -12, 0)), (frames, (-105, -12, 0))),
        "upper_arm.R": _k((0, (-105, 12, 0)), (frames, (-105, 12, 0))),
        "forearm.L": _k((0, (-115, 0, 0)), (frames, (-115, 0, 0))),
        "forearm.R": _k((0, (-115, 0, 0)), (frames, (-115, 0, 0))),
        "chest": _k((0, (8, 0, 0)), (frames, (8, 0, 0))),
        "head": _k((0, (8, 0, 0)), (frames, (8, 0, 0))),
        "thigh.L": _k((0, (-15, 0, 0)), (frames, (-15, 0, 0))),
        "thigh.R": _k((0, (-15, 0, 0)), (frames, (-15, 0, 0))),
        "shin.L": _k((0, (25, 0, 0)), (frames, (25, 0, 0))),
        "shin.R": _k((0, (25, 0, 0)), (frames, (25, 0, 0))),
    }
    return _c("block", frames, t, loop=True, layer="full")


def hit_react(frames=22):
    t = {
        "head": _k((0, (0, 0, 0)), (3, (-25, 0, 10)), (10, (-5, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (3, (-20, 0, 8)), (10, (-5, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (3, (10, -40, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (3, (10, 40, 0)), (frames, (0, 0, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (3, (-30, 0, 0)), (frames, (0, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (3, (-30, 0, 0)), (frames, (0, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (4, (0, 0.16, 0)), (frames, (0, 0, 0)))
    return _c("hit_react", frames, t, root, layer="full")


def knockdown(frames=36):
    t = {
        "hips": _k((0, (0, 0, 0)), (10, (-30, 0, 0)), (24, (-88, 0, 0)), (frames, (-90, 0, 0))),
        "thigh.L": _k((0, (0, 0, 0)), (10, (-30, 0, 0)), (24, (-10, 0, 0)), (frames, (-5, 0, 0))),
        "thigh.R": _k((0, (0, 0, 0)), (10, (-35, 0, 0)), (24, (-15, 0, 0)), (frames, (-8, 0, 0))),
        "shin.L": _k((0, (0, 0, 0)), (10, (40, 0, 0)), (frames, (10, 0, 0))),
        "shin.R": _k((0, (0, 0, 0)), (10, (45, 0, 0)), (frames, (15, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (10, (-60, -60, 0)), (24, (-20, -80, 0)), (frames, (-10, -85, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (10, (-60, 60, 0)), (24, (-20, 80, 0)), (frames, (-10, 85, 0))),
        "head": _k((0, (0, 0, 0)), (10, (-20, 0, 0)), (frames, (-10, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (10, (0, 0.15, -0.1)), (24, (0, 0.35, -0.8)), (28, (0, 0.35, -0.75)), (frames, (0, 0.35, -0.82)))
    return _c("knockdown", frames, t, root, layer="full", ground="body")


def lie(frames=48):
    t = {
        "hips": _k((0, (-90, 0, 0)), (frames, (-90, 0, 0))),
        "thigh.L": _k((0, (-5, 0, 0)), (frames, (-5, 0, 0))),
        "thigh.R": _k((0, (-8, 0, 0)), (frames, (-8, 0, 0))),
        "shin.L": _k((0, (10, 0, 0)), (frames, (10, 0, 0))),
        "shin.R": _k((0, (15, 0, 0)), (frames, (15, 0, 0))),
        "upper_arm.L": _k((0, (-10, -85, 0)), (frames, (-10, -85, 0))),
        "upper_arm.R": _k((0, (-10, 85, 0)), (frames, (-10, 85, 0))),
        "chest": _k((0, (0, 0, 0)), (24, (-3, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (-10, 0, 0)), (frames, (-10, 0, 0))),
    }
    root = _k((0, (0, 0.35, -0.82)), (frames, (0, 0.35, -0.82)))
    return _c("lie", frames, t, root, loop=True, layer="base", ground="body")


def get_up(frames=40):
    t = {
        "hips": _k((0, (-90, 0, 0)), (14, (-45, 0, 0)), (26, (25, 0, 0)), (frames, (0, 0, 0))),
        "thigh.L": _k((0, (-5, 0, 0)), (14, (-80, 0, 0)), (26, (-95, 0, 0)), (frames, (0, 0, 0))),
        "thigh.R": _k((0, (-8, 0, 0)), (14, (-80, 0, 0)), (26, (-95, 0, 0)), (frames, (0, 0, 0))),
        "shin.L": _k((0, (10, 0, 0)), (14, (100, 0, 0)), (26, (120, 0, 0)), (frames, (0, 0, 0))),
        "shin.R": _k((0, (15, 0, 0)), (14, (100, 0, 0)), (26, (120, 0, 0)), (frames, (0, 0, 0))),
        "chest": _k((0, (0, 0, 0)), (14, (30, 0, 0)), (26, (20, 0, 0)), (frames, (0, 0, 0))),
        "upper_arm.L": _k((0, (-10, -85, 0)), (14, (30, -20, 0)), (26, (-40, -10, 0)), (frames, (0, 0, 0))),
        "upper_arm.R": _k((0, (-10, 85, 0)), (14, (30, 20, 0)), (26, (-40, 10, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (-10, 0, 0)), (14, (10, 0, 0)), (frames, (0, 0, 0))),
    }
    root = _k((0, (0, 0.35, -0.82)), (14, (0, 0.25, -0.6)), (26, (0, 0.1, -0.4)), (frames, (0, 0, 0)))
    return _c("get_up", frames, t, root, layer="full", ground="body")


# ----------------------------------------------------------------- emotions (added on top of anything)
def cower(frames=32):
    chest = [(f, (15, 0, 2 if (f // 2) % 2 else -2)) for f in range(0, frames + 1, 2)]
    chest[-1] = (frames, chest[0][1])
    t = {
        "chest": _k(*chest),
        "head": _k((0, (12, 0, 0)), (frames, (12, 0, 0))),
        "upper_arm.L": _k((0, (-55, 8, 0)), (frames, (-55, 8, 0))),
        "upper_arm.R": _k((0, (-55, -8, 0)), (frames, (-55, -8, 0))),
        "forearm.L": _k((0, (-90, 0, 0)), (frames, (-90, 0, 0))),
        "forearm.R": _k((0, (-90, 0, 0)), (frames, (-90, 0, 0))),
        "thigh.L": _k((0, (-15, 0, 0)), (frames, (-15, 0, 0))),
        "thigh.R": _k((0, (-15, 0, 0)), (frames, (-15, 0, 0))),
        "shin.L": _k((0, (25, 0, 0)), (frames, (25, 0, 0))),
        "shin.R": _k((0, (25, 0, 0)), (frames, (25, 0, 0))),
    }
    root = _k((0, (0, 0.05, 0)), (frames, (0, 0.05, 0)))
    return _c("cower", frames, t, root, loop=True, layer="add", additive=True, emotion="scared")


def startle(frames=24):
    t = {
        "chest": _k((0, (0, 0, 0)), (4, (-15, 0, 0)), (frames, (0, 0, 0))),
        "head": _k((0, (0, 0, 0)), (4, (-12, 0, 0)), (frames, (-3, 0, 0))),
        "upper_arm.L": _k((0, (0, 0, 0)), (4, (-40, -50, 0)), (frames, (-10, -10, 0))),
        "upper_arm.R": _k((0, (0, 0, 0)), (4, (-40, 50, 0)), (frames, (-10, 10, 0))),
        "forearm.L": _k((0, (0, 0, 0)), (4, (-60, 0, 0)), (frames, (-10, 0, 0))),
        "forearm.R": _k((0, (0, 0, 0)), (4, (-60, 0, 0)), (frames, (-10, 0, 0))),
    }
    root = _k((0, (0, 0, 0)), (4, (0, 0.12, 0)), (frames, (0, 0.04, 0)))
    return _c("startle", frames, t, root, layer="add", additive=True, emotion="surprised")


def slump(frames=96):
    h = frames // 2
    t = {
        "chest": _k((0, (16, 0, 0)), (h, (19, 0, 2)), (frames, (16, 0, 0))),
        "head": _k((0, (18, 0, 0)), (h, (22, 0, -2)), (frames, (18, 0, 0))),
        "upper_arm.L": _k((0, (-4, 4, 0)), (frames, (-4, 4, 0))),
        "upper_arm.R": _k((0, (-4, -4, 0)), (frames, (-4, -4, 0))),
    }
    return _c("slump", frames, t, loop=True, layer="add", additive=True, emotion="sad")


def bounce(frames=24):
    q = frames // 4
    t = {
        "chest": _k((0, (-3, 0, 4)), (2 * q, (-3, 0, -4)), (frames, (-3, 0, 4))),
        "head": _k((0, (-6, 0, 0)), (frames, (-6, 0, 0))),
        "upper_arm.L": _k((0, (0, -10, 0)), (2 * q, (0, -4, 0)), (frames, (0, -10, 0))),
        "upper_arm.R": _k((0, (0, 4, 0)), (2 * q, (0, 10, 0)), (frames, (0, 4, 0))),
    }
    root = _k((0, (0, 0, 0)), (q, (0, 0, 0.06)), (2 * q, (0, 0, 0)), (3 * q, (0, 0, 0.06)), (frames, (0, 0, 0)))
    return _c("bounce", frames, t, root, loop=True, layer="add", additive=True, free=True, emotion="happy")


def tense(frames=48):
    chest = [(f, (9, 0, 2 if (f // 4) % 2 else -2)) for f in range(0, frames + 1, 4)]
    chest[-1] = (frames, chest[0][1])
    t = {
        "chest": _k(*chest),
        "head": _k((0, (6, 0, 0)), (frames, (6, 0, 0))),
        "upper_arm.L": _k((0, (8, -14, 0)), (frames, (8, -14, 0))),
        "upper_arm.R": _k((0, (8, 14, 0)), (frames, (8, 14, 0))),
        "forearm.L": _k((0, (-35, 0, 0)), (frames, (-35, 0, 0))),
        "forearm.R": _k((0, (-35, 0, 0)), (frames, (-35, 0, 0))),
    }
    return _c("tense", frames, t, loop=True, layer="add", additive=True, emotion="angry")


# ---- talking and listening: small additive head moves placed on the words (storyboard/timing.mjs)
def emphasis(frames=10):
    """A stressed word: the head dips and comes back, the chest follows a little."""
    t = {"head": _k((0, (0, 0, 0)), (3, (7, 0, 0)), (frames, (0, 0, 0))),
         "chest": _k((0, (0, 0, 0)), (3, (2, 0, 0)), (frames, (0, 0, 0)))}
    return _c("emphasis", frames, t, layer="add", additive=True)


def head_tilt(frames=30):
    """A question: the head tilts to one side and stays while the line ends."""
    t = {"head": _k((0, (0, 0, 0)), (6, (-2, 9, 0)), (frames - 6, (-2, 9, 0)), (frames, (0, 0, 0)))}
    return _c("head_tilt", frames, t, layer="add", additive=True)


def small_nod(frames=18):
    """A listener agreeing: two short nods, added on top of listening."""
    t = {"head": _k((0, (0, 0, 0)), (4, (9, 0, 0)), (8, (1, 0, 0)), (12, (6, 0, 0)), (frames, (0, 0, 0)))}
    return _c("small_nod", frames, t, layer="add", additive=True)


ALL = {f.__name__: f for f in (
    sprint, fall, land, climb, sit_down, sit, stand_up, listen, look_around, nod, shake_head, shrug, beckon, clap,
    facepalm, cross_arms, hands_on_hips, pick_up, carry, drop, give, take, place, mine, open_door, push, punch, kick,
    block, hit_react, knockdown, lie, get_up, cower, startle, slump, bounce, tense, emphasis, head_tilt, small_nod,
)}
ALL["punch_left"] = lambda: mirror(punch(), "punch_left")

# Which body-language clip goes with an emotion (added on top of what the character does).
EMOTION_BODY = {"scared": "cower", "surprised": "startle", "sad": "slump", "happy": "bounce", "angry": "tense"}

# Metadata for the clips in clips.py.
BASIC_META = {
    "idle": {"layer": "base"}, "walk": {"layer": "base"}, "run": {"layer": "base"},
    "jump": {"layer": "full", "free": True}, "wave": {"layer": "upper"}, "talk": {"layer": "upper"},
    "point": {"layer": "upper"}, "cheer": {"layer": "upper", "free": True}, "think": {"layer": "upper"},
    "aim": {"layer": "upper"}, "swing": {"layer": "upper", "contact": 13},
}
