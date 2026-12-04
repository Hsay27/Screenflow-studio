"""Prepare a Blender model for Roblox Studio's 3D Importer, headless.

    blender -b <model.blend> --python export_roblox.py -- <out.fbx> [options]
    blender -b --python export_roblox.py -- <out.fbx> --import <model.obj|.fbx|.glb>
    blender -b --python export_roblox.py -- <out.fbx> --self-test

Options:
    --max-tris N       per-mesh triangle limit (default 20000, Roblox's MeshPart limit)
    --max-texture N    longest texture side in px (default 1024, Roblox's texture maximum)
    --units studs|meters
                       studs (default): scale so 1 Blender metre = 1/0.28 studs and
                       Studio's default "Scale Unit: Studs" imports at true size.
                       meters: leave as-is and set Scale Unit to Meters in Studio.

What it does, in order: applies transforms, triangulates, decimates any mesh
over the triangle limit, downsizes textures over the limit (copies saved next
to the FBX), checks the 2048-stud size limit, exports FBX (and a report JSON),
then re-imports the FBX into an empty scene and checks the numbers again.
Prints ROBLOX_OK <meshes> <max tris> <max texture px> <size studs> on success.

Limits come from create.roblox.com/docs/art/modeling/specifications and
.../texture-specifications (checked 2026-12-04). Roblox Studio itself is not
needed or touched: the output is a file you import in Studio.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

STUD_M = 0.28  # Roblox: 1 stud = 0.28 m (character scale convention)
MAX_STUDS = 2048

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if not argv:
    raise SystemExit(__doc__)
out_fbx = os.path.abspath(argv[0])


def opt(name, default):
    return argv[argv.index(name) + 1] if name in argv else default


max_tris = int(opt("--max-tris", 20000))
max_tex = int(opt("--max-texture", 1024))
units = opt("--units", "studs")
scale = 1 / STUD_M if units == "studs" else 1.0


def meshes():
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def tri_count(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


def bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi


def build_self_test():
    """A deliberately over-budget asset: ~79k-triangle sphere, 2048 px texture."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=256, ring_count=160, radius=1.0, location=(0, 0, 1))
    sphere = bpy.context.active_object
    sphere.name = "OverBudgetSphere"
    img = bpy.data.images.new("checker_2048", 2048, 2048)
    img.generated_type = "COLOR_GRID"
    mat = bpy.data.materials.new("Checker")
    mat.use_nodes = True
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = img
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    sphere.data.materials.append(mat)
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(2.5, 0, 0.5))
    bpy.context.active_object.name = "SmallCube"


if "--self-test" in argv:
    build_self_test()
elif "--import" in argv:
    src = opt("--import", "")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ext = os.path.splitext(src)[1].lower()
    if ext == ".obj":
        bpy.ops.wm.obj_import(filepath=src)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=src)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=src)
    else:
        raise SystemExit(f"unsupported input: {src}")

objs = meshes()
if not objs:
    raise SystemExit("no meshes in the scene")
os.makedirs(os.path.dirname(out_fbx), exist_ok=True)
report = {"input": bpy.data.filepath or opt("--import", "self-test"), "units": units, "meshes": {}, "textures": {}}

# 1. Apply transforms, then scale to studs, so the FBX carries clean numbers.
bpy.ops.object.select_all(action="DESELECT")
for o in objs:
    o.select_set(True)
bpy.context.view_layer.objects.active = objs[0]
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
if scale != 1.0:
    for o in objs:
        o.location *= scale
        o.scale = (scale, scale, scale)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

# 2. Triangulate and decimate anything over the limit.
for o in objs:
    before = tri_count(o)
    tri = o.modifiers.new("Triangulate", "TRIANGULATE")
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=tri.name)
    if before > max_tris:
        dec = o.modifiers.new("Decimate", "DECIMATE")
        dec.ratio = (max_tris * 0.98) / before
        bpy.ops.object.modifier_apply(modifier=dec.name)
    after = tri_count(o)
    if after > max_tris:
        raise SystemExit(f"{o.name}: {after} triangles after decimation, limit {max_tris}")
    report["meshes"][o.name] = {"trisBefore": before, "tris": after, "decimated": before > max_tris}

# 3. Downsize textures; save every texture as PNG next to the FBX so the
#    importer finds them (generated or packed images have no file otherwise).
tex_dir = os.path.join(os.path.dirname(out_fbx), "textures")
os.makedirs(tex_dir, exist_ok=True)
for img in bpy.data.images:
    if img.type not in ("IMAGE", "UV_TEST") or not img.size[0]:
        continue
    w, h = img.size
    if max(w, h) > max_tex:
        k = max_tex / max(w, h)
        img.scale(max(1, round(w * k)), max(1, round(h * k)))
    path = os.path.join(tex_dir, bpy.path.clean_name(img.name) + ".png")
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    img.source = "FILE"  # generated/packed images: make the FBX point at the PNG
    report["textures"][img.name] = {"before": [w, h], "after": list(img.size), "file": path}

# 4. Size check (MeshPart dimensions are capped at 2048 studs).
lo, hi = bounds(objs)
size_studs = (hi - lo) * (1.0 if units == "studs" else 1 / STUD_M)
report["sizeStuds"] = [round(v, 2) for v in size_studs]
if max(size_studs) > MAX_STUDS:
    raise SystemExit(f"model is {max(size_studs):.0f} studs across; Roblox limit {MAX_STUDS}")

# 5. Export. Y-up/-Z-forward is what Studio expects from FBX.
bpy.ops.export_scene.fbx(
    filepath=out_fbx, use_selection=False, object_types={"MESH", "ARMATURE"},
    apply_unit_scale=True, apply_scale_options="FBX_SCALE_UNITS", axis_forward="-Z", axis_up="Y",
    path_mode="RELATIVE", embed_textures=False, mesh_smooth_type="FACE", add_leaf_bones=False,
    bake_anim=bool(bpy.data.actions),
)

# 6. Round trip: re-import into an empty scene and check what Studio will get.
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=out_fbx)
back = meshes()
max_back = max(tri_count(o) for o in back)
lo2, hi2 = bounds(back)
size_back = (hi2 - lo2) * (1.0 if units == "studs" else 1 / STUD_M)
tex_back = max((max(i.size) for i in bpy.data.images if i.size[0]), default=0)
if max_back > max_tris:
    raise SystemExit(f"round trip: {max_back} triangles in one mesh")
if report["textures"] and not tex_back:
    raise SystemExit("round trip: textures were lost (FBX has no image references)")
if tex_back > max_tex:
    raise SystemExit(f"round trip: texture {tex_back} px")
drift = max(abs(a - b) for a, b in zip(size_back, size_studs))
if drift > 0.01 * max(size_studs):
    raise SystemExit(f"round trip: size changed {list(size_studs)} -> {list(size_back)}")
report["roundTrip"] = {"meshes": len(back), "maxTris": max_back, "maxTexturePx": tex_back,
                       "sizeStuds": [round(v, 2) for v in size_back]}
with open(os.path.splitext(out_fbx)[0] + ".roblox.json", "w", encoding="utf-8") as f:
    json.dump(report, f, indent=2)
print(f"ROBLOX_OK {len(back)} {max_back} {tex_back} {math.ceil(max(size_back))}")
