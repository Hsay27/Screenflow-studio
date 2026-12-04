"""Scene helpers shared by every game profile: load cast members from the
library, move them along paths, play clips, set expressions."""
import math

import bpy
from mathutils import Matrix, Vector

from . import clips, faces, library, mouths, retarget


def mover_for(arm, col, name):
    """The object to move and turn a character by. Built rigs move their
    armature; imported ones (glTF) can sit under a parent that turns them
    upright, so an identity empty goes above that parent and moves it all."""
    top = arm
    while top.parent:
        top = top.parent
    if top is arm:
        return arm
    if top.type == "EMPTY" and top.get("sf_mover"):
        return top
    mover = bpy.data.objects.new(name, None)
    mover["sf_mover"] = True
    col.objects.link(mover)
    top.parent = mover
    return mover


def cast(asset_id, collection=None):
    """Append a built cast member (cast.<id>) and return a character dict."""
    rec = library.record(asset_id)
    col = library.append(asset_id, collection)
    arm = next(o for o in col.all_objects if o.type == "ARMATURE")
    # Position and yaw are keyed on the "mover". Built rigs move their armature;
    # imported ones (glTF) can sit under a parent that turns them upright, so an
    # identity empty goes above that parent and moves the whole hierarchy.
    mover = mover_for(arm, col, f"{asset_id}_root")
    r = rec.get("rig", {})
    return {"armature": arm, "mover": mover, "objects": list(col.all_objects), "bone_map": r.get("bones", {}),
            "height": r.get("height", 1.8), "face_unit": r.get("faceUnit", 0.0), "facing": r.get("facing", 0.0),
            "mouth": r.get("mouth"),
            "id": asset_id, "record": rec, "collection": col}


def place_asset(asset_id, loc, yaw_deg=0.0, scale=1.0, collection=None):
    """Append a library model and move it as one piece (under an empty).
    Returns the empty, or None when the asset is not in the library."""
    if not library.exists(asset_id):
        return None
    col = library.append(asset_id, collection)
    e = bpy.data.objects.new(f"{asset_id}@{loc[0]:.1f},{loc[1]:.1f}", None)
    col.objects.link(e)
    for o in list(col.objects):
        if o is not e and o.parent is None:
            o.parent = e
    e.location = loc
    e.rotation_euler = (0, 0, math.radians(yaw_deg))
    e.scale = (scale, scale, scale)
    return e


def place(ch, loc, yaw_deg=0.0):
    """yaw 0 = facing -Y (towards a default camera)."""
    a = ch.get("mover", ch["armature"])
    a.location = loc
    a.rotation_euler = (0, 0, math.radians(yaw_deg))
    return ch


def driver(ch):
    if "_driver" not in ch:
        a = ch["armature"]
        m = ch.get("mover", a)
        saved = (m.location.copy(), m.rotation_euler.copy())
        m.location, m.rotation_euler = (0, 0, 0), (0, 0, 0)
        bpy.context.view_layer.update()
        ch["_driver"] = retarget.Driver(a, ch["bone_map"], ch.get("facing", 0.0))
        m.location, m.rotation_euler = saved
    return ch["_driver"]


CROSSFADE = 6  # frames one base clip (idle, walk, sit...) blends into the next


def placement(ch, p, frame_start, frame_end):
    """(clip, start, end, layer?, fade?) or {"clip", "start", "end", "layer"?, "fade"?,
    "fade_in"?, "fade_out"?, "rate"?, "speed"?, "offset"?, "weight"?, "additive"?}
    -> a clips.pose_at placement. `speed` (m/s of travel) sets the playback
    rate of a gait clip so the feet do not slide on the ground.

    A placement that reaches the first or last baked frame does not fade in or
    out there (the scene starts or ends mid-clip, not mid-fade)."""
    if isinstance(p, dict):
        d = dict(p)
    else:
        d = {"clip": p[0], "start": p[1], "end": p[2], "layer": p[3] if len(p) > 3 else 0}
        if len(p) > 4:
            d["fade"] = p[4]
    clip = clips.get(d["clip"]) if isinstance(d["clip"], str) else d["clip"]
    d["clip"] = clip
    d.setdefault("fade", 4)
    if d.get("speed") and clip.get("loop"):
        nat = clips.natural_speed(clip, driver(ch).hip_height())
        if nat > 1e-6:
            d["rate"] = max(0.55, min(1.9, d["speed"] / nat))
    fi, fo = d.get("fade_in", d["fade"]), d.get("fade_out", d["fade"])
    if d["start"] <= frame_start and fi:
        d["start"] -= fi - (d["start"] - frame_start) if clip.get("loop") else 0
        d["fade_in"] = 0 if not clip.get("loop") else fi
    if d["end"] > frame_end and fo:
        d["end"] = frame_end + fo + 1
    return d


def base_sequence(items, crossfade=CROSSFADE):
    """Consecutive base clips (idle -> walk -> idle -> sit) as placements that
    crossfade: each one fades in over `crossfade` frames while the one before
    holds at full weight underneath, so the body never dips towards the rest
    pose between clips. items: [(clip, start, end, opts?)] sorted by start."""
    out = []
    items = sorted(items, key=lambda x: x[1])
    for i, it in enumerate(items):
        c, s, e = it[0], it[1], it[2]
        opts = dict(it[3]) if len(it) > 3 and it[3] else {}
        nxt = items[i + 1][1] if i + 1 < len(items) else None
        end = max(e, nxt + crossfade) if nxt is not None else e
        out.append({"clip": c, "start": s, "end": end, "layer": 0, "fade": 0,
                    "fade_in": crossfade if i else 0, "fade_out": 0, **opts})
    return out


def play(ch, placements, frame_start, frame_end, ctl=None):
    """placements: tuples or dicts (see placement()). ctl(frame) -> look, reach
    and pin controls for the retarget driver (IK, look-at, sitting)."""
    pl = [placement(ch, p, frame_start, frame_end) for p in placements]
    driver(ch).bake(pl, frame_start, frame_end, ctl=ctl)
    return pl


def walk_path(ch, points, frame_start, frame_end, turn_frames=6):
    """Move the character through points (x, y) at constant speed, facing the direction of travel."""
    a = ch.get("mover", ch["armature"])
    pts = [Vector((p[0], p[1], p[2] if len(p) > 2 else 0)) for p in points]
    seg = [(pts[i + 1] - pts[i]).length for i in range(len(pts) - 1)]
    total = sum(seg) or 1
    f, prev_yaw = frame_start, None
    for i, length in enumerate(seg):
        d = pts[i + 1] - pts[i]
        yaw = math.atan2(d.y, d.x) + math.pi / 2  # a character faces -Y at yaw 0
        if prev_yaw is not None:
            while yaw - prev_yaw > math.pi:
                yaw -= 2 * math.pi
            while yaw - prev_yaw < -math.pi:
                yaw += 2 * math.pi
        a.location = pts[i]
        a.keyframe_insert("location", frame=f)
        a.rotation_euler = (0, 0, yaw)
        a.keyframe_insert("rotation_euler", frame=f)
        f2 = f + round((frame_end - frame_start) * length / total)
        a.location = pts[i + 1]
        a.keyframe_insert("location", frame=f2)
        a.rotation_euler = (0, 0, yaw)
        a.keyframe_insert("rotation_euler", frame=max(f + 1, f2 - turn_frames))
        prev_yaw, f = yaw, f2
    _linear(a)
    return prev_yaw


def move_keys(ch, keys, turn_frames=4):
    """Timed path: keys = [(frame, (x, y, z))]. Linear moves; the character
    faces its direction of travel (keeps its yaw while standing still)."""
    a = ch.get("mover", ch["armature"])
    yaw = a.rotation_euler.z
    for i, (f, p) in enumerate(keys):
        a.location = p
        a.keyframe_insert("location", frame=f)
        if i + 1 < len(keys):
            d = Vector(keys[i + 1][1]) - Vector(p)
            if d.xy.length > 1e-4:
                new = math.atan2(d.y, d.x) + math.pi / 2
                while new - yaw > math.pi:
                    new -= 2 * math.pi
                while new - yaw < -math.pi:
                    new += 2 * math.pi
                a.keyframe_insert("rotation_euler", frame=f)
                yaw = new
                a.rotation_euler = (0, 0, yaw)
                a.keyframe_insert("rotation_euler", frame=min(f + turn_frames, keys[i + 1][0]))
    _linear(a)
    return yaw


def turn_to(ch, yaw_deg, frame, frames=8):
    a = ch.get("mover", ch["armature"])
    a.keyframe_insert("rotation_euler", frame=frame)
    a.rotation_euler = (0, 0, math.radians(yaw_deg))
    a.keyframe_insert("rotation_euler", frame=frame + frames)


def hold(ch, obj, bone, frame, offset=(0, 0, 0), pitch_deg=0.0):
    """Attach a prop (modelled pointing -Y with its grip at the origin; pitch_deg > 0
    tilts it down) to a
    canonical bone, lined up with the pose at `frame`: grip in the hand,
    pointing where the character faces. It then follows the bone."""
    sc = bpy.context.scene
    sc.frame_set(frame)
    a = ch["armature"]
    name = ch["bone_map"].get(bone, bone)
    pb = a.pose.bones[name]
    grip = a.matrix_world @ ((pb.head + pb.tail) / 2)
    yaw = a.matrix_world.to_euler().z
    rot = Matrix.Rotation(yaw, 4, "Z") @ Matrix.Rotation(math.radians(pitch_deg), 4, "X")
    obj.matrix_world = Matrix.Translation(grip + rot.to_3x3() @ Vector(offset)) @ rot
    obj.parent = a
    obj.parent_type = "BONE"
    obj.parent_bone = name
    bpy.context.view_layer.update()
    obj.matrix_world = Matrix.Translation(grip + rot.to_3x3() @ Vector(offset)) @ rot
    return obj


def expression(ch, name, frame):
    if ch.get("face_unit"):
        faces.set_expression(ch["armature"], name, frame, ch["face_unit"], 0.0)
    mouths.expression(ch, name, frame)


def blinks(ch, frame_start, frame_end, rng, base="neutral"):
    if ch.get("face_unit"):
        faces.blink_track(ch["armature"], frame_start, frame_end, rng, ch["face_unit"], base)
    mouths.blinks(ch, frame_start, frame_end, rng)


def _linear(obj):
    ad = obj.animation_data
    if ad and ad.action:
        for fc in faces._fcurves(ad.action):
            if fc.data_path == "location":
                for kp in fc.keyframe_points:
                    kp.interpolation = "LINEAR"


def render_frames(scene, out_dir, frame_start, frame_end, prefix="f_"):
    scene.frame_start, scene.frame_end = frame_start, frame_end
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = out_dir.rstrip("/\\") + "/" + prefix
    bpy.ops.render.render(animation=True)
    return frame_end - frame_start + 1


def render_still(scene, path, frame=1):
    scene.frame_set(frame)
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return path
