"""A short, fully generated animation: one blocky character walks a curved path
through a voxel valley while the camera dollies alongside, cranes up and
orbits. Proves the headless render path (no manual Blender interaction).

    blender -b --factory-startup --python demo_scene.py -- <demo.json>

demo.json (written by pipeline/story/demo.mjs):
  {"out_dir": "...", "fps": 24, "width": 1280, "height": 720, "seconds": 8,
   "engine": "eevee" | "cycles", "samples": 16, "threads": 14, "seed": 11,
   "hdri": "...hdr..." | null, "frame_range": [a, b] | null}

Prints DEMO_OK <frames> <seconds> <device> on success. Everything is generated;
no game assets are used.
"""
import json
import math
import os
import random
import sys
import time

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import voxel_kit as vk  # noqa: E402

cfg = json.load(open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8"))
rng = random.Random(cfg.get("seed", 11))
FPS = cfg["fps"]
SECONDS = cfg.get("seconds", 8)


def frame_at(s):
    return int(round(s * FPS)) + 1


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS
scene.render.resolution_x, scene.render.resolution_y = cfg["width"], cfg["height"]
scene.render.resolution_percentage = 100
scene.frame_start, scene.frame_end = 1, frame_at(SECONDS) - 1
if cfg.get("frame_range"):
    scene.frame_start, scene.frame_end = cfg["frame_range"]
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = cfg["out_dir"].rstrip("/\\") + "/f_"
device = vk.setup_render(scene, cfg.get("engine", "eevee"), cfg.get("samples", 16), cfg.get("threads"))

# ----------------------------------------------------------------- lighting
vk.sky_and_sun(scene, cfg.get("hdri"), sun_energy=3.2, sun_rot=(55, 0, -40))
fill = bpy.data.lights.new("Fill", "AREA")  # soft cool fill from the shadow side
fill.energy, fill.size, fill.color = 400, 6, (0.75, 0.85, 1.0)
fill_o = bpy.data.objects.new("Fill", fill)
fill_o.location = (-6, -10, 7)
fill_o.rotation_euler = (math.radians(60), 0, math.radians(-30))
scene.collection.objects.link(fill_o)

# ----------------------------------------------------------------- environment
M = {k: vk.material(k, c, rng, n) for k, c, n in (
    ("grass", "#5aa13a", 0.18), ("dirt", "#7a5434", 0.15), ("path", "#b59a6a", 0.12),
    ("wood", "#6b4a2b", 0.2), ("leaves", "#2f7d32", 0.25), ("stone", "#8a8a8a", 0.15),
    ("planks", "#a3784a", 0.12), ("roof", "#7a2f2a", 0.12))}
M["water"] = vk.material("water", "#2f6fd0")
M["water"].node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.05
M["lamp"] = vk.material("lamp", "#ffd27a", emission=0.8)


def waypoint_path(points, n):
    """Catmull-Rom through points, n samples, returned as Vectors."""
    P = [Vector(p) for p in points]
    P = [P[0] * 2 - P[1]] + P + [P[-1] * 2 - P[-2]]
    out = []
    for k in range(n):
        t = k / (n - 1) * (len(P) - 3)
        i = min(int(t), len(P) - 4)
        u = t - i
        p0, p1, p2, p3 = P[i:i + 4]
        out.append(0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u
                          + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3))
    return out


WAY = [(-11, -3), (-6, -1.5), (-1, -2.5), (2.5, 0), (6, 2.5)]  # ends a few blocks short of the cabin door
walk = waypoint_path([(x, y, 0) for x, y in WAY], 200)
on_path = {(round(p.x), round(p.y)) for p in walk}

R = 16
ground, under, path_cells, water = [], [], [], []
for x in range(-R, R + 1):
    for y in range(-R // 2 - 4, R + 1):
        pond = (x - 2) ** 2 / 9 + (y + 7) ** 2 / 4 < 1
        hill = max(0, int(2.2 - math.hypot(x + 8, y - 8) / 2.5)) + max(0, int(1.6 - math.hypot(x - 3, y - 13) / 3))
        h = 0 if (x, y) in on_path or abs(y) < 4 else hill
        if pond:
            water.append((x, y, -0.15))
            under.append((x, y, -1))
            continue
        (path_cells if (x, y) in on_path else ground).append((x, y, h))
        under.append((x, y, h - 1))
vk.blocks(scene, "grass", ground, M["grass"])
vk.blocks(scene, "dirt", under, M["dirt"])
vk.blocks(scene, "path", path_cells, M["path"])
vk.blocks(scene, "water", water, M["water"])

trunks, canopy = [], []
for tx, ty in [(-12, 5), (-7, 7), (-2, 9), (9, -5), (15, 3), (-13, -7), (5, 10), (14, -1)]:
    th = rng.randint(3, 5)
    trunks += [(tx, ty, z) for z in range(1, th + 1)]
    canopy += [(tx + dx, ty + dy, z) for dx in range(-2, 3) for dy in range(-2, 3)
               for z in (th + 1, th + 2) if abs(dx) + abs(dy) < 4]
    canopy.append((tx, ty, th + 3))
vk.blocks(scene, "trunks", trunks, M["wood"])
vk.blocks(scene, "canopy", canopy, M["leaves"])
vk.blocks(scene, "rocks", [(-4, 3, 1), (-3, 3, 1), (7, -1, 1), (0, 4, 1), (1, 4, 1), (1, 4, 2)], M["stone"])  # clear of the camera track (y < -3)

# A small cabin at the end of the path (doorway facing the walker).
cx, cy = 11, 8
walls = [(cx + dx, cy + dy, z) for dx in range(-2, 3) for dy in range(-2, 3) for z in (1, 2, 3)
         if (abs(dx) == 2 or abs(dy) == 2) and not (dy == -2 and dx == 0 and z < 3)
         and not (abs(dx) == 2 and dy == 0 and z == 2)]
roof = [(cx + dx, cy + dy, 4 + (2 - abs(dy))) for dx in range(-3, 4) for dy in range(-3, 4) if abs(dy) <= 2] + \
       [(cx + dx, cy + dy, 4 + (2 - abs(dy)) - 1) for dx in range(-3, 4) for dy in (-3, 3)]
vk.blocks(scene, "cabin", walls, M["planks"])
vk.blocks(scene, "roof", roof, M["roof"])
vk.blocks(scene, "lamp_post", [(cx + 3, cy - 3, 1), (cx + 3, cy - 3, 2)], M["wood"])
lamp = vk.blocks(scene, "lamp", [(cx + 3, cy - 3, 3)], M["lamp"])
glow = bpy.data.lights.new("LampGlow", "POINT")
glow.energy, glow.color, glow.shadow_soft_size = 120, (1.0, 0.8, 0.45), 0.3
glow_o = bpy.data.objects.new("LampGlow", glow)
glow_o.location = (cx + 3, cy - 3.8, 2.5)
scene.collection.objects.link(glow_o)

# ----------------------------------------------------------------- character
hero = vk.character(scene, {"id": "hero", "skin": "#c68863", "shirt": "#e0a030", "pants": "#3a4a8a",
                            "hair": "#2b1c10", "start": WAY[0]}, rng)
root = hero["root"]
WALK_END = SECONDS - 2.2  # walk, then stop and wave while the camera orbits
vk.interpolation("LINEAR")
samples = 40
heading_prev = None
for k in range(samples + 1):
    u = k / samples
    i = min(int(u * (len(walk) - 1)), len(walk) - 2)
    p, q = walk[i], walk[i + 1]
    f = 1 + round(u * WALK_END * FPS)
    vk.key(root, "location", f, (p.x, p.y, 0))
    heading = math.atan2(q.y - p.y, q.x - p.x) + math.pi / 2  # character faces -Y locally
    if heading_prev is not None:  # unwrap so the turn never spins the long way
        while heading - heading_prev > math.pi:
            heading -= 2 * math.pi
        while heading - heading_prev < -math.pi:
            heading += 2 * math.pi
    heading_prev = heading
    vk.key(root, "rotation_euler", f, heading, 2)
f_stop = frame_at(WALK_END)
vk.walk_cycle(hero, 1, f_stop, steps_per_s=2.2, fps=FPS)
# Bob the hips with each step.
for k in range(int(WALK_END * 4.4) + 1):
    vk.key(hero["hips"], "location", 1 + round(k * FPS / 4.4), 12 * vk.PX + (0.04 if k % 2 else 0), 2)
vk.key(hero["hips"], "location", f_stop, 12 * vk.PX, 2)
# Turn toward the camera's orbit side and wave.
vk.interpolation("BEZIER")
vk.key(root, "rotation_euler", f_stop, heading_prev, 2)
vk.key(root, "rotation_euler", f_stop + 8, heading_prev - math.radians(70), 2)
arm = hero["limbs"]["armR"]
vk.key(arm, "rotation_euler", f_stop + 4, 0, 1)
for j, a in enumerate([150, 120, 150, 120, 150, 0]):
    vk.key(arm, "rotation_euler", f_stop + 10 + j * 6, math.radians(a), 1)
vk.key(hero["neck"], "rotation_euler", f_stop + 6, math.radians(-8), 0)

# ----------------------------------------------------------------- moving camera
# The camera aims at a point that follows the character's chest, so framing
# stays locked while the camera itself travels: dolly alongside -> crane up
# -> half orbit around the final position.
aim = vk.empty(scene, "cam_aim")  # follows by constraint, so it ignores the root's rotation
cl = aim.constraints.new("COPY_LOCATION")
cl.target = root
off = aim.constraints.new("LIMIT_LOCATION")  # keep its height fixed at chest level
off.use_min_z = off.use_max_z = True
off.min_z = off.max_z = 1.1
cam = vk.camera(scene, "cam_move", (0, 0, 0), aim, 32)
cam.data.dof.use_dof = True
cam.data.dof.focus_object = aim
cam.data.dof.aperture_fstop = 4.0
end = walk[-1]
vk.interpolation("BEZIER")
n = 24
for k in range(n + 1):
    t = k / n * WALK_END
    u = t / WALK_END
    i = min(int(u * (len(walk) - 1)), len(walk) - 1)
    p = walk[i]
    side = 5.5 - 1.5 * u  # dolly in a little
    height = 1.4 + 2.6 * u ** 2  # crane up toward the end of the walk
    vk.key(cam, "location", frame_at(t), (p.x - 1.5 + 2.0 * u, p.y - side, height))
orbit_start = math.atan2((walk[-1].y - 4.0) - end.y, walk[-1].x + 0.5 - end.x)
steps = 12
for k in range(1, steps + 1):
    t = WALK_END + k / steps * (SECONDS - WALK_END)
    a = orbit_start - math.radians(110) * k / steps
    r = 4.0 + 1.6 * k / steps  # pull back while circling: reveals the cabin
    vk.key(cam, "location", frame_at(t), (end.x + r * math.cos(a), end.y + r * math.sin(a), 4.0 - 1.6 * k / steps))
scene.camera = cam

# ----------------------------------------------------------------- render
t0 = time.time()
bpy.ops.render.render(animation=True)
frames = scene.frame_end - scene.frame_start + 1
print(f"DEMO_OK {frames} {time.time() - t0:.1f} {vk.gpu_description(scene, device)}")
