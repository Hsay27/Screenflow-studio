"""Library assets every game profile shares, saved as versioned JSON data:
animation clips, lighting and camera presets, expressions and mouth shapes,
VFX parameters. Audio (shared.sfx.*, shared.music.*) is made by the Node CLI
with FFmpeg, not here."""
import os

from . import clips, faces, library, presets, vfx, world
from .adapters import Recipe

ALL_GAMES = ["*"]


def recipes(ctx):
    out = []

    def data(aid, kind, name, payload, tags, description=""):
        def build(c):
            return c.save_data(aid, kind, name, ALL_GAMES, payload, tags=tags, description=description)
        return Recipe(aid, kind, name, build, ALL_GAMES, tags)

    for cid in clips.ALL:
        out.append(data(f"shared.anim.{cid}", "animation", f"Clip: {cid}", clips.get(cid), ["canonical-humanoid", "clip"],
                        "Animation clip on the canonical humanoid skeleton (degrees, character frame)."))
    for k, v in presets.LIGHTING.items():
        out.append(data(f"shared.lighting.{k}", "lighting", f"Lighting: {k}", v, ["lighting"]))
    for k, v in presets.CAMERAS.items():
        out.append(data(f"shared.camera.{k}", "camera", f"Camera: {k}", {**v, "shotSizes": presets.SHOTS}, ["camera"]))
    out.append(data("shared.face.expressions", "expression", "Facial expressions", faces.EXPRESSIONS, ["face"],
                    "Expression poses for the face bones, in face pixels (head height / 8)."))
    out.append(data("shared.face.visemes", "viseme", "Mouth shapes (Rhubarb A-H, X)", faces.VISEMES, ["face", "lipsync"],
                    "Mouth width/height per Rhubarb Lip Sync shape, in face pixels."))
    for k, v in vfx.VFX.items():
        out.append(data(f"shared.vfx.{k}", "vfx", f"VFX: {k}", v, ["vfx"]))
    for k in world.STYLES:
        out.append(template_recipe(k))
    out.append(Recipe("shared.actions.canonical", "animation", "actions", build_actions, ALL_GAMES, ["clip", "actions"]))
    return out


def template_recipe(style):
    aid = f"shared.template.{style}"

    def build(c):
        path = os.path.join(library.asset_dir(aid), "template.blend")
        world.build_template(style, path)
        return c.write_record(aid, "template", f"Scene template: {style}", ALL_GAMES,
                              [{"role": "blend", "path": "template.blend", "format": "blend"}], None,
                              ["template", "scene", style], {"style": world.STYLES[style]},
                              f"Scene every {style} storyboard scene starts from: render settings, colour management, "
                              "sky and sun with named nodes for time of day, EEVEE shadows and volumes.")
    return Recipe(aid, "template", style, build, ALL_GAMES, ["template"])


def build_actions(c):
    """Every clip baked as a Blender Action on the canonical mannequin, marked as
    assets (Blender's Asset Browser shows them). For people working in Blender
    and for rigs that follow the canonical skeleton; the story engine itself
    retargets the clip data to each rig (retarget.py) with IK on top."""
    import bpy

    from . import humanoid, retarget
    aid = "shared.actions.canonical"
    col = c.collection(aid)
    spec = {"height": 1.75, "build": "average", "hair": "none", "rounding": 0.4,
            "palette": {"skin": "#d9d4cc", "top": "#d9d4cc", "bottom": "#c9c3b9", "shoes": "#8a857c", "hands": "#d9d4cc",
                        "eyes": "#2a2a2a", "hair": "#8a857c"}}
    ch = humanoid.build("sf_actions_mq", spec, None, col)
    arm = ch["armature"]
    drv = retarget.Driver(arm, ch["bone_map"], 0.0)
    arm.animation_data_create()
    acts = []
    for cid in clips.ALL:
        clip = clips.get(cid)
        act = bpy.data.actions.new(cid)
        arm.animation_data.action = act
        drv.prev_q = {}
        n = clip["frames"]
        drv.bake([{"clip": clip, "start": 1, "end": n + 2, "layer": 0, "fade": 0}], 1, n + 1)
        act.use_fake_user = True
        act["sf_clip"] = cid
        act["sf_meta"] = str(clips.info(cid))
        try:
            act.asset_mark()
            act.asset_data.description = f"ScreenFlow clip {cid} ({n} frames{', loop' if clip['loop'] else ''})"
            for tag in ("screenflow", clip.get("layer", "base")):
                act.asset_data.tags.new(tag)
        except (AttributeError, RuntimeError):
            pass
        acts.append(act)
    arm.animation_data.action = None
    d = library.asset_dir(aid)
    os.makedirs(d, exist_ok=True)
    col.name = aid
    bpy.data.libraries.write(os.path.join(d, "actions.blend"), {col, *acts}, fake_user=True, compress=True)
    return c.write_record(aid, "animation", "Clip library as Blender Actions", ALL_GAMES,
                          [{"role": "blend", "path": "actions.blend", "format": "blend"}], None, ["clip", "actions", "asset-browser"],
                          {"actions": sorted(clips.ALL)},
                          "All canonical clips baked on the mannequin as asset-marked Blender Actions.")
