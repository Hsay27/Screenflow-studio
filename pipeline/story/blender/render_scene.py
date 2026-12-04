"""Render a short dialogue scene in an original voxel style, headless.

    blender -b --factory-startup --python render_scene.py -- <scene.json>

scene.json (written by pipeline/story/smoke_test.mjs):
  {
    "out_dir": "...frames dir...", "fps": 24, "width": 1280, "height": 720,
    "engine": "eevee" | "cycles", "samples": 32, "frame_range": [start, end] | null,
    "duration_s": 9.4, "hdri": "...hdr path..." | null, "seed": 7,
    "characters": [{"id": "max", "shirt": "#2e7dd7", "pants": "#30307a", "skin": "#c68863",
                    "hair": "#4a2f1b", "start": [-6, 0], "mark": [-1.3, 0]}],
    "lines": [{"speaker": "max", "start": 0.6, "end": 3.1,
               "cues": [{"start": 0.0, "value": "X"}, ...]}]    # cue times relative to line start
  }

Everything here is generated: no game assets are used. Mouth shapes follow
Rhubarb Lip Sync's A-H/X set. Camera cuts are timeline markers bound to
cameras. Frame n is rendered at time n / fps; the same scene.json gives the
same frames. Prints RENDER_OK <frames> <seconds> <device> at the end.
"""

import json
import math
import os
import random
import sys
import time

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import voxel_kit as vk  # noqa: E402

cfg = json.load(open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8"))
rng = random.Random(cfg.get("seed", 7))
FPS = cfg["fps"]


def frame_at(seconds: float) -> int:
    return int(round(seconds * FPS)) + 1


# ----------------------------------------------------------------- scene setup
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS
scene.render.resolution_x = cfg["width"]
scene.render.resolution_y = cfg["height"]
scene.render.resolution_percentage = 100
scene.frame_start = 1
scene.frame_end = frame_at(cfg["duration_s"])
if cfg.get("frame_range"):
    scene.frame_start, scene.frame_end = cfg["frame_range"]
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = cfg["out_dir"].rstrip("/\\") + "/f_"
device = vk.setup_render(scene, cfg.get("engine", "eevee"), cfg.get("samples", 32), cfg.get("threads"))

# ----------------------------------------------------------------- world
vk.sky_and_sun(scene, cfg.get("hdri"))
grass, dirt, wood, leaves, stone = (
    vk.material("grass", "#5aa13a", rng, 0.18),
    vk.material("dirt", "#7a5434", rng, 0.15),
    vk.material("wood", "#6b4a2b", rng, 0.2),
    vk.material("leaves", "#2f7d32", rng, 0.25),
    vk.material("stone", "#8a8a8a", rng, 0.15),
)
R = 14
ground, under = [], []
for x in range(-R, R + 1):
    for y in range(-R, R + 1):
        h = 0 if abs(x) < 7 and abs(y) < 5 else (1 if rng.random() < 0.25 else 0)
        ground.append((x, y, h))
        under.append((x, y, h - 1))
vk.blocks(scene, "grass", ground, grass)
vk.blocks(scene, "dirt", under, dirt)
trunks, canopy = [], []
for tx, ty in [(-9, 6), (8, 7), (10, -6), (-11, -4), (4, 11)]:
    for z in range(1, 5):
        trunks.append((tx, ty, z))
    for dx in range(-2, 3):
        for dy in range(-2, 3):
            for z in (5, 6):
                if abs(dx) + abs(dy) < 4:
                    canopy.append((tx + dx, ty + dy, z))
    canopy.append((tx, ty, 7))
vk.blocks(scene, "trunks", trunks, wood)
vk.blocks(scene, "canopy", canopy, leaves)
vk.blocks(scene, "rocks", [(3, 4, 1), (4, 4, 1), (-4, -3, 1)], stone)

# ----------------------------------------------------------------- characters
rigs = {c["id"]: vk.character(scene, c, rng) for c in cfg["characters"]}

# Walk in: each character walks from start to mark with a limb swing, then idles.
vk.interpolation("LINEAR")
walk_s = cfg.get("walk_s", 2.0)
for r in rigs.values():
    c, root = r["cfg"], r["root"]
    sx, sy = c["start"]
    mx, my = c["mark"]
    face = math.atan2(-(my - sy), -(mx - sx)) if (mx, my) != (sx, sy) else 0
    root.rotation_euler = (0, 0, face + math.pi / 2)
    vk.key(root, "location", 1, (sx, sy, 0))
    vk.key(root, "location", frame_at(walk_s), (mx, my, 0))
    vk.walk_cycle(r, 1, frame_at(walk_s), fps=FPS)
    # After the walk, turn to face the other character.
    other = next(o for o in rigs.values() if o is not r)["cfg"]["mark"] if len(rigs) > 1 else (mx, my - 1)
    turn = math.atan2(other[1] - my, other[0] - mx) + math.pi / 2
    vk.key(root, "rotation_euler", frame_at(walk_s), face + math.pi / 2, 2)
    vk.key(root, "rotation_euler", frame_at(walk_s + 0.3), turn, 2)

# Talking: head nods a little and the mouth follows the Rhubarb cues.
MOUTH = vk.MOUTH
vk.interpolation("CONSTANT")
for r in rigs.values():
    vk.key(r["mouth"], "scale", 1, (MOUTH["X"][0], 1, MOUTH["X"][1]))
for line in cfg["lines"]:
    r = rigs[line["speaker"]]
    for cue in line["cues"]:
        w, h = MOUTH.get(cue["value"], MOUTH["X"])
        vk.key(r["mouth"], "scale", frame_at(line["start"] + cue["start"]), (w, 1, h))
    vk.key(r["mouth"], "scale", frame_at(line["end"]) + 1, (MOUTH["X"][0], 1, MOUTH["X"][1]))
vk.interpolation("BEZIER")
for line in cfg["lines"]:
    n = rigs[line["speaker"]]["neck"]
    t = line["start"]
    vk.key(n, "rotation_euler", frame_at(t), 0, 0)
    while t + 0.5 < line["end"]:
        vk.key(n, "rotation_euler", frame_at(t + 0.25), math.radians(rng.uniform(4, 8)), 0)
        vk.key(n, "rotation_euler", frame_at(t + 0.5), 0, 0)
        t += 0.5

# ----------------------------------------------------------------- cameras
ids = list(rigs)
mark = {i: rigs[i]["cfg"]["mark"] for i in ids}
mid = [sum(m[0] for m in mark.values()) / len(mark), sum(m[1] for m in mark.values()) / len(mark)]
HEAD_Z = vk.HEAD_Z
wide = vk.camera(scene, "cam_wide", (mid[0] + 1.0, mid[1] - 7.5, 2.6), (mid[0], mid[1], 1.0), 30)
# Close-ups from the far side of the 180-degree line, over the listener's shoulder.
close = {}
for i in ids:
    mx, my = mark[i]
    ox, oy = next((mark[o] for o in ids if o != i), (mx, my - 3))
    d = math.hypot(mx - ox, my - oy) or 1
    ux, uy = (mx - ox) / d, (my - oy) / d  # listener -> speaker
    px_, py_ = -uy, ux
    if py_ > 0:  # every camera stays on one side of the line (negative y): the 180-degree rule
        px_, py_ = -px_, -py_
    # Over the listener's shoulder, a little above eye level.
    loc = (ox - ux * 0.9 + px_ * 0.75, oy - uy * 0.9 + py_ * 0.75, HEAD_Z + 0.12)
    close[i] = vk.camera(scene, f"cam_{i}", loc, (mx, my, HEAD_Z - 0.05), 55)

scene.camera = wide
scene.timeline_markers.new("wide", frame=1).camera = wide
for line in cfg["lines"]:
    m = scene.timeline_markers.new(f"cu_{line['speaker']}", frame=frame_at(line["start"]))
    m.camera = close[line["speaker"]]
scene.timeline_markers.new("wide_end", frame=frame_at(cfg["lines"][-1]["end"] + 0.25)).camera = wide

# ----------------------------------------------------------------- render
t0 = time.time()
bpy.ops.render.render(animation=True)
frames = scene.frame_end - scene.frame_start + 1
print(f"RENDER_OK {frames} {time.time() - t0:.1f} {vk.gpu_description(scene, device)}")
