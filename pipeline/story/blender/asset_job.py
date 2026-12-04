"""One Blender entry point for the asset library (called by pipeline/story/assets.mjs
and showcase.mjs):

  blender -b --factory-startup --python-exit-code 1 --python asset_job.py -- job.json

job.action:
  "build"     build procedural library assets: {"games": [ids or "shared"], "only": [asset ids], "force": bool}
  "cast"      build cast members from character sheets: {"sheets": [{...sheet, "_sha256"}]}
  "showcase"  render a game profile's sample scene: {"game", "out_dir", "render": {...}, "frames": [s, e]?}
  "inspect"   describe a model file: {"path", "overrides"?}
  "import"    put a model file into the library: {"path", "id", "kind", "name", "games", "license",
              "attribution", "source", "tags", "overrides"?}
  "world"     import a world export through a profile and render a preview: {"game", "path", "out_png"}
  "animatic"  render storyboard scenes (engine/director.py): {"scenes", "out_dir", "render", "frame_step"?, "stills"?}
  "scene"     build ONE storyboard scene from its style template, run the visual
              checks (engine/qa.py), save it as scenes/<id>.blend and render its
              frames: {"scene", "out_dir", "render", "frame_step"?, "template"?,
              "force"?, "stills"?: [[name, frame]], "render_frames"?: true,
              "frame_range"?: [first, last] (only those frames, for Shorts)}

Prints one line "JOB_OK <json>" on success.
"""
import json
import os
import shutil
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import bpy  # noqa: E402

import voxel_kit as vk  # noqa: E402
from engine import adapters, importers, library, presets, shared, stage  # noqa: E402
from engine.ctx import Ctx  # noqa: E402

job = json.load(open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8"))
ctx = Ctx(job)
T0 = time.time()


def setup_render(scene, r):
    r = r or {}
    scene.render.resolution_x, scene.render.resolution_y = r.get("width", 1280), r.get("height", 720)
    scene.render.resolution_percentage = 100
    scene.render.fps = r.get("fps", 24)
    scene.render.image_settings.file_format = "PNG"
    dev = vk.setup_render(scene, r.get("engine", "eevee").lower(), r.get("samples", 16), r.get("threads"))
    scene.view_settings.view_transform = "AgX"
    return dev


def warm_gpu():
    """Background Blender initialises the GPU module on the first render; do a tiny one."""
    sc = bpy.context.scene
    x, y = sc.render.resolution_x, sc.render.resolution_y
    sc.render.resolution_x = sc.render.resolution_y = 16
    if not sc.camera:
        cam = bpy.data.objects.new("_warm", bpy.data.cameras.new("_warm"))
        sc.collection.objects.link(cam)
        sc.camera = cam
    sc.render.filepath = os.path.join(bpy.app.tempdir, "warm.png")
    bpy.ops.render.render(write_still=True)
    sc.render.resolution_x, sc.render.resolution_y = x, y


# ----------------------------------------------------------------- build
def do_build():
    groups = job.get("games") or ["shared", *adapters.discover()]
    only, force = set(job.get("only") or []), job.get("force", False)
    built, skipped = [], []
    for g in groups:
        mod = shared if g == "shared" else adapters.load(g)
        for rcp in mod.recipes(ctx):
            if only and rcp.id not in only:
                continue
            if library.exists(rcp.id) and not force and rcp.id not in only:
                skipped.append(rcp.id)
                continue
            ctx.fresh()
            rec = rcp.build(ctx)
            built.append({"id": rcp.id, "version": rec["version"]})
            print(f"built {rcp.id} v{rec['version']}", flush=True)
    return {"built": built, "skipped": len(skipped)}


# ----------------------------------------------------------------- cast
def _inputs(sheet):
    """Library assets a sheet uses, with their versions and file hashes (the lock)."""
    found = {}

    def walk(v):
        if isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, str) and "." in v and library.exists(v):
            r = library.record(v)
            found[v] = {"version": r["version"], "sha256": library.stable_hashes(r["files"])}
    walk({k: v for k, v in sheet.items() if not k.startswith("_")})
    return found


def turnaround(ch, path, size=(480, 720)):
    """Front, three-quarter, side and back views side by side in one PNG."""
    import numpy as np

    sc = bpy.context.scene
    setup_render(sc, {**(job.get("render") or {}), "width": size[0], "height": size[1]})
    presets.apply_lighting(sc, "studio", (0, 0, ch["height"] * 0.6))
    h = ch["height"]
    cam = presets.shot(sc, "cam_turn", "full", (0, 0, 0), h, 1, 1, azim=0, elev=6, lens=50)
    sc.camera = cam
    arm = ch.get("mover") or stage.mover_for(ch["armature"], bpy.context.scene.collection, "turn_root")
    temporary = arm is not ch["armature"] and not ch.get("mover")
    tiles = []
    for i, yaw in enumerate((0, -35, -90, 180)):
        arm.rotation_euler = (0, 0, yaw * 3.14159265 / 180)
        f = os.path.join(bpy.app.tempdir, f"turn_{i}.png")
        sc.render.filepath = f
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(f)
        tiles.append(np.array(img.pixels[:], dtype=np.float32).reshape(size[1], size[0], 4))
        bpy.data.images.remove(img)
    arm.rotation_euler = (0, 0, 0)
    if temporary:  # the saved model keeps its own hierarchy
        for o in list(arm.children):
            o.parent = None
        bpy.data.objects.remove(arm, do_unlink=True)
    sheet = np.hstack(tiles)
    out = bpy.data.images.new("turnaround", sheet.shape[1], sheet.shape[0], alpha=True)
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = path
    out.file_format = "PNG"
    out.save()
    return path


def do_cast():
    done = []
    for sheet in job["sheets"]:
        ctx.fresh()
        mod = adapters.load(sheet["game"])
        ch = mod.build_character(sheet, ctx)
        aid = f"cast.{sheet['id']}"
        d = library.asset_dir(aid)
        os.makedirs(d, exist_ok=True)
        warm_gpu()
        turnaround(ch, os.path.join(d, "turnaround.png"))
        inputs = _inputs(sheet)
        # A character built from credited assets carries their credit lines.
        credits = sorted({library.record(i).get("attribution") for i in inputs} - {None})
        rec = ctx.save_model(
            aid, ch["collection"], "character", sheet.get("name", sheet["id"]), [sheet["game"]],
            tags=["cast", *sheet.get("tags", [])],
            description=sheet.get("description", ""),
            extra={"rig": ch["rig_record"],
                   "attribution": sheet.get("attribution") or ("; ".join(credits) if credits else None),
                   "cast": {"sheet": sheet.get("_path"), "sheetSha256": sheet.get("_sha256"), "inputs": inputs},
                   **({"license": sheet["license"]} if sheet.get("license") else {})},
            more_files=[{"role": "preview", "path": "turnaround.png", "format": "png"}])
        done.append({"id": aid, "version": rec["version"]})
        print(f"cast {aid} v{rec['version']}", flush=True)
    return {"cast": done}


# ----------------------------------------------------------------- showcase
def do_showcase():
    ctx.fresh()
    sc = ctx.scene
    mod = adapters.load(job["game"])
    dev = setup_render(sc, job.get("render"))
    warm_gpu()
    info = mod.showcase(ctx) or {}
    fs, fe = job.get("frames") or [1, info.get("frames", 48)]
    out = job["out_dir"]
    os.makedirs(out, exist_ok=True)
    sc.frame_start, sc.frame_end = fs, fe
    sc.render.filepath = os.path.join(out, "f_")
    t = time.time()
    bpy.ops.render.render(animation=True)
    if job.get("save_blend"):
        bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, "scene.blend"), compress=True)
    return {**info, "rendered": [fs, fe], "renderSeconds": round(time.time() - t, 1), "device": vk.gpu_description(sc, dev),
            "fps": sc.render.fps}


# ----------------------------------------------------------------- inspect / import
def do_inspect():
    ctx.fresh()
    objs = importers.import_file(job["path"])
    info = importers.describe(objs)
    if job.get("overrides"):
        for a in info["armatures"]:
            arm = bpy.data.objects[a["name"]]
            m = importers.map_armature(arm, job["overrides"])
            a.update({"map": m["map"], "unmapped": m["unmapped"], "humanoid": m["humanoid"], "facing": m["facing"]})
    return info


def do_import():
    ctx.fresh()
    aid = job["id"]
    col = ctx.collection(aid)
    objs = importers.import_file(job["path"], col)
    info = importers.describe(objs)
    d = library.asset_dir(aid)
    os.makedirs(d, exist_ok=True)
    if job.get("source_dir"):  # multi-file formats (glTF + .bin + textures): keep the whole folder
        dst = os.path.join(d, "source")
        if os.path.exists(dst):
            shutil.rmtree(dst)
        shutil.copytree(job["source_dir"], dst)
        src_name = "source/" + os.path.relpath(job["path"], job["source_dir"]).replace("\\", "/")
    else:
        src_name = "source" + os.path.splitext(job["path"])[1].lower()
        if os.path.abspath(job["path"]) != os.path.abspath(os.path.join(d, src_name)):
            shutil.copyfile(job["path"], os.path.join(d, src_name))
    extra = {"source": job["source"], "attribution": job.get("attribution"), "import": info}
    arms = [a for a in info["armatures"]]
    if arms:
        a = arms[0]
        m = importers.map_armature(bpy.data.objects[a["name"]], job.get("overrides")) if job.get("overrides") else a
        extra["rig"] = {"skeleton": "canonical-humanoid" if m["humanoid"] else "custom", "type": "imported",
                        "bones": m["map"], "humanoid": m["humanoid"], "height": info["dimensions"][2],
                        "faceUnit": 0.0, "facing": m["facing"], "actions": info["actions"],
                        "overrides": job.get("overrides") or {}}
    for a in bpy.data.actions:
        a.use_fake_user = True  # keep embedded clips in model.blend
    rec = ctx.save_model(aid, col, job.get("kind", "model"), job.get("name", aid), job.get("games", ["*"]),
                         license_=job["license"], tags=job.get("tags", []), extra=extra,
                         description=job.get("description", ""),
                         more_files=[{"role": "source", "path": src_name, "format": src_name.split(".")[-1]}])
    return {"id": aid, "version": rec["version"], "info": info}


def do_world():
    """Import a world/map export through a profile's import_world() and render a preview still."""
    ctx.fresh()
    mod = adapters.load(job["game"])
    if not callable(getattr(mod, "import_world", None)):
        raise TypeError(f"profile {job['game']} has no import_world()")
    col = ctx.collection("world")
    objs = mod.import_world(job["path"], ctx, col)
    info = importers.describe(objs)
    sc = ctx.scene
    setup_render(sc, {**(job.get("render") or {}), "width": 1280, "height": 720})
    warm_gpu()
    from mathutils import Vector
    pts = [o.matrix_world @ Vector(c) for o in objs if o.type == "MESH" for c in o.bound_box]
    lo = Vector([min(p[i] for p in pts) for i in range(3)])
    hi = Vector([max(p[i] for p in pts) for i in range(3)])
    centre, size = (lo + hi) / 2, max((hi - lo).length, 1.0)
    presets.apply_lighting(sc, "day", tuple(centre), scale=max(1.0, size / 10))
    cam = presets.shot(sc, "cam_world", "wide", tuple(centre - Vector((0, 0, size * 0.1))), size / 3, 1, 1, azim=-35, elev=35, lens=30)
    cam.data.clip_end = size * 10
    sc.camera = cam
    sc.render.filepath = job["out_png"]
    bpy.ops.render.render(write_still=True)
    return {"objects": len(objs), "info": {k: info[k] for k in ("meshes", "triangles", "dimensions", "materials")}, "preview": job["out_png"]}


def do_animatic():
    """Render storyboard scenes (specs from storyboard/timing.mjs) with the director.
    job: {"scenes": [spec], "out_dir", "render": {...}, "frame_step": 2, "stills": {scene: [[name, frame]]}?}
    Full renders write <out_dir>/<scene>/f_####.png; stills write <out_dir>/stills/<name>.png."""
    from engine import director
    r = job["render"]
    aspect = r["width"] / r["height"]
    stills = job.get("stills")
    out = []
    for spec in job["scenes"]:
        if stills is not None and spec["id"] not in stills:
            continue
        ctx.fresh()
        sc = ctx.scene
        dev = setup_render(sc, r)
        warm_gpu()
        info, _chars, _qa = director.build_scene(ctx, spec, aspect)
        t = time.time()
        if stills is not None:
            d = os.path.join(job["out_dir"], "stills")
            os.makedirs(d, exist_ok=True)
            for name, f in stills[spec["id"]]:
                sc.frame_set(f)
                sc.render.filepath = os.path.join(d, f"{name}.png")
                bpy.ops.render.render(write_still=True)
        else:
            d = os.path.join(job["out_dir"], spec["id"])
            os.makedirs(d, exist_ok=True)
            sc.frame_step = job.get("frame_step", 2)
            sc.render.filepath = os.path.join(d, "f_")
            bpy.ops.render.render(animation=True)
        if job.get("save_blend"):
            bpy.ops.wm.save_as_mainfile(filepath=os.path.join(job["out_dir"], f"{spec['id']}.blend"), compress=True)
        out.append({**info, "id": spec["id"], "renderSeconds": round(time.time() - t, 1), "device": vk.gpu_description(sc, dev)})
        print(f"scene {spec['id']} rendered in {out[-1]['renderSeconds']}s", flush=True)
    return {"scenes": out}


def do_scene():
    """One scene, independently: a failed or changed scene is fixed and
    rendered again on its own (board.mjs keeps a manifest of the others)."""
    from engine import director, qa, world
    spec, r = job["scene"], job["render"]
    out = job["out_dir"]
    if job.get("template") and os.path.exists(job["template"]):
        world.from_template(job["template"])
        ctx.scene = bpy.context.scene
        ctx.scene.render.fps = ctx.fps
    else:
        ctx.fresh()
    sc = ctx.scene
    dev = setup_render(sc, r)
    warm_gpu()
    t0 = time.time()
    info, chars, qa_info = director.build_scene(ctx, spec, r["width"] / r["height"])
    build_s = round(time.time() - t0, 1)
    t1 = time.time()
    report = qa.check(sc, spec, chars, qa_info)
    report["seconds"] = round(time.time() - t1, 1)
    os.makedirs(os.path.join(out, "scenes"), exist_ok=True)
    with open(os.path.join(out, "scenes", f"{spec['id']}.qa.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    for m in report["errors"]:
        print(f"[qa] ERROR {m['message']}", flush=True)
    for m in report["warnings"]:
        print(f"[qa] warning {m['message']}", flush=True)
    blend = os.path.join(out, "scenes", f"{spec['id']}.blend")
    bpy.context.preferences.filepaths.save_version = 0  # no .blend1 backups next to each scene
    bpy.ops.wm.save_as_mainfile(filepath=blend, compress=True, copy=True)
    res = {**info, "id": spec["id"], "blend": blend, "buildSeconds": build_s, "device": vk.gpu_description(sc, dev),
           "qa": {"ok": report["ok"], "errors": len(report["errors"]), "warnings": len(report["warnings"])}}
    if not report["ok"] and not job.get("force"):
        res["rendered"] = False
        print(f"scene {spec['id']}: {len(report['errors'])} QA errors, not rendered (use --force to render anyway)", flush=True)
        return res
    t2 = time.time()
    stills = job.get("stills")
    if stills:
        d = os.path.join(out, "frames", "stills")
        os.makedirs(d, exist_ok=True)
        for name, f in stills:
            sc.frame_set(f)
            sc.render.filepath = os.path.join(d, f"{name}.png")
            bpy.ops.render.render(write_still=True)
    elif job.get("render_frames", True):
        d = os.path.join(out, "frames", spec["id"])
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d, exist_ok=True)
        sc.frame_step = job.get("frame_step", 1)
        if job.get("frame_range"):
            # Only part of the scene (a Short): the whole scene is built, so
            # everyone stands where the story put them at that moment.
            fs, fe = job["frame_range"]
            sc.frame_start, sc.frame_end = max(1, int(fs)), min(sc.frame_end, int(fe))
        sc.render.filepath = os.path.join(d, "f_")
        bpy.ops.render.render(animation=True)
    res["rendered"] = True
    res["renderSeconds"] = round(time.time() - t2, 1)
    print(f"scene {spec['id']} rendered in {res['renderSeconds']}s", flush=True)
    return res


ACTIONS = {"scene": do_scene, "animatic": do_animatic, "world": do_world, "build": do_build, "cast": do_cast, "showcase": do_showcase, "inspect": do_inspect, "import": do_import}
try:
    result = ACTIONS[job["action"]]()
except Exception:
    traceback.print_exc()
    sys.exit(1)
result["elapsed_s"] = round(time.time() - T0, 1)
print("JOB_OK " + json.dumps(result), flush=True)
