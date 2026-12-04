"""Visual effects built from keyframed meshes and lights: deterministic (seeded),
render in EEVEE and Cycles, no simulation caches. Each returns the objects it made.
VFX = the catalogue saved to the library as shared.vfx.* (parameters only)."""
import math

import bpy
from mathutils import Vector

from . import geo, mats

VFX = {
    "fire": {"color": "#ff8a1f", "core": "#ffd65a", "scale": 1.0},
    "sparkles": {"color": "#9fe8ff", "count": 24, "radius": 0.6},
    "muzzle_flash": {"color": "#ffd27a", "size": 0.25},
    "smoke_puff": {"color": "#8a8a8a", "count": 6, "size": 0.5},
    "dust_burst": {"color": "#b59a6a", "count": 14, "size": 0.06},
    "glow_orb": {"color": "#7fd0ff", "radius": 0.08, "light": 30},
    "block_break": {"color": "#7a5434", "count": 12, "size": 0.12},
}


def _key_scale(o, f, s):
    o.scale = (s, s, s) if isinstance(s, (int, float)) else s
    o.keyframe_insert("scale", frame=f)


def fire(scene, loc, frame_start, frame_end, rng, scale=1.0, color="#ff8a1f", core="#ffd65a"):
    out = []
    m_outer, m_core = mats.emission("vfx_fire", color, 8), mats.emission("vfx_fire_core", core, 14)
    for i in range(4):
        r = 0.09 * scale * (1 - i * 0.15)
        o = geo.cone(f"fire_{i}", r, 0.35 * scale * (1 - i * 0.1), (0, 0, 0), 8, m_core if i == 3 else m_outer)
        o.location = Vector(loc) + Vector((rng.uniform(-0.03, 0.03) * scale, rng.uniform(-0.03, 0.03) * scale, 0.17 * scale))
        for f in range(frame_start, frame_end + 1, 3):
            _key_scale(o, f, (1 + rng.uniform(-0.2, 0.2), 1 + rng.uniform(-0.2, 0.2), 1 + rng.uniform(-0.35, 0.35)))
        out.append(o)
    light = bpy.data.lights.new("fire_light", "POINT")
    light.color, light.shadow_soft_size = mats.lin(color)[:3], 0.15 * scale
    lo = bpy.data.objects.new("fire_light", light)
    lo.location = Vector(loc) + Vector((0, 0, 0.3 * scale))
    scene.collection.objects.link(lo)
    for f in range(frame_start, frame_end + 1, 2):
        light.energy = 60 * scale * (1 + rng.uniform(-0.3, 0.3))
        light.keyframe_insert("energy", frame=f)
    out.append(lo)
    return out


def sparkles(scene, center, frame_start, frame_end, rng, count=24, radius=0.6, color="#9fe8ff"):
    m = mats.emission("vfx_spark", color, 20)
    out = []
    for i in range(count):
        o = geo.sphere(f"spark_{i}", 0.018, (0, 0, 0), 6, 4, m)
        a0, h0, sp = rng.uniform(0, 6.283), rng.uniform(-0.2, 1.0), rng.uniform(1.5, 3.5)
        r = radius * rng.uniform(0.4, 1.0)
        for f in range(frame_start, frame_end + 1, 2):
            t = (f - frame_start) / 24
            a = a0 + sp * t
            o.location = Vector(center) + Vector((math.cos(a) * r, math.sin(a) * r, h0 * radius + 0.25 * t))
            o.keyframe_insert("location", frame=f)
            _key_scale(o, f, max(0.0, math.sin(t * 6 + i)) * 1.4)
        # Hidden outside [frame_start, frame_end] (keys hold their value past the ends).
        _key_scale(o, frame_start - 1, 0.0)
        _key_scale(o, frame_end + 1, 0.0)
        out.append(o)
    return out


def muzzle_flash(scene, parent_obj, local_offset, frames, size=0.25, color="#ffd27a"):
    """A star-shaped flash at the muzzle on the given frames (one frame each)."""
    m = mats.emission("vfx_flash", color, 40)
    parts = [geo.cone(f"flash_{i}", size * 0.35, size, (0, -size / 2, 0), 6, m) for i in range(1)]
    for o in parts:
        o.rotation_euler = (math.radians(90), 0, 0)
    star = geo.join(parts, "muzzle_flash")
    star.parent = parent_obj
    star.location = local_offset
    light = bpy.data.lights.new("flash_light", "POINT")
    light.color = mats.lin(color)[:3]
    lo = bpy.data.objects.new("flash_light", light)
    lo.parent = parent_obj
    lo.location = local_offset
    scene.collection.objects.link(lo)
    _key_scale(star, 1, 0)
    light.energy = 0
    light.keyframe_insert("energy", frame=1)
    for f in frames:
        _key_scale(star, f - 1, 0)
        _key_scale(star, f, 1)
        _key_scale(star, f + 1, 0)
        for ff, e in ((f - 1, 0), (f, 400), (f + 1, 0)):
            light.energy = e
            light.keyframe_insert("energy", frame=ff)
    for fc in _all_fcurves(star) + _all_fcurves(light):
        for kp in fc.keyframe_points:
            kp.interpolation = "CONSTANT"
    return [star, lo]


def smoke_puff(scene, loc, frame_start, rng, count=6, size=0.5, color="#8a8a8a", duration=36):
    m = mats.flat("vfx_smoke", color, rough=1.0, alpha=0.45)
    out = []
    for i in range(count):
        o = geo.sphere(f"smoke_{i}", size * 0.4, (0, 0, 0), 12, 8, m)
        d = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(0.5, 1.5))).normalized()
        o.location = loc
        o.keyframe_insert("location", frame=frame_start)
        _key_scale(o, frame_start - 1, 0.0)
        _key_scale(o, frame_start, 0.1)
        o.location = Vector(loc) + d * size * 1.2
        o.keyframe_insert("location", frame=frame_start + duration)
        _key_scale(o, frame_start + duration // 2, 1.0)
        _key_scale(o, frame_start + duration, 0.0)
        out.append(o)
    return out


def dust_burst(scene, loc, frame_start, rng, count=14, size=0.06, color="#b59a6a", duration=20):
    m = mats.flat("vfx_dust", color, rough=1.0)
    out = []
    for i in range(count):
        o = geo.box(f"dust_{i}", (size, size, size), (0, 0, 0), m)
        v = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(0.8, 2.0)))
        for k in range(0, duration + 1, 2):
            t = k / 24
            o.location = Vector(loc) + Vector((v.x * t, v.y * t, max(0.0, v.z * t - 4.9 * t * t)))
            o.keyframe_insert("location", frame=frame_start + k)
        _key_scale(o, frame_start - 1, 0)
        _key_scale(o, frame_start, 1)
        _key_scale(o, frame_start + duration, 0)
        out.append(o)
    return out


def block_break(scene, loc, frame_start, rng, count=12, size=0.12, color="#7a5434"):
    return dust_burst(scene, loc, frame_start, rng, count, size, color, duration=24)


def glow_orb(scene, loc, frame_start, frame_end, radius=0.08, color="#7fd0ff", light_w=30, parent=None):
    m = mats.emission("vfx_orb", color, 12)
    o = geo.sphere("glow_orb", radius, (0, 0, 0), 16, 8, m)
    o.location = loc
    light = bpy.data.lights.new("orb_light", "POINT")
    light.color, light.shadow_soft_size = mats.lin(color)[:3], radius
    lo = bpy.data.objects.new("orb_light", light)
    lo.parent = o
    scene.collection.objects.link(lo)
    for f in range(frame_start, frame_end + 1, 6):
        k = 1 + 0.25 * math.sin(f / 4)
        _key_scale(o, f, k)
        light.energy = light_w * k
        light.keyframe_insert("energy", frame=f)
    if parent is not None:
        mw = o.matrix_world.copy()
        o.parent = parent
        o.matrix_world = mw
    return [o, lo]


def _all_fcurves(idblock):
    ad = getattr(idblock, "animation_data", None)
    if not ad or not ad.action:
        return []
    from .faces import _fcurves
    return _fcurves(ad.action)
