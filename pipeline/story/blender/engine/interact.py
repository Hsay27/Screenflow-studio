"""Characters acting on the world: doors that swing on their hinges, items
that fall when dropped, blocks that appear when placed.

Environments describe what can be used in their game profile
(environments.<id>.interactives): doors {object, hinge, open}, seats {at,
facing, height}, ladders {base, top, facing}. The schedule turns actions
into the frames here; these helpers only move the objects.
"""
import math

import bpy
from mathutils import Matrix, Vector

from . import faces

G = 9.81


def find(name):
    """An object by name (ignoring Blender's .001 suffixes from appending)."""
    o = bpy.data.objects.get(name)
    if o:
        return o
    for o in bpy.data.objects:
        if o.name.split(".")[0] == name:
            return o
    return None


def _ease_keys(obj, path, index=None):
    ad = obj.animation_data
    if not (ad and ad.action):
        return
    for fc in faces._fcurves(ad.action):
        if fc.data_path == path and (index is None or fc.array_index == index):
            for kp in fc.keyframe_points:
                kp.interpolation = "BEZIER"
                kp.easing = "AUTO"


def hinge(door_name, hinge_at):
    """Re-pivot a door on its hinge: an empty at the hinge carries the door,
    so turning the empty swings it. Returns the empty (made once per door)."""
    door = find(door_name)
    if door is None:
        raise KeyError(f"no door object {door_name} in the scene")
    if door.parent and door.parent.get("sf_hinge"):
        return door.parent
    bpy.context.view_layer.update()
    e = bpy.data.objects.new(f"{door_name}_hinge", None)
    e["sf_hinge"] = True
    (door.users_collection[0] if door.users_collection else bpy.context.scene.collection).objects.link(e)
    e.location = Vector(hinge_at)
    if door.parent:
        e.parent = door.parent
        e.matrix_world = Matrix.Translation(Vector(hinge_at))
    bpy.context.view_layer.update()
    mw = door.matrix_world.copy()
    door.parent = e
    door.matrix_parent_inverse = Matrix.Identity(4)
    door.matrix_world = mw
    return e


def swing(door_name, hinge_at, frame, angle_deg, frames=14, start_deg=None):
    """Swing a door to angle_deg (0 = closed) starting at frame. Positive opens
    anticlockwise seen from above."""
    e = hinge(door_name, hinge_at)
    if start_deg is not None or not (e.animation_data and e.animation_data.action):
        e.rotation_euler = (0, 0, math.radians(start_deg or 0.0))
        e.keyframe_insert("rotation_euler", index=2, frame=1)
    e.keyframe_insert("rotation_euler", index=2, frame=frame)
    e.rotation_euler = (0, 0, math.radians(angle_deg))
    e.keyframe_insert("rotation_euler", index=2, frame=frame + frames)
    _ease_keys(e, "rotation_euler", 2)
    return e


def door_state(door_name, frame):
    """Door angle in degrees at a frame (0 when it never moved)."""
    e = bpy.data.objects.get(f"{door_name}_hinge")
    if not e:
        return 0.0
    bpy.context.scene.frame_set(frame)
    return math.degrees(e.rotation_euler.z)


def fall(obj, frame, ground, frames_max=48, bounce=0.25):
    """From its pose at `frame`, an object falls under gravity onto `ground`
    (height in metres), with one small bounce and a settle to lie flat-ish.
    The object must not be parented (a held item is swapped for a free copy
    first; see director)."""
    sc = bpy.context.scene
    fps = sc.render.fps
    start = obj.matrix_world.translation.copy()
    rot0 = obj.rotation_euler.copy()
    # Lowest point of the object relative to its origin, so it lands on its side not its origin.
    low = min((obj.matrix_world @ Vector(c)).z for c in obj.bound_box) - start.z if obj.type == "MESH" else 0.0
    z_rest = ground - low
    obj.location = start
    obj.keyframe_insert("location", frame=frame)
    obj.keyframe_insert("rotation_euler", frame=frame)
    t, z, v, f, bounced = 0.0, start.z, 0.0, frame, False
    while f < frame + frames_max:
        f += 1
        t = 1.0 / fps
        v -= G * t
        z += v * t
        if z <= z_rest:
            z = z_rest
            if not bounced and abs(v) > 1.0:
                v, bounced = -v * bounce, True
            else:
                obj.location = (start.x, start.y, z)
                obj.keyframe_insert("location", frame=f)
                break
        obj.location = (start.x, start.y, z)
        obj.keyframe_insert("location", frame=f)
    obj.rotation_euler = (rot0.x * 0.2, rot0.y * 0.2, rot0.z)
    obj.keyframe_insert("rotation_euler", frame=f)
    return f


def appear(obj, frame, frames=6, size=1.0):
    """Pop an object into the world (a placed block): 0 -> 110% -> 100%."""
    for f, k in ((1, 0.0), (frame, 0.0), (frame + frames - 2, 1.1), (frame + frames, 1.0)):
        obj.scale = (size * k, size * k, size * k)
        obj.keyframe_insert("scale", frame=f)
    return obj


def hide_at(obj, frame, size=1.0):
    """Visible until frame, then gone (constant keys on scale: works for
    bone-parented objects too)."""
    for f, k in ((1, 1.0), (frame, 0.0)):
        obj.scale = (size * k, size * k, size * k)
        obj.keyframe_insert("scale", frame=f)
    for fc in faces._fcurves(obj.animation_data.action):
        if fc.data_path == "scale":
            for kp in fc.keyframe_points:
                kp.interpolation = "CONSTANT"
