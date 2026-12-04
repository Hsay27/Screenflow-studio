"""Generic custom-3D profile: brings any rigged model (GLB, glTF, FBX, OBJ,
.blend) into the engine. Humanoid rigs are mapped onto the canonical
skeleton automatically (bone overrides in the cast sheet fix odd names) and
play every canonical clip; non-humanoid rigs (animals, vehicles) keep and
play their own embedded animations. Includes a neutral procedural mannequin
and a photo-studio stage.
"""
import math

import bpy

from engine import faces, geo, humanoid, importers, library, mats, presets, stage
from engine.adapters import Recipe

GAME = ["generic"]


def arm_height(arm):
    """Height of the character in its rest pose: the skinned meshes as they
    deform (a box head sits above the last bone), or the bones if none."""
    zs = []
    meshes = [o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm]
    if meshes:
        was = arm.data.pose_position
        arm.data.pose_position = "REST"
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        for o in meshes:
            ev = o.evaluated_get(dg)
            me = ev.to_mesh()
            zs += [(ev.matrix_world @ v.co).z for v in me.vertices]
            ev.to_mesh_clear()
        arm.data.pose_position = was
        bpy.context.view_layer.update()
    if not zs:
        for b in arm.data.bones:
            zs += [(arm.matrix_world @ b.head_local).z, (arm.matrix_world @ b.tail_local).z]
    return max(zs) - min(min(zs), 0.0) if zs else 1.8


def drop_unskinned(arm, col):
    """Remove meshes that neither deform with the armature nor hang under it
    (helper or stray objects in downloaded files). Returns their names."""
    def under(o):
        while o.parent:
            if o.parent == arm:
                return True
            o = o.parent
        return False
    gone = []
    for o in list(col.all_objects):
        if o.type == "MESH" and not under(o) and not any(md.type == "ARMATURE" and md.object == arm for md in o.modifiers):
            gone.append(o.name)
            bpy.data.objects.remove(o, do_unlink=True)
    return gone


def mannequin(prefix, collection=None, palette=None, **look):
    """The neutral figure; look: height, build (slim/average/broad), hair (none/short/long), short_sleeves."""
    spec = {"height": 1.75, "build": "average", "hair": "none", "rounding": 0.4, **look,
            "palette": palette or {"skin": "#d9d4cc", "top": "#d9d4cc", "bottom": "#c9c3b9", "shoes": "#8a857c", "hands": "#d9d4cc",
                                   "eyes": "#2a2a2a", "hair": "#8a857c"}}
    return humanoid.build(prefix, spec, None, collection)


def studio(collection, rng):
    floor_m = mats.flat("gen_floor", "#e9e6e1", rough=0.6)
    geo.box("gen_floor", (26, 14, 0.1), (0, 0.5, -0.05), floor_m, collection=collection)
    geo.box("gen_back", (26, 0.1, 8), (0, 7.5, 4.0), floor_m, collection=collection)
    geo.cylinder("gen_turntable", 0.9, 0.08, (0, 0.6, 0.04), 40, mats.flat("gen_tt", "#3a3d42", rough=0.35, metal=0.6), collection=collection)
    geo.cylinder("gen_tt_ring", 0.915, 0.05, (0, 0.6, 0.04), 40, mats.flat("gen_tt_ring", "#ff7a1a", rough=0.3, emit=2.0), collection=collection)
    for i, (x, y) in enumerate([(-4, -2), (4, -2)]):  # light stands (decor)
        geo.cylinder(f"gen_stand{i}", 0.03, 2.4, (x, y, 1.2), 8, mats.flat("gen_stand", "#2a2a2a", 0.5, 0.6), collection=collection)
        geo.box(f"gen_softbox{i}", (0.8, 0.15, 0.6), (x, y, 2.5), mats.flat("gen_softbox", "#ffffff", 0.5, emit=3.0), collection=collection)


# Things characters use in the backyard (also in profile.json environments.generic.env.backyard.interactives).
CABIN = {"x": 5.0, "y": 6.0, "w": 5.0, "d": 4.0, "h": 2.8}
DOOR = {"object": "gen_door", "hinge": (4.5, 4.04, 0.0), "size": (1.0, 0.06, 2.1)}
BENCH = {"at": (-3.0, 3.0), "seat": 0.45}
LOOKOUT = {"x": -6.0, "y": 6.0, "size": 2.4, "deck": 2.5}


def _tree(name, x, y, s, M, collection):
    trunk = geo.cylinder(f"{name}_trunk", 0.16 * s, 2.0 * s, (x, y, 1.0 * s), 10, M["bark"], collection=collection)
    parts = [trunk]
    for i, (dx, dy, dz, r) in enumerate([(0, 0, 2.5, 1.2), (0.5, 0.2, 2.1, 0.85), (-0.45, -0.25, 2.2, 0.8), (0.1, -0.1, 3.2, 0.75)]):
        parts.append(geo.sphere(f"{name}_leaf{i}", r * s, (x + dx * s, y + dy * s, dz * s), 14, 8, M["leaves"], collection=collection))
    return geo.join(parts, name)


def backyard(collection, rng):
    """A garden behind a wooden cabin: grass, a stone path, a cabin whose door
    swings open, a bench, a lookout platform with a ladder, crates, lamp
    posts, a fence and trees. Metres; ground at z = 0; the camera side is -Y."""
    M = {
        "grass": mats.noisy("gen_by_grass", "#5f8f3e", "#7aa94c", scale=1.4, rough=0.95, bump=0.15),
        "stone": mats.noisy("gen_by_stone", "#9a978f", "#b8b4aa", scale=6.0, rough=0.8, bump=0.2),
        "wood": mats.noisy("gen_by_wood", "#8a5a34", "#a8703f", scale=9.0, rough=0.7),
        "dark_wood": mats.noisy("gen_by_dark_wood", "#4e3220", "#62402a", scale=9.0, rough=0.7),
        "roof": mats.noisy("gen_by_roof", "#7a3328", "#913f31", scale=5.0, rough=0.75),
        "bark": mats.noisy("gen_by_bark", "#5a4030", "#6e5040", scale=12.0, rough=0.9, bump=0.3),
        "leaves": mats.noisy("gen_by_leaves", "#3f7a35", "#5c9a45", scale=3.0, rough=0.9, bump=0.2),
        "metal": mats.flat("gen_by_metal", "#2e3236", rough=0.4, metal=0.8),
        "brass": mats.flat("gen_by_brass", "#c9a13b", rough=0.3, metal=0.9),
        "glass": mats.flat("gen_by_glass", "#ffd98a", rough=0.2, emit=1.5),
        "bulb": mats.flat("gen_by_bulb", "#fff1c9", rough=0.3, emit=8.0),
        "rock": mats.noisy("gen_by_rock", "#7d7b76", "#9b9890", scale=4.0, rough=0.9, bump=0.4),
    }
    geo.box("gen_by_ground", (60, 44, 0.2), (0, 6, -0.1), M["grass"], collection=collection)
    # Stone path from the front of the yard to the cabin door.
    for i, (x, y) in enumerate([(0.0, -3.0), (0.6, -1.9), (1.4, -0.9), (2.3, 0.1), (3.2, 1.0), (4.0, 1.9), (4.6, 2.8), (5.0, 3.6)]):
        geo.rounded_box(f"gen_by_slab{i}", (0.75, 0.6, 0.04), (x, y, 0.015), 0.03, 1, M["stone"], collection=collection)

    # Cabin: four walls with a doorway in the front (y = cabin front), gable roof.
    cx, cy, w, d, h = CABIN["x"], CABIN["y"], CABIN["w"], CABIN["d"], CABIN["h"]
    t = 0.15
    front = cy - d / 2
    dw, dh = DOOR["size"][0], DOOR["size"][2]
    walls = [
        geo.box("gen_by_wall_back", (w, t, h), (cx, cy + d / 2 - t / 2, h / 2), M["wood"], collection=collection),
        geo.box("gen_by_wall_l", (t, d, h), (cx - w / 2 + t / 2, cy, h / 2), M["wood"], collection=collection),
        geo.box("gen_by_wall_r", (t, d, h), (cx + w / 2 - t / 2, cy, h / 2), M["wood"], collection=collection),
        geo.box("gen_by_wall_fl", ((w - dw) / 2, t, h), (cx - (w + dw) / 4, front + t / 2, h / 2), M["wood"], collection=collection),
        geo.box("gen_by_wall_fr", ((w - dw) / 2, t, h), (cx + (w + dw) / 4, front + t / 2, h / 2), M["wood"], collection=collection),
        geo.box("gen_by_wall_top", (dw, t, h - dh), (cx, front + t / 2, dh + (h - dh) / 2), M["wood"], collection=collection),
    ]
    geo.join(walls, "gen_cabin_walls")
    for sx in (-1, 1):  # windows either side of the door, lit from inside
        geo.box(f"gen_by_window{sx}", (0.8, 0.04, 0.7), (cx + sx * 1.5, front - 0.01, 1.55), M["glass"], collection=collection)
        geo.box(f"gen_by_sill{sx}", (0.95, 0.12, 0.06), (cx + sx * 1.5, front - 0.05, 1.17), M["dark_wood"], collection=collection)
    pitch = math.radians(32)
    for sgn in (-1, 1):
        r = geo.box(f"gen_by_roof{sgn}", (w + 0.6, d / 2 / math.cos(pitch) + 0.35, 0.12), (0, 0, 0), M["roof"], collection=collection)
        r.location = (cx, cy + sgn * d / 4, h + math.tan(pitch) * d / 4)
        r.rotation_euler = (-pitch * sgn, 0, 0)
    for sgn in (-1, 1):  # gable ends
        bmv = [(cx + sgn * (w / 2 - t / 2), cy - d / 2, h), (cx + sgn * (w / 2 - t / 2), cy + d / 2, h),
               (cx + sgn * (w / 2 - t / 2), cy, h + math.tan(pitch) * d / 2)]
        me = bpy.data.meshes.new(f"gen_by_gable{sgn}")
        me.from_pydata(bmv, [], [(0, 1, 2)])
        me.materials.append(M["wood"])
        geo.link(bpy.data.objects.new(f"gen_by_gable{sgn}", me), collection)
    # The door: panel and knob joined so it swings as one object on its hinge.
    hx, hy, hz = DOOR["hinge"]
    door = geo.join([
        geo.rounded_box("gen_door_panel", DOOR["size"], (hx + dw / 2, hy, hz + dh / 2), 0.015, 1, M["dark_wood"], collection=collection),
        geo.sphere("gen_door_knob", 0.04, (hx + dw - 0.12, hy - 0.06, 1.0), 12, 8, M["brass"], collection=collection),
    ], DOOR["object"])
    door["sf_interactive"] = "door"

    # Bench facing the camera (-Y).
    bx, by = BENCH["at"]
    sz = BENCH["seat"]
    bench = [geo.rounded_box("gen_bench_seat", (1.6, 0.45, 0.06), (bx, by, sz - 0.03), 0.015, 1, M["wood"], collection=collection),
             geo.rounded_box("gen_bench_back", (1.6, 0.05, 0.4), (bx, by + 0.24, sz + 0.3), 0.015, 1, M["wood"], collection=collection)]
    for i, dx in enumerate((-0.7, 0.7)):
        bench.append(geo.box(f"gen_bench_leg{i}", (0.06, 0.4, sz - 0.06), (bx + dx, by, (sz - 0.06) / 2), M["metal"], collection=collection))
        bench.append(geo.box(f"gen_bench_post{i}", (0.06, 0.05, 0.75), (bx + dx, by + 0.24, sz + 0.1), M["metal"], collection=collection))
    geo.join(bench, "gen_bench")

    # Lookout platform with a ladder on its south (camera) side.
    lx, ly, ls, lz = LOOKOUT["x"], LOOKOUT["y"], LOOKOUT["size"], LOOKOUT["deck"]
    geo.box("gen_lookout_deck", (ls, ls, 0.12), (lx, ly, lz - 0.06), M["wood"], collection=collection)
    for i, (dx, dy) in enumerate([(-1, -1), (1, -1), (-1, 1), (1, 1)]):
        geo.box(f"gen_lookout_post{i}", (0.14, 0.14, lz + 1.0), (lx + dx * (ls / 2 - 0.07), ly + dy * (ls / 2 - 0.07), (lz + 1.0) / 2),
                M["dark_wood"], collection=collection)
    for i, (sx, sy, rw, rd) in enumerate([(0, 1, ls, 0.06), (-1, 0, 0.06, ls), (1, 0, 0.06, ls)]):  # rails, open to the ladder
        geo.box(f"gen_lookout_rail{i}", (rw, rd, 0.08), (lx + sx * (ls / 2 - 0.03), ly + sy * (ls / 2 - 0.03), lz + 0.95),
                M["dark_wood"], collection=collection)
    for i, (sx, rw) in enumerate([(-0.75, 0.9), (0.75, 0.9)]):  # front rail either side of the ladder opening
        geo.box(f"gen_lookout_frail{i}", (rw * 0.85, 0.06, 0.08), (lx + sx * 1.0, ly - ls / 2 + 0.03, lz + 0.95), M["dark_wood"], collection=collection)
    ladder_y = ly - ls / 2 - 0.08
    lad = [geo.box(f"gen_ladder_rail{i}", (0.05, 0.05, lz + 0.9), (lx + sx, ladder_y, (lz + 0.9) / 2), M["wood"], collection=collection)
           for i, sx in enumerate((-0.25, 0.25))]
    z = 0.3
    k = 0
    while z < lz + 0.1:
        lad.append(geo.cylinder(f"gen_ladder_rung{k}", 0.02, 0.5, (lx, ladder_y, z), 8, M["wood"], axis="X", collection=collection))
        z += 0.3
        k += 1
    geo.join(lad, "gen_ladder")

    # Crates by the cabin, lamp posts, a fence along the back, trees and rocks.
    for i, (x, y, zc, rot) in enumerate([(2.4, 4.3, 0.3, 0.1), (2.5, 5.0, 0.3, -0.2), (2.45, 4.65, 0.9, 0.35)]):
        c = geo.rounded_box(f"gen_crate{i}", (0.6, 0.6, 0.6), (0, 0, 0), 0.03, 1, M["wood"], collection=collection)
        c.location = (x, y, zc)
        c.rotation_euler = (0, 0, rot)
    for i, (x, y) in enumerate([(-1.2, 1.6), (6.6, 2.6)]):
        geo.cylinder(f"gen_lamp_post{i}", 0.05, 2.2, (x, y, 1.1), 10, M["metal"], collection=collection)
        geo.sphere(f"gen_lamp_bulb{i}", 0.14, (x, y, 2.3), 14, 8, M["bulb"], collection=collection)
        light = bpy.data.lights.new(f"gen_lamp_light{i}", "POINT")
        light.energy = 60
        light.color = (1.0, 0.85, 0.6)
        light.shadow_soft_size = 0.2
        lo = bpy.data.objects.new(f"gen_lamp_light{i}", light)
        lo.location = (x, y, 2.3)
        geo.link(lo, collection)
    fence = []
    for i in range(21):
        fence.append(geo.box(f"gen_fence_post{i}", (0.1, 0.1, 1.1), (-10 + i, 11.0, 0.55), M["wood"], collection=collection))
    for j, z in enumerate((0.4, 0.85)):
        fence.append(geo.box(f"gen_fence_rail{j}", (20.2, 0.05, 0.1), (0, 10.96, z), M["wood"], collection=collection))
    geo.join(fence, "gen_fence")
    for i, (x, y) in enumerate([(-10, 9), (11, 9.5), (-12.5, 2.5), (12.5, 1.5), (0.5, 13.5), (-3.5, 12.5), (9, 13), (-8.5, -6)]):
        _tree(f"gen_tree{i}", x, y, s=0.9 + 0.25 * rng.random() + (0.3 if y > 9 else 0), M=M, collection=collection)
    for i in range(10):
        x, y = rng.uniform(-12, 12), rng.uniform(-6, 10)
        if abs(x) < 8 and -4 < y < 8:  # keep the acting area clear
            continue
        geo.sphere(f"gen_rock{i}", rng.uniform(0.2, 0.45), (x, y, 0.05), 10, 6, M["rock"], scale=(1.2, 1.0, 0.55), collection=collection)


def recipes(ctx):
    def mq_build(c):
        col = c.collection("generic.rig.mannequin")
        ch = mannequin("gen_mq", col)
        return c.save_model("generic.rig.mannequin", col, "rig", "Neutral mannequin", ["generic", "*"], tags=["humanoid", "canonical", "neutral"],
                            extra={"rig": {"skeleton": "canonical-humanoid", "type": "mannequin", "bones": ch["bone_map"],
                                           "faceBones": faces.FACE_BONES, "height": ch["height"], "faceUnit": ch["face_unit"], "facing": 0.0}},
                            description="The canonical skeleton with a neutral body: test clips, block scenes, retarget reference.")

    def studio_build(c):
        col = c.collection("generic.env.studio")
        studio(col, c.rng)
        return c.save_model("generic.env.studio", col, "environment", "Photo studio with turntable", ["generic", "*"], tags=["studio", "indoor"])
    def backyard_build(c):
        col = c.collection("generic.env.backyard")
        backyard(col, c.rng)
        return c.save_model("generic.env.backyard", col, "environment", "Backyard with cabin", ["generic", "*"],
                            tags=["outdoor", "garden", "cabin", "door", "bench", "ladder"],
                            description="A garden with a cabin (hinged door), a bench, a lookout with a ladder, crates, lamps and trees.")
    return [Recipe("generic.rig.mannequin", "rig", "mannequin", mq_build, GAME),
            Recipe("generic.env.studio", "environment", "studio", studio_build, GAME),
            Recipe("generic.env.backyard", "environment", "backyard", backyard_build, GAME)]


def rig_map(arm, overrides=None):
    r = importers.map_armature(arm, overrides)
    return r["map"] if r["humanoid"] else None


def build_character(sheet, ctx):
    """sheet.source = {"asset": "<library id of an imported model>"} or {"procedural": "mannequin", "palette": {...}}."""
    col = ctx.collection(f"cast.{sheet['id']}")
    src = sheet.get("source", {})
    if src.get("asset"):
        rec = library.record(src["asset"])
        library.append(src["asset"], col)
        arm = next(o for o in col.all_objects if o.type == "ARMATURE")
        if arm.animation_data:
            arm.animation_data_clear()  # canonical clips are baked per scene
        bpy.context.view_layer.update()  # appended objects get their world matrices here
        overrides = {**(rec.get("rig", {}).get("overrides") or {}), **(sheet.get("overrides") or {})}
        m = importers.map_armature(arm, overrides)
        if not m["humanoid"]:
            raise ValueError(f"{src['asset']} is not a humanoid rig ({'; '.join(m['notes'])}); use it as a prop with its own clips")
        dropped = drop_unskinned(arm, col)
        ch = {"armature": arm, "bone_map": m["map"], "height": arm_height(arm), "face_unit": 0.0, "facing": m["facing"], "dropped": dropped}
        kind = "imported"
    else:
        look = {k: src[k] for k in ("height", "build", "hair", "short_sleeves", "head_scale", "mouth") if k in src}
        ch = mannequin(f"cast_{sheet['id']}", col, src.get("palette"), **look)
        kind = "mannequin"
    ch["collection"] = col
    ch["rig_record"] = {"skeleton": "canonical-humanoid", "type": kind, "bones": ch["bone_map"], "height": ch["height"],
                        "faceUnit": ch["face_unit"], "facing": ch["facing"], "source": src.get("asset")}
    if ch.get("dropped"):
        ch["rig_record"]["droppedMeshes"] = ch["dropped"]
    # An imported rig with a facial mesh: sheet "face": {"mouth": "shapekeys", "object": "...", "preset": "arkit"}.
    face = sheet.get("face") or {}
    if face.get("mouth") == "shapekeys" and face.get("object"):
        ch["mouth"] = {"kind": "shapekeys", "object": face["object"], "preset": face.get("preset", "arkit"),
                       **({"map": face["map"]} if face.get("map") else {})}
    if ch.get("mouth"):
        ch["rig_record"]["mouth"] = ch["mouth"]
    if ch["face_unit"]:
        ch["rig_record"]["faceBones"] = faces.FACE_BONES
    return ch


def play_embedded(arm, action_name, frame_start, frame_end):
    """Loop one of a rig's own animations (glTF/FBX clips) over a frame range."""
    act = bpy.data.actions.get(action_name) or next((a for a in bpy.data.actions if action_name.lower() in a.name.lower()), None)
    if act is None:
        raise KeyError(f"no action {action_name}; have {[a.name for a in bpy.data.actions]}")
    ad = arm.animation_data or arm.animation_data_create()
    ad.action = None
    for t in list(ad.nla_tracks):
        ad.nla_tracks.remove(t)
    tr = ad.nla_tracks.new()
    st = tr.strips.new(action_name, frame_start, act)
    length = max(1.0, act.frame_range[1] - act.frame_range[0])
    st.repeat = max(1.0, (frame_end - frame_start + 1) / length)
    if hasattr(st, "action_slot") and getattr(act, "slots", None):
        st.action_slot = act.slots[0]
    return st


def credit_text(scene, cam, lines):
    """Credits burned into the frame (bottom left), for CC BY assets."""
    cu = bpy.data.curves.new("credits", "FONT")
    cu.body = "\n".join(lines)
    cu.size = 0.02
    cu.space_line = 1.1
    o = bpy.data.objects.new("credits", cu)
    o.data.materials.append(mats.emission("credits_mat", "#ffffff", 6.0))
    scene.collection.objects.link(o)
    o.parent = cam
    hw = 18 / cam.data.lens
    hh = hw * scene.render.resolution_y / scene.render.resolution_x
    o.location = (-hw + 0.03, -hh + 0.03 + 0.02 * (len(lines) - 1), -1.0)
    return o


def showcase(ctx):
    sc = ctx.scene
    library.append("generic.env.studio")
    F = 144
    dot = stage.cast("cast.dot")
    fig = stage.cast("cast.fig")
    # The mannequin on the turntable runs through the canonical clip library.
    stage.place(dot, (0, 0.6, 0.085), 0)
    stage.play(dot, [("idle", 1, F + 1), ("wave", 8, 50, 1), ("point", 54, 88, 1), ("think", 90, 136, 1)], 1, F)
    stage.expression(dot, "happy", 1)
    stage.expression(dot, "thinking", 94)
    stage.blinks(dot, 1, F, ctx.rng)
    # RiggedFigure (imported, auto-mapped) walks in on the left and cheers with the same clips.
    s = 1.75 / fig["height"]
    stage.place(fig, (-3.6, 0.2, 0), 90)
    fig["armature"].scale = (s, s, s)
    stage.walk_path(fig, [(-3.6, 0.2), (-1.6, 0.3)], 1, 56)
    stage.turn_to(fig, 30, 58, 10)
    stage.play(fig, [("walk", 1, 58), ("idle", 56, F + 1), ("cheer", 96, F + 1, 1)], 1, F)
    # The Fox (non-humanoid) keeps its own Walk clip and circles behind them.
    fox_col = library.append("generic.character.fox")
    fox_arm = next(o for o in fox_col.all_objects if o.type == "ARMATURE")
    pivot = bpy.data.objects.new("fox_pivot", None)
    sc.collection.objects.link(pivot)
    pivot.location = (0.4, 2.6, 0)
    tops = [o for o in fox_col.objects if o.parent is None]
    k = 1.0 / 141.6  # Fox is modelled ~141 units long: make it 1 m
    for o in tops:
        o.parent = pivot
        o.location = (1.9, 0, 0)
        o.scale = (k, k, k)
    pivot.rotation_euler = (0, 0, 0)
    pivot.keyframe_insert("rotation_euler", frame=1)
    pivot.rotation_euler = (0, 0, math.radians(-200))
    pivot.keyframe_insert("rotation_euler", frame=F)
    for fc in faces._fcurves(pivot.animation_data.action):
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"
    play_embedded(fox_arm, "Walk", 1, F)
    presets.apply_lighting(sc, "studio", (0, 0.6, 1))
    cam = presets.shot(sc, "cam_main", "wide", (-0.8, 0.8, 0), 1.75, 1, F, azim=8, elev=9, move="dolly_in", amount=0.08, lens=32)
    sc.camera = cam
    credit_ids = ["generic.character.rigged-figure", "generic.character.fox"]
    credit_text(sc, cam, [library.record(a)["attribution"] for a in credit_ids])
    return {"frames": F, "audio": {"music": "shared.music.calm-loop",
                                   "sfx": [["shared.sfx.footstep-stone", f] for f in range(6, 56, 12)] + [["shared.sfx.pop", 8], ["shared.sfx.chime", 98]]},
            "credits": credit_ids}

