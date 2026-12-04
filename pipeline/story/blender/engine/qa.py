"""Visual checks on a built scene, before anything is rendered. Each check
measures the real scene (evaluated, deformed meshes; ray casts; the camera
projection) at sample frames:

  floating   a character's lowest vertex above the ground under it (not while jumping or climbing)
  sinking    ... or below it
  clipping   two characters' meshes intersecting; a character inside a wall
  textures   image textures that are missing or empty (render pink or flat)
  rigs       non-finite bone matrices, stretched or detached bones, a body
             that exploded (deformed far bigger than its rest size)
  framing    the subject of a shot outside the picture, or its head cut off
             in a shot that should show it

Black or flat frames are checked after rendering (board.mjs, ffmpeg).
Returns {"ok", "errors": [...], "warnings": [...], "measured": {...}}.
"""
import math
import os

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from . import motion

FLOAT_TOL = 0.06  # of the character height
SINK_TOL = 0.08
CLIP_PAIRS = 12  # intersecting triangle pairs before two bodies count as clipping
WALL_PAIRS = 24


def _meshes(ch):
    """The visible meshes of a character (skinned or riding on bones)."""
    return [o for o in ch["objects"] if o.type == "MESH" and not o.hide_render]


def _world_verts(objs, dg):
    """Deformed vertices and triangles of objects in world space (one list)."""
    verts, polys = [], []
    for o in objs:
        if o.scale.length < 1e-6:
            continue
        ev = o.evaluated_get(dg)
        me = ev.to_mesh()
        mw = ev.matrix_world
        base = len(verts)
        verts += [mw @ v.co for v in me.vertices]
        polys += [[base + i for i in p.vertices] for p in me.polygons]
        ev.to_mesh_clear()
    return verts, polys


def _in(ranges, f):
    return any(s <= f <= e for s, e in ranges)


def sample_frames(spec, every=12):
    fs = set(range(1, spec["frames"] + 1, every)) | {spec["frames"]}
    for sh in spec["shots"]:
        fs |= {sh["start"], (sh["start"] + sh["end"]) // 2, max(sh["start"], sh["end"] - 1)}
    return sorted(f for f in fs if 1 <= f <= spec["frames"])


def ground_contact(sc, chars, frames, air, props_ignore):
    """Floating and sinking: lowest deformed vertex vs the ground under the character."""
    errors, warnings, worst = [], [], {}
    every_char_obj = {o for ch in chars.values() for o in ch["objects"]} | props_ignore
    for f in frames:
        sc.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        for cid, ch in chars.items():
            if _in(air.get(cid, []), f):
                continue
            verts, _ = _world_verts(_meshes(ch), dg)
            if not verts:
                continue
            low = min(v.z for v in verts)
            p = ch["mover"].matrix_world.translation
            g = motion.ground_z(sc, dg, p.x, p.y, p.z, every_char_obj)
            if g is None:
                continue
            gap = low - g
            h = ch["height"]
            worst[cid] = max(worst.get(cid, 0.0), abs(gap))
            if gap > FLOAT_TOL * h:
                (errors if gap > 2 * FLOAT_TOL * h else warnings).append(
                    {"check": "floating", "who": cid, "frame": f, "gap": round(gap, 3),
                     "message": f"{cid} floats {gap:.2f} m above the ground at frame {f}"})
            elif gap < -SINK_TOL * h:
                (errors if gap < -2 * SINK_TOL * h else warnings).append(
                    {"check": "sinking", "who": cid, "frame": f, "gap": round(gap, 3),
                     "message": f"{cid} sinks {-gap:.2f} m into the ground at frame {f}"})
    return errors, warnings, {k: round(v, 3) for k, v in worst.items()}


def _within(f, ranges):
    return any(s <= f <= e for s, e in ranges)


def clipping(sc, chars, frames, env_objs, held, contact=None):
    """Character-character and character-wall intersections (BVH overlap).
    contact: {char: [[s, e]]} frames where touching scenery is the action
    (climbing a ladder, sitting, opening a door, mining): no wall check."""
    contact = contact or {}
    errors, warnings = [], []
    env_tree = None
    if env_objs:
        dg = bpy.context.evaluated_depsgraph_get()
        v, p = _world_verts(env_objs, dg)
        if p:
            env_tree = BVHTree.FromPolygons(v, p, epsilon=0.0)
            env_normals = [((v[q[1]] - v[q[0]]).cross(v[q[2]] - v[q[0]])).normalized() if len(q) > 2 else Vector((0, 0, 1)) for q in p]
    seen = set()
    for f in frames:
        sc.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        trees = {}
        for cid, ch in chars.items():
            v, p = _world_verts([o for o in _meshes(ch) if o not in held], dg)
            if p:
                trees[cid] = BVHTree.FromPolygons(v, p, epsilon=0.0)
        ids = sorted(trees)
        for i, a in enumerate(ids):
            for b in ids[i + 1:]:
                n = len(trees[a].overlap(trees[b]))
                if n >= CLIP_PAIRS and (a, b) not in seen:
                    seen.add((a, b))
                    warnings.append({"check": "clipping", "who": [a, b], "frame": f, "pairs": n,
                                     "message": f"{a} and {b} intersect at frame {f} ({n} triangle pairs)"})
            if env_tree is not None and not _within(f, contact.get(a, [])):
                pairs = trees[a].overlap(env_tree)
                walls = [q for _, q in pairs if abs(env_normals[q].z) < 0.5]
                if len(walls) >= WALL_PAIRS and (a, "env") not in seen:
                    seen.add((a, "env"))
                    errors.append({"check": "clipping", "who": a, "frame": f, "pairs": len(walls),
                                   "message": f"{a} is inside scenery (a wall) at frame {f}"})
    return errors, warnings


def textures(sc):
    """Image textures that render as pink (missing) or carry no pixels."""
    errors = []
    used = {m for o in sc.objects if o.type == "MESH" and not o.hide_render for m in o.data.materials if m}
    for m in used:
        if not m.node_tree:
            continue
        for n in m.node_tree.nodes:
            if n.type != "TEX_IMAGE":
                continue
            img = n.image
            if img is None:
                errors.append({"check": "textures", "material": m.name, "message": f"{m.name}: image node has no image"})
                continue
            path = bpy.path.abspath(img.filepath) if img.filepath else ""
            ok = img.packed_file is not None or img.source == "GENERATED" or bool(path and os.path.exists(path))
            if not ok or img.size[0] == 0:
                errors.append({"check": "textures", "material": m.name, "image": img.name,
                               "message": f"{m.name}: texture {img.name} is missing (renders pink)"})
    return errors


def rigs(sc, chars, frames):
    """Bones that went wrong: NaN, stretched, detached; bodies that exploded."""
    errors = []
    rest_h = {}
    for f in frames:
        sc.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        for cid, ch in chars.items():
            a = ch["armature"]
            bad = None
            body = set(ch.get("bone_map", {}).values())  # face bones scale on purpose (mouth, blinks)
            for pb in a.pose.bones:
                if body and pb.name not in body:
                    continue
                m = pb.matrix
                if any(not math.isfinite(x) for row in m for x in row):
                    bad = f"bone {pb.name} has a non-finite matrix"
                    break
                rest_len = pb.bone.length
                if rest_len > 1e-6 and abs(pb.length - rest_len) / rest_len > 0.05:
                    bad = f"bone {pb.name} is stretched ({pb.length / rest_len:.2f}x)"
                    break
                if pb.parent and pb.bone.use_connect and (pb.head - pb.parent.tail).length > 0.02 * max(rest_len, 0.05):
                    bad = f"bone {pb.name} came off its parent"
                    break
            if bad is None:
                verts, _ = _world_verts(_meshes(ch), dg)
                if verts:
                    span = max((v - verts[0]).length for v in verts[:: max(1, len(verts) // 400)])
                    rest_h.setdefault(cid, span)
                    if span > 2.2 * max(ch["height"], rest_h[cid]):
                        bad = f"the body deforms to {span:.1f} m across (rest height {ch['height']:.1f} m)"
            if bad:
                errors.append({"check": "rigs", "who": cid, "frame": f, "message": f"{cid}: {bad} at frame {f}"})
                break
    return errors


def _head_and_feet(ch):
    a = ch["armature"]
    head = ch["bone_map"].get("head")
    top = None
    if head and head in a.pose.bones:
        pb = a.pose.bones[head]
        top = a.matrix_world @ (pb.tail + (pb.tail - pb.head) * 0.15)
    base = ch["mover"].matrix_world.translation.copy()
    return top or base + Vector((0, 0, ch["height"])), base


def _inside_box(p, ch, margin=0.04):
    """Is point p inside the character's current bounding box?"""
    lo, hi = None, None
    for o in _meshes(ch):
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = w.copy() if lo is None else Vector(map(min, lo, w))
            hi = w.copy() if hi is None else Vector(map(max, hi, w))
    if lo is None:
        return False
    return all(lo[i] - margin <= p[i] <= hi[i] + margin for i in range(3))


def framing(sc, spec, chars):
    """Is what each shot is about in the picture?"""
    errors, warnings = [], []
    markers = sorted(((m.frame, m.camera) for m in sc.timeline_markers if m.camera), key=lambda x: x[0])
    for sh in spec["shots"]:
        cam = next((c for f, c in reversed(markers) if f <= sh["start"]), sc.camera)
        if cam is None:
            errors.append({"check": "framing", "shot": sh["id"], "message": f"{sh['id']}: no camera"})
            continue
        c = sh["camera"]
        if cam.get("sf_preset") == "first_person":
            continue
        # A camera inside a character sees a wall of one colour.
        step = max(2, (sh["end"] - sh["start"]) // 10)
        for f in range(sh["start"], max(sh["start"] + 1, sh["end"]), step):
            sc.frame_set(f)
            o = cam.matrix_world.translation
            hit = next((cid for cid, ch in chars.items() if _inside_box(o, ch)), None)
            if hit:
                errors.append({"check": "framing", "shot": sh["id"], "who": hit, "frame": f,
                               "message": f"{sh['id']}: the camera is inside {hit} at frame {f}"})
                break
        subjects = [s for s in (c.get("subjects") or []) if s in chars]
        size = c.get("size", "medium")
        for f in (sh["start"], (sh["start"] + sh["end"]) // 2, max(sh["start"], sh["end"] - 1)):
            sc.frame_set(f)
            for s in subjects:
                ch = chars[s]
                top, base = _head_and_feet(ch)
                mid = (top + base) / 2
                v_mid = world_to_camera_view(sc, cam, mid)
                v_top = world_to_camera_view(sc, cam, top)
                if v_mid.z <= 0:
                    errors.append({"check": "framing", "shot": sh["id"], "who": s, "frame": f,
                                   "message": f"{sh['id']}: {s} is behind the camera at frame {f}"})
                    break
                inside = -0.05 <= v_mid.x <= 1.05 and -0.6 <= v_mid.y <= 1.05
                head_in = -0.02 <= v_top.x <= 1.02 and v_top.y <= 1.04 and v_top.z > 0
                if not inside and not (head_in and size in ("closeup", "extreme_closeup", "medium_close")):
                    (errors if len(subjects) == 1 else warnings).append(
                        {"check": "framing", "shot": sh["id"], "who": s, "frame": f,
                         "message": f"{sh['id']}: {s} is out of the picture at frame {f}"})
                    break
                if size in ("closeup", "extreme_closeup", "medium_close") and len(subjects) == 1 and c.get("preset") != "over_shoulder":
                    # A close shot is about the face: the middle of the head must be well inside the frame.
                    face = top - (top - base) * 0.06
                    v_face = world_to_camera_view(sc, cam, face)
                    if not (0.08 <= v_face.x <= 0.92 and 0.2 <= v_face.y <= 0.95 and v_face.z > 0):
                        errors.append({"check": "framing", "shot": sh["id"], "who": s, "frame": f,
                                       "message": f"{sh['id']}: {s}'s face is not in the close shot at frame {f}"})
                        break
                if not head_in and size not in ("extreme_closeup",) and c.get("preset") != "over_shoulder":
                    warnings.append({"check": "framing", "shot": sh["id"], "who": s, "frame": f,
                                     "message": f"{sh['id']}: {s}'s head is cut off at frame {f}"})
                    break
    return errors, warnings


def check(sc, spec, chars, info):
    """All checks. info: {"air": {char: [[s, e]]}, "contact": {char: [[s, e]]}, "held": set(objects),
    "props": set(objects), "env": [objects]}."""
    frames = sample_frames(spec)
    errors, warnings, measured = [], [], {}
    e, w, m = ground_contact(sc, chars, frames, info.get("air", {}), info.get("props", set()) | info.get("held", set()))
    errors += e
    warnings += w
    measured["groundGap"] = m
    e, w = clipping(sc, chars, frames[::2], info.get("env", []), info.get("held", set()), info.get("contact", {}))
    errors += e
    warnings += w
    errors += textures(sc)
    errors += rigs(sc, chars, frames[::3])
    e, w = framing(sc, spec, chars)
    errors += e
    warnings += w
    sc.frame_set(1)
    return {"ok": not errors, "errors": errors, "warnings": warnings, "frames": len(frames), "measured": measured}
