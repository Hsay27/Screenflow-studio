"""Builds one storyboard scene from a schedule spec made by
pipeline/story/storyboard/timing.mjs. Every decision (positions, frames,
clips, camera angles) was made in Node and checked by the preflight; this
module only executes it with the stage, preset, face and VFX helpers.

spec = {id, frames, fps, environment, lighting, cast: [{id, asset}], props: [...],
        tracks: {char: {keys, yaw, base, upper, expressions, lines, holds, drops}},
        shots: [{id, start, end, camera: {size, points, follow, height, azim, elevation?, move?, amount?, lens?}}],
        captions: [{text, speaker, start, end}], vfx: [{id, at, char, start, end}]}
"""
import math
import os
import re
import textwrap

import bpy
from mathutils import Matrix, Vector

from . import cameras, faces, geo, interact, library, mats, motion, mouths, presets, retarget, stage, world
from . import vfx as vfxlib


PORTRAIT_WIDEN = {"medium": 1.3, "medium_close": 1.7, "closeup": 2.0, "extreme_closeup": 2.2}


def _top(col):
    return [o for o in col.objects if o.parent is None]


def _prop_object(asset_id, name):
    """Append a library prop and return one object to move (an empty over several parts)."""
    col = library.append(asset_id)
    tops = _top(col)
    if len(tops) == 1:
        return tops[0]
    e = bpy.data.objects.new(name, None)
    col.objects.link(e)
    for o in tops:
        o.parent = e
    return e


def _asset_object_names(asset_id):
    """Object names inside a library asset's model.blend (to find props baked into a cast member)."""
    path = os.path.join(library.asset_dir(asset_id), "model.blend")
    if not os.path.exists(path):
        return set()
    with bpy.data.libraries.load(path) as (src, _dst):
        return set(src.objects)


def _hand(ch, asset_id):
    """The bone a prop is held by: the asset's own hint (attach.hold), else the right hand."""
    want = (library.record(asset_id).get("attach") or {}).get("hold", "hand.R")
    for bone in (want, "hand.R", "forearm.R", "upper_arm.R"):
        name = ch["bone_map"].get(bone, bone)
        if name in ch["armature"].pose.bones:
            return bone
    raise KeyError(f"{ch['id']} has no hand bone to hold {asset_id}")


def _show(obj, frame, visible, size=1.0):
    """Constant-interpolated visibility through scale (works for bone-parented props)."""
    obj.scale = (size, size, size) if visible else (0, 0, 0)
    obj.keyframe_insert("scale", frame=frame)
    for fc in faces._fcurves(obj.animation_data.action):
        if fc.data_path == "scale":
            for kp in fc.keyframe_points:
                kp.interpolation = "CONSTANT"


def _unwrap(prev, deg):
    r = math.radians(deg)
    if prev is None:
        return r
    while r - prev > math.pi:
        r -= 2 * math.pi
    while r - prev < -math.pi:
        r += 2 * math.pi
    return r


def _caption_mat():
    return (mats.emission("cap_text", "#ffffff", 4.0), mats.emission("cap_shadow", "#000000", 0.0))


def _band_mat():
    m = bpy.data.materials.get("cap_band")
    return m or mats.flat("cap_band", "#000000", rough=1.0, alpha=0.55)


def _text(sc, cam, name, body, size, loc, mat, align_x="CENTER", align_y="BOTTOM"):
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = body
    cu.size = size
    cu.align_x, cu.align_y = align_x, align_y
    cu.space_line = 1.05
    o = bpy.data.objects.new(name, cu)
    o.data.materials.append(mat)
    sc.collection.objects.link(o)
    o.parent = cam
    o.location = loc
    return o


def overlays(sc, cam, shot, captions, aspect, slate=True):
    """Burn a slate (shot id and time) and the spoken line into the frame. Only
    this shot's camera sees them, so they cut with the shot."""
    white, black = _caption_mat()
    lens = cam.data.lens
    half_w = 18 / lens if aspect >= 1 else 18 / lens * aspect
    half_h = half_w / aspect
    d = 1.0
    size = half_h * (0.075 if aspect >= 1 else 0.05)

    def only(objs, start, end):
        # Text floats in 3D in front of its camera; other cameras could see it, so it
        # exists only while it is on screen.
        for o in objs:
            for f, hidden in ((0, True), (start, False), (end, True)):
                o.hide_render = hidden
                o.keyframe_insert("hide_render", frame=f)

    if slate:
        tag = _text(sc, cam, f"slate_{shot['id']}", shot["id"].upper().replace(".", " · "), size * 0.8,
                    (-half_w + half_w * 0.04, half_h - half_h * 0.05, -d), white, "LEFT", "TOP")
        only([tag], shot["start"], shot["end"])
    width = 40 if aspect >= 1 else 26
    for i, c in enumerate(captions):
        who = "" if c["speaker"] == "narrator" else c["speaker"].upper() + ": "
        body = "\n".join(textwrap.wrap(who + c["text"], width)[:4])
        y = -half_h + half_h * (0.07 if aspect >= 1 else 0.18)
        nxt = next((x["start"] for x in captions[i + 1:]), shot["end"])
        n = body.count("\n") + 1
        w = max(len(x) for x in body.split("\n")) * size * 0.56 + size
        band = geo.box(f"cap_{shot['id']}_{i}_band", (w, n * size * 1.18 + size * 0.5, 0.0005), (0, 0, 0), _band_mat())
        band.parent = cam
        band.location = (0, y + (n * size * 1.18) / 2 - size * 0.42, -d - 0.002)
        only([_text(sc, cam, f"cap_{shot['id']}_{i}", body, size, (0, y, -d), white),
              _text(sc, cam, f"cap_{shot['id']}_{i}_sh", body, size, (size * 0.06, y - size * 0.06, -d - 0.001), black), band],
             max(shot["start"], c["start"]), min(shot["end"], c["end"], nxt))


TRY_TURNS = [25, -25, 45, -45, 70, -70, 100, -100, 140, -140, 180]
TURNED = []  # shots whose camera was turned away from scenery, for the job report


def _root(o):
    while o.parent:
        o = o.parent
    return o


def _ray_blocker(sc, dg, a, p, ignore):
    """The first object from point a to a little past point p, or None."""
    d = p - a
    length = d.length
    if length < 1e-4:
        return None
    d.normalize()
    o, left = a + d * 0.05, length + 0.3  # a little past the camera: it must not sit inside a wall
    for _ in range(64):
        hit, loc, nrm, _i, obj, _m = sc.ray_cast(dg, o, d, distance=left)
        if not hit:
            return None
        ground = nrm.z > 0.9 and loc.z < 0.3  # a low camera grazing the floor is fine
        if obj in ignore or _root(obj) in ignore or _root(obj).type == "CAMERA" or ground or obj.get("sf_interactive"):
            step = (loc - o).length + 0.02
            o, left = loc + d * 0.02, left - step
            continue
        return obj.name
    return None


def _in_the_way(sc, cam, sources, frames):
    """What stands between the camera and what it must show, at any of
    `frames`. sources: [(point(), objects to ignore)]: the aim point for one
    subject, or each member's chest for a group (the others count as blockers)."""
    for f in frames:
        sc.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        p = cam.matrix_world.translation.copy()
        for point, ignore in sources:
            hit = _ray_blocker(sc, dg, point(), p, ignore)
            if hit:
                return hit
    return None


CLUTTER = 0.3  # share of the frame that scenery close to the camera may cover


def _clutter(sc, cam, aim_point, ignore, frames, grid=6):
    """Share of the picture covered by scenery much nearer than the subject
    (a roof edge, a tree, a wall filling the foreground), worst over `frames`,
    and the object covering most. Floors are not clutter."""
    worst, by = 0.0, None
    for f in frames:
        sc.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        mw = cam.matrix_world
        o = mw.translation.copy()
        near = 0.6 * (aim_point() - o).length
        corners = [Vector(v) for v in cam.data.view_frame(scene=sc)]  # camera space, z < 0
        tr, br, bl, tl = corners
        hits, names = 0, {}
        for i in range(grid):
            for j in range(grid):
                u, v = (i + 0.5) / grid, (j + 0.5) / grid
                q = bl + (br - bl) * u + (tl - bl) * v
                d = (mw.to_3x3() @ q).normalized()
                ok, loc, nrm, _i, obj, _m = sc.ray_cast(dg, o, d, distance=near)
                if not ok or nrm.z > 0.9 or obj in ignore or _root(obj) in ignore:
                    continue
                hits += 1
                names[obj.name] = names.get(obj.name, 0) + 1
        share = hits / (grid * grid)
        if share > worst:
            worst, by = share, max(names, key=names.get) if names else None
    return worst, by


def camera(sc, shot, chars, F):
    """Make the shot's camera; if scenery (a wall, a well, a glowing orb) is in
    the way, turn round the subject until the view is clear."""
    c = shot["camera"]
    subjects = set(c.get("subjects") or []) | ({c["follow"]} if c.get("follow") else set())
    ignore = {o for cid in subjects if cid in chars for o in chars[cid]["objects"]}
    members = [cid for cid in (c.get("subjects") or []) if cid in chars]
    all_chars = {o for ch in chars.values() for o in ch["objects"]}  # people in the foreground are staging, not clutter
    end = max(shot["start"] + 1, shot["end"])
    base = c["azim"]
    first = None
    for turn in [0] + TRY_TURNS:
        c["azim"] = base + turn
        cam = _make_camera(sc, shot, chars, F)
        aim = bpy.data.objects.get(f"{cam.name}_aim")
        moving = c.get("preset") in cameras.AZIM or c.get("move", "static") not in ("static", "handheld")
        # A moving camera is checked along its path: it must not pass through a tree or a wall.
        frames = [shot["start"]] if not moving else sorted({*range(shot["start"], end, max(4, (end - shot["start"]) // 8)), end})
        if len(members) > 1:
            sources = [(lambda m=m: chars[m]["mover"].matrix_world.translation + Vector((0, 0, 0.6 * chars[m]["height"])),
                        set(chars[m]["objects"])) for m in members]
        else:
            sources = [(lambda: aim.matrix_world.translation.copy(), ignore)] if aim else []
        blocker = _in_the_way(sc, cam, sources, frames) if sources else None
        if not blocker and aim and cam.get("sf_pov") is None:
            share, by = _clutter(sc, cam, lambda: aim.matrix_world.translation.copy(), ignore | all_chars, frames[::2] or frames)
            if share > CLUTTER:
                blocker = f"{by} (covers {share:.0%} of the frame)"
        if not blocker:
            if turn:
                print(f"[director] {shot['id']}: {first} was in the way at {base:.0f} deg; camera turned to {c['azim']:.0f} deg", flush=True)
                TURNED.append({"shot": shot["id"], "by": first, "from": round(base, 1), "to": round(c["azim"], 1)})
            return cam
        first = first or blocker
        for o in (cam, aim):
            if o:
                data = o.data
                bpy.data.objects.remove(o, do_unlink=True)
                if data is not None and data.users == 0:
                    bpy.data.cameras.remove(data)
    print(f"[director] {shot['id']}: {first} blocks every angle tried; kept {base:.0f} deg", flush=True)
    TURNED.append({"shot": shot["id"], "by": first, "from": round(base, 1), "to": None})
    c["azim"] = base
    return _make_camera(sc, shot, chars, F)


def _make_camera(sc, shot, chars, F):
    c = shot["camera"]
    if c.get("preset") in cameras.AZIM:
        return cameras.make(sc, shot, chars, sc.render.resolution_x / sc.render.resolution_y)
    size = c["size"]
    s = presets.SHOTS[size]
    lens = c.get("lens") or s["lens"]
    sc.frame_set(shot["start"])
    pts = [Vector(p) for p in c["points"]]
    h = c.get("height", 1.8)
    move = c.get("move", "static")
    elev = c.get("elevation")
    end = max(shot["start"] + 1, shot["end"])
    follow = chars.get(c.get("follow")) if c.get("follow") else None
    aspect = sc.render.resolution_x / sc.render.resolution_y
    # A 9:16 frame is narrow: close sizes would be narrower than a head. Frame more height.
    k = PORTRAIT_WIDEN.get(size, 1.0) if aspect < 1 else 1.0
    dz = cameras.aim_drop(sc, chars, c, shot["start"], size)  # a seated head is lower
    if follow and len(pts) == 1:
        k = max(k, cameras.head_frame(follow, size) / h)
        subject = follow["mover"]
        return presets.shot(sc, f"cam_{shot['id']}", size, subject, h * k, shot["start"], end, azim=c["azim"], elev=elev,
                            move=move, amount=c.get("amount"), lens=lens, offset=(0, 0, h * s["aim"] * (1 - k) + dz))
    centre = sum(pts, Vector()) / len(pts)
    spread = max((p - centre).length for p in pts) * 2 if len(pts) > 1 else 0.0
    # Widen the framing so a group fits side by side (with a margin).
    h_eff = max(h * k, (spread + 1.4) / (s["frame"] * min(aspect, 1.6)))
    offset = (0, 0, h * s["aim"] - h_eff * s["aim"] + dz)
    if move == "follow":
        move = "static"
    return presets.shot(sc, f"cam_{shot['id']}", size, tuple(centre), h_eff, shot["start"], end, azim=c["azim"], elev=elev,
                        move=move, amount=c.get("amount"), lens=lens, offset=offset)


def effect(sc, v, chars, rng):
    kind = v["id"].split(".")[-1]
    at = Vector(v["at"])
    if v.get("char") and v["char"] in chars:
        ch = chars[v["char"]]
        sc.frame_set(v["start"])
        a = ch["mover"]
        yaw = a.matrix_world.to_euler().z
        fwd = Vector((math.sin(yaw), -math.cos(yaw), 0))
        at = a.matrix_world.translation + fwd * 0.8 * ch["height"] / 1.8 + Vector((0, 0, 0.45 * ch["height"]))
    s, e = v["start"], max(v["start"] + 2, v["end"])
    if kind == "sparkles":
        return vfxlib.sparkles(sc, at, s, e, rng, count=24, radius=0.6, color="#ffe48a")
    if kind == "fire":
        return vfxlib.fire(sc, at, s, e, rng, scale=0.5)
    if kind == "smoke_puff":
        return vfxlib.smoke_puff(sc, at, s, rng)
    if kind == "dust_burst":
        return vfxlib.dust_burst(sc, at, s, rng)
    if kind == "glow_orb":
        return vfxlib.glow_orb(sc, at, s, e)
    if kind == "block_break":
        return vfxlib.block_break(sc, at, s, rng, color="#8e8e8e")
    if kind == "muzzle_flash":
        e = bpy.data.objects.new("muzzle_anchor", None)
        sc.collection.objects.link(e)
        e.location = at
        return vfxlib.muzzle_flash(sc, e, (0, 0, 0), [s, s + 3, s + 6])
    raise KeyError(f"no director support for VFX {v['id']}")




# ----------------------------------------------------------------- per-frame controls (IK, look-at, seats)
def _ramp(f, s, e, k):
    """0 -> 1 over k frames after s, 1 -> 0 over k frames before e."""
    if f < s or f > e:
        return 0.0
    return min(1.0, (f - s + 1) / k if k else 1.0, (e - f + 1) / k if k else 1.0)


def ik_ease(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)


def _mover_matrix(m, f):
    return Matrix.Translation(cameras.loc_at(m, f)) @ Matrix.Rotation(cameras.yaw_at(m, f), 4, "Z")


def _point(tgt, f, chars, items, k=0.88):
    """World point for a look or reach target: a character (its head, or a
    lower point for k < 0.88), a prop object, or [x, y, z]."""
    if isinstance(tgt, str) and tgt in chars:
        o = chars[tgt]
        return cameras.loc_at(o["mover"], f) + Vector((0, 0, k * o["height"]))
    if isinstance(tgt, str) and tgt in items:
        return items[tgt].matrix_world.translation + Vector((0, 0, 0.08))
    if isinstance(tgt, (list, tuple)) and len(tgt) == 3:
        return Vector(tgt)
    return None


def controls(ch, t, chars, items, limb_radius):
    """ctl(frame) for the retarget driver from a track's look, reach and pin lists."""
    m = ch["mover"]
    looks, reaches, pins = t.get("look", []), t.get("reach", []), t.get("pin", [])
    if not (looks or reaches or pins):
        return None
    h = ch["height"]

    def ctl(f):
        out = {}
        M = None
        for s, e, tgt in looks:
            w = _ramp(f, s, e, 8)
            if w <= 0:
                continue
            M = M or _mover_matrix(m, f)
            p = _point(tgt, f, chars, items)
            if p is None:
                continue
            head = M @ Vector((0, 0, 0.9 * h))
            out["look"] = (tuple(M.to_3x3().inverted() @ (p - head)), w)
        for r in reaches:
            s, e, hand, tgt, peak = r[0], r[1], r[2], r[3], r[4]
            if not (s <= f <= e):
                continue
            w = ik_ease((f - s) / max(1, peak - s)) if f <= peak else ik_ease((e - f) / max(1, e - peak))
            M = M or _mover_matrix(m, f)
            p = _point(tgt, f, chars, items, k=0.62)
            if p is None:
                continue
            out.setdefault("reach", {})
            for side in (("L", "R") if hand == "both" else (hand,)):
                q = p + (M.to_3x3() @ Vector((0.14 * (1 if side == "L" else -1), 0, 0)) if hand == "both" else Vector())
                out["reach"][side] = (tuple(M.inverted() @ q), w)
        for s, e, z, k in pins:
            w = _ramp(f, s, e, k)
            if w <= 0:
                continue
            M = M or _mover_matrix(m, f)
            out["pin"] = (z - M.translation.z + limb_radius * h, w)
        return out
    return ctl


def _placements(t):
    pl = stage.base_sequence([tuple(b) for b in t.get("base", [])])
    for layer, key, extra in ((1, "full", {}), (2, "upper", {}), (3, "add", {"additive": True})):
        for item in t.get(key, []):
            c, s, e = item[0], item[1], item[2]
            opts = dict(item[3]) if len(item) > 3 and item[3] else {}
            pl.append({"clip": c, "start": s, "end": e, "layer": layer, "fade": opts.pop("fade", 5), **extra, **opts})
    return pl


def _air(placements, t):
    """Frame ranges where a character is off its feet (no floating check)."""
    out = [list(r) for r in t.get("fixed", [])]
    for p in placements:
        if p["clip"].get("free") or p["clip"].get("ground") == "body" or p["clip"].get("pin"):
            out.append([p["start"], p["end"]])
    return out


# Clips whose point is touching the scenery (no wall-clipping error while they play).
CONTACT = {"climb", "sit_down", "sit", "stand_up", "open_door", "mine", "push", "place", "pick_up", "knockdown", "lie", "get_up"}


def _contact(placements):
    return [[p["start"], p["end"]] for p in placements if p["clip"].get("id") in CONTACT]


OUTDOOR = {"day": 13.0, "golden_hour": 18.2, "night": 23.0, "overcast": 13.0}


def _drop_copy(sc, o, asset_id, name, f, ignore):
    """A free copy of a held item at the moment it leaves the hand; it falls."""
    sc.frame_set(f)
    mw = o.matrix_world.copy()
    sx = mw.to_scale()
    if sx.length < 1e-4:
        return None
    free = _prop_object(asset_id, name)
    free.matrix_world = mw
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    p = mw.translation
    g = motion.ground_z(sc, dg, p.x, p.y, max(0.0, p.z - 1.0), ignore | {free, *free.children_recursive})
    k = free.scale.x
    _show(free, 1, False, k)
    _show(free, f, True, k)
    interact.fall(free, f, g if g is not None else 0.0)
    return free


def build_scene(ctx, spec, aspect):
    """Build one scene. Returns (info, chars, qa_info) for the checks in qa.py."""
    sc = ctx.scene
    F = spec["frames"]
    world_spec = spec.get("world") or {}
    env_col = library.append(spec["environment"])
    chars = {c["id"]: stage.cast(c["asset"]) for c in spec["cast"]}
    items = {}  # prop id -> object (look and reach targets)
    prop_objs = set()
    for p in spec["props"]:
        e = stage.place_asset(p["asset"], p["at"], p["yaw"], p["scale"])
        if e is None:
            continue
        items[p["id"]] = e
        prop_objs |= {e, *e.children_recursive}
        if p.get("hideAt"):
            _show(e, 1, True, p["scale"])
            _show(e, p["hideAt"], False)
    for a in spec.get("appear", []):
        e = stage.place_asset(a["asset"], a["at"], a.get("yaw", 0), a.get("scale", 1))
        if e is not None:
            interact.appear(e, a["frame"], size=a.get("scale", 1))
            items[a.get("id", a["asset"])] = e
            prop_objs |= {e, *e.children_recursive}
    held = {}  # (char, item) -> [objects]
    for cid, ch in chars.items():
        # Props baked into the cast member (sheet "props") can be dropped or given away.
        for prop_id in (library.record(f"cast.{cid}").get("cast", {}).get("inputs", {}) or {}):
            if library.record(prop_id).get("kind") not in ("prop", "weapon", "tool"):
                continue
            names = _asset_object_names(prop_id)
            objs = [o for o in ch["collection"].all_objects if re.sub(r"\.\d{3}$", "", o.name) in names]
            if objs:
                held[(cid, prop_id)] = objs
    for (cid, asset_id), objs in held.items():
        start = spec["tracks"].get(cid, {}).get("holds", [])
        if not any(h[0] <= 1 and h[1] == asset_id for h in start):
            for o in objs:
                _show(o, 1, False)
    # Positions: round scenery, onto the ground, then keyed on each mover.
    everyone = {o for ch in chars.values() for o in ch["objects"]} | {ch["mover"] for ch in chars.values()}
    routed = []
    with motion.hidden(everyone | prop_objs):  # rays see only the scenery
        for cid, t in spec["tracks"].items():
            if cid in chars:
                motion.route_track(sc, t, chars[cid]["height"], everyone | prop_objs, routed)
                motion.settle_track(sc, t, everyone | prop_objs)
    for cid, t in spec["tracks"].items():
        ch = chars.get(cid)
        if ch is None:
            continue
        a = ch["mover"]
        for f, p in sorted(t["keys"], key=lambda k: k[0]):
            a.location = p
            a.keyframe_insert("location", frame=f)
        prev = None
        for f, y in sorted(t["yaw"], key=lambda k: k[0]):
            prev = _unwrap(prev, y)
            a.rotation_euler = (0, 0, prev)
            a.keyframe_insert("rotation_euler", frame=f)
        stage._linear(a)
    for d in spec.get("doors", []):
        door = interact.find(d["object"])
        if door is not None:
            door["sf_interactive"] = "door"  # a door someone opens is not a wall for the camera
        interact.swing(d["object"], d["hinge"], d["frame"], d["angle"], d.get("frames", 14))
    # Animation (clips, IK, look-at, seats), faces and lips.
    air, contact = {}, {}
    for cid, t in spec["tracks"].items():
        ch = chars.get(cid)
        if ch is None:
            continue
        played = stage.play(ch, _placements(t), 1, F, ctl=controls(ch, t, chars, items, retarget.LIMB_RADIUS))
        air[cid] = _air(played, t)
        contact[cid] = _contact(played)
        for f, name in t["expressions"]:
            stage.expression(ch, name, f)
        stage.blinks(ch, 1, F, ctx.rng)
        for ln in t["lines"]:  # bones, shape keys or a mouth texture, whatever this face has
            mouths.lipsync(ch, ln["cues"], ln["start"], spec["fps"])
    # Items changing hands: a new copy appears in the receiver's hand, the giver's copy disappears.
    for cid, t in spec["tracks"].items():
        ch = chars.get(cid)
        if ch is None:
            continue
        for h in t["holds"]:
            f, asset_id, item = h[0], h[1], h[2]
            if (cid, asset_id) in held and f <= 1:
                continue  # already in the hand (built into the cast member)
            o = _prop_object(asset_id, f"held_{cid}_{item}")
            bone = _hand(ch, asset_id)
            # An upper-arm hold (block characters: one-piece arms) grips at the end of the arm.
            low = (0, 0, -0.3 * ch["height"] / 1.8) if bone.startswith("upper_arm") else (0, 0, 0)
            stage.hold(ch, o, bone, max(1, f), offset=low, pitch_deg=65 if bone == "hand.R" else 0)
            _show(o, 1, False)
            _show(o, max(1, f), True)
            held[(cid, asset_id)] = [o]
    held_objs = set()
    for objs in held.values():
        for o in objs:
            held_objs |= {o, *o.children_recursive}
    for cid, t in spec["tracks"].items():
        for d in t["drops"]:
            f, asset_id, item = d[0], d[1], d[2]
            falls = len(d) > 3 and isinstance(d[3], dict) and d[3].get("fall")
            for o in held.get((cid, asset_id), []):
                if not (o.animation_data and o.animation_data.action):
                    _show(o, 1, True)
                if falls:
                    free = _drop_copy(sc, o, asset_id, f"dropped_{cid}_{item}", f, everyone | held_objs | prop_objs)
                    if free is not None:
                        items[item] = free
                        prop_objs |= {free, *free.children_recursive}
                        falls = False  # one copy for the item
                _show(o, f, False)
    # Light, weather and style.
    if world_spec.get("hour") is not None or spec["lighting"] in OUTDOOR:
        hour = world_spec["hour"] if world_spec.get("hour") is not None else OUTDOOR[spec["lighting"]]
        world.time_of_day(sc, hour, world_spec.get("hourEnd"), F)
        if spec["lighting"] == "overcast" and world_spec.get("hour") is None:
            s = bpy.data.objects.get("sf_sun")
            s.data.energy, s.data.angle = 0.8, math.radians(40)
    else:
        s = bpy.data.objects.get("sf_sun")  # the style template's sun: this preset brings its own lights
        if s:
            bpy.data.objects.remove(s, do_unlink=True)
        presets.apply_lighting(sc, spec["lighting"], (0, 0, 1))
    centre = tuple(spec.get("center") or (0, 0, 0))
    if world_spec.get("fog"):
        world.fog(sc, world_spec["fog"], world_spec.get("fogColor", "#c9d6e3"), centre)
    world.style(sc, world_spec.get("style") or spec.get("game") or "generic")
    for v in spec["vfx"]:  # before the cameras, so they keep out of fire and glows
        effect(sc, v, chars, ctx.rng)
    for shot in spec["shots"]:
        preset = shot["camera"].get("preset")
        if preset in cameras.PRESETS and preset not in cameras.AZIM:
            cam = cameras.make(sc, shot, chars, aspect)
        else:
            cam = camera(sc, shot, chars, F)
        m = sc.timeline_markers.new(shot["id"], frame=shot["start"])
        m.camera = cam
        if shot["start"] == 1:
            sc.camera = cam
        caps = [c for c in spec["captions"] if c["start"] < shot["end"] and c["end"] > shot["start"]]
        ov = spec.get("overlays", True)
        if ov is True or (isinstance(ov, dict) and (ov.get("slate", True) or ov.get("captions", True))):
            show = ov if isinstance(ov, dict) else {}
            overlays(sc, cam, shot, caps if show.get("captions", True) else [], aspect, slate=show.get("slate", True))
    weather = world_spec.get("weather") or []
    for w in [weather] if isinstance(weather, str) else weather:
        world.weather(sc, w, centre, F, seed=ctx.job.get("seed", 7))
    sc.frame_start, sc.frame_end = 1, F
    turned = list(TURNED)
    TURNED.clear()
    info = {"frames": F, "shots": len(spec["shots"]), "characters": list(chars), "turned": turned, "routed": routed}
    env_meshes = [o for o in (env_col.all_objects if env_col else []) if o.type == "MESH"
                  and not o.name.startswith(("mc_water", "mc_leaves", "rbx_tree", "fan_tree"))]
    qa_info = {"air": air, "contact": contact, "held": held_objs, "props": prop_objs, "env": env_meshes}
    return info, chars, qa_info
