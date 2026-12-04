"""Cinematic camera presets. A storyboard shot names one (camera.preset) and
the schedule passes its subject, partner and angle; this module builds the
camera with keyframes:

  establishing   very wide, high, settling down and in as the scene opens
  closeup        a face filling the frame, aimed at the eyes
  over_shoulder  behind one character's shoulder, on the face of the other
  tracking       beside a moving character, travelling with it
  first_person   the character's own eyes (rides on the head bone)
  third_person   behind and above, following like a game camera
  reveal         starts low and close behind, rises and pulls back wide
  slow_dolly     a slow eased push in
  orbit          circles the subject smoothly
  action         low, wide lens, handheld shake and a push in

Presets that work from an angle round the subject (establishing, reveal,
orbit, action, slow_dolly, closeup) go through the director's occlusion
check, which turns them if scenery is in the way. Distances use the same
shot sizes as presets.SHOTS.
"""
import math

import bpy
from mathutils import Euler, Vector

from . import faces, ik, presets

PRESETS = ["establishing", "closeup", "over_shoulder", "tracking", "first_person", "third_person", "reveal",
           "slow_dolly", "orbit", "action"]
AZIM = {"establishing", "closeup", "reveal", "slow_dolly", "orbit", "action"}  # angle-based: may be turned
DEFAULTS = {  # what a preset means when the shot leaves things out (mirrored in storyboard/vocab.mjs)
    "establishing": {"size": "extreme_wide", "elevation": 22},
    "closeup": {"size": "closeup", "elevation": 3},
    "over_shoulder": {"size": "medium_close"},
    "tracking": {"size": "full"},
    "first_person": {"size": "medium", "lens": 28},
    "third_person": {"size": "full", "lens": 30},
    "reveal": {"size": "wide"},
    "slow_dolly": {"size": "medium", "move": "dolly_in", "amount": 0.1},
    "orbit": {"size": "full", "amount": 70},
    "action": {"size": "full", "lens": 22, "elevation": -8},
}
STEP = 2  # frames between baked camera keys


def _new(sc, name, lens):
    cam = bpy.data.objects.new(name, bpy.data.cameras.new(name))
    cam.data.lens = lens
    cam.data.clip_start = 0.05
    cam.data.clip_end = 500
    sc.collection.objects.link(cam)
    return cam


def _aim(sc, cam, name, point=None, follow=None, offset=(0, 0, 0)):
    aim = bpy.data.objects.new(f"{name}_aim", None)
    sc.collection.objects.link(aim)
    if follow is not None:
        cl = aim.constraints.new("COPY_LOCATION")
        cl.target, cl.use_offset = follow, True
        aim.delta_location = Vector(offset)
    else:
        aim.location = Vector(point) + Vector(offset)
    tc = cam.constraints.new("TRACK_TO")
    tc.target, tc.track_axis, tc.up_axis = aim, "TRACK_NEGATIVE_Z", "UP_Y"
    return aim


def _fcurve_value(obj, path, index, frame, default):
    ad = obj.animation_data
    if ad and ad.action:
        for fc in faces._fcurves(ad.action):
            if fc.data_path == path and fc.array_index == index:
                return fc.evaluate(frame)
    return default


def loc_at(obj, frame):
    """World position of an unparented, unconstrained object at a frame,
    read from its keys (no frame_set: fast)."""
    return Vector([_fcurve_value(obj, "location", i, frame, obj.location[i]) for i in range(3)])


def yaw_at(obj, frame):
    return _fcurve_value(obj, "rotation_euler", 2, frame, obj.rotation_euler.z)


# Close sizes frame a multiple of the head (block characters have big heads:
# a close-up sized by body height alone would crop a Minecraft face).
HEADS = {"extreme_closeup": 1.35, "closeup": 2.3, "medium_close": 3.3}


def head_size(ch):
    """Height of a character's head (neck to crown) and its half width, in
    metres, measured from its meshes once and cached."""
    if "_head" in ch:
        return ch["_head"]
    a = ch["armature"]
    head = ch["bone_map"].get("head")
    out = (0.13 * ch["height"], 0.09 * ch["height"])
    if head and head in a.pose.bones:
        was = a.data.pose_position
        a.data.pose_position = "REST"  # raised arms are not part of the head
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        pb = a.pose.bones[head]
        neck = a.matrix_world @ pb.head
        up = (a.matrix_world.to_3x3() @ (pb.tail - pb.head)).normalized()
        tops, halfs = [], []
        for o in ch.get("objects", []):
            if o.type != "MESH" or o.hide_render:
                continue
            ev = o.evaluated_get(dg)
            me = ev.to_mesh()
            for v in me.vertices:
                w = ev.matrix_world @ v.co - neck
                if w.dot(up) > 0.02 * ch["height"]:
                    tops.append(w.dot(up))
                    halfs.append((w - up * w.dot(up)).length)  # distance from the neck axis
            ev.to_mesh_clear()
        a.data.pose_position = was
        bpy.context.view_layer.update()
        if tops:
            out = (max(tops), max(halfs))
    ch["_head"] = out
    return out


def head_frame(ch, size):
    """Frame height a close size needs for this character's head (0 for wide sizes)."""
    return head_size(ch)[0] * HEADS[size] / presets.SHOTS[size]["frame"] if size in HEADS else 0.0


def distance(scene, size, height, lens):
    s = presets.SHOTS[size]
    return (height * s["frame"] / 2) / math.tan(presets._fov_v(lens, scene) / 2)


def _blocked(sc, a, b, ignore):
    """Scenery between points a and b, or just past b (a camera must not sit
    inside a post or a wall). Characters in `ignore`, doors and floors do not count."""
    dg = bpy.context.evaluated_depsgraph_get()
    d = Vector(b) - Vector(a)
    left = d.length + 0.3
    if left < 0.35:
        return None
    d.normalize()
    o = Vector(a) + d * 0.05
    for _ in range(64):
        hit, loc, nrm, _i, obj, _m = sc.ray_cast(dg, o, d, distance=left)
        if not hit:
            return None
        root = obj
        while root.parent:
            root = root.parent
        if obj in ignore or root in ignore or obj.get("sf_interactive") or (nrm.z > 0.9 and loc.z < 0.3):
            step = (loc - o).length + 0.02
            o, left = loc + d * 0.02, left - step
            continue
        return obj.name
    return None


def _everyone(chars):
    return {o for ch in chars.values() for o in ch["objects"]}


def _ease(u):
    return ik.ease(u)


def _sphere(az, el, d):
    a, e = math.radians(az), math.radians(el)
    return Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))) * d


def _bake(cam, frames, pos_fn):
    for f in frames:
        cam.location = pos_fn(f)
        cam.keyframe_insert("location", frame=f)


def _frames(start, end):
    fs = list(range(start, end + 1, STEP))
    if fs[-1] != end:
        fs.append(end)
    return fs


CLOSE = ("closeup", "extreme_closeup", "medium_close")


def aim_drop(sc, chars, c, frame, size):
    """For a close shot of one character: how far its head is below where a
    standing head would be (sitting, crouching, lying), so the camera aims at
    the face. 0 for wide shots and groups."""
    ch = chars.get(c.get("follow")) if c.get("follow") else None
    if ch is None and len(c.get("subjects") or []) == 1:
        ch = chars.get(c["subjects"][0])
    if ch is None or size not in CLOSE:
        return 0.0
    head = ch["bone_map"].get("head")
    a = ch["armature"]
    if not head or head not in a.pose.bones:
        return 0.0
    sc.frame_set(frame)
    bpy.context.view_layer.update()
    pb = a.pose.bones[head]
    centre = a.matrix_world @ ((pb.head + pb.tail) / 2)
    h = ch["height"]
    standing = ch["mover"].matrix_world.translation.z + h * presets.SHOTS[size]["aim"]
    dz = centre.z - standing
    return dz if dz < -0.08 * h else 0.0


def _subject_point(chars, c, f, aim_k):
    """Where a shot looks at frame f: its follow character (moving) or the
    fixed centre of its points (lowered to a seated head for close shots)."""
    h = c.get("height", 1.8)
    dz = c.get("aim_dz", 0.0)
    if c.get("follow") and c["follow"] in chars:
        return loc_at(chars[c["follow"]]["mover"], f) + Vector((0, 0, h * aim_k + dz))
    pts = [Vector(p) for p in c["points"]]
    return sum(pts, Vector()) / len(pts) + Vector((0, 0, h * aim_k + dz))


def make(sc, shot, chars, aspect):
    """Build the camera for a preset shot, or None when the shot has none."""
    c = shot["camera"]
    p = c.get("preset")
    if p not in PRESETS:
        return None
    s, e = shot["start"], max(shot["start"] + 1, shot["end"])
    name = f"cam_{shot['id']}"
    size = c.get("size") or DEFAULTS[p].get("size", "medium")
    lens = c.get("lens") or DEFAULTS[p].get("lens") or presets.SHOTS[size]["lens"]
    h = c.get("height", 1.8)
    elev = c.get("elevation", DEFAULTS[p].get("elevation", 5))
    az = c.get("azim", 0.0)
    aim_k = presets.SHOTS[size]["aim"]
    k_port = 1.0 if aspect >= 1 else {"medium": 1.3, "medium_close": 1.7, "closeup": 2.0}.get(size, 1.0)
    hf = h * k_port
    c["aim_dz"] = aim_drop(sc, chars, c, s, size)
    one = chars.get(c.get("follow")) or (chars.get(c["subjects"][0]) if len(c.get("subjects") or []) == 1 else None)
    if one is not None:
        hf = max(hf, head_frame(one, size))
    fn = globals()[f"_{p}"]
    cam = fn(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k)
    cam["sf_preset"] = p
    return cam


# ----------------------------------------------------------------- angle presets (occlusion-checked)
def _orbit_like(sc, name, c, chars, s, e, lens, d0, d1, el0, el1, az0, az1, aim_k, h):
    cam = _new(sc, name, lens)
    follow = chars[c["follow"]]["mover"] if c.get("follow") in chars else None
    if follow is not None:
        _aim(sc, cam, name, follow=follow, offset=(0, 0, h * aim_k + c.get("aim_dz", 0.0)))
    else:
        _aim(sc, cam, name, point=_subject_point(chars, c, s, aim_k))

    def pos(f):
        u = _ease((f - s) / max(1, e - s))
        return _subject_point(chars, c, f if follow else s, aim_k) + _sphere(
            az0 + (az1 - az0) * u, el0 + (el1 - el0) * u, d0 + (d1 - d0) * u)
    _bake(cam, _frames(s, e), pos)
    return cam


def _establishing(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    # The group's spread fits the width of the frame (16:9) with a margin.
    d = distance(sc, size, max(hf, _spread(c) * 1.25 / (presets.SHOTS[size]["frame"] * 1.6)), lens)
    return _orbit_like(sc, name, {**c, "follow": None}, chars, s, e, lens, d * 1.18, d, elev + 10, elev, az - 6, az + 6, aim_k, h)


def _closeup(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    d = distance(sc, size, hf, lens)
    return _orbit_like(sc, name, c, chars, s, e, lens, d * 1.04, d * 0.97, elev, elev, az, az, aim_k, h)


def _slow_dolly(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    d = distance(sc, size, hf, lens)
    k = c.get("amount") or 0.1
    return _orbit_like(sc, name, c, chars, s, e, lens, d * (1 + k), d * (1 - k), elev, elev, az, az, aim_k, h)


def _orbit(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    d = distance(sc, size, max(hf, _spread(c) / 1.2), lens)
    amount = c.get("amount") or DEFAULTS["orbit"]["amount"]
    return _orbit_like(sc, name, c, chars, s, e, lens, d, d, elev, elev, az - amount / 2, az + amount / 2, aim_k, h)


def _reveal(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    """Low and close behind the subject, then up and back to show the place."""
    d = distance(sc, size, max(hf, _spread(c) / 3.0), lens)
    return _orbit_like(sc, name, c, chars, s, e, lens, d * 0.35, d, -6, max(18, elev), az + 150, az + 10, aim_k, h)


def _action(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    # Room above the head: a jump or a raised fist must stay in the frame.
    d = distance(sc, size, max(hf, _spread(c) * 1.25 / (presets.SHOTS[size]["frame"] * 1.6)), lens) * 1.1
    cam = _orbit_like(sc, name, c, chars, s, e, lens, d * 1.15, d * 0.9, elev, elev + 4, az - 8, az + 8, aim_k * 0.92, h)
    cam.rotation_mode = "XYZ"
    cam.keyframe_insert("rotation_euler", frame=s)
    for fc in faces._fcurves(cam.animation_data.action):
        if fc.data_path == "rotation_euler":
            n = fc.modifiers.new("NOISE")
            n.scale, n.strength, n.phase = 9, 0.035, 5.0 + 3 * fc.array_index
    return cam


def _spread(c):
    pts = [Vector(p) for p in c.get("points", [])]
    if len(pts) < 2:
        return 0.0
    m = sum(pts, Vector()) / len(pts)
    return max((p - m).length for p in pts) * 2 + 1.4


# ----------------------------------------------------------------- character presets
def _over_shoulder(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    """Camera just behind `over`'s shoulder (their right by default), aimed
    at the subject's eyes. The shoulder and the back of the head frame one
    side of the picture."""
    a = chars.get(c.get("over"))
    b = chars.get(c.get("follow")) or (chars.get((c.get("subjects") or [None])[0]))
    if a is None or b is None or a is b:
        return _closeup(sc, name, shot, c, chars, s, e, "medium_close", lens, hf, h, elev, az, aim_k)
    pa, pb = loc_at(a["mover"], s), loc_at(b["mover"], s)
    fwd = Vector((pb.x - pa.x, pb.y - pa.y, 0))
    fwd = fwd.normalized() if fwd.length > 1e-4 else Vector((0, -1, 0))
    right = Vector((fwd.y, -fwd.x, 0)) * (1 if c.get("side", "right") == "right" else -1)
    ha, hb = a["height"], b["height"]
    head_h, head_w = head_size(a)
    cam = _new(sc, name, c.get("lens") or 40)

    # Just outside the head and behind it: the shoulder and the edge of the
    # head take about a quarter of the frame. The other shoulder if a post,
    # a wall or a tree is in the way on this side.
    # Height from the head as it is at the start of the shot (sitting, crouching).
    head_z = pa.z + max(0.93 * ha, ha - head_h * 0.45)
    bone = a["bone_map"].get("head")
    if bone and bone in a["armature"].pose.bones:
        sc.frame_set(s)
        pbn = a["armature"].pose.bones[bone]
        head_z = (a["armature"].matrix_world @ pbn.head).z + head_h * 0.55

    def spot(r):
        p = pa - fwd * (0.75 * ha / 1.8 + head_w) + r * (head_w + 0.24 * ha / 1.8)
        return Vector((p.x, p.y, head_z))
    eyes = pb + Vector((0, 0, 0.86 * hb))
    lateral = right * 0.35 * hb
    # Sight lines that must be clear: the subject's eyes and either side of
    # them, and the foreground head (a post right behind it fills the frame).
    targets = [eyes, eyes + lateral, eyes - lateral, pa + Vector((0, 0, ha - head_h * 0.5))]
    everyone = _everyone(chars)

    def score(r):
        return sum(1 for q in targets if _blocked(sc, q, spot(r), everyone))
    cam.location = spot(right if score(right) <= score(-right) else -right)
    cam.keyframe_insert("location", frame=s)
    _aim(sc, cam, name, follow=b["mover"], offset=(0, 0, 0.86 * hb))
    return cam


def _tracking(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    """Beside the subject, travelling with it, a little ahead of it."""
    ch = chars.get(c.get("follow")) or chars.get((c.get("subjects") or [None])[0])
    if ch is None:
        return _slow_dolly(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k)
    m = ch["mover"]
    fs = _frames(s, e)
    pts = [loc_at(m, f) for f in fs]
    travel = pts[-1] - pts[0]
    if travel.length < 0.3:
        y = yaw_at(m, s)
        travel = Vector((math.sin(y), -math.cos(y), 0))  # its facing
    t = Vector((travel.x, travel.y, 0)).normalized()
    side = Vector((-t.y, t.x, 0))  # its left
    cam_dir = Vector((math.sin(math.radians(az)), -math.cos(math.radians(az)), 0))
    if side.dot(cam_dir) < 0:
        side = -side
    d = distance(sc, size, hf, lens)
    lead = t * 0.25 * d
    smooth = ik.smooth([tuple(p) for p in pts], 3)
    up = Vector((0, 0, h * aim_k + d * math.sin(math.radians(max(elev, 4)))))
    # Travel on the side with fewer walls, trees and other people between camera and subject.
    everyone = set(ch["objects"])

    def blocked_frames(sd, k, lift):
        return sum(1 for p in smooth[::2]
                   if _blocked(sc, Vector(p) + Vector((0, 0, h * aim_k)),
                               Vector(p) + (sd * d + lead) * k + up + Vector((0, 0, lift)), everyone))
    # Either side; then higher (over a person or a fence); then a little nearer.
    # The clearest wins; ties keep the plan.
    tries = [(sd, k, lift) for k, lift in ((1.0, 0.0), (1.0, 0.35 * d), (0.85, 0.0), (0.85, 0.35 * d)) for sd in (side, -side)]
    options = [(blocked_frames(sd, k, lift) + 3 * (1 - k) + (0.3 if lift else 0), i, sd, k, lift)
               for i, (sd, k, lift) in enumerate(tries)]
    _, _, side, kd, lift = min(options)
    d, lead, up = d * kd, lead * kd, up + Vector((0, 0, lift))
    cam = _new(sc, name, lens)
    _aim(sc, cam, name, follow=m, offset=(0, 0, h * aim_k))
    for f, p in zip(fs, smooth):
        cam.location = Vector(p) + side * d + lead + up
        cam.keyframe_insert("location", frame=f)
    return cam


def _first_person(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    """The character's eyes: the camera rides on the head bone, so it turns
    when the head turns (look-at) and bobs with the walk."""
    ch = chars.get(c.get("follow")) or chars.get((c.get("subjects") or [None])[0])
    if ch is None:
        return _closeup(sc, name, shot, c, chars, s, e, "closeup", lens, hf, h, elev, az, aim_k)
    a = ch["armature"]
    head = ch["bone_map"].get("head", "head")
    cam = _new(sc, name, c.get("lens") or 28)
    cam.data.clip_start = 0.02
    sc.frame_set(s)
    bpy.context.view_layer.update()
    pb = a.pose.bones[head]
    centre = a.matrix_world @ ((pb.head + pb.tail) / 2)
    y = ch["mover"].matrix_world.to_euler().z
    fwd = Vector((math.sin(y), -math.cos(y), 0))
    eye = centre + fwd * 0.2 * ch["height"]
    look = fwd + Vector((0, 0, -math.tan(math.radians(6))))
    world = look.to_track_quat("-Z", "Y").to_matrix().to_4x4()
    world.translation = eye
    cam.parent = a
    cam.parent_type = "BONE"
    cam.parent_bone = head
    bpy.context.view_layer.update()
    cam.matrix_world = world
    cam["sf_pov"] = ch["id"]
    return cam


def _third_person(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k):
    """Behind and above the character, following it like a game camera
    (smoothed so turns sweep instead of snapping)."""
    ch = chars.get(c.get("follow")) or chars.get((c.get("subjects") or [None])[0])
    if ch is None:
        return _slow_dolly(sc, name, shot, c, chars, s, e, size, lens, hf, h, elev, az, aim_k)
    m = ch["mover"]
    hh = ch["height"]
    fs = _frames(max(1, s - 12), e)
    yaws, prev = [], None
    for f in fs:
        y = yaw_at(m, f)
        if prev is not None:
            while y - prev > math.pi:
                y -= 2 * math.pi
            while y - prev < -math.pi:
                y += 2 * math.pi
        yaws.append(y)
        prev = y
    yaws = ik.smooth(yaws, 5)
    pts = ik.smooth([tuple(loc_at(m, f)) for f in fs], 3)
    back, up = 2.9 * hh / 1.8, 1.25 * hh / 1.8
    cam = _new(sc, name, lens)
    aim = bpy.data.objects.new(f"{name}_aim", None)
    sc.collection.objects.link(aim)
    tc = cam.constraints.new("TRACK_TO")
    tc.target, tc.track_axis, tc.up_axis = aim, "TRACK_NEGATIVE_Z", "UP_Y"
    for f, y, p in zip(fs, yaws, pts):
        if f < s:
            continue
        r = Euler((0, 0, y)).to_matrix()
        cam.location = Vector(p) + r @ Vector((0.35 * hh / 1.8, back, 0)) + Vector((0, 0, up + 0.5 * hh))
        cam.keyframe_insert("location", frame=f)
        aim.location = Vector(p) + r @ Vector((0, -2.2, 0)) + Vector((0, 0, 0.7 * hh))
        aim.keyframe_insert("location", frame=f)
    return cam
