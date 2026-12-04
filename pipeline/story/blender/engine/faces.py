"""Stylized faces: eyes, brows and a three-part mouth driven by small face
bones, so expressions and lip sync are just bone poses (and export with the
rig). Any adapter can put a face on any head.

Units are "face pixels": head height / 8 (one pixel of an 8x8 block face).
"""
import math

from mathutils import Quaternion, Vector

from . import geo

FACE_BONES = ["face.eye.L", "face.eye.R", "face.brow.L", "face.brow.R", "face.mouth", "face.mouth.L", "face.mouth.R"]

# Expressions: per bone {"loc": [x, z] face px (x = character's left), "scale": [sx, sz], "tilt": deg}.
EXPRESSIONS = {
    "neutral": {},
    "happy": {"face.mouth.L": {"loc": [0, 0.5]}, "face.mouth.R": {"loc": [0, 0.5]},
              "face.mouth": {"scale": [1.1, 0.8]}, "face.brow.L": {"loc": [0, 0.2]}, "face.brow.R": {"loc": [0, 0.2]},
              "face.eye.L": {"scale": [1, 0.8]}, "face.eye.R": {"scale": [1, 0.8]}},
    "sad": {"face.mouth.L": {"loc": [0, -0.5]}, "face.mouth.R": {"loc": [0, -0.5]},
            "face.brow.L": {"loc": [0, 0.1], "tilt": -18}, "face.brow.R": {"loc": [0, 0.1], "tilt": 18},
            "face.eye.L": {"scale": [1, 0.85]}, "face.eye.R": {"scale": [1, 0.85]}},
    "angry": {"face.brow.L": {"loc": [0, -0.35], "tilt": 22}, "face.brow.R": {"loc": [0, -0.35], "tilt": -22},
              "face.mouth": {"scale": [0.8, 1.0]}, "face.mouth.L": {"loc": [0, -0.3]}, "face.mouth.R": {"loc": [0, -0.3]},
              "face.eye.L": {"scale": [1, 0.7]}, "face.eye.R": {"scale": [1, 0.7]}},
    "surprised": {"face.brow.L": {"loc": [0, 0.6]}, "face.brow.R": {"loc": [0, 0.6]},
                  "face.eye.L": {"scale": [1.15, 1.3]}, "face.eye.R": {"scale": [1.15, 1.3]},
                  "face.mouth": {"scale": [0.6, 2.2]}, "face.mouth.L": {"loc": [-0.6, 0], "scale": [0.01, 0.01]},
                  "face.mouth.R": {"loc": [0.6, 0], "scale": [0.01, 0.01]}},
    "thinking": {"face.brow.L": {"loc": [0, 0.45], "tilt": -8}, "face.brow.R": {"loc": [0, -0.1]},
                 "face.mouth": {"loc": [0.6, 0], "scale": [0.6, 0.8]}, "face.mouth.L": {"loc": [0.6, 0.3]},
                 "face.mouth.R": {"loc": [0.6, -0.1]}},
    "scared": {"face.brow.L": {"loc": [0, 0.45], "tilt": -15}, "face.brow.R": {"loc": [0, 0.45], "tilt": 15},
               "face.eye.L": {"scale": [1.2, 1.35]}, "face.eye.R": {"scale": [1.2, 1.35]},
               "face.mouth": {"scale": [1.2, 1.6]}, "face.mouth.L": {"loc": [0, -0.4]}, "face.mouth.R": {"loc": [0, -0.4]}},
    "smug": {"face.mouth.L": {"loc": [0, 0.6]}, "face.mouth.R": {"loc": [0, -0.1]},
             "face.brow.R": {"loc": [0, 0.35]}, "face.eye.L": {"scale": [1, 0.65]}, "face.eye.R": {"scale": [1, 0.65]}},
    "blink": {"face.eye.L": {"scale": [1, 0.08]}, "face.eye.R": {"scale": [1, 0.08]}},
}

# Rhubarb Lip Sync mouth shapes -> mouth (width, height) in face px; base mouth is 3 x 1.
VISEMES = {"X": (3.0, 0.4), "A": (3.0, 0.5), "B": (2.6, 1.0), "C": (3.0, 1.6), "D": (3.4, 2.4),
           "E": (2.2, 1.8), "F": (1.6, 1.4), "G": (3.0, 0.8), "H": (2.6, 1.8)}


def face_parts(head_bone, front_y, center, unit, mats, prefix, parts=("eyes", "brows", "mouth"),
               eye_gap=1.8, eye_z=-0.3, brow_z=1.0, mouth_z=-2.0):
    """Return (bones, [(mesh, bone)]) for a face on a head whose front plane is at y=front_y.

    center: (x, z) of the head centre; unit: face pixel size in metres.
    mats: {"eye_white", "pupil", "brow", "mouth"} materials.
    """
    cx, cz = center
    u = unit
    y = front_y - 0.06 * u
    bones, out = [], []

    def bone(name, x, z):
        bones.append({"name": name, "head": (x, y, z), "tail": (x, y, z + 0.6 * u), "parent": head_bone})

    if "eyes" in parts:
        for s, sx in (("L", 1), ("R", -1)):
            x, z = cx + sx * eye_gap * u, cz + eye_z * u
            bone(f"face.eye.{s}", x, z)
            out.append((geo.box(f"{prefix}_eyew{s}", (1.7 * u, 0.12 * u, 1.4 * u), (x, y, z), mats["eye_white"]), f"face.eye.{s}"))
            out.append((geo.box(f"{prefix}_pupil{s}", (0.8 * u, 0.12 * u, 1.0 * u), (x - sx * 0.35 * u, y - 0.08 * u, z - 0.1 * u),
                                mats["pupil"]), f"face.eye.{s}"))
    if "brows" in parts:
        for s, sx in (("L", 1), ("R", -1)):
            x, z = cx + sx * eye_gap * u, cz + brow_z * u
            bone(f"face.brow.{s}", x, z)
            out.append((geo.box(f"{prefix}_brow{s}", (2.0 * u, 0.14 * u, 0.42 * u), (x, y - 0.02 * u, z), mats["brow"]), f"face.brow.{s}"))
    if "mouth" in parts:
        z = cz + mouth_z * u
        bone("face.mouth", cx, z)
        out.append((geo.box(f"{prefix}_mouth", (3.0 * u, 0.12 * u, 1.0 * u), (cx, y, z), mats["mouth"]), "face.mouth"))
        for s, sx in (("L", 1), ("R", -1)):
            bone(f"face.mouth.{s}", cx + sx * 1.55 * u, z)
            out.append((geo.box(f"{prefix}_mouth{s}", (0.55 * u, 0.12 * u, 0.55 * u), (cx + sx * 1.55 * u, y, z + 0.2 * u),
                                mats["mouth"]), f"face.mouth.{s}"))
    return bones, out


def _axis_index(rot3, world_axis):
    cols = [rot3.col[i] for i in range(3)]
    return max(range(3), key=lambda i: abs(cols[i].dot(world_axis)))


def _apply(arm, bone, spec, unit, facing_quat):
    """Pose one face bone from an expression spec (character frame -> bone local)."""
    pb = arm.pose.bones.get(bone)
    if pb is None:
        return None
    rest = arm.data.bones[bone].matrix_local.to_3x3()
    rinv = rest.inverted()
    fq = facing_quat.to_matrix()
    loc = spec.get("loc", [0, 0])
    pb.location = rinv @ (fq @ Vector((loc[0] * unit, 0, loc[1] * unit)))
    sx, sz = spec.get("scale", [1, 1])
    s = [1.0, 1.0, 1.0]
    s[_axis_index(rest, fq @ Vector((1, 0, 0)))] = sx
    s[_axis_index(rest, fq @ Vector((0, 0, 1)))] = sz
    pb.scale = s
    pb.rotation_mode = "QUATERNION"
    tilt = spec.get("tilt", 0)
    q_arm = Quaternion(fq @ Vector((0, -1, 0)), math.radians(tilt))  # tilt as seen from the front
    rq = rest.to_quaternion()
    pb.rotation_quaternion = rq.inverted() @ q_arm @ rq
    return pb


def set_expression(arm, name, frame, unit, facing_deg=0.0, keep_mouth=False, only=None):
    """Key every face bone (or just `only`) to an expression at `frame`."""
    fq = Quaternion((0, 0, 1), math.radians(facing_deg))
    spec = EXPRESSIONS.get(name, {})
    for b in FACE_BONES:
        if (keep_mouth and b == "face.mouth") or (only and b not in only):
            continue
        pb = _apply(arm, b, spec.get(b, {}), unit, fq)
        if pb:
            for path in ("location", "scale", "rotation_quaternion"):
                pb.keyframe_insert(path, frame=frame)


def lipsync(arm, cues, start_frame, fps, unit, facing_deg=0.0):
    """cues: [{"start": s, "value": "A".."X"}] (Rhubarb) -> stepped mouth scale keys."""
    fq = Quaternion((0, 0, 1), math.radians(facing_deg))
    pb = arm.pose.bones.get("face.mouth")
    if pb is None:
        return 0
    n = 0
    for c in cues:
        w, h = VISEMES.get(c["value"], VISEMES["X"])
        _apply(arm, "face.mouth", {"scale": [w / 3.0, h / 1.0]}, unit, fq)
        f = start_frame + int(round(c["start"] * fps))
        pb.keyframe_insert("scale", frame=f)
        n += 1
    act = arm.animation_data.action if arm.animation_data else None
    if act:
        for fc in _fcurves(act):
            if fc.data_path == 'pose.bones["face.mouth"].scale':
                for kp in fc.keyframe_points:
                    kp.interpolation = "CONSTANT"
    return n


def _fcurves(action):
    """F-curves of an action (Blender 4.4+ slotted actions or legacy)."""
    if hasattr(action, "fcurves") and len(getattr(action, "fcurves", [])):
        return list(action.fcurves)
    out = []
    for layer in getattr(action, "layers", []):
        for strip in layer.strips:
            for bag in getattr(strip, "channelbags", []):
                out += list(bag.fcurves)
    return out


def blink_track(arm, frame_start, frame_end, rng, unit, base="neutral", facing_deg=0.0):
    """Natural blinks every 2-5 s."""
    f = frame_start + rng.randint(20, 60)
    while f < frame_end - 4:
        eyes = ("face.eye.L", "face.eye.R")
        set_expression(arm, base, f - 1, unit, facing_deg, only=eyes)
        set_expression(arm, "blink", f + 1, unit, facing_deg, only=eyes)
        set_expression(arm, base, f + 3, unit, facing_deg, only=eyes)
        f += rng.randint(48, 120)
