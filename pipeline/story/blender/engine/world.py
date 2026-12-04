"""The world around a scene: time of day (with day-to-night animation), fog,
shadows, weather particles and the visual style of each game.

A style is saved once as a .blend template (shared.template.<style>): a
scene with its render settings, colour management, a sky world whose nodes
are named, a sun, and a fog volume. A storyboard scene opens the template
and changes values instead of building them again (world.from_template).

  TIME          hour -> sun and sky, interpolated (0-24)
  time_of_day() sets (or animates, hour -> hour_end) sky, sun and moon
  fog()         height fog volume round the set (density 0 = none)
  weather()     rain, snow, fireflies, dust, leaves, embers: Blender particle
                systems, pre-rolled so the sky is full on frame 1, baked
  style()       per-game look: colour management, texture filtering, shadows
"""
import math
import os

import bpy
from mathutils import Vector

from . import mats

# hour: sun elevation/azimuth (deg), light colour and energy, sky zenith/horizon and strength.
# Between 20:30 and 4:30 the light is the moon (high in the south-east, cool and dim).
TIME = [
    (0.0, 38, 120, "#a9c1ff", 1.0, "#08132a", "#1c3560", 1.3),
    (4.5, 30, 110, "#a9c1ff", 0.7, "#0c1838", "#2a3a6a", 1.1),
    (5.5, 1, -95, "#ff9a5c", 0.6, "#2b3a6b", "#e8956b", 0.7),
    (6.5, 8, -85, "#ffb070", 2.4, "#5a7cc0", "#ffb36b", 0.9),
    (9.0, 35, -50, "#fff0dc", 3.2, "#7fb6f0", "#dcecff", 1.0),
    (13.0, 58, 10, "#fff3e0", 3.5, "#7fb6f0", "#dcecff", 1.0),
    (17.0, 25, 60, "#ffe2b8", 3.2, "#7aaee8", "#e6e6ee", 1.0),
    (18.5, 8, 80, "#ff9a50", 2.6, "#5a6cb0", "#ff9a5c", 0.9),
    (19.5, 1, 90, "#ff7a50", 0.8, "#26305e", "#c86a5a", 0.6),
    (20.5, 30, 115, "#a9c1ff", 0.8, "#0c1838", "#2a3a6a", 1.1),
    (24.0, 38, 120, "#a9c1ff", 1.0, "#08132a", "#1c3560", 1.3),
]
NAMED = {"dawn": 6.5, "morning": 9.0, "day": 13.0, "noon": 13.0, "afternoon": 16.0, "golden_hour": 18.2,
         "sunset": 18.6, "dusk": 19.6, "evening": 19.6, "night": 23.0, "midnight": 0.0}

STYLES = {
    # Crisp pixel textures, punchy colour, hard-ish sun shadows.
    "minecraft": {"look": "AgX - Medium High Contrast", "closest": True, "sun_angle": 1.0, "exposure": 0.0},
    # Smooth plastic, bright and saturated, soft shadows.
    "roblox": {"look": "AgX - Punchy", "closest": False, "sun_angle": 4.0, "exposure": 0.1},
    # Neutral film look for custom 3D.
    "generic": {"look": "AgX - Base Contrast", "closest": False, "sun_angle": 2.5, "exposure": 0.0},
    "fantasy": {"look": "AgX - Medium High Contrast", "closest": False, "sun_angle": 2.0, "exposure": 0.0},
    "tactical": {"look": "AgX - Base Contrast", "closest": False, "sun_angle": 1.5, "exposure": -0.1},
}


def _hex(h):
    return mats.lin(h)


def _lerp(a, b, u):
    return a + (b - a) * u


def at_hour(hour):
    """Sun/moon and sky at an hour (0-24), interpolated from TIME."""
    hour = hour % 24
    for (h0, *a), (h1, *b) in zip(TIME, TIME[1:]):
        if h0 <= hour <= h1:
            u = (hour - h0) / (h1 - h0) if h1 > h0 else 0.0
            col = [_lerp(x, y, u) for x, y in zip(_hex(a[2]), _hex(b[2]))]
            zen = [_lerp(x, y, u) for x, y in zip(_hex(a[4]), _hex(b[4]))]
            hor = [_lerp(x, y, u) for x, y in zip(_hex(a[5]), _hex(b[5]))]
            return {"elev": _lerp(a[0], b[0], u), "azim": _lerp(a[1], b[1], u), "color": col,
                    "energy": _lerp(a[3], b[3], u), "zenith": zen, "horizon": hor, "strength": _lerp(a[6], b[6], u)}
    return at_hour(0.0)


def hour_of(value):
    """An hour from a number or a word (dawn, noon, sunset, night ...)."""
    if isinstance(value, (int, float)):
        return float(value)
    return NAMED.get(str(value).lower(), 13.0)


def _setattrs(obj, **kw):
    for k, v in kw.items():
        try:
            setattr(obj, k, v)
        except (AttributeError, TypeError, ValueError):
            pass


# ----------------------------------------------------------------- sky and sun
def sky(scene):
    """The world with named nodes (sf_mix, sf_bg) for time_of_day(); made once."""
    w = scene.world
    if w and w.node_tree and w.node_tree.nodes.get("sf_mix"):
        return w
    w = bpy.data.worlds.new("sf_sky")
    scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    bg = nt.nodes["Background"]
    bg.name = "sf_bg"
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = -0.05
    mr.inputs["From Max"].default_value = 0.6
    mix = nt.nodes.new("ShaderNodeMix")
    mix.name = "sf_mix"
    mix.data_type = "RGBA"
    nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], mix.inputs["Factor"])
    nt.links.new(mix.outputs["Result"], bg.inputs["Color"])
    return w


def sun(scene):
    o = bpy.data.objects.get("sf_sun")
    if o:
        return o
    light = bpy.data.lights.new("sf_sun", "SUN")
    o = bpy.data.objects.new("sf_sun", light)
    scene.collection.objects.link(o)
    return o


def _set_time(scene, t, frame=None):
    w = sky(scene)
    mix, bg = w.node_tree.nodes["sf_mix"], w.node_tree.nodes["sf_bg"]
    mix.inputs["A"].default_value = (*t["horizon"][:3], 1.0)
    mix.inputs["B"].default_value = (*t["zenith"][:3], 1.0)
    bg.inputs["Strength"].default_value = t["strength"]
    s = sun(scene)
    s.data.energy = t["energy"]
    s.data.color = t["color"][:3]
    a, e = math.radians(t["azim"]), math.radians(max(t["elev"], 0.5))
    d = Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))
    s.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    if frame is not None:
        for sock in (mix.inputs["A"], mix.inputs["B"], bg.inputs["Strength"]):
            sock.keyframe_insert("default_value", frame=frame)
        s.data.keyframe_insert("energy", frame=frame)
        s.data.keyframe_insert("color", frame=frame)
        s.keyframe_insert("rotation_euler", frame=frame)


def time_of_day(scene, hour, hour_end=None, frames=1, every=12):
    """Light the scene for an hour; with hour_end, animate from one to the
    other over the scene (sunset into night, night into dawn)."""
    h0 = hour_of(hour)
    for o in list(scene.collection.objects):  # a preset's own sun gives way to this one
        if o.type == "LIGHT" and o.data.type == "SUN" and o.name != "sf_sun":
            bpy.data.objects.remove(o, do_unlink=True)
    if hour_end is None:
        _set_time(scene, at_hour(h0))
        return {"hour": h0}
    h1 = hour_of(hour_end)
    if h1 < h0:
        h1 += 24
    for f in list(range(1, frames + 1, every)) + [frames]:
        _set_time(scene, at_hour(h0 + (h1 - h0) * (f - 1) / max(1, frames - 1)), frame=f)
    return {"hour": h0, "hourEnd": h1 % 24}


# ----------------------------------------------------------------- fog
def fog(scene, density=0.02, color="#c9d6e3", center=(0, 0, 0), size=90.0, height=10.0):
    """Height fog: a volume box round the set, thick near the ground and
    thinning out above `height` metres. density is per metre (0.01 light haze,
    0.05 thick fog)."""
    old = bpy.data.objects.get("sf_fog")
    if old:
        bpy.data.objects.remove(old, do_unlink=True)
    if not density:
        return None
    me = bpy.data.meshes.new("sf_fog")
    import bmesh
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new("sf_fog", me)
    scene.collection.objects.link(o)
    o.location = (center[0], center[1], center[2] + size * 0.25 - 2)
    o.scale = (size, size, size * 0.5)
    m = bpy.data.materials.new("sf_fog")
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    vol = nt.nodes.new("ShaderNodeVolumePrincipled")
    vol.inputs["Color"].default_value = _hex(color)
    vol.inputs["Anisotropy"].default_value = 0.3
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = center[2]
    mr.inputs["From Max"].default_value = center[2] + height
    mr.inputs["To Min"].default_value = density
    mr.inputs["To Max"].default_value = density * 0.15
    nt.links.new(geo.outputs["Position"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], vol.inputs["Density"])
    nt.links.new(vol.outputs["Volume"], out.inputs["Volume"])
    me.materials.append(m)
    o.visible_shadow = False
    _setattrs(scene.eevee, volumetric_end=size * 0.7, volumetric_tile_size="8", volumetric_samples=48)
    return o


# ----------------------------------------------------------------- particles
WEATHER = {
    # count: particles alive at any moment (falling kinds emit count * frames / life in all).
    #          count  life  emitter      velocity  brownian size   colour     glow
    "rain": (7000, 26, "sky", -14.0, 0.0, 1.0, "#c6d4e6", 0.0),
    "snow": (5000, 150, "sky", -1.1, 0.5, 1.0, "#ffffff", 0.6),
    "leaves": (500, 150, "sky", -0.9, 1.2, 1.0, "#c9772f", 0.0),
    "fireflies": (70, 0, "ground", 0.0, 0.25, 1.0, "#d8ff6a", 40.0),
    "dust": (260, 0, "ground", 0.0, 0.04, 1.0, "#fff1cf", 2.0),
    "embers": (300, 70, "floor", 1.3, 0.45, 1.0, "#ff8a2a", 30.0),
}


def _particle_mesh(kind, color, glow):
    import bmesh
    me = bpy.data.meshes.new(f"sf_weather_{kind}_p")
    bm = bmesh.new()
    if kind == "rain":
        bmesh.ops.create_cube(bm, size=1.0)
        for v in bm.verts:
            v.co.x *= 0.38  # streak along X (aligned to the velocity)
            v.co.y *= 0.018
            v.co.z *= 0.018
    elif kind == "leaves":
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=0.07)
        for v in bm.verts:
            v.co.y *= 0.6
    else:
        bmesh.ops.create_icosphere(bm, subdivisions=1, radius={"snow": 0.022, "fireflies": 0.03, "dust": 0.008,
                                                                 "embers": 0.018}.get(kind, 0.02))
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(f"sf_weather_{kind}_p", me)
    if glow:
        m = mats.emission(f"sf_weather_{kind}", color, glow)
    else:
        m = mats.flat(f"sf_weather_{kind}", color, rough=0.4, alpha=0.55 if kind == "rain" else 1.0)
    me.materials.append(m)
    return o


def weather(scene, kind, center, frames, seed=7, area=34.0):
    """Particles round `center` for the whole scene, pre-rolled so they are
    already falling (or flying) on frame 1, and baked into the scene."""
    if kind not in WEATHER:
        raise KeyError(f"no weather {kind}; have {', '.join(WEATHER)}")
    count, life, where, vel, brown, size, color, glow = WEATHER[kind]
    if kind == "rain":
        area = min(area, 24.0)  # dense near the camera rather than thin over the whole map
    col = bpy.data.collections.get("sf_weather") or bpy.data.collections.new("sf_weather")
    if col.name not in scene.collection.children:
        scene.collection.children.link(col)
    inst = _particle_mesh(kind, color, glow)
    col.objects.link(inst)
    inst.location = (0, 0, -500)  # the template object itself stays out of sight
    import bmesh
    me = bpy.data.meshes.new(f"sf_weather_{kind}")
    bm = bmesh.new()
    if where == "sky":
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=area / 2)
        z = center[2] + {"rain": 12.0, "snow": 9.0, "leaves": 8.0}.get(kind, 10.0)
    else:
        bmesh.ops.create_cube(bm, size=1.0)
        z = center[2] + (1.2 if where == "ground" else 0.3)
    bm.to_mesh(me)
    bm.free()
    em = bpy.data.objects.new(f"sf_weather_{kind}", me)
    col.objects.link(em)
    em.location = (center[0], center[1], z)
    if where != "sky":
        em.scale = (area * 0.6, area * 0.6, 2.2 if where == "ground" else 0.4)
    em.show_instancer_for_render = False
    em.show_instancer_for_viewport = False
    mod = em.modifiers.new("weather", "PARTICLE_SYSTEM")
    ps = mod.particle_system
    ps.seed = seed
    p = ps.settings
    pre = life if life else 0
    # Falling particles are emitted over the whole scene: enough that `count` are alive at once.
    p.count = int(count * (frames + pre) / life) if life else count
    p.frame_start = -pre if life else 1
    p.frame_end = frames if life else 1
    p.lifetime = life if life else frames + 2
    p.lifetime_random = 0.15 if life else 0.0
    p.emit_from = "FACE" if where == "sky" else "VOLUME"
    p.use_emit_random = True
    p.normal_factor = 0.0
    p.object_align_factor[2] = vel
    p.brownian_factor = brown
    p.effector_weights.gravity = 0.0
    p.physics_type = "NEWTON"
    p.render_type = "OBJECT"
    p.instance_object = inst
    p.particle_size = size
    p.size_random = 0.4
    p.use_rotations = True
    p.rotation_mode = "VEL" if kind == "rain" else "GLOB_X"
    if kind == "leaves":
        p.angular_velocity_mode = "RAND"
        p.angular_velocity_factor = 3.0
        p.rotation_factor_random = 1.0
    pc = ps.point_cache
    try:
        pc.frame_start = p.frame_start
    except (AttributeError, TypeError, ValueError):
        pass
    pc.frame_end = frames
    _bake(scene, em, ps)
    return em


def _bake(scene, obj, ps):
    """Simulate the particles once, so every render (and a still of any frame)
    sees the same weather."""
    try:
        with bpy.context.temp_override(scene=scene, active_object=obj, object=obj, point_cache=ps.point_cache):
            bpy.ops.ptcache.bake(bake=True)
        return True
    except Exception as e:  # noqa: BLE001 - fall back to stepping the frames
        print(f"[world] particle bake failed ({e}); stepping frames instead", flush=True)
        cur = scene.frame_current
        for f in range(ps.point_cache.frame_start, ps.point_cache.frame_end + 1):
            scene.frame_set(f)
        scene.frame_set(cur)
        return False


# ----------------------------------------------------------------- style and render quality
def style(scene, name):
    """Colour management, texture filtering and shadow quality for a game."""
    s = STYLES.get(name, STYLES["generic"])
    scene.view_settings.view_transform = "AgX"
    _setattrs(scene.view_settings, look=s["look"], exposure=s["exposure"])
    if s["closest"]:
        for m in bpy.data.materials:
            if m.node_tree:
                for n in m.node_tree.nodes:
                    if n.type == "TEX_IMAGE":
                        n.interpolation = "Closest"
    for o in scene.objects:
        if o.type == "LIGHT":
            _setattrs(o.data, use_shadow=True)
            if o.data.type == "SUN":
                o.data.angle = math.radians(s["sun_angle"])
    ee = scene.eevee
    _setattrs(ee, use_shadows=True, shadow_ray_count=2, shadow_step_count=8, use_raytracing=True,
              ray_tracing_method="SCREEN", use_fast_gi=True, fast_gi_method="GLOBAL_ILLUMINATION",
              use_volumetric_shadows=True)
    _setattrs(ee.ray_tracing_options if hasattr(ee, "ray_tracing_options") else ee, resolution_scale="2")
    return s


# ----------------------------------------------------------------- templates
def build_template(name, path):
    """A scene to start every storyboard scene of a style from: sky and sun
    with named nodes, colour management, EEVEE shadows and volumes. Saved
    as path (shared.template.<name>/template.blend)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.name = f"sf_template_{name}"
    sky(sc)
    time_of_day(sc, 13.0)
    style(sc, name)
    sc["sf_style"] = name
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=path, compress=True, copy=True)
    return path


def from_template(path):
    """Open a style template as the scene to build in."""
    bpy.ops.wm.open_mainfile(filepath=path, load_ui=False)
    return bpy.context.scene
