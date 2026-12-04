"""Minecraft-style game profile: block rigs that wear 64x64 player skins,
voxel terrain, original pixel textures, voxel tools, world import.

Everything generated here is original. No game files are read or copied.
"""
import math
import os
import random

import bpy
from mathutils import Matrix

from engine import faces, geo, importers, library, mats, presets, rig, stage, vfx
from engine.adapters import Recipe

PX = 1.8 / 32  # one skin pixel: a 32 px tall player is 1.8 blocks (metres)
GAME = ["minecraft"]


def srgb(h):
    h = h.lstrip("#")
    return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]


# ----------------------------------------------------------------- skins
SKINS = {
    "kip": {"skin": "#c99a6e", "hair": "#4a2c16", "eyes": "#3a6fd0", "shirt": "#e07a1f", "pattern": "hoodie",
            "accent": "#f4d35e", "pants": "#2f3e66", "shoes": "#3b2a1e", "sleeve": 10, "hair_style": "short"},
    "nova": {"skin": "#8d5a3b", "hair": "#1d1a2b", "eyes": "#2fa36b", "shirt": "#1fa7a1", "pattern": "jacket",
             "accent": "#f2f2f2", "pants": "#3d3d46", "shoes": "#f2f2f2", "sleeve": 10, "hair_style": "long"},
    "bolt": {"skin": "#e0b48c", "hair": "#d9a52b", "eyes": "#5a3d22", "shirt": "#c0392b", "pattern": "stripes",
             "accent": "#f2f2f2", "pants": "#4b3621", "shoes": "#222222", "sleeve": 5, "hair_style": "short"},
    "ivy": {"skin": "#f1c7a5", "hair": "#a33b20", "eyes": "#3d7a3a", "shirt": "#6a4c93", "pattern": "plain",
            "accent": "#d9c3f0", "pants": "#2c2c54", "shoes": "#6b4f3a", "sleeve": 10, "hair_style": "long"},
}
# Region colours for the template skin: each body part gets its own colour so
# people can see the 64x64 layout when painting their own skin.
TEMPLATE = {"head": "#e6b0aa", "body": "#a9cce3", "right_arm": "#a3e4d7", "left_arm": "#f9e79f",
            "right_leg": "#d7bde2", "left_leg": "#f5cba7"}

# (part, w, h, d, base uv, overlay uv) for classic arms; slim arms are 3 px wide.
PARTS = [("head", 8, 8, 8, (0, 0), (32, 0)), ("body", 8, 12, 4, (16, 16), (16, 32)),
         ("right_arm", 4, 12, 4, (40, 16), (40, 32)), ("left_arm", 4, 12, 4, (32, 48), (48, 48)),
         ("right_leg", 4, 12, 4, (0, 16), (0, 32)), ("left_leg", 4, 12, 4, (16, 48), (0, 48))]


def paint_skin(p, rng, slim=False, paint_face=False, template=False):
    """Return RGBA float pixels (64x64, bottom row first) for a skin from params."""
    buf = [0.0] * (64 * 64 * 4)

    def put(x, y, c, n=0.05):
        if 0 <= x < 64 and 0 <= y < 64:
            k = 1 + rng.uniform(-n, n)
            i = ((63 - y) * 64 + x) * 4
            buf[i:i + 4] = [min(1, c[0] * k), min(1, c[1] * k), min(1, c[2] * k), 1.0]

    C = {k: srgb(v) for k, v in p.items() if isinstance(v, str) and v.startswith("#")}
    long_hair = p.get("hair_style") == "long"
    for part, w, h, d, uv, _ in PARTS:
        if slim and "arm" in part:
            w = 3
        for face, (fx, fy, fw, fh) in geo.mc_skin_rects(w, h, d, *uv).items():
            for py in range(fh):
                for px in range(fw):
                    if template:
                        c = srgb(TEMPLATE[part])
                        c = [v * (0.75 if face in ("top", "bottom") else 1.0) for v in c]
                        put(fx + px, fy + py, c, 0.0)
                        continue
                    c = C["skin"]
                    if part == "head":
                        hair_rows = {"top": 99, "bottom": -1, "front": 1, "back": 7 if long_hair else 4,
                                     "right": 6 if long_hair else 3, "left": 6 if long_hair else 3}[face]
                        if face == "top" or py < hair_rows:
                            c = C["hair"]
                        if face == "front" and long_hair and (px == 0 or px == fw - 1) and py < 5:
                            c = C["hair"]
                        if face == "front" and paint_face:
                            if py == 4 and px in (1, 6):
                                c = [0.95, 0.95, 0.95]
                            elif py == 4 and px in (2, 5):
                                c = C["eyes"]
                            elif py == 6 and px in (3, 4):
                                c = [v * 0.6 for v in C["skin"]]
                    elif part == "body":
                        c = C["shirt"]
                        pat = p.get("pattern", "plain")
                        if pat == "stripes" and face != "top" and py % 3 == 1:
                            c = C["accent"]
                        if pat == "hoodie" and face == "front":
                            if 7 <= py <= 9 and 2 <= px <= 5:
                                c = [v * 0.8 for v in C["shirt"]]
                            if py <= 3 and px in (3, 4):
                                c = C["accent"]
                        if pat == "jacket" and face == "front" and px in (3, 4):
                            c = C["accent"]
                        if face != "top" and py >= fh - 1:
                            c = [v * 0.7 for v in C["pants"]]
                    elif "arm" in part:
                        sleeve = p.get("sleeve", 12)
                        c = C["shirt"] if (face == "top" or py < sleeve) else C["skin"]
                        if face == "bottom":
                            c = C["skin"] if sleeve < 12 else [v * 0.9 for v in C["skin"]]
                        if p.get("pattern") == "stripes" and face not in ("top", "bottom") and py < sleeve and py % 3 == 1:
                            c = C["accent"]
                    else:
                        c = C["pants"]
                        if face == "bottom" or (face != "top" and py >= fh - 3):
                            c = C["shoes"]
                    put(fx + px, fy + py, c)
    return buf


def skin_image(name, p, rng, slim=False, paint_face=False, template=False):
    img = bpy.data.images.new(name, 64, 64, alpha=True)
    img.pixels = paint_skin(p, rng, slim, paint_face, template)
    return img


# ----------------------------------------------------------------- block textures (original 16x16 pixel art)
def _tex(name, fn, rng, alpha=False):
    img = bpy.data.images.new(name, 16, 16, alpha=alpha)
    buf = []
    for y in range(15, -1, -1):  # Blender rows start at the bottom
        for x in range(16):
            c = fn(x, y, rng)
            buf += [*c[:3], c[3] if len(c) > 3 else 1.0]
    img.pixels = buf
    return img


def _n(c, rng, k=0.08):
    f = 1 + rng.uniform(-k, k)
    return [min(1, v * f) for v in c]


TEXTURES = {
    "grass_top": lambda x, y, r: _n(srgb("#5fa83b"), r, 0.14),
    "grass_side": lambda x, y, r: _n(srgb("#5fa83b"), r, 0.12) if y < 3 or (y == 3 and r.random() < 0.5) else _n(srgb("#86603e"), r, 0.13),
    "dirt": lambda x, y, r: _n(srgb("#86603e") if r.random() > 0.12 else srgb("#6b4a2f"), r, 0.1),
    "stone": lambda x, y, r: _n(srgb("#8e8e8e") if r.random() > 0.15 else srgb("#767676"), r, 0.08),
    "cobble": lambda x, y, r: _n(srgb("#5d5d5d") if (x % 5 == 0 or (y + (x // 5) * 2) % 4 == 0) else srgb("#9a9a9a"), r, 0.1),
    "log_side": lambda x, y, r: _n(srgb("#5c4026") if x % 4 in (0, 1) else srgb("#6e4e30"), r, 0.08),
    "log_top": lambda x, y, r: _n(srgb("#a07a4c") if int(math.hypot(x - 7.5, y - 7.5)) % 3 else srgb("#7c5a36"), r, 0.06)
    if math.hypot(x - 7.5, y - 7.5) < 7 else _n(srgb("#5c4026"), r, 0.06),
    "planks": lambda x, y, r: _n(srgb("#5e4428") if y % 4 == 3 or (x == (5 if (y // 4) % 2 else 12) and y % 4 != 3) else srgb("#b08a57"), r, 0.06),
    "leaves": lambda x, y, r: _n(srgb("#3f7d2c") if r.random() > 0.2 else srgb("#2c5c1f"), r, 0.12),
    "sand": lambda x, y, r: _n(srgb("#ddd09a"), r, 0.06),
    "water": lambda x, y, r: [*_n(srgb("#3b6fd1") if (x + y * 2) % 7 else srgb("#5a8be0"), r, 0.04), 0.75],
    "glass": lambda x, y, r: [0.86, 0.94, 0.96, 1.0] if x in (0, 15) or y in (0, 15) else [0.75, 0.88, 0.95, 0.12],
    "roof": lambda x, y, r: _n(srgb("#8c3b2b") if y % 4 else srgb("#6a2a1e"), r, 0.07),
    "wool_light_blue": lambda x, y, r: _n(srgb("#6fc4e8") if (x * 3 + y * 5) % 7 else srgb("#5aaed4"), r, 0.06),
    # A plank door with a frame, a small window and an iron handle (original pixel art).
    "door": lambda x, y, r: ([0.2, 0.2, 0.22, 1.0] if (x, y) in ((12, 11), (12, 12)) else
                             [0.72, 0.85, 0.92, 1.0] if 5 <= x <= 10 and 2 <= y <= 5 else
                             _n(srgb("#5e4428"), r, 0.05) if x in (0, 15) or y in (0, 15) or y == 7 else
                             _n(srgb("#9c7748") if x % 5 else srgb("#7e5d36"), r, 0.06)),
    # Ladder: two rails and rungs, transparent between.
    "ladder": lambda x, y, r: (_n(srgb("#7e5d36"), r, 0.06) if x in (2, 3, 12, 13) else
                               _n(srgb("#a07a4c"), r, 0.06) if y % 4 == 1 and 2 <= x <= 13 else [0, 0, 0, 0.0]),
}
ALPHA = {"water", "glass", "ladder"}


def block_mats():
    """Materials for every block texture, from the library (built by recipes)."""
    M = {}
    for k in TEXTURES:
        aid = f"minecraft.texture.{k}"
        img = library.file(aid, "png") if library.exists(aid) else None
        m = mats.image(f"mc_{k}", img or _tex(k, TEXTURES[k], random.Random(1), k in ALPHA), alpha=k in ALPHA,
                       rough=0.15 if k == "water" else 0.9)
        M[k] = m
    return M


# ----------------------------------------------------------------- rig
def block_character(prefix, skin, slim=False, face_overlay=True, collection=None, palette=None):
    """A block player rig wearing a 64x64 skin (bpy image or PNG path)."""
    if isinstance(skin, str):
        skin = bpy.data.images.load(skin, check_existing=True)
    legacy = skin.size[1] == 32  # legacy 64x32 skins: left limbs reuse the right ones; only the hat overlay exists
    tex = (64, 32) if legacy else (64, 64)
    base = mats.image(f"{prefix}_skin", skin, rough=0.9)
    over = mats.image(f"{prefix}_skin_layer2", skin, alpha=True, rough=0.9)
    aw = 3 if slim else 4
    P = PX
    parts, B = [], []
    B += [{"name": "root", "head": (0, 0, 0), "tail": (0, -4 * P, 0)},
          {"name": "hips", "head": (0, 0, 12 * P), "tail": (0, 0, 13 * P), "parent": "root"},
          {"name": "chest", "head": (0, 0, 12 * P), "tail": (0, 0, 24 * P), "parent": "hips"},
          {"name": "head", "head": (0, 0, 24 * P), "tail": (0, 0, 32 * P), "parent": "chest"}]
    ax = 4 + aw / 2
    for s, x in (("L", 1), ("R", -1)):
        B += [{"name": f"upper_arm.{s}", "head": (x * ax * P, 0, 22 * P), "tail": (x * ax * P, 0, 12 * P), "parent": "chest"},
              {"name": f"thigh.{s}", "head": (x * 2 * P, 0, 12 * P), "tail": (x * 2 * P, 0, 0.5 * P), "parent": "hips"}]
    layout = {"head": ((0, 0, 28), "head"), "body": ((0, 0, 18), "chest"),
              "right_arm": ((-ax, 0, 18), "upper_arm.R"), "left_arm": ((ax, 0, 18), "upper_arm.L"),
              "right_leg": ((-2, 0, 6), "thigh.R"), "left_leg": ((2, 0, 6), "thigh.L")}
    uvs = {p[0]: p[4] for p in PARTS}
    for part, w, h, d, uv, uv2 in PARTS:
        if "arm" in part:
            w = aw
        if legacy and part.startswith("left_"):
            uv = uvs[part.replace("left_", "right_")]
        (cx, cy, cz), bone = layout[part]
        c = (cx * P, cy * P, cz * P)
        parts.append((geo.box(f"{prefix}_{part}", (w * P, d * P, h * P), c, base, geo.mc_skin_rects(w, h, d, *uv),
                              tex_size=tex, collection=collection), bone))
        if legacy and part != "head":
            continue
        grow = 1.0 if part == "head" else 0.5
        parts.append((geo.box(f"{prefix}_{part}_layer2", ((w + grow) * P, (d + grow) * P, (h + grow) * P), c, over,
                              geo.mc_skin_rects(w, h, d, *uv2), tex_size=tex, collection=collection), bone))
    if face_overlay:
        pal = palette or {}
        fm = {"eye_white": mats.flat(f"{prefix}_eyew", "#f4f4f4", 0.5), "pupil": mats.flat(f"{prefix}_pupil", pal.get("eyes", "#2a2a2a"), 0.4),
              "brow": mats.flat(f"{prefix}_brow", pal.get("hair", "#3a2a1a"), 0.8), "mouth": mats.flat(f"{prefix}_mouth", "#4a2418", 0.7)}
        fb, fp = faces.face_parts("head", -4.5 * P, (0, 28 * P), P, fm, prefix, eye_gap=2.0, eye_z=-0.4, brow_z=1.0, mouth_z=-2.7)
        B += fb
        parts += fp
    arm, mesh = rig.build(prefix, B, parts, collection)
    bone_map = {b["name"]: b["name"] for b in B if not b["name"].startswith("face.")}
    return {"armature": arm, "mesh": mesh, "bone_map": bone_map, "height": 32 * P, "face_unit": P if face_overlay else 0.0,
            "facing": 0.0, "grip": {"bone": "upper_arm.R", "at": (-ax * P, -1.0 * P, 12.5 * P)}}


# ----------------------------------------------------------------- props (original voxel pixel art)
SPRITES = {
    "sword": {"rows": [
        "...............w",
        "..............wl",
        ".............wl.",
        "............wl..",
        "...........wl...",
        "..........wl....",
        ".........wl.....",
        "........wl......",
        ".......wl.......",
        "..g...wl........",
        "...g.wl.........",
        "....gl..........",
        "....hgg.........",
        "...h...g........",
        "..h.............",
        "kh..............",
    ], "palette": {"w": "#e8edf2", "l": "#9aa7b4", "g": "#c9a227", "h": "#6b4423", "k": "#3d2614"}, "grip": (2, 1)},
    "pickaxe": {"rows": [
        "................",
        ".....mmmmmm.....",
        "...mmllllllmm...",
        "..ml...hh...lm..",
        ".ml...hh.....lm.",
        ".m...hh.......m.",
        "....hh..........",
        "...hh...........",
        "..hh............",
        ".hh.............",
        "hh..............",
        "h...............",
        "................",
        "................",
        "................",
        "................",
    ], "palette": {"m": "#7d8a99", "l": "#b8c4d0", "h": "#7a5230"}, "grip": (1, 5)},
    "axe": {"rows": [
        "................",
        ".......mmm......",
        "......mllmm.....",
        ".....mll.hm.....",
        ".....ml.hh......",
        "......mhh.......",
        ".....hh.........",
        "....hh..........",
        "...hh...........",
        "..hh............",
        ".hh.............",
        "hh..............",
        "................",
        "................",
        "................",
        "................",
    ], "palette": {"m": "#7d8a99", "l": "#c8d2dc", "h": "#7a5230"}, "grip": (1, 4)},
}


# Turns a sprite whose handle-to-tip diagonal runs (+X, +Z) into a held pose:
# tip pointing forward (-Y) from a hanging arm, sprite plane vertical.
HOLD = Matrix.Rotation(math.radians(90), 4, "Y") @ Matrix.Rotation(math.radians(90), 4, "X") @ Matrix.Rotation(math.radians(-45), 4, "Y")


def voxel_tool(kind, collection=None, voxel=0.04):
    s = SPRITES[kind]
    pal = {k: mats.flat(f"mc_{kind}_{k}", v, rough=0.5, metal=0.6 if k in "wlm" else 0.0) for k, v in s["palette"].items()}
    o = geo.voxel_sprite(f"mc_{kind}", s["rows"], pal, voxel, s["grip"], collection=collection)
    return o


def torch(collection=None):
    stick = geo.box("torch_stick", (0.08, 0.08, 0.5), (0, 0, 0.25), mats.image("mc_torch_wood", _tex("torch_wood", TEXTURES["log_side"], random.Random(2))), collection=collection)
    head = geo.box("torch_head", (0.1, 0.1, 0.1), (0, 0, 0.55), mats.emission("mc_torch_glow", "#ffcf5a", 6), collection=collection)
    return geo.join([stick, head], "mc_torch")


# ----------------------------------------------------------------- environments
def _noise2(rng, n=24):
    g = {(x, y): rng.uniform(-1, 1) for x in range(-n, n + 1, 4) for y in range(-n, n + 1, 4)}

    def f(x, y):
        x0, y0 = (x // 4) * 4, (y // 4) * 4
        tx, ty = (x - x0) / 4, (y - y0) / 4
        a, b = g.get((x0, y0), 0), g.get((x0 + 4, y0), 0)
        c, d = g.get((x0, y0 + 4), 0), g.get((x0 + 4, y0 + 4), 0)
        sx, sy = tx * tx * (3 - 2 * tx), ty * ty * (3 - 2 * ty)
        return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy
    return f


def tree_cells(x, y, z0, h):
    logs = [(x, y, z0 + i) for i in range(1, h + 1)]
    leaves = [(x + dx, y + dy, z0 + h + dz) for dx in range(-2, 3) for dy in range(-2, 3) for dz in (-1, 0)
              if abs(dx) + abs(dy) < 4 and (dx, dy) != (0, 0) or dz == 0 and (dx, dy) != (0, 0)]
    leaves += [(x + dx, y + dy, z0 + h + 1) for dx in (-1, 0, 1) for dy in (-1, 0, 1)]
    return logs, leaves


def cottage_cells(ox, oy, z0):
    """A small original cottage: cobble base, plank walls, log corners, glass windows, stepped roof."""
    cobble, planks, logs, glass, roof = [], [], [], [], []
    W, D, H = 7, 6, 4
    for x in range(W):
        for y in range(D):
            cobble.append((ox + x, oy + y, z0 + 1))
    for z in range(2, 2 + H):
        for x in range(W):
            for y in range(D):
                edge_x, edge_y = x in (0, W - 1), y in (0, D - 1)
                if not (edge_x or edge_y):
                    continue
                cell = (ox + x, oy + y, z0 + z)
                if edge_x and edge_y:
                    logs.append(cell)
                elif y == 0 and x == W // 2 and z < 4:
                    continue  # door
                elif z == 3 and ((edge_y and x in (1, 5)) or (edge_x and y in (2, 3))):
                    glass.append(cell)
                else:
                    planks.append(cell)
    for k in range(4):
        for x in range(-1 + k, W + 1 - k):
            for y in range(-1, D + 1):
                if k == 3 or x in (-1 + k, W - k):
                    roof.append((ox + x, oy + y, z0 + 2 + H + k))
    return {"cobble": cobble, "planks": planks, "log": logs, "glass": glass, "roof": roof}


# Things characters use in the meadow (also in profile.json environments.minecraft.env.meadow.interactives).
DOOR = {"object": "mc_door", "hinge": (9.5, 3.58, 0.0), "size": (1.0, 0.16, 2.0)}
BENCH_CELLS = [(x, 5, 1) for x in (-9, -8, -7, -6)] + [(x, 6, 2) for x in (-9, -8, -7, -6)]  # 0.5 m cells
TOWER = {"x": (4, 5), "y": (2, 3), "h": 4}  # a cobble lookout with a ladder on its south face


def furniture(collection, M):
    """Door (hinged in the cottage doorway), a plank bench and a lookout tower with a ladder."""
    w, d, h = DOOR["size"]
    hx, hy, hz = DOOR["hinge"]
    door = geo.box(DOOR["object"], (w, d, h), (hx + w / 2, hy, hz + h / 2), M["door"], collection=collection)
    door["sf_interactive"] = "door"
    geo.blocks_mesh("mc_bench", BENCH_CELLS, M["planks"], collection, size=0.5)
    xs, ys = TOWER["x"], TOWER["y"]
    cells = [(x, y, z) for x in xs for y in ys for z in range(1, TOWER["h"] + 1)]
    corners = [(x, y, z) for x, y, z in cells if z == TOWER["h"]]
    geo.blocks_mesh("mc_tower", [c for c in cells if c not in corners], M["cobble"], collection)
    geo.blocks_mesh("mc_tower_top", corners, None, collection, face_mats={"top": M["planks"], "side": M["log_side"]})
    for i in range(TOWER["h"]):  # one ladder tile per block, on the south face
        geo.box(f"mc_ladder{i}", (1.0, 0.04, 1.0), ((xs[0] + xs[1]) / 2, ys[0] - 0.52, i + 0.5), M["ladder"],
                collection=collection)


def meadow(collection, rng, M, size=18, with_cottage=True):
    """Rolling grass terrain with a dirt path, a pond, trees, a cottage with a
    door that opens, a bench and a lookout tower with a ladder."""
    noise = _noise2(rng, size + 4)
    grass, dirt, sand, water, path = [], [], [], [], []
    heights = {}
    for x in range(-size, size + 1):
        for y in range(-size // 2, size + 1):
            flat = (abs(y) < 4 and abs(x) < 10) or (5 <= x <= 15 and 2 <= y <= 11)  # stage + cottage pad
            h = 0 if flat else max(0, round(noise(x + size, y + size) * 2.2 + 0.6 + max(0, y - 6) * 0.15))
            pond = (x + 8) ** 2 / 10 + (y - 7) ** 2 / 5 < 1
            if pond:
                water.append((x, y, 0))
                sand.append((x, y, -1))
                heights[(x, y)] = -1
                continue
            near_pond = (x + 8) ** 2 / 16 + (y - 7) ** 2 / 9 < 1
            on_path = abs(y - round(math.sin(x / 4) * 1.2)) <= 0 and -size < x < 6
            under_cottage = with_cottage and 7 <= x <= 13 and 4 <= y <= 9  # its cobble floor replaces the grass
            if not under_cottage:
                (sand if near_pond else path if on_path else grass).append((x, y, h))
            heights[(x, y)] = h
            for z in range(h - 1, -3, -1):
                dirt.append((x, y, z))
    solid = set(grass) | set(dirt) | set(sand) | set(path)
    geo.blocks_mesh("mc_grass", grass, None, collection, face_mats={"top": M["grass_top"], "side": M["grass_side"], "bottom": M["dirt"]}, solid=solid)
    geo.blocks_mesh("mc_dirt", dirt, M["dirt"], collection, solid=solid)
    geo.blocks_mesh("mc_path", path, M["dirt"], collection, solid=solid)
    geo.blocks_mesh("mc_sand", sand, M["sand"], collection, solid=solid)
    w = geo.blocks_mesh("mc_water", water, M["water"], collection)
    w.location.z = -0.12
    logs, leaves = [], []
    for tx, ty in [(-12, 6), (-4, 10), (3, 12), (12, -5), (17, 9), (-15, -3), (8, 14), (-10, 14), (16, -1)]:
        z0 = heights.get((tx, ty), 0)
        lg, lv = tree_cells(tx, ty, z0, rng.randint(4, 5))
        logs += lg
        leaves += lv
    houses = {}
    if with_cottage:
        houses = cottage_cells(7, 4, -1)  # floor flush with the grass
    stone = [(x, y, heights.get((x, y), 0) + 1) for x, y in [(-6, 4), (-5, 4), (10, -3), (-2, 6)]]
    geo.blocks_mesh("mc_logs", logs + houses.get("log", []), None, collection, face_mats={"top": M["log_top"], "side": M["log_side"]})
    geo.blocks_mesh("mc_leaves", leaves, M["leaves"], collection)
    geo.blocks_mesh("mc_stone", stone, M["stone"], collection)
    if houses:
        geo.blocks_mesh("mc_cobble", houses["cobble"], M["cobble"], collection)
        geo.blocks_mesh("mc_planks", houses["planks"], M["planks"], collection)
        geo.blocks_mesh("mc_glass", houses["glass"], M["glass"], collection)
        geo.blocks_mesh("mc_roof", houses["roof"], M["roof"], collection)
        furniture(collection, M)
    return heights


# ----------------------------------------------------------------- recipes
def recipes(ctx):
    out = []

    def tex_recipe(k):
        def build(c):
            img = _tex(f"mc_{k}", TEXTURES[k], c.rng, k in ALPHA)
            d = library.asset_dir(f"minecraft.texture.{k}")
            os.makedirs(d, exist_ok=True)
            mats.save_png(img, os.path.join(d, f"{k}.png"))
            return c.save_file_asset(f"minecraft.texture.{k}", "texture", f"Block texture: {k}", GAME,
                                     [{"role": "png", "path": f"{k}.png", "format": "png"}], tags=["block", "16x16", "pixel-art"])
        return Recipe(f"minecraft.texture.{k}", "texture", k, build, GAME)
    out += [tex_recipe(k) for k in TEXTURES]

    def skin_recipe(sid, params, slim, template=False):
        aid = f"minecraft.skin.{sid}"

        def build(c):
            img = skin_image(aid, params, c.rng, slim=slim, paint_face=not template, template=template)
            d = library.asset_dir(aid)
            os.makedirs(d, exist_ok=True)
            mats.save_png(img, os.path.join(d, "skin.png"))
            # A face-less variant for rigs with an animated face overlay.
            img2 = skin_image(aid + "_noface", params, c.rng.__class__(c.rng.random()), slim=slim, paint_face=False, template=template)
            mats.save_png(img2, os.path.join(d, "skin_noface.png"))
            return c.save_file_asset(aid, "skin", f"Player skin: {sid}", GAME,
                                     [{"role": "png", "path": "skin.png", "format": "png"},
                                      {"role": "png_noface", "path": "skin_noface.png", "format": "png"}],
                                     tags=["64x64", "slim" if slim else "classic"],
                                     extra={"skin": {"layout": "64x64", "arms": "slim" if slim else "classic", "params": params}},
                                     description="Original skin in the standard 64x64 player-skin layout (also usable in the game).")
        return Recipe(aid, "skin", sid, build, GAME)
    out.append(skin_recipe("template-classic", SKINS["kip"], False, template=True))
    out += [skin_recipe(k, v, k in ("nova", "ivy")) for k, v in SKINS.items()]

    def rig_recipe(kind):
        aid = f"minecraft.rig.{kind}"

        def build(c):
            col = c.collection(aid)
            tpl = library.file("minecraft.skin.template-classic", "png")
            ch = block_character("mc_" + kind.replace("-", "_"), tpl, slim=kind.endswith("slim"), collection=col)
            return c.save_model(aid, col, "rig", f"Block player rig ({kind})", GAME, tags=["block", "64x64-skin", kind],
                                extra={"rig": rig_record(ch, kind)},
                                description="Block player rig with skin UVs (base + second layer), canonical bones and face bones.")
        return Recipe(aid, "rig", kind, build, GAME)
    out += [rig_recipe("block-classic"), rig_recipe("block-slim")]

    def prop_recipe(kind):
        aid = f"minecraft.prop.{kind}"

        def build(c):
            col = c.collection(aid)
            torch(col) if kind == "torch" else voxel_tool(kind, col)
            return c.save_model(aid, col, "weapon" if kind == "sword" else "tool" if kind in ("pickaxe", "axe") else "prop",
                                f"Voxel {kind}", GAME, tags=["voxel", "held"] if kind != "torch" else ["voxel", "light"],
                                extra={"attach": {"grip": "origin", "hold": "upper_arm.R"}})
        return Recipe(aid, "prop", kind, build, GAME)
    out += [prop_recipe(k) for k in ("sword", "pickaxe", "axe", "torch")]

    def block_recipe(kind, tex, size, tags, description):
        aid = f"minecraft.prop.{kind}"

        def build(c):
            col = c.collection(aid)
            geo.blocks_mesh(f"mc_{kind.replace('-', '_')}", [(0, 0, 1)], block_mats()[tex], col, size=size)
            return c.save_model(aid, col, "prop", kind.replace("-", " ").capitalize(), GAME, tags=["voxel", "block", *tags],
                                extra={"attach": {"grip": "origin", "hold": "upper_arm.R"}}, description=description)
        return Recipe(aid, "prop", kind, build, GAME)
    out.append(block_recipe("stone-block", "stone", 1.0, ["mineable"], "One stone block standing on the ground (origin at its base): mine it, break it."))
    out.append(block_recipe("wool-block", "wool_light_blue", 0.3, ["held"], "A small light blue wool block to hold (origin at its base)."))

    def env_build(c):
        col = c.collection("minecraft.env.meadow")
        meadow(col, c.rng, block_mats())
        return c.save_model("minecraft.env.meadow", col, "environment", "Voxel meadow with cottage", GAME,
                            tags=["voxel", "terrain", "outdoor"], glb=True,
                            extra={"spawn": {"path": [[-12, 0], [4, 0]], "center": [0, 0, 0]}})
    out.append(Recipe("minecraft.env.meadow", "environment", "meadow", env_build, GAME))
    return out


def rig_record(ch, kind):
    return {"skeleton": "canonical-humanoid", "type": kind, "bones": ch["bone_map"], "faceBones": faces.FACE_BONES,
            "height": ch["height"], "faceUnit": ch["face_unit"], "facing": 0.0, "grip": ch.get("grip")}


# ----------------------------------------------------------------- characters
def build_character(sheet, ctx):
    col = ctx.collection(f"cast.{sheet['id']}")
    slim = sheet.get("rig", "block-classic") == "block-slim"
    skin = sheet.get("skin", {})
    face_overlay = sheet.get("face", "overlay") == "overlay"
    if skin.get("file"):
        img = skin["file"]
    else:
        img = library.file(skin["asset"], "png_noface" if face_overlay else "png")
    pal = (library.record(skin["asset"]).get("skin", {}).get("params", {}) if skin.get("asset") else {})
    ch = block_character(f"cast_{sheet['id']}", img, slim=slim, face_overlay=face_overlay, collection=col, palette=pal)
    for bone, prop_id in (sheet.get("props") or {}).items():
        pc = library.append(prop_id, col)
        for o in list(pc.objects):
            if o.parent is None:
                g = ch["grip"]
                o.matrix_world = Matrix.Translation(g["at"]) @ HOLD
                rig.attach(o, ch["armature"], g["bone"] if bone in ("hand.R", "grip") else bone)
    ch["collection"] = col
    ch["rig_record"] = rig_record(ch, sheet.get("rig", "block-classic"))
    return ch


def import_world(path, ctx, collection=None):
    """Import a Mineways OBJ export (Java Edition world) with crisp textures."""
    objs = importers.import_file(path, collection)
    for m in bpy.data.materials:
        if m.use_nodes:
            for n in m.node_tree.nodes:
                if n.type == "TEX_IMAGE":
                    n.interpolation = "Closest"
    return objs


# ----------------------------------------------------------------- showcase
def showcase(ctx):
    sc = ctx.scene
    library.append("minecraft.env.meadow")
    kip = stage.cast("cast.kip")
    nova = stage.cast("cast.nova")
    F = 132
    HIT = 74  # the second pickaxe swing lands
    # Kip walks in along the path, stops, turns a little towards camera and waves.
    stage.place(kip, (-9, 0, 0))
    stage.walk_path(kip, [(-9, 0), (-4.5, -0.5), (-1.3, -0.6)], 1, 66)
    stage.turn_to(kip, 60, 70, 8)
    stage.play(kip, [("walk", 1, 66), ("idle", 66, F + 1), ("wave", 80, 128, 1)], 1, F)
    # Nova mines the block in front of her (facing +X), then turns to Kip and talks.
    stage.place(nova, (1.7, -0.6, 0), 90)
    stage.turn_to(nova, -60, HIT + 8, 10)
    stage.play(nova, [("idle", 1, F + 1), ("swing", 26, 50, 1), ("swing", 50, HIT + 4, 1), ("talk", HIT + 18, F + 1, 1)], 1, F)
    stage.expression(kip, "neutral", 1)
    stage.expression(kip, "surprised", HIT + 2)
    stage.expression(kip, "happy", HIT + 20)
    stage.expression(nova, "thinking", 1)
    stage.expression(nova, "happy", HIT + 12)
    stage.blinks(kip, 1, F, ctx.rng)
    stage.blinks(nova, 1, F, ctx.rng)
    # The mined block shrinks into its base and breaks into voxel bits.
    blk = geo.blocks_mesh("mined_block", [(0, 0, 1)], block_mats()["stone"])
    blk.location = (2.9, -0.6, 0)
    blk.keyframe_insert("scale", frame=HIT)
    blk.scale = (0, 0, 0)
    blk.keyframe_insert("scale", frame=HIT + 1)
    vfx.block_break(sc, (2.9, -0.6, 0.5), HIT + 1, ctx.rng, color="#8e8e8e")
    t = torch()
    t.location = (9.0, 3.4, 0)
    vfx.fire(sc, (9.0, 3.4, 0.62), 1, F, ctx.rng, scale=0.3)
    presets.apply_lighting(sc, "golden_hour", (0, 0, 1))
    cam = presets.shot(sc, "cam_main", "wide", (-0.3, -0.6, 0), 1.8, 1, F, azim=-30, elev=12, move="orbit", amount=40, lens=30)
    sc.camera = cam
    steps = [["shared.sfx.footstep-grass", f] for f in range(7, 66, 12)]
    return {"frames": F, "audio": {"music": "shared.music.calm-loop",
                                   "sfx": steps + [["shared.sfx.whoosh", 36], ["shared.sfx.whoosh", HIT - 4],
                                                   ["shared.sfx.block-break", HIT + 1], ["shared.sfx.chime", HIT + 20]]}}
