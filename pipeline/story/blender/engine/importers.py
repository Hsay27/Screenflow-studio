"""Import GLB/glTF, FBX, OBJ and .blend files and describe what came in
(meshes, triangles, armatures with an automatic canonical bone map, actions,
size), so the registry can record rig information for any asset."""
import math
import os

import bpy
from mathutils import Vector

from . import bonemap, retarget

FORMATS = {".glb": "gltf", ".gltf": "gltf", ".fbx": "fbx", ".obj": "obj", ".blend": "blend"}


def import_file(path, collection=None):
    ext = os.path.splitext(path)[1].lower()
    if ext not in FORMATS:
        raise ValueError(f"unsupported format {ext}; supported: {', '.join(FORMATS)}")
    before = set(bpy.data.objects)
    if FORMATS[ext] == "gltf":
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    else:
        with bpy.data.libraries.load(path, link=False) as (src, dst):
            dst.collections = list(src.collections) if src.collections else []
            if not src.collections:
                dst.objects = list(src.objects)
        for c in dst.collections:
            if c and c.name not in bpy.context.scene.collection.children:
                bpy.context.scene.collection.children.link(c)
        for o in getattr(dst, "objects", []) or []:
            if o and not o.users_collection:
                bpy.context.scene.collection.objects.link(o)
    new = [o for o in bpy.data.objects if o not in before]
    if collection:
        for o in new:
            for c in list(o.users_collection):
                c.objects.unlink(o)
            collection.objects.link(o)
    return new


def char_frame_bones(arm, facing_deg=0.0):
    """Bones as bonemap input, with heads in the character frame (metres-ish)."""
    mw = arm.matrix_world
    rot = -math.radians(facing_deg)
    c, s = math.cos(rot), math.sin(rot)
    out = []
    for b in arm.data.bones:
        p = mw @ b.head_local
        out.append({"name": b.name, "parent": b.parent.name if b.parent else None,
                    "head": (p.x * c - p.y * s, p.x * s + p.y * c, p.z)})
    return out


def map_armature(arm, overrides=None):
    """Two passes: map by names, find the facing from left/right bones, map again."""
    bpy.context.view_layer.update()  # world matrices of just-imported/appended objects
    first = bonemap.auto_map(char_frame_bones(arm, 0.0), overrides)
    facing = retarget.facing_from_map(arm, first["map"])
    r = bonemap.auto_map(char_frame_bones(arm, facing), overrides)
    r["facing"] = round(facing, 1)
    return r


def describe(objs):
    meshes = [o for o in objs if o.type == "MESH"]
    arms = [o for o in objs if o.type == "ARMATURE"]
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in meshes)
    pts = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
    dims = [0, 0, 0]
    if pts:
        lo = [min(p[i] for p in pts) for i in range(3)]
        hi = [max(p[i] for p in pts) for i in range(3)]
        dims = [round(hi[i] - lo[i], 4) for i in range(3)]
    images = sorted({n.image.name for o in meshes for s in o.material_slots if s.material and s.material.use_nodes
                     for n in s.material.node_tree.nodes if n.type == "TEX_IMAGE" and n.image})
    out = {"meshes": len(meshes), "triangles": tris, "dimensions": dims,
           "materials": sorted({s.material.name for o in meshes for s in o.material_slots if s.material}),
           "images": images, "actions": sorted(a.name for a in bpy.data.actions), "armatures": []}
    for a in arms:
        m = map_armature(a)
        out["armatures"].append({"name": a.name, "bones": len(a.data.bones), "boneNames": [b.name for b in a.data.bones],
                                 "map": m["map"], "unmapped": m["unmapped"], "humanoid": m["humanoid"],
                                 "facing": m["facing"], "notes": m["notes"]})
    return out
