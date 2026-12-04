"""Import a Mineways OBJ export into Blender, prepare it with MCprep, render a still.

    blender -b --python import_mineways.py -- <export.obj> <out.png> [--no-mcprep]

A compatibility check for the voxel-mc path (docs/GAMING_STORY_ENGINE.md, G7):
proves a headless Mineways export loads, gets pixel-crisp materials and renders.
Prints MINEWAYS_OK <objects> <triangles> <mcprep: yes|no|missing> on success.
"""
import math
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if len(argv) < 2:
    raise SystemExit("usage: blender -b --python import_mineways.py -- <export.obj> <out.png> [--no-mcprep]")
obj_path, out_png = argv[0], argv[1]
use_mcprep = "--no-mcprep" not in argv

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=obj_path)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
if not meshes:
    raise SystemExit(f"no meshes imported from {obj_path}")

mcprep = "no"
if use_mcprep:
    import addon_utils

    loaded, enabled = addon_utils.check("MCprep_addon")
    if not enabled:
        try:
            addon_utils.enable("MCprep_addon", default_set=True)
            enabled = True
        except Exception:  # noqa: BLE001 - reported below
            enabled = False
    if enabled and hasattr(bpy.ops, "mcprep") and hasattr(bpy.ops.mcprep, "prep_materials"):
        bpy.ops.object.select_all(action="DESELECT")
        for o in meshes:
            o.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.mcprep.prep_materials(animateTextures=False, autoFindMissingTextures=False)
        mcprep = "yes"
    else:
        mcprep = "missing"

# Pixel-crisp textures even without MCprep.
for mat in bpy.data.materials:
    if mat.use_nodes:
        for n in mat.node_tree.nodes:
            if n.type == "TEX_IMAGE":
                n.interpolation = "Closest"

tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in meshes)
lo = Vector((min((o.matrix_world @ Vector(c)).x for o in meshes for c in o.bound_box),
             min((o.matrix_world @ Vector(c)).y for o in meshes for c in o.bound_box),
             min((o.matrix_world @ Vector(c)).z for o in meshes for c in o.bound_box)))
hi = Vector((max((o.matrix_world @ Vector(c)).x for o in meshes for c in o.bound_box),
             max((o.matrix_world @ Vector(c)).y for o in meshes for c in o.bound_box),
             max((o.matrix_world @ Vector(c)).z for o in meshes for c in o.bound_box)))
center, size = (lo + hi) / 2, (hi - lo).length

scene = bpy.context.scene
cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
scene.collection.objects.link(cam)
cam.location = center + Vector((size * 0.55, -size * 0.75, size * 0.45))
cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
cam.data.clip_end = size * 10
scene.camera = cam
sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
sun.data.energy = 3.5
sun.rotation_euler = (math.radians(50), 0, math.radians(30))
scene.collection.objects.link(sun)
world = bpy.data.worlds.new("Sky")
world.color = (0.45, 0.62, 0.9)
scene.world = world

scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x, scene.render.resolution_y = 1280, 720
scene.render.filepath = out_png
bpy.ops.render.render(write_still=True)
print(f"MINEWAYS_OK {len(meshes)} {tris} {mcprep}")
