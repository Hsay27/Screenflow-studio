"""Roblox-style game profile: original blocky R15 and R6 characters with the
standard Roblox part/bone names, smooth plastic parts, a studded baseplate,
a part-built obby park, and props.

Everything here is original geometry and colour. No Roblox assets, catalog
items, UGC, logos or faces are used. Authorized models exported from Roblox
Studio (your own places and avatars) import through rig_map(), which maps the
R15 and R6 part names onto the canonical skeleton.
"""
import math

import bpy
from mathutils import Matrix

from engine import bonemap, faces, geo, importers, library, mats, mouths, presets, rig, stage, vfx
from engine.adapters import Recipe

S = 0.28  # one stud in metres
GAME = ["roblox"]

# ----------------------------------------------------------------- materials
_M = {}


def plastic(color, kind="plastic"):
    """Cached materials: smooth plastic, neon (glows), glass, wood-ish matte."""
    key = (color, kind)
    try:
        if key in _M and _M[key].name in bpy.data.materials:
            return _M[key]
    except ReferenceError:  # freed by a scene reset between recipes
        pass
    if True:
        n = f"rbx_{kind}_{color.lstrip('#')}"
        if kind == "neon":
            _M[key] = mats.flat(n, color, rough=0.4, emit=4.0)
        elif kind == "glass":
            _M[key] = mats.flat(n, color, rough=0.05, alpha=0.35)
        elif kind == "matte":
            _M[key] = mats.flat(n, color, rough=0.85)
        else:
            _M[key] = mats.flat(n, color, rough=0.32)
    return _M[key]


def stud_texture(color="#6d6e6c", px=32):
    """One stud seen from above: a raised ring with a highlight (original pixel art)."""
    img = bpy.data.images.new(f"rbx_stud_{color.lstrip('#')}", px, px)
    base = [int(color.lstrip("#")[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    buf = []
    c = (px - 1) / 2
    for y in range(px):
        for x in range(px):
            dx, dy = x - c, y - c
            r = math.hypot(dx, dy) / (px / 2)
            k = 1.0
            if 0.52 < r < 0.66:
                k = 1.0 + 0.22 * (-(dx + dy) / (abs(dx) + abs(dy) + 1e-6))  # lit from top-left
            elif r <= 0.52:
                k = 1.04
            if x == 0 or y == 0:
                k *= 0.9
            buf += [min(1, v * k) for v in base] + [1.0]
    img.pixels = buf
    return img


def scale_uv(obj, sx, sy):
    for d in obj.data.uv_layers.active.data:
        d.uv = (d.uv[0] * sx, d.uv[1] * sy)


def part(name, size, center, color, kind="plastic", collection=None, bevel=0.06):
    """A Roblox-like part; size/center in studs."""
    sz = tuple(v * S for v in size)
    c = tuple(v * S for v in center)
    r = min(bevel * S, min(sz) * 0.3)
    return geo.rounded_box(name, sz, c, radius=r, segments=1 if bevel < 0.1 else 2, mat=plastic(color, kind), collection=collection)


# ----------------------------------------------------------------- characters
LOOKS = {
    "rex": {"rig": "r15", "skin": "#e8b38c", "shirt": "#2f6fd6", "pants": "#2a2f3a", "shoes": "#f2f2f2", "sleeves": "long",
            "hair": "#3b2414", "eyes": "#141414", "accessories": ["cap"], "cap": "#d6362f", "shirt_detail": "#ffffff"},
    "pip": {"rig": "r6", "skin": "#8a5a3c", "shirt": "#9b7fd4", "pants": "#3a3550", "shoes": "#3a3550", "sleeves": "short",
            "hair": "#f1f1f1", "eyes": "#141414", "accessories": ["bob", "backpack"], "backpack": "#f2b134"},
    "dash": {"rig": "r15", "skin": "#f3cfb1", "shirt": "#26a269", "pants": "#c0bfbc", "shoes": "#1c1c1c", "sleeves": "short",
             "hair": "#c64600", "eyes": "#141414", "accessories": ["spiky"]},
}


def _face(prefix, head_bone, head_center_z, M_eyes, parts, mouth="bones"):
    u = 1.2 * S / 8
    fm = {"eye_white": plastic("#141414"), "pupil": plastic("#ffffff"), "brow": plastic(M_eyes), "mouth": plastic("#141414")}
    which = ("eyes", "brows", "mouth") if mouth == "bones" else ("eyes", "brows")
    fb, fp = faces.face_parts(head_bone, -0.6 * S, (0, head_center_z * S), u, fm, prefix, parts=which,
                              eye_gap=1.6, eye_z=0.3, brow_z=1.6, mouth_z=-1.6)
    return fb, fp, u


def _mouth(prefix, look, arm, head_center_z, u, collection):
    """look["mouth"] = "texture" (a decal mouth swapped per sound, like Roblox
    faces) or "shapekeys"; the default "bones" mouth is part of the face."""
    kind = look.get("mouth", "bones")
    if kind == "bones":
        return None
    build = mouths.build_texture_mouth if kind == "texture" else mouths.build_shapekey_mouth
    obj = build(prefix, arm, "Head", (0, head_center_z * S - 1.6 * u), -0.6 * S, u, collection)
    return {"kind": kind, "object": obj.name, "preset": "simple"}


def _accessories(prefix, look, collection, head_z, torso_top, torso_d=1.0):
    out = []
    for a in look.get("accessories", []):
        if a == "cap":
            c = look.get("cap", "#d6362f")
            out.append((part(f"{prefix}_cap", (1.3, 1.3, 0.45), (0, 0.02, head_z + 0.5), c, collection=collection, bevel=0.2), "head"))
            out.append((part(f"{prefix}_brim", (1.2, 0.7, 0.1), (0, -0.85, head_z + 0.32), c, collection=collection), "head"))
        elif a == "bob":
            h = look.get("hair", "#f1f1f1")
            out.append((part(f"{prefix}_hair_top", (1.32, 1.32, 0.45), (0, 0.04, head_z + 0.48), h, collection=collection, bevel=0.2), "head"))
            out.append((part(f"{prefix}_hair_back", (1.32, 0.35, 1.1), (0, 0.55, head_z + 0.05), h, collection=collection, bevel=0.15), "head"))
            for sx in (-1, 1):
                out.append((part(f"{prefix}_hair_side{sx}", (0.18, 1.0, 0.9), (sx * 0.62, 0.1, head_z + 0.1), h, collection=collection), "head"))
        elif a == "spiky":
            h = look.get("hair", "#c64600")
            out.append((part(f"{prefix}_hair", (1.28, 1.28, 0.3), (0, 0.03, head_z + 0.6), h, collection=collection), "head"))
            for i, (x, y) in enumerate([(-0.35, -0.2), (0.0, 0.0), (0.35, -0.2), (-0.2, 0.35), (0.25, 0.35)]):
                o = geo.cone(f"{prefix}_spike{i}", 0.22 * S, 0.55 * S, (x * S, y * S, (head_z + 0.95) * S), 4, plastic(h), collection=collection)
                out.append((o, "head"))
        elif a == "backpack":
            c = look.get("backpack", "#f2b134")
            out.append((part(f"{prefix}_pack", (1.4, 0.55, 1.5), (0, torso_d / 2 + 0.3, torso_top - 0.95), c, collection=collection, bevel=0.15), "chest"))
    return out


def r15(prefix, look, collection=None):
    """R15: 15 parts. Bone names match Roblox's R15 parts; studs: 5.2 tall."""
    L = look
    sleeve_lo = L["shirt"] if L.get("sleeves") == "long" else L["skin"]
    P = []
    seg = lambda n, size, z, x, color, bone: P.append((part(f"{prefix}_{n}", size, (x, 0, z), color, collection=collection), bone))  # noqa: E731
    seg("Head", (1.2, 1.2, 1.2), 4.6, 0, L["skin"], "Head")
    seg("UpperTorso", (2, 1, 1.6), 3.2, 0, L["shirt"], "UpperTorso")
    seg("LowerTorso", (2, 1, 0.4), 2.2, 0, L["pants"], "LowerTorso")
    for side, x in (("Left", 1.5), ("Right", -1.5)):
        seg(f"{side}UpperArm", (1, 1, 0.85), 3.575, x, L["shirt"], f"{side}UpperArm")
        seg(f"{side}LowerArm", (1, 1, 0.85), 2.725, x, sleeve_lo, f"{side}LowerArm")
        seg(f"{side}Hand", (1, 1, 0.3), 2.15, x, L["skin"], f"{side}Hand")
        lx = x / 3
        seg(f"{side}UpperLeg", (1, 1, 0.85), 1.575, lx, L["pants"], f"{side}UpperLeg")
        seg(f"{side}LowerLeg", (1, 1, 0.85), 0.725, lx, L["pants"], f"{side}LowerLeg")
        seg(f"{side}Foot", (1, 1, 0.3), 0.15, lx, L["shoes"], f"{side}Foot")
    if L.get("shirt_detail"):
        P.append((part(f"{prefix}_logo", (0.7, 0.05, 0.7), (0, -0.52, 3.3), L["shirt_detail"], collection=collection, bevel=0.02), "UpperTorso"))
    s = lambda v: tuple(c * S for c in v)  # noqa: E731
    B = [{"name": "HumanoidRootPart", "head": (0, 0, 0), "tail": s((0, -1, 0))},
         {"name": "LowerTorso", "head": s((0, 0, 2.0)), "tail": s((0, 0, 2.4)), "parent": "HumanoidRootPart"},
         {"name": "UpperTorso", "head": s((0, 0, 2.4)), "tail": s((0, 0, 4.0)), "parent": "LowerTorso"},
         {"name": "Head", "head": s((0, 0, 4.0)), "tail": s((0, 0, 5.2)), "parent": "UpperTorso"}]
    for side, x in (("Left", 1.5), ("Right", -1.5)):
        lx = x / 3
        B += [{"name": f"{side}UpperArm", "head": s((x, 0, 3.8)), "tail": s((x, 0, 3.15)), "parent": "UpperTorso"},
              {"name": f"{side}LowerArm", "head": s((x, 0, 3.15)), "tail": s((x, 0, 2.3)), "parent": f"{side}UpperArm"},
              {"name": f"{side}Hand", "head": s((x, 0, 2.3)), "tail": s((x, 0, 2.0)), "parent": f"{side}LowerArm"},
              {"name": f"{side}UpperLeg", "head": s((lx, 0, 2.0)), "tail": s((lx, 0, 1.15)), "parent": "LowerTorso"},
              {"name": f"{side}LowerLeg", "head": s((lx, 0, 1.15)), "tail": s((lx, 0, 0.3)), "parent": f"{side}UpperLeg"},
              {"name": f"{side}Foot", "head": s((lx, 0, 0.3)), "tail": s((lx, -0.5, 0.3)), "parent": f"{side}LowerLeg"}]
    fb, fp, u = _face(prefix, "Head", 4.6, L["hair"], P, L.get("mouth", "bones"))
    B += fb
    P += fp
    acc = _accessories(prefix, L, collection, 4.6, 4.0)
    P += [(o, {"head": "Head", "chest": "UpperTorso"}[b]) for o, b in acc]
    arm, mesh = rig.build(prefix, B, P, collection)
    return {"armature": arm, "mesh": mesh, "bone_map": dict(bonemap.R15), "height": 5.2 * S, "face_unit": u, "facing": 0.0,
            "mouth": _mouth(prefix, L, arm, 4.6, u, collection),
            "grip": {"bone": "RightHand", "at": s((-1.5, -0.1, 2.1))}, "type": "r15"}


def r6(prefix, look, collection=None):
    """R6: 6 parts (Head, Torso, Left/Right Arm, Left/Right Leg)."""
    L = look
    P = []
    s = lambda v: tuple(c * S for c in v)  # noqa: E731
    P.append((part(f"{prefix}_Head", (1.2, 1.2, 1.2), (0, 0, 4.6), L["skin"], collection=collection), "Head"))
    P.append((part(f"{prefix}_Torso", (2, 1, 2), (0, 0, 3.0), L["shirt"], collection=collection), "Torso"))
    for side, x in (("Left", 1.5), ("Right", -1.5)):
        if L.get("sleeves") == "short":
            P.append((part(f"{prefix}_{side}Sleeve", (1, 1, 0.9), (x, 0, 3.55), L["shirt"], collection=collection), f"{side} Arm"))
            P.append((part(f"{prefix}_{side}ArmSkin", (0.98, 0.98, 1.1), (x, 0, 2.55), L["skin"], collection=collection), f"{side} Arm"))
        else:
            P.append((part(f"{prefix}_{side}Arm", (1, 1, 2), (x, 0, 3.0), L["shirt"], collection=collection), f"{side} Arm"))
        P.append((part(f"{prefix}_{side}Leg", (1, 1, 2), (x / 3, 0, 1.0), L["pants"], collection=collection), f"{side} Leg"))
        P.append((part(f"{prefix}_{side}Shoe", (1.02, 1.02, 0.3), (x / 3, 0, 0.15), L["shoes"], collection=collection), f"{side} Leg"))
    B = [{"name": "HumanoidRootPart", "head": (0, 0, 0), "tail": s((0, -1, 0))},
         {"name": "Torso", "head": s((0, 0, 2.0)), "tail": s((0, 0, 4.0)), "parent": "HumanoidRootPart"},
         {"name": "Head", "head": s((0, 0, 4.0)), "tail": s((0, 0, 5.2)), "parent": "Torso"}]
    for side, x in (("Left", 1.5), ("Right", -1.5)):
        B += [{"name": f"{side} Arm", "head": s((x, 0, 3.75)), "tail": s((x, 0, 2.0)), "parent": "Torso"},
              {"name": f"{side} Leg", "head": s((x / 3, 0, 2.0)), "tail": s((x / 3, 0, 0.05)), "parent": "Torso"}]
    fb, fp, u = _face(prefix, "Head", 4.6, L["hair"], P, L.get("mouth", "bones"))
    B += fb
    P += fp
    acc = _accessories(prefix, L, collection, 4.6, 4.0)
    P += [(o, {"head": "Head", "chest": "Torso"}[b]) for o, b in acc]
    arm, mesh = rig.build(prefix, B, P, collection)
    return {"armature": arm, "mesh": mesh, "bone_map": dict(bonemap.R6), "height": 5.2 * S, "face_unit": u, "facing": 0.0,
            "mouth": _mouth(prefix, L, arm, 4.6, u, collection),
            "grip": {"bone": "Right Arm", "at": s((-1.5, -0.1, 2.1))}, "type": "r6"}


def rig_map(arm):
    """Exact canonical map for armatures that use Roblox part names (Studio exports)."""
    names = {b.name for b in arm.data.bones}
    for m in (bonemap.R15, bonemap.R6):
        need = [v for k, v in m.items() if k != "root"]
        if all(n in names for n in need):
            return {k: v for k, v in m.items() if v in names}
    return None


# ----------------------------------------------------------------- props (original)
HOLD = Matrix.Rotation(math.radians(90), 4, "X")  # +Z (blade up) -> -Y (pointing forward)


def sword(collection=None):
    parts = [part("rbx_blade", (0.18, 0.06, 2.4), (0, 0, 1.55), "#cfd8e3", collection=collection, bevel=0.03),
             part("rbx_guard", (0.9, 0.2, 0.16), (0, 0, 0.32), "#f2b134", collection=collection),
             part("rbx_handle", (0.16, 0.16, 0.6), (0, 0, 0.0), "#5a3a22", collection=collection),
             geo.sphere("rbx_pommel", 0.13 * S, (0, 0, -0.35 * S), 10, 6, plastic("#f2b134"), collection=collection)]
    return geo.join(parts, "rbx_sword")


def coin(collection=None):
    o = geo.cylinder("rbx_coin", 0.5 * S, 0.12 * S, (0, 0, 0), 24, plastic("#ffcc33", "neon"), axis="Y", collection=collection)
    return o


# ----------------------------------------------------------------- environment
def tree(name, x, y, collection, h=5):
    trunk = part(f"{name}_trunk", (1, 1, h), (x, y, h / 2), "#7c4b2a", "matte", collection, bevel=0.1)
    top = geo.sphere(f"{name}_leaves", 2.4 * S, (x * S, y * S, (h + 1.4) * S), 16, 10, plastic("#3f9b45"), collection=collection)
    return [trunk, top]


def bench(collection):
    """A park bench (studs): seat top 1.6 studs (0.45 m), facing -Y."""
    cx, cy = -6, -8
    return [part("rbx_bench_seat", (6, 2, 0.5), (cx, cy, 1.35), "#a0522d", collection=collection),
            part("rbx_bench_back", (6, 0.4, 2.0), (cx, cy + 0.9, 2.6), "#a0522d", collection=collection),
            part("rbx_bench_leg0", (0.5, 1.6, 1.1), (cx - 2.4, cy, 0.55), "#3a3a3a", collection=collection),
            part("rbx_bench_leg1", (0.5, 1.6, 1.1), (cx + 2.4, cy, 0.55), "#3a3a3a", collection=collection)]


def truss_tower(collection):
    """A lookout platform 12 studs up (3.36 m) on four pillars, with a truss
    to climb on its west side (studs)."""
    cx, cy, top = 8, 12, 12
    objs = [part("rbx_tower_deck", (6, 6, 0.6), (cx, cy, top - 0.3), "#e5e5e5", collection=collection)]
    for i, (dx, dy) in enumerate([(-2.5, -2.5), (2.5, -2.5), (-2.5, 2.5), (2.5, 2.5)]):
        objs.append(part(f"rbx_tower_post{i}", (1, 1, top - 0.6), (cx + dx, cy + dy, (top - 0.6) / 2), "#7c4b2a", "matte",
                         collection=collection, bevel=0.05))
    for i, (sx, sy, w, d) in enumerate([(0, 2.8, 6, 0.4), (0, -2.8, 6, 0.4), (2.8, 0, 0.4, 6)]):  # railing (open to the truss)
        objs.append(part(f"rbx_tower_rail{i}", (w, d, 1.2), (cx + sx, cy + sy, top + 0.6), "#f2b134", collection=collection,
                         bevel=0.05))
    tx = cx - 4  # truss: 2x2 studs, x from 3 to 5
    for i, (dx, dy) in enumerate([(-0.85, -0.85), (0.85, -0.85), (-0.85, 0.85), (0.85, 0.85)]):
        objs.append(part(f"rbx_truss_rod{i}", (0.3, 0.3, top), (tx + dx, cy + dy, top / 2), "#a3a2a5", "metal",
                         collection=collection, bevel=0.02))
    for k in range(1, top, 2):
        for j, (sx, sy, w, d) in enumerate([(-0.85, 0, 0.25, 1.7), (0.85, 0, 0.25, 1.7), (0, -0.85, 1.7, 0.25), (0, 0.85, 1.7, 0.25)]):
            objs.append(part(f"rbx_truss_bar{k}_{j}", (w, d, 0.25), (tx + sx, cy + sy, k), "#a3a2a5", "metal",
                             collection=collection, bevel=0.02))
    return objs


def obby_park(collection, rng):
    W = 72  # baseplate size in studs
    base = geo.box("rbx_baseplate", (W * S, W * S, 1 * S), (0, 0, -0.5 * S), mats.image("rbx_studs", stud_texture(), closest=False, rough=0.45),
                   collection=collection)
    scale_uv(base, W, W)
    objs = [base]
    objs.append(part("rbx_spawn", (6, 6, 0.4), (-14, 0, 0.2), "#a3a2a5", collection=collection))
    objs.append(part("rbx_spawn_mark", (4, 4, 0.05), (-14, 0, 0.42), "#4f7fd9", "neon", collection=collection, bevel=0.0))
    # Obby: rising platforms, a neon hazard strip, a finish pad.
    plat = [(-5, 0, 1, "#d6362f"), (0, 0, 2, "#f2b134"), (5, 1, 3, "#3aa655"), (10, -1, 4, "#2f6fd6")]
    for i, (x, y, h, c) in enumerate(plat):
        objs.append(part(f"rbx_plat{i}", (4, 4, h), (x, y, h / 2), c, collection=collection))
    objs.append(part("rbx_hazard", (14, 3, 0.2), (2.5, 0, 0.1), "#ff4d2e", "neon", collection=collection, bevel=0.0))
    objs.append(part("rbx_finish", (6, 6, 4), (16, 0, 2), "#e5e5e5", collection=collection))
    objs.append(part("rbx_flag_pole", (0.3, 0.3, 6), (17.8, 1.8, 7), "#e5e5e5", collection=collection))
    objs.append(part("rbx_flag", (0.1, 2.4, 1.5), (17.8, 0.5, 9.2), "#3aa655", collection=collection))
    # House from parts: walls with a door and windows, a pitched roof.
    hx, hy, hw, hd, hh = -10, 14, 12, 10, 7
    wall = "#c9a27a"
    for sgn in (-1, 1):  # side walls
        objs.append(part(f"rbx_wall_side{sgn}", (1, hd, hh), (hx + sgn * (hw / 2 - 0.5), hy, hh / 2), wall, collection=collection))
    objs.append(part("rbx_wall_back", (hw, 1, hh), (hx, hy + hd / 2 - 0.5, hh / 2), wall, collection=collection))
    # front wall in pieces around a door (3 wide) and two windows
    objs.append(part("rbx_wall_fl", (4.5, 1, hh), (hx - 3.75, hy - hd / 2 + 0.5, hh / 2), wall, collection=collection))
    objs.append(part("rbx_wall_fr", (4.5, 1, hh), (hx + 3.75, hy - hd / 2 + 0.5, hh / 2), wall, collection=collection))
    objs.append(part("rbx_wall_ft", (3, 1, 2), (hx, hy - hd / 2 + 0.5, hh - 1), wall, collection=collection))
    for sx in (-1, 1):
        objs.append(part(f"rbx_window{sx}", (2, 1.1, 2), (hx + sx * 3.75, hy - hd / 2 + 0.5, 4), "#bfe3ff", "glass", collection=collection, bevel=0.0))
    for sgn in (-1, 1):
        r = part(f"rbx_roof{sgn}", (hw + 2, hd / 2 / math.cos(math.radians(35)) + 1, 0.6), (0, 0, 0), "#8e3b2f", collection=collection)
        r.location = (hx * S, (hy + sgn * hd / 4) * S, (hh + math.tan(math.radians(35)) * hd / 4) * S)
        r.rotation_euler = (math.radians(-35 * sgn), 0, 0)
        objs.append(r)
    # The door (with its knob) is one object, so it can swing on a hinge (engine/interact.py).
    objs.append(geo.join([part("rbx_door_panel", (3, 0.3, 5), (hx, hy - hd / 2 + 0.2, 2.5), "#6b3f22", collection=collection),
                          part("rbx_door_knob", (0.35, 0.5, 0.35), (hx + 1.0, hy - hd / 2 - 0.05, 2.6), "#f2b134", collection=collection)],
                         "rbx_door"))
    objs += bench(collection) + truss_tower(collection)
    for i, (x, y) in enumerate([(-24, -10), (-20, 24), (6, 20), (24, 14), (26, -14), (-26, 6), (12, -22)]):
        objs += tree(f"rbx_tree{i}", x, y, collection, h=rng.randint(4, 6))
    return objs


# ----------------------------------------------------------------- recipes
def recipes(ctx):
    out = []

    def rig_recipe(kind):
        aid = f"roblox.rig.{kind}"

        def build(c):
            col = c.collection(aid)
            look = {**LOOKS["rex"], "accessories": [], "shirt_detail": None, "shirt": "#a3a2a5", "pants": "#6d6e6c", "skin": "#d9d9d9"}
            ch = (r15 if kind == "r15" else r6)("rbx_" + kind, look, col)
            return c.save_model(aid, col, "rig", f"Blocky {kind.upper()} rig (original)", GAME, tags=["blocky", kind],
                                extra={"rig": rig_record(ch)},
                                description=f"Original {kind.upper()} character with Roblox part names, canonical map and face bones.")
        return Recipe(aid, "rig", kind, build, GAME)
    out += [rig_recipe("r15"), rig_recipe("r6")]

    def prop_recipe(kind, fn, k):
        aid = f"roblox.prop.{kind}"

        def build(c):
            col = c.collection(aid)
            fn(col)
            return c.save_model(aid, col, k, f"Blocky {kind}", GAME, tags=["parts"], extra={"attach": {"grip": "origin", "hold": "hand.R"}})
        return Recipe(aid, k, kind, build, GAME)
    out += [prop_recipe("sword", sword, "weapon"), prop_recipe("coin", coin, "prop")]

    def stud_build(c):
        import os
        aid = "roblox.texture.stud"
        d = library.asset_dir(aid)
        os.makedirs(d, exist_ok=True)
        mats.save_png(stud_texture(), os.path.join(d, "stud.png"))
        return c.save_file_asset(aid, "texture", "Baseplate stud tile", GAME, [{"role": "png", "path": "stud.png", "format": "png"}],
                                 tags=["tileable", "32x32"])
    out.append(Recipe("roblox.texture.stud", "texture", "stud", stud_build, GAME))

    def env_build(c):
        col = c.collection("roblox.env.obby-park")
        obby_park(col, c.rng)
        return c.save_model("roblox.env.obby-park", col, "environment", "Obby park with house", GAME, tags=["baseplate", "obby", "parts"])
    out.append(Recipe("roblox.env.obby-park", "environment", "obby-park", env_build, GAME))
    return out


def rig_record(ch):
    return {"skeleton": "canonical-humanoid", "type": ch["type"], "bones": ch["bone_map"], "faceBones": faces.FACE_BONES,
            "height": ch["height"], "faceUnit": ch["face_unit"], "facing": 0.0, "grip": ch["grip"], "stud": S,
            **({"mouth": ch["mouth"]} if ch.get("mouth") else {})}


def build_character(sheet, ctx):
    col = ctx.collection(f"cast.{sheet['id']}")
    look = {**LOOKS.get(sheet.get("look", sheet["id"]), LOOKS["rex"]), **(sheet.get("overrides") or {})}
    kind = sheet.get("rig", look["rig"])
    ch = (r15 if kind == "r15" else r6)(f"cast_{sheet['id']}", look, col)
    for _slot, prop_id in (sheet.get("props") or {}).items():
        pc = library.append(prop_id, col)
        for o in list(pc.objects):
            if o.parent is None:
                o.matrix_world = Matrix.Translation(ch["grip"]["at"]) @ HOLD
                rig.attach(o, ch["armature"], ch["grip"]["bone"])
    ch["collection"] = col
    ch["rig_record"] = rig_record(ch)
    return ch


def import_world(path, ctx, collection=None):
    """Import an OBJ/FBX exported from Roblox Studio (your own place). Studio
    exports 1 unit = 1 stud; scale to metres."""
    objs = importers.import_file(path, collection)
    for o in objs:
        if o.parent is None:
            o.scale = tuple(v * S for v in o.scale)
            o.location = tuple(v * S for v in o.location)
    return objs


# ----------------------------------------------------------------- showcase
def showcase(ctx):
    sc = ctx.scene
    library.append("roblox.env.obby-park")
    rex = stage.cast("cast.rex")
    pip = stage.cast("cast.pip")
    F = 144
    z = lambda studs: studs * S  # noqa: E731
    p = lambda x, y, h=0: (x * S, y * S, z(h))  # noqa: E731
    # Rex runs off the spawn and jumps up the obby platforms, then cheers.
    J1, J2, J3 = 34, 64, 94
    rex["armature"].rotation_euler = (0, 0, math.radians(90))
    stage.move_keys(rex, [(1, p(-14, 0, 0.4)), (J1 + 8, p(-8, 0, 0)), (J1 + 22, p(-5, 0, 1)), (J2 + 8, p(-4.5, 0, 1)),
                          (J2 + 22, p(0, 0, 2)), (J3 + 8, p(0.5, 0, 2)), (J3 + 22, p(5, 1, 3)), (F, p(5, 1, 3))])
    stage.turn_to(rex, -40, J3 + 30, 10)
    stage.play(rex, [("run", 1, J1 + 4), ("jump", J1, J1 + 30), ("idle", J1 + 26, J2 + 1), ("jump", J2, J2 + 30),
                     ("idle", J2 + 26, J3 + 1), ("jump", J3, J3 + 30), ("cheer", J3 + 32, F + 1)], 1, F)
    stage.expression(rex, "happy", 1)
    stage.expression(rex, "surprised", J1 + 8)
    stage.expression(rex, "happy", J1 + 24)
    stage.expression(rex, "smug", J3 + 30)
    # Pip watches from beside the spawn, waves and cheers him on.
    stage.place(pip, p(-11, -5, 0), 20)
    stage.turn_to(pip, 60, 40, 12)
    stage.play(pip, [("idle", 1, F + 1), ("wave", 10, 58, 1), ("talk", 70, F + 1, 1)], 1, F)
    stage.expression(pip, "happy", 1)
    stage.expression(pip, "surprised", J3 + 24)
    stage.expression(pip, "happy", J3 + 40)
    stage.blinks(rex, 1, F, ctx.rng)
    stage.blinks(pip, 1, F, ctx.rng)
    # Spinning coins over each platform; the last one pops when Rex lands.
    for i, (x, y, h) in enumerate([(-5, 0, 1), (0, 0, 2), (5, 1, 3)]):
        c = coin()
        c.location = p(x, y, h + 4.2)
        c.rotation_euler = (0, 0, 0)
        c.keyframe_insert("rotation_euler", frame=1)
        c.rotation_euler = (0, 0, math.radians(360 * 3))
        c.keyframe_insert("rotation_euler", frame=F)
        if i == 2:
            c.keyframe_insert("scale", frame=J3 + 20)
            c.scale = (0, 0, 0)
            c.keyframe_insert("scale", frame=J3 + 24)
    vfx.sparkles(sc, p(5, 1, 6), J3 + 22, J3 + 60, ctx.rng, count=28, radius=0.7, color="#ffe066")
    presets.apply_lighting(sc, "day", (0, 0, 1))
    cam = presets.shot(sc, "cam_main", "wide", p(-4, 0, 1), 1.8, 1, F, azim=-25, elev=14, move="orbit", amount=30, lens=26)
    sc.camera = cam
    steps = [["shared.sfx.footstep-stone", f] for f in range(4, J1, 6)]
    return {"frames": F, "audio": {"music": "shared.music.adventure-loop",
                                   "sfx": steps + [["shared.sfx.whoosh", J1 + 8], ["shared.sfx.block-place", J1 + 22],
                                                   ["shared.sfx.whoosh", J2 + 8], ["shared.sfx.block-place", J2 + 22],
                                                   ["shared.sfx.whoosh", J3 + 8], ["shared.sfx.pop", J3 + 20],
                                                   ["shared.sfx.chime", J3 + 22]]}}
