"""Shared building blocks for the voxel ("blocky") story style, used by
render_scene.py and demo_scene.py. Runs inside Blender's bundled Python.

Everything takes the scene and a random.Random explicitly, so scripts stay
deterministic: the same inputs render the same frames.
"""
import json
import math
import os

import bpy

PX = 1 / 17  # one "pixel" of a blocky character: 32 px tall = 1.9 m, about two blocks
HEAD_Z = 28 * PX  # centre of the head
FACES = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
MOUTH = {  # Rhubarb shape -> mouth (width, height) in character pixels
    "X": (3.0, 0.4), "A": (3.0, 0.5), "B": (2.6, 1.0), "C": (3.0, 1.6),
    "D": (3.4, 2.4), "E": (2.2, 1.8), "F": (1.6, 1.4), "G": (3.0, 0.8), "H": (2.6, 1.8),
}


def hex_rgba(h, a=1.0):
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, a)


def render_profile():
    """~/.screenflow/tools/render-profile.json from pipeline/story/hardware.mjs, or {}."""
    home = os.environ.get("SCREENFLOW_HOME") or os.path.join(os.path.expanduser("~"), ".screenflow")
    try:
        with open(os.path.join(home, "tools", "render-profile.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def setup_render(scene, engine="eevee", samples=32, threads=None):
    """Pick the engine and GPU. Returns a short device description."""
    if threads:
        scene.render.threads_mode = "FIXED"
        scene.render.threads = threads
    if engine == "cycles":
        scene.render.engine = "CYCLES"
        prefs = bpy.context.preferences.addons["cycles"].preferences
        device = "cycles:CPU"
        for kind in ("OPTIX", "CUDA", "HIP"):
            try:
                prefs.compute_device_type = kind
                prefs.get_devices()
                gpus = [d for d in prefs.devices if d.type == kind]
                if gpus:
                    for d in prefs.devices:
                        d.use = d.type == kind
                    scene.cycles.device = "GPU"
                    device = f"{kind}:{gpus[0].name}"
                    break
            except TypeError:
                continue
        scene.cycles.samples = samples
        scene.cycles.use_denoising = True
        return device
    for name in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = name
            break
        except TypeError:
            continue
    try:
        scene.eevee.taa_render_samples = samples
    except AttributeError:
        pass
    return f"{scene.render.engine} (OpenGL/Vulkan GPU)"


def gpu_description(scene, fallback):
    """Which GPU EEVEE actually ran on (laptops may pick the integrated one)."""
    if scene.render.engine == "CYCLES":
        return fallback
    try:
        import gpu

        return f"{scene.render.engine} on {gpu.platform.renderer_get()} ({gpu.platform.backend_type_get()})"
    except Exception:  # noqa: BLE001 - informational only
        return fallback


def material(name, color, rng=None, pixel_noise=0.0, emission=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.9
    if pixel_noise > 0 and rng is not None:
        # A 16x16 texture with nearest-pixel sampling: the blocky "pixel art" look.
        img = bpy.data.images.new(f"{name}_px", 16, 16)
        base = hex_rgba(color)
        px = []
        for _ in range(256):
            k = 1 + rng.uniform(-pixel_noise, pixel_noise)
            px += [min(1, base[0] * k), min(1, base[1] * k), min(1, base[2] * k), 1]
        img.pixels = px
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        tex.interpolation = "Closest"
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = hex_rgba(color)
    if emission > 0:
        bsdf.inputs["Emission Color"].default_value = hex_rgba(color)
        bsdf.inputs["Emission Strength"].default_value = emission
    return m


def _uv_squares(me):
    uv = me.uv_layers.new()
    for poly in me.polygons:
        for li, co in zip(poly.loop_indices, ((0, 0), (1, 0), (1, 1), (0, 1))):
            uv.data[li].uv = co


def box_mesh(name, size, offset=(0, 0, 0)):
    """Axis-aligned box mesh with a 0-1 UV square on every face."""
    sx, sy, sz = (s / 2 for s in size)
    ox, oy, oz = offset
    v = [(ox + x * sx, oy + y * sy, oz + z * sz) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(v, [], FACES)
    _uv_squares(me)
    return me


def obj(scene, name, mesh, mat, parent=None, loc=(0, 0, 0)):
    o = bpy.data.objects.new(name, mesh)
    if mat:
        mesh.materials.append(mat)
    o.location = loc
    o.parent = parent
    scene.collection.objects.link(o)
    return o


def empty(scene, name, parent=None, loc=(0, 0, 0)):
    e = bpy.data.objects.new(name, None)
    e.location = loc
    e.parent = parent
    scene.collection.objects.link(e)
    return e


def blocks(scene, name, cells, mat):
    """Unit cubes at integer cells (x, y, z = top face height), merged into one mesh."""
    verts, faces, n = [], [], 0
    for x, y, z in cells:
        for vx in (0, 1):
            for vy in (0, 1):
                for vz in (0, 1):
                    verts.append((x + vx - 0.5, y + vy - 0.5, z + vz - 1))
        faces += [tuple(n + i for i in f) for f in FACES]
        n += 8
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    _uv_squares(me)
    return obj(scene, name, me, mat)


def sky_and_sun(scene, hdri=None, sky="#8fc6ff", sun_energy=3.0, sun_rot=(50, 0, 35)):
    world = bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    if hdri:
        env = world.node_tree.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(hdri)
        world.node_tree.links.new(env.outputs["Color"], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = 1.0
    else:
        bg.inputs["Color"].default_value = hex_rgba(sky)
    sun = bpy.data.lights.new("Sun", "SUN")
    sun.energy = sun_energy
    sun.angle = math.radians(3)
    sun_o = bpy.data.objects.new("Sun", sun)
    sun_o.rotation_euler = tuple(math.radians(a) for a in sun_rot)
    scene.collection.objects.link(sun_o)
    return sun_o


def character(scene, c, rng):
    """A blocky character rig from {id, skin, shirt, pants, hair, start: [x, y]}.

    Returns {root, hips, neck, mouth, limbs{armL, armR, legL, legR}, cfg}. The
    root sits on the ground; the character faces -Y in its own space.
    """
    i = c["id"]
    skin, shirt, pants, hair = (material(f"{i}_{k}", c[k], rng, 0.06) for k in ("skin", "shirt", "pants", "hair"))
    black, white = material(f"{i}_black", "#111111"), material(f"{i}_white", "#f2f2f2")
    root = empty(scene, f"{i}_root", loc=(c["start"][0], c["start"][1], 0))
    hips = empty(scene, f"{i}_hips", root, (0, 0, 12 * PX))
    obj(scene, f"{i}_torso", box_mesh("torso", (8 * PX, 4 * PX, 12 * PX), (0, 0, 6 * PX)), shirt, hips)
    neck = empty(scene, f"{i}_neck", hips, (0, 0, 12 * PX))
    obj(scene, f"{i}_head", box_mesh("head", (8 * PX, 8 * PX, 8 * PX), (0, 0, 4 * PX)), skin, neck)
    obj(scene, f"{i}_hair", box_mesh("hair", (8.4 * PX, 8.4 * PX, 2.2 * PX), (0, 0, 7.4 * PX)), hair, neck)
    for sx in (-1, 1):
        obj(scene, f"{i}_eyew{sx}", box_mesh("eyew", (1.6 * PX, 0.3 * PX, 1.2 * PX)), white, neck,
            (sx * 1.8 * PX, -4.05 * PX, 4.6 * PX))
        obj(scene, f"{i}_eye{sx}", box_mesh("eye", (0.8 * PX, 0.3 * PX, 1.0 * PX)), black, neck,
            (sx * 1.6 * PX, -4.15 * PX, 4.6 * PX))
    mouth = obj(scene, f"{i}_mouth", box_mesh("mouth", (PX, 0.3 * PX, PX)), black, neck, (0, -4.1 * PX, 2.2 * PX))
    limbs = {}
    for name, x, z, mat, h in (("armL", -6, 12, shirt, 12), ("armR", 6, 12, shirt, 12),
                               ("legL", -2, 0, pants, 12), ("legR", 2, 0, pants, 12)):
        pivot = empty(scene, f"{i}_{name}", hips, (x * PX, 0, z * PX))
        obj(scene, f"{i}_{name}_m", box_mesh(name, (4 * PX, 4 * PX, h * PX), (0, 0, -h * PX / 2)), mat, pivot)
        limbs[name] = pivot
    return {"root": root, "hips": hips, "neck": neck, "mouth": mouth, "limbs": limbs, "cfg": c}


def key(o, path, frame, value, index=-1):
    if index < 0:
        setattr(o, path, value)
    else:
        getattr(o, path)[index] = value
    o.keyframe_insert(data_path=path, frame=frame, index=index)


def interpolation(kind):
    """Set the interpolation new keyframes get (LINEAR, CONSTANT, BEZIER)."""
    bpy.context.preferences.edit.keyframe_new_interpolation_type = kind


def walk_cycle(rig, f0, f1, steps_per_s=2.5, fps=24, swing_deg=32):
    """Swing arms and legs between frames f0 and f1, ending at rest."""
    seconds = (f1 - f0) / fps
    steps = max(1, int(seconds * steps_per_s))
    for k in range(steps * 2 + 1):
        f = f0 + round(k * (f1 - f0) / (steps * 2))
        a = math.radians(swing_deg) * (1 if k % 2 else -1) if k < steps * 2 else 0
        key(rig["limbs"]["legL"], "rotation_euler", f, a, 0)
        key(rig["limbs"]["legR"], "rotation_euler", f, -a, 0)
        key(rig["limbs"]["armL"], "rotation_euler", f, -a * 0.8, 0)
        key(rig["limbs"]["armR"], "rotation_euler", f, a * 0.8, 0)


def camera(scene, name, loc, target=None, lens=35):
    """A camera aimed at `target` (a point or an object) with a Track To constraint."""
    cam = bpy.data.cameras.new(name)
    cam.lens = lens
    o = bpy.data.objects.new(name, cam)
    o.location = loc
    scene.collection.objects.link(o)
    if target is not None:
        aim = target if isinstance(target, bpy.types.Object) else empty(scene, f"{name}_aim", loc=target)
        tc = o.constraints.new("TRACK_TO")
        tc.target = aim
        tc.track_axis = "TRACK_NEGATIVE_Z"
        tc.up_axis = "UP_Y"
    return o
