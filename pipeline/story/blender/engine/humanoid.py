"""A stylized, low-poly humanoid (rounded boxes) on the canonical skeleton.
Used by game profiles that want smooth characters (tactical, fantasy) - each
adapter supplies its own proportions, palette and outfit pieces.

    spec = {"height": 1.8, "build": "average" | "broad" | "slim", "head_scale": 1.0,
            "palette": {"skin", "top", "bottom", "shoes", "hands", "hair", "eyes"},
            "hair": "short" | "none" | "long", "rounding": 0.25}
    joints(spec) -> named joint positions (so outfits can be placed)
    build(prefix, spec, outfit=fn(J, spec) -> [(mesh, bone)], collection) -> character dict
"""
from . import faces, geo, mats, mouths, rig

BUILDS = {"average": (1.0, 1.0), "broad": (1.18, 1.12), "slim": (0.9, 0.88)}  # (shoulder, limb) factors


def joints(spec):
    H = spec.get("height", 1.8)
    sh, lf = BUILDS[spec.get("build", "average")]
    hs = spec.get("head_scale", 1.0)
    J = {
        "H": H, "limb": 0.062 * H * lf, "head_h": 0.135 * H * hs,
        "ankle": 0.05 * H, "knee": 0.28 * H, "hip": 0.51 * H, "pelvis": 0.53 * H, "waist": 0.6 * H,
        "chest": 0.7 * H, "shoulder": 0.805 * H, "neck": 0.83 * H, "head": 0.86 * H,
        "elbow": 0.62 * H, "wrist": 0.46 * H, "hand_end": 0.39 * H,
        "sx": 0.115 * H * sh, "hx": 0.056 * H * sh, "torso_w": 0.2 * H * sh, "torso_d": 0.115 * H * sh,
    }
    return J


def bones(J):
    H = J["H"]
    b = [
        {"name": "root", "head": (0, 0, 0), "tail": (0, -0.15 * H, 0)},
        {"name": "hips", "head": (0, 0, J["pelvis"]), "tail": (0, 0, J["waist"]), "parent": "root"},
        {"name": "spine", "head": (0, 0, J["waist"]), "tail": (0, 0, J["chest"]), "parent": "hips"},
        {"name": "chest", "head": (0, 0, J["chest"]), "tail": (0, 0, J["neck"]), "parent": "spine"},
        {"name": "neck", "head": (0, 0, J["neck"]), "tail": (0, 0, J["head"]), "parent": "chest"},
        {"name": "head", "head": (0, 0, J["head"]), "tail": (0, 0, J["head"] + J["head_h"]), "parent": "neck"},
    ]
    for s, x in (("L", 1), ("R", -1)):
        b += [
            {"name": f"shoulder.{s}", "head": (x * 0.03 * H, 0, J["shoulder"]), "tail": (x * J["sx"] * 0.92, 0, J["shoulder"]), "parent": "chest"},
            {"name": f"upper_arm.{s}", "head": (x * J["sx"], 0, J["shoulder"]), "tail": (x * J["sx"] * 1.04, 0, J["elbow"]), "parent": f"shoulder.{s}"},
            {"name": f"forearm.{s}", "head": (x * J["sx"] * 1.04, 0, J["elbow"]), "tail": (x * J["sx"] * 1.06, 0, J["wrist"]), "parent": f"upper_arm.{s}"},
            {"name": f"hand.{s}", "head": (x * J["sx"] * 1.06, 0, J["wrist"]), "tail": (x * J["sx"] * 1.06, 0, J["hand_end"]), "parent": f"forearm.{s}"},
            {"name": f"thigh.{s}", "head": (x * J["hx"], 0, J["hip"]), "tail": (x * J["hx"], 0, J["knee"]), "parent": "hips"},
            {"name": f"shin.{s}", "head": (x * J["hx"], 0, J["knee"]), "tail": (x * J["hx"], 0, J["ankle"]), "parent": f"thigh.{s}"},
            {"name": f"foot.{s}", "head": (x * J["hx"], 0, J["ankle"]), "tail": (x * J["hx"], -0.08 * H, 0.012 * H), "parent": f"shin.{s}"},
        ]
    return b


def build(prefix, spec, outfit=None, collection=None, face=True):
    J = joints(spec)
    H, L = J["H"], J["limb"]
    p = spec.get("palette", {})
    r = spec.get("rounding", 0.3)
    M = {k: mats.flat(f"{prefix}_{k}", p.get(k, d), rough=0.75) for k, d in (
        ("skin", "#c68863"), ("top", "#556b2f"), ("bottom", "#3b3b3b"), ("shoes", "#2a2a2a"),
        ("hair", "#2b1c10"))}
    M["hands"] = mats.flat(f"{prefix}_hands", p.get("hands", p.get("skin", "#c68863")), rough=0.75)
    rb = lambda n, size, c, m, b: (geo.rounded_box(f"{prefix}_{n}", size, c, radius=min(size) * r, segments=2, mat=m, collection=collection), b)  # noqa: E731
    parts = [
        rb("pelvis", (J["torso_w"] * 0.92, J["torso_d"] * 0.95, J["waist"] - J["hip"] + 0.02 * H), (0, 0, (J["waist"] + J["hip"]) / 2), M["bottom"], "hips"),
        rb("belly", (J["torso_w"] * 0.9, J["torso_d"] * 0.92, J["chest"] - J["waist"]), (0, 0, (J["chest"] + J["waist"]) / 2), M["top"], "spine"),
        rb("chest", (J["torso_w"], J["torso_d"], J["neck"] - J["chest"] + 0.01 * H), (0, 0, (J["neck"] + J["chest"]) / 2), M["top"], "chest"),
        (geo.cylinder(f"{prefix}_neck", 0.03 * H, J["head"] - J["neck"] + 0.02 * H, (0, 0, (J["head"] + J["neck"]) / 2), 10, M["skin"], collection=collection), "neck"),
        rb("head", (J["head_h"] * 0.82, J["head_h"] * 0.85, J["head_h"]), (0, 0, J["head"] + J["head_h"] / 2), M["skin"], "head"),
    ]
    if spec.get("hair", "short") != "none":
        hh = J["head_h"]
        parts.append(rb("hair", (hh * 0.86, hh * 0.9, hh * 0.32), (0, 0.01 * H, J["head"] + hh * 0.9), M["hair"], "head"))
        if spec.get("hair") == "long":
            parts.append(rb("hair_back", (hh * 0.86, hh * 0.25, hh * 0.9), (0, hh * 0.38, J["head"] + hh * 0.45), M["hair"], "head"))
    for s, x in (("L", 1), ("R", -1)):
        ax = x * J["sx"] * 1.04
        parts += [
            rb(f"uarm{s}", (L, L, J["shoulder"] - J["elbow"] + 0.02 * H), (ax, 0, (J["shoulder"] + J["elbow"]) / 2), M["top"], f"upper_arm.{s}"),
            rb(f"farm{s}", (L * 0.9, L * 0.9, J["elbow"] - J["wrist"]), (ax, 0, (J["elbow"] + J["wrist"]) / 2), M["skin" if spec.get("short_sleeves") else "top"], f"forearm.{s}"),
            rb(f"hand{s}", (L * 0.75, L * 0.95, J["wrist"] - J["hand_end"]), (ax, 0, (J["wrist"] + J["hand_end"]) / 2), M["hands"], f"hand.{s}"),
            rb(f"thigh{s}", (L * 1.25, L * 1.25, J["hip"] - J["knee"] + 0.02 * H), (x * J["hx"], 0, (J["hip"] + J["knee"]) / 2), M["bottom"], f"thigh.{s}"),
            rb(f"shin{s}", (L * 1.1, L * 1.1, J["knee"] - J["ankle"]), (x * J["hx"], 0, (J["knee"] + J["ankle"]) / 2), M["bottom"], f"shin.{s}"),
            rb(f"foot{s}", (L * 1.15, 0.12 * H, J["ankle"] + 0.01 * H), (x * J["hx"], -0.03 * H, (J["ankle"] + 0.01 * H) / 2), M["shoes"], f"foot.{s}"),
        ]
    B = bones(J)
    unit = J["head_h"] / 8
    if face:
        fm = {"eye_white": mats.flat(f"{prefix}_eyew", "#f4f4f4", 0.4), "pupil": mats.flat(f"{prefix}_pupil", p.get("eyes", "#1b1b1b"), 0.3),
              "brow": M["hair"], "mouth": mats.flat(f"{prefix}_mouth", "#3a1a14", 0.6)}
        which = ("eyes", "brows", "mouth") if spec.get("mouth", "bones") == "bones" else ("eyes", "brows")
        fb, fp = faces.face_parts("head", -J["head_h"] * 0.85 / 2, (0, J["head"] + J["head_h"] * 0.5), unit, fm, prefix,
                                  parts=which, eye_gap=1.5, eye_z=0.0, brow_z=1.3, mouth_z=-2.0)
        B += fb
        parts += fp
    if outfit:
        parts += outfit(J, spec, M, collection)
    arm, mesh = rig.build(prefix, B, parts, collection)
    mouth = None
    kind = spec.get("mouth", "bones")
    if face and kind in ("shapekeys", "texture"):
        build_mouth = mouths.build_shapekey_mouth if kind == "shapekeys" else mouths.build_texture_mouth
        obj = build_mouth(prefix, arm, "head", (0, J["head"] + J["head_h"] * 0.5 - 2.0 * unit), -J["head_h"] * 0.85 / 2, unit,
                          collection)
        mouth = {"kind": kind, "object": obj.name, "preset": "simple"}
    return {"armature": arm, "mesh": mesh, "bone_map": {b["name"]: b["name"] for b in B if not b["name"].startswith("face.")},
            "height": H, "face_unit": unit, "facing": 0.0, "joints": J, "materials": M, "mouth": mouth}
