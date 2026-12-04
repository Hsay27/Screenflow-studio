"""Lighting and camera presets. The dictionaries are data (saved to the
library as shared.lighting.* / shared.camera.* JSON); apply_* turn them into
Blender objects."""
import math

import bpy
from mathutils import Vector

from . import mats

LIGHTING = {
    "day": {"sky": ["#7fb6f0", "#dcecff"], "sky_strength": 1.0,
            "sun": {"energy": 3.5, "color": "#fff3e0", "elev": 50, "azim": 35, "angle": 2}},
    "golden_hour": {"sky": ["#5a7cc0", "#ffb36b"], "sky_strength": 0.9,
                    "sun": {"energy": 3.2, "color": "#ffb070", "elev": 12, "azim": -60, "angle": 3}},
    "overcast": {"sky": ["#9aa4ae", "#d8dde2"], "sky_strength": 1.6,
                 "sun": {"energy": 0.8, "color": "#ffffff", "elev": 60, "azim": 10, "angle": 40}},
    # Day-for-night: a dark blue sky and a cool moon, bright enough to read faces.
    "night": {"sky": ["#08132a", "#1c3560"], "sky_strength": 1.3,
              "sun": {"energy": 1.1, "color": "#a9c1ff", "elev": 40, "azim": 120, "angle": 1}},
    "studio": {"sky": ["#24242a", "#34343c"], "sky_strength": 0.5,
               "areas": [{"name": "key", "energy": 600, "size": 2.5, "color": "#fff1e0", "azim": -40, "elev": 35, "dist": 4},
                         {"name": "fill", "energy": 180, "size": 4, "color": "#dfe9ff", "azim": 50, "elev": 15, "dist": 4},
                         {"name": "rim", "energy": 500, "size": 1.5, "color": "#ffffff", "azim": 160, "elev": 40, "dist": 3.5}]},
    "neon_dusk": {"sky": ["#170c33", "#ff5f9e"], "sky_strength": 0.8,
                  "sun": {"energy": 1.2, "color": "#ff9ad5", "elev": 7, "azim": -100, "angle": 4},
                  "areas": [{"name": "rim", "energy": 450, "size": 2, "color": "#3ee6ff", "azim": 150, "elev": 25, "dist": 4}]},
    "dungeon": {"sky": ["#040404", "#0e0c0a"], "sky_strength": 0.25,
                "areas": [{"name": "fill", "energy": 80, "size": 6, "color": "#7f8cff", "azim": 60, "elev": 60, "dist": 6}]},
    "interior_warm": {"sky": ["#2b2622", "#3d342c"], "sky_strength": 0.4,
                      "areas": [{"name": "ceiling", "energy": 500, "size": 4, "color": "#ffd9a8", "azim": 0, "elev": 85, "dist": 3}]},
}

# Shot sizes: how much of the subject's height fills the frame, and where the camera aims.
SHOTS = {
    "extreme_wide": {"lens": 20, "frame": 6.0, "aim": 0.5},
    "wide": {"lens": 24, "frame": 3.0, "aim": 0.5},
    "full": {"lens": 35, "frame": 1.35, "aim": 0.52},
    "medium": {"lens": 50, "frame": 0.75, "aim": 0.72},
    "medium_close": {"lens": 60, "frame": 0.5, "aim": 0.8},
    "closeup": {"lens": 85, "frame": 0.32, "aim": 0.9},
    "extreme_closeup": {"lens": 100, "frame": 0.16, "aim": 0.92},
}
MOVES = ["static", "dolly_in", "dolly_out", "orbit", "crane_up", "crane_down", "truck", "follow", "handheld"]
CAMERAS = {
    "establishing": {"shot": "extreme_wide", "elev": 25, "move": "dolly_in", "amount": 0.15},
    "wide_static": {"shot": "wide", "elev": 10, "move": "static"},
    "hero_low": {"shot": "full", "elev": -12, "move": "dolly_in", "amount": 0.12, "lens": 24},
    "two_shot": {"shot": "full", "elev": 6, "move": "static"},
    "medium_talk": {"shot": "medium", "elev": 4, "move": "handheld", "amount": 0.4},
    "closeup_talk": {"shot": "closeup", "elev": 2, "move": "static"},
    "orbit_reveal": {"shot": "full", "elev": 12, "move": "orbit", "amount": 120},
    "crane_reveal": {"shot": "wide", "elev": 5, "move": "crane_up", "amount": 4.0},
    "follow_walk": {"shot": "full", "elev": 8, "move": "follow"},
    "top_down": {"shot": "wide", "elev": 89, "move": "static"},
}


def _world(scene, zenith, horizon, strength):
    world = bpy.data.worlds.new("Sky")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes["Background"]
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = -0.05
    mr.inputs["From Max"].default_value = 0.6
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs["A"].default_value = mats.lin(horizon)
    mix.inputs["B"].default_value = mats.lin(zenith)
    nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], mix.inputs["Factor"])
    nt.links.new(mix.outputs["Result"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = strength
    return world


def _dir(azim, elev):
    a, e = math.radians(azim), math.radians(elev)
    return Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))


def apply_lighting(scene, preset, target=(0, 0, 1), scale=1.0, hdri=None):
    """preset: a LIGHTING name or dict. azim 0 = in front of the subject (-Y)."""
    p = LIGHTING[preset] if isinstance(preset, str) else preset
    made = []
    if hdri:
        world = bpy.data.worlds.new("HDRI")
        scene.world = world
        world.use_nodes = True
        env = world.node_tree.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(hdri, check_existing=True)
        world.node_tree.links.new(env.outputs["Color"], world.node_tree.nodes["Background"].inputs["Color"])
    else:
        _world(scene, p["sky"][0], p["sky"][1], p.get("sky_strength", 1.0))
    if p.get("sun"):
        s = p["sun"]
        light = bpy.data.lights.new("Sun", "SUN")
        light.energy, light.color, light.angle = s["energy"], mats.lin(s["color"])[:3], math.radians(s.get("angle", 2))
        o = bpy.data.objects.new("Sun", light)
        o.rotation_euler = (-_dir(s["azim"], s["elev"])).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(o)
        made.append(o)
    t = Vector(target)
    for a in p.get("areas", []):
        light = bpy.data.lights.new(a["name"], "AREA")
        light.energy, light.size, light.color = a["energy"] * scale * scale, a["size"] * scale, mats.lin(a["color"])[:3]
        o = bpy.data.objects.new(a["name"], light)
        o.location = t + _dir(a["azim"], a["elev"]) * a["dist"] * scale
        o.rotation_euler = (t - o.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(o)
        made.append(o)
    scene.view_settings.view_transform = "AgX"
    return made


def _fov_v(lens, scene):
    # Blender fits the 36 mm sensor to the larger image side (sensor_fit AUTO).
    aspect = scene.render.resolution_x / scene.render.resolution_y
    sensor_v = 36.0 / aspect if aspect >= 1 else 36.0
    return 2 * math.atan((sensor_v / 2) / lens)


def shot(scene, name, preset, subject, height, frame_start, frame_end, azim=0.0, elev=None, move=None,
         amount=None, lens=None, offset=(0, 0, 0)):
    """Make a camera for a shot preset aimed at `subject` (object or point).

    azim: degrees around the subject, 0 = in front (-Y), 90 = from its left (+X).
    Returns the camera object (with keyframes for moving presets)."""
    c = dict(CAMERAS[preset]) if isinstance(preset, str) and preset in CAMERAS else {"shot": preset}
    s = SHOTS[c["shot"]]
    lens = lens or c.get("lens") or s["lens"]
    elev = c.get("elev", 5) if elev is None else elev
    move = move or c.get("move", "static")
    amount = c.get("amount", 0) if amount is None else amount
    cam = bpy.data.objects.new(name, bpy.data.cameras.new(name))
    cam.data.lens = lens
    cam.data.clip_end = 500
    scene.collection.objects.link(cam)
    aim = bpy.data.objects.new(f"{name}_aim", None)
    scene.collection.objects.link(aim)
    if isinstance(subject, bpy.types.Object):
        cl = aim.constraints.new("COPY_LOCATION")
        cl.target = subject
        cl.use_offset = True  # keep the aim height (delta_location) above the subject's origin
        aim.location = (0, 0, 0)
        aim.delta_location = Vector(offset) + Vector((0, 0, height * s["aim"]))
    else:
        aim.location = Vector(subject) + Vector(offset) + Vector((0, 0, height * s["aim"]))
    tc = cam.constraints.new("TRACK_TO")
    tc.target, tc.track_axis, tc.up_axis = aim, "TRACK_NEGATIVE_Z", "UP_Y"
    dist = (height * s["frame"] / 2) / math.tan(_fov_v(lens, scene) / 2)

    def place(az, el, d, f):
        v = _dir(az, el) * d
        if isinstance(subject, bpy.types.Object):
            # Follow cameras ride with the subject; others are placed from its start position.
            base = subject.matrix_world.translation if move != "follow" else Vector((0, 0, 0))
        else:
            base = Vector(subject)
        cam.location = base + Vector(offset) + Vector((0, 0, height * s["aim"])) + v
        cam.keyframe_insert("location", frame=f)

    if move == "follow" and isinstance(subject, bpy.types.Object):
        cl = cam.constraints.new("COPY_LOCATION")
        cl.target, cl.use_offset = subject, True
        cam.constraints.move(1, 0)
    if move in ("static", "follow", "handheld"):
        place(azim, elev, dist, frame_start)
    elif move in ("dolly_in", "dolly_out"):
        k = amount or 0.15
        a, b = (1 + k, 1 - k) if move == "dolly_in" else (1 - k, 1 + k)
        place(azim, elev, dist * a, frame_start)
        place(azim, elev, dist * b, frame_end)
    elif move == "orbit":
        place(azim, elev, dist, frame_start)
        place(azim + (amount or 90), elev, dist, frame_end)
        steps = 6
        for i in range(1, steps):
            place(azim + (amount or 90) * i / steps, elev, dist, frame_start + (frame_end - frame_start) * i // steps)
    elif move in ("crane_up", "crane_down"):
        k = amount or 3.0
        lo, hi = (elev, elev + 10 * k) if move == "crane_up" else (elev + 10 * k, elev)
        place(azim, lo, dist, frame_start)
        place(azim, hi, dist * 1.1, frame_end)
    elif move == "truck":
        place(azim - (amount or 20) / 2, elev, dist, frame_start)
        place(azim + (amount or 20) / 2, elev, dist, frame_end)
    if move == "handheld":
        cam.rotation_mode = "XYZ"
        cam.keyframe_insert("rotation_euler", frame=frame_start)
        act = cam.animation_data.action
        from .faces import _fcurves  # same helper for slotted actions
        for fc in _fcurves(act):
            if fc.data_path == "rotation_euler":
                n = fc.modifiers.new("NOISE")
                n.scale, n.strength, n.phase = 40, 0.012 * (amount or 0.5) * 2, 3.0 + fc.array_index
    return cam
