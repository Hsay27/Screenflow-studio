"""Mouths that talk, three ways. Rhubarb Lip Sync gives one mouth shape at a
time (A..H, X); each kind of face turns that into its own animation:

  bones       the stylised face bones (faces.lipsync): block faces,
              procedural figures
  shapekeys   shape keys on a mesh: a generated mouth, or an imported
              facial rig (ARKit names, Oculus visemes, or your own map)
  texture     a mouth picture swapped from an atlas (Roblox-style decals,
              Minecraft pixel faces): the UV offset of an image is keyed

A cast record says which (rig.mouth = {kind, object, preset | map, atlas}).
Rhubarb shapes: A closed (M B P), B slightly open (K S T EE), C open (EH AE),
D wide open (AA), E rounded (AO ER), F puckered (UW OW W), G teeth on lip
(F V), H tongue up (L), X rest.
"""
import math

import bpy
import bmesh
from mathutils import Vector

from . import faces, mats
from .visemes import (ATLAS_COLS, ATLAS_ROWS, BLINK_KEYS, EXPRESSION_KEYS, PRESETS, SHAPES, TILE,  # noqa: F401
                      tile_offset)

# The tables live in visemes.py (no Blender, unit-tested).


def find_object(name, objects=None):
    for o in objects if objects is not None else bpy.data.objects:
        if o.name == name or o.name.split(".")[0] == name:
            return o
    return None


def _keys(obj):
    sk = obj.data.shape_keys
    return {kb.name: kb for kb in sk.key_blocks} if sk else {}


def preset_map(mouth):
    """The shape -> {key: weight} table for a mouth record (its map, or a preset)."""
    return mouth.get("map") or PRESETS[mouth.get("preset", "simple")]


def _flat(fcurve_owner, data_path_prefix):
    ad = fcurve_owner.animation_data
    if ad and ad.action:
        for fc in faces._fcurves(ad.action):
            if fc.data_path.startswith(data_path_prefix):
                for kp in fc.keyframe_points:
                    kp.interpolation = "LINEAR"


def shapekey_lipsync(obj, cues, start_frame, fps, table):
    """Key shape-key weights per cue: hold each shape, blend into the next over one frame."""
    keys = _keys(obj)
    used = sorted({k for shape in table.values() for k in shape if k in keys})
    if not used:
        return 0
    frames = [start_frame + int(round(c["start"] * fps)) for c in cues]
    for i, c in enumerate(cues):
        want = table.get(c["value"], {})
        f = frames[i]
        nxt = frames[i + 1] if i + 1 < len(frames) else None
        for k in used:
            kb = keys[k]
            kb.value = want.get(k, 0.0)
            kb.keyframe_insert("value", frame=f)
            if nxt is not None and nxt - 1 > f:
                kb.keyframe_insert("value", frame=nxt - 1)  # hold until the next shape
    _flat(obj.data.shape_keys, "key_blocks")
    return len(cues)


def shapekey_expression(obj, name, frame, preset="simple"):
    keys = _keys(obj)
    table = EXPRESSION_KEYS.get(preset, {})
    every = sorted({k for e in table.values() for k in e if k in keys})
    want = table.get(name, {})
    for k in every:
        keys[k].value = want.get(k, 0.0)
        keys[k].keyframe_insert("value", frame=frame)


def shapekey_blinks(obj, frame_start, frame_end, rng):
    keys = _keys(obj)
    names = next((ks for ks in BLINK_KEYS if all(k in keys for k in ks)), None)
    if not names:
        return 0
    n = 0
    f = frame_start + rng.randint(20, 60)
    while f < frame_end - 4:
        for k in names:
            for ff, v in ((f - 1, 0.0), (f + 1, 1.0), (f + 3, 0.0)):
                keys[k].value = v
                keys[k].keyframe_insert("value", frame=ff)
        n += 1
        f += rng.randint(48, 120)
    return n


# ----------------------------------------------------------------- texture mouths
def _mouth_pixels(shape, size=TILE):
    """A 16x16 pixel-art mouth for one Rhubarb shape: RGBA rows (y up)."""
    w, h = faces.VISEMES.get(shape, faces.VISEMES["X"])
    px = [[(0, 0, 0, 0)] * size for _ in range(size)]
    dark, teeth, tongue = (0.16, 0.05, 0.04, 1), (0.96, 0.96, 0.92, 1), (0.85, 0.35, 0.38, 1)
    cx, cy = size / 2 - 0.5, size / 2 - 0.5
    rx, ry = max(1.0, w * 1.9), max(0.6, h * 1.6)
    for y in range(size):
        for x in range(size):
            if shape in ("F", "E"):
                inside = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.0
            else:
                inside = abs(x - cx) <= rx and abs(y - cy) <= ry
            if inside:
                px[y][x] = dark
                top = y >= cy + ry - 1
                if shape in ("B", "C", "D", "G") and top and ry >= 1.5:
                    px[y][x] = teeth
                if shape in ("D", "H") and y <= cy - ry + 1 and abs(x - cx) < rx * 0.6:
                    px[y][x] = tongue
    return px


def mouth_atlas(name="sf_mouth_atlas"):
    """A 3x3 atlas (48x48 px) of pixel mouths in SHAPES order, left to right, top to bottom."""
    img = bpy.data.images.get(name)
    if img:
        return img
    W, H = ATLAS_COLS * TILE, ATLAS_ROWS * TILE
    img = bpy.data.images.new(name, W, H, alpha=True)
    buf = [0.0] * (W * H * 4)
    for i, shape in enumerate(SHAPES):
        col, row = i % ATLAS_COLS, ATLAS_ROWS - 1 - i // ATLAS_COLS
        tile = _mouth_pixels(shape)
        for y in range(TILE):
            for x in range(TILE):
                p = ((row * TILE + y) * W + col * TILE + x) * 4
                buf[p:p + 4] = tile[y][x]
    img.pixels = buf
    img.pack()
    return img


def texture_material(prefix):
    m = mats.image(f"{prefix}_mouth_tex", mouth_atlas(), closest=True, alpha=True)
    nt = m.node_tree
    tex = next(n for n in nt.nodes if n.type == "TEX_IMAGE")
    uv = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.name = "sf_mouth_map"
    mp.inputs["Scale"].default_value = (1 / ATLAS_COLS, 1 / ATLAS_ROWS, 1)
    nt.links.new(uv.outputs["UV"], mp.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], tex.inputs["Vector"])
    ox, oy = tile_offset("X")
    mp.inputs["Location"].default_value = (ox, oy, 0)
    return m


def texture_lipsync(obj, cues, start_frame, fps):
    """Key the atlas offset per cue (constant: a picture swap, like a decal face)."""
    m = obj.active_material
    mp = m.node_tree.nodes.get("sf_mouth_map") if m and m.node_tree else None
    if mp is None:
        return 0
    sock = mp.inputs["Location"]
    for c in cues:
        ox, oy = tile_offset(c["value"])
        sock.default_value = (ox, oy, 0)
        sock.keyframe_insert("default_value", frame=start_frame + int(round(c["start"] * fps)))
    ad = m.node_tree.animation_data
    if ad and ad.action:
        for fc in faces._fcurves(ad.action):
            for kp in fc.keyframe_points:
                kp.interpolation = "CONSTANT"
    return len(cues)


# ----------------------------------------------------------------- building mouths onto a head
def _bone_parent(obj, arm, bone):
    mw = obj.matrix_world.copy()
    obj.parent = arm
    obj.parent_type = "BONE"
    obj.parent_bone = bone
    bpy.context.view_layer.update()
    obj.matrix_world = mw


def build_shapekey_mouth(prefix, arm, head_bone, center, front_y, unit, collection):
    """A soft dark mouth on the front of a head with shape keys Closed, Open,
    Wide, Round, Smile, Frown (the "simple" preset), parented to the head bone."""
    cx, cz = center
    y = front_y - 0.07 * unit
    bm = bmesh.new()
    seg = 24
    ring = []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        ring.append(bm.verts.new((cx + 1.5 * unit * math.cos(a), y, cz + 0.22 * unit * math.sin(a))))
    centre = bm.verts.new((cx, y, cz))
    for i in range(seg):
        bm.faces.new((centre, ring[i], ring[(i + 1) % seg]))
    me = bpy.data.meshes.new(f"{prefix}_mouth_sk")
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(f"{prefix}_mouth_sk", me)
    (collection or bpy.context.scene.collection).objects.link(obj)
    me.materials.append(mats.flat(f"{prefix}_mouth_sk", "#3a1a14", 0.6))
    obj.shape_key_add(name="Basis")

    def key(name, fn):
        kb = obj.shape_key_add(name=name, from_mix=False)
        for v, d in zip(me.vertices, kb.data):
            x, z = (v.co.x - cx) / unit, (v.co.z - cz) / unit
            nx, nz = fn(x, z)
            d.co = Vector((cx + nx * unit, y, cz + nz * unit))

    key("Closed", lambda x, z: (x * 0.95, z * 0.25))
    key("Open", lambda x, z: (x * 0.85, z * 7.0))
    key("Wide", lambda x, z: (x * 1.3, z * 1.4))
    key("Round", lambda x, z: (x * 0.55, z * 4.5))
    key("Smile", lambda x, z: (x * 1.05, z + 0.45 * (x / 1.5) ** 2))
    key("Frown", lambda x, z: (x * 0.95, z - 0.45 * (x / 1.5) ** 2))
    _bone_parent(obj, arm, head_bone)
    return obj


def build_texture_mouth(prefix, arm, head_bone, center, front_y, unit, collection):
    """A small plane on the front of a head showing one tile of the mouth atlas."""
    cx, cz = center
    w, h = 4.0 * unit, 4.0 * unit
    y = front_y - 0.06 * unit
    me = bpy.data.meshes.new(f"{prefix}_mouth_tex")
    me.from_pydata([(cx - w / 2, y, cz - h / 2), (cx + w / 2, y, cz - h / 2), (cx + w / 2, y, cz + h / 2), (cx - w / 2, y, cz + h / 2)],
                   [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name="UVMap")
    for li, co in zip(me.polygons[0].loop_indices, ((0, 0), (1, 0), (1, 1), (0, 1))):
        uv.data[li].uv = co
    obj = bpy.data.objects.new(f"{prefix}_mouth_tex", me)
    (collection or bpy.context.scene.collection).objects.link(obj)
    me.materials.append(texture_material(prefix))
    _bone_parent(obj, arm, head_bone)
    return obj


def lipsync(ch, cues, start_frame, fps):
    """Drive whatever mouth a character has. Returns the number of cues keyed."""
    m = ch.get("mouth") or ({"kind": "bones"} if ch.get("face_unit") else None)
    if not m:
        return 0
    if m["kind"] == "bones":
        return faces.lipsync(ch["armature"], cues, start_frame, fps, ch["face_unit"], 0.0)
    obj = find_object(m["object"], ch.get("objects"))
    if obj is None:
        return 0
    if m["kind"] == "shapekeys":
        return shapekey_lipsync(obj, cues, start_frame, fps, preset_map(m))
    if m["kind"] == "texture":
        return texture_lipsync(obj, cues, start_frame, fps)
    return 0


def expression(ch, name, frame):
    m = ch.get("mouth")
    if m and m["kind"] == "shapekeys":
        obj = find_object(m["object"], ch.get("objects"))
        if obj is not None:
            shapekey_expression(obj, name, frame, m.get("preset", "simple"))


def blinks(ch, frame_start, frame_end, rng):
    m = ch.get("mouth")
    if m and m["kind"] == "shapekeys" and not ch.get("face_unit"):
        obj = find_object(m.get("blink_object") or m["object"], ch.get("objects"))
        if obj is not None:
            return shapekey_blinks(obj, frame_start, frame_end, rng)
    return 0
