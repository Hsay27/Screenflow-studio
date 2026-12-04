"""Fantasy / adventure profile: smooth low-poly heroes (knight with armour,
tabard and cape; mage with robe, hood and a glowing staff), original sword
and shield, a castle courtyard (walls with crenellations, towers, gate, well,
banners, training dummy), torch fire and magic sparkles. CC0 props from
Poly Haven (treasure chest, barrel, lantern, kite shield, rocks) are placed
when they are in the library.
"""
import math

from engine import geo, humanoid, library, mats, presets, stage, vfx
from engine.adapters import Recipe

GAME = ["fantasy"]
_M = {}


def mat(color, rough=0.7, metal=0.0, emit=0.0):
    key = (color, rough, metal, emit)
    try:
        if key in _M and _M[key].name:
            return _M[key]
    except ReferenceError:
        pass
    _M[key] = mats.flat(f"fan_{color.lstrip('#')}_{int(rough * 100)}_{int(metal * 10)}_{int(emit)}", color, rough, metal, emit)
    return _M[key]


HEROES = {
    "brann": {"height": 1.85, "build": "broad", "hair": "short", "class": "knight",
              "palette": {"skin": "#d9a27e", "top": "#8a8f96", "bottom": "#4a3b2c", "shoes": "#3a2a1c", "hands": "#5a4632",
                          "hair": "#6b3d1e", "eyes": "#2a3d5a"},
              "gear": {"tabard": "#2a4d9b", "emblem": "#e8c547", "cape": "#9b2a2a", "metal": "#b8bec6"}},
    "lyra": {"height": 1.7, "build": "slim", "hair": "long", "class": "mage",
             "palette": {"skin": "#f0c8a8", "top": "#4b2e83", "bottom": "#3a2366", "shoes": "#2b1a40", "hands": "#f0c8a8",
                         "hair": "#e8e0d0", "eyes": "#3a8a6a"},
             "gear": {"robe": "#4b2e83", "trim": "#e8c547", "hood": "#3a2366", "orb": "#7fd0ff"}},
}


def knight_outfit(gear):
    def outfit(J, spec, M, col):
        H, hh, tw, td = J["H"], J["head_h"], J["torso_w"], J["torso_d"]
        metal = mat(gear["metal"], 0.3, 0.9)
        out = [
            (geo.rounded_box("fan_plate", (tw * 1.08, td * 1.3, (J["neck"] - J["chest"]) * 1.25), (0, 0, (J["neck"] + J["chest"]) / 2 - 0.01 * H),
                             0.03, mat=metal, collection=col), "chest"),
            (geo.box("fan_tabard", (tw * 0.62, 0.01, (J["chest"] - J["knee"]) * 0.9), (0, -td * 0.68, (J["chest"] + J["knee"]) / 2 + 0.02 * H),
                     mat(gear["tabard"], 0.9), collection=col), "spine"),
            (geo.box("fan_emblem", (tw * 0.25, 0.012, tw * 0.25), (0, -td * 0.69, J["chest"] - 0.03 * H), mat(gear["emblem"], 0.5, 0.5),
                     collection=col), "spine"),
            (geo.box("fan_cape", (tw * 1.05, 0.015, (J["neck"] - J["knee"]) * 0.95), (0, td * 0.7, (J["neck"] + J["knee"]) / 2 - 0.02 * H),
                     mat(gear["cape"], 0.9), collection=col), "chest"),
            (geo.box("fan_belt", (tw * 1.0, td * 1.12, 0.035 * H), (0, 0, J["pelvis"] + 0.04 * H), mat("#3a2a1c", 0.6), collection=col), "hips"),
            # open-face helmet: dome + nose guard (face stays visible for expressions)
            (geo.sphere("fan_helm", hh * 0.55, (0, 0.01 * H, J["head"] + hh * 0.7), 20, 10, metal, scale=(1.0, 1.06, 0.75), collection=col), "head"),
            (geo.box("fan_nose", (hh * 0.08, hh * 0.06, hh * 0.32), (0, -hh * 0.47, J["head"] + hh * 0.66), metal, collection=col), "head"),
        ]
        for s, x in (("L", 1), ("R", -1)):
            out.append((geo.sphere(f"fan_pauldron{s}", J["limb"] * 1.1, (x * J["sx"] * 1.02, 0, J["shoulder"] + 0.01 * H), 14, 8, metal,
                                   scale=(1.15, 1.1, 0.8), collection=col), f"upper_arm.{s}"))
            out.append((geo.rounded_box(f"fan_greave{s}", (J["limb"] * 1.3, J["limb"] * 1.3, (J["knee"] - J["ankle"]) * 0.8),
                                        (x * J["hx"], 0, (J["knee"] + J["ankle"]) / 2 + 0.01 * H), 0.01, mat=metal, collection=col), f"shin.{s}"))
        return out
    return outfit


def mage_outfit(gear):
    def outfit(J, spec, M, col):
        H, hh, tw, td = J["H"], J["head_h"], J["torso_w"], J["torso_d"]
        robe, trim = mat(gear["robe"], 0.85), mat(gear["trim"], 0.4, 0.6)
        skirt_h = J["waist"] - J["ankle"] * 0.4
        out = [
            (geo.cylinder("fan_robe", tw * 0.95, skirt_h, (0, 0, J["ankle"] * 0.4 + skirt_h / 2), 16, robe, radius2=tw * 0.55, collection=col), "hips"),
            (geo.cylinder("fan_robe_trim", tw * 0.97, 0.03 * H, (0, 0, J["ankle"] * 0.4 + 0.015 * H), 16, trim, collection=col), "hips"),
            (geo.rounded_box("fan_robe_top", (tw * 1.05, td * 1.15, J["neck"] - J["waist"]), (0, 0, (J["neck"] + J["waist"]) / 2), 0.03, mat=robe,
                             collection=col), "chest"),
            (geo.box("fan_sash", (tw * 1.07, td * 1.18, 0.035 * H), (0, 0, J["waist"] + 0.02 * H), trim, collection=col), "spine"),
            (geo.sphere("fan_hood", hh * 0.58, (0, hh * 0.26, J["head"] + hh * 0.6), 20, 10, mat(gear["hood"], 0.9), scale=(1.0, 1.0, 1.0), collection=col),
             "head"),
            (geo.rounded_box("fan_hood_drape", (tw * 0.9, td * 0.5, hh * 0.6), (0, td * 0.45, J["neck"] + 0.01 * H), 0.03, mat=mat(gear["hood"], 0.9),
                             collection=col), "chest"),
        ]
        return out
    return outfit


def hero(prefix, spec, collection=None):
    fn = knight_outfit if spec["class"] == "knight" else mage_outfit
    return humanoid.build(prefix, spec, fn(spec["gear"]), collection)


# ----------------------------------------------------------------- weapons (original; built pointing -Y, grip at origin)
def sword(collection=None):
    steel, gold, leather = mat("#cfd6de", 0.25, 0.95), mat("#c9a227", 0.35, 0.9), mat("#5a3a22", 0.7)
    parts = [geo.box("sw_blade", (0.05, 0.85, 0.012), (0, -0.52, 0), steel, collection=collection),
             geo.cone("sw_tip", 0.035, 0.08, (0, 0, 0), 4, steel, collection=collection),
             geo.box("sw_guard", (0.22, 0.03, 0.03), (0, -0.09, 0), gold, collection=collection),
             geo.cylinder("sw_grip", 0.016, 0.14, (0, 0.0, 0), 8, leather, axis="Y", collection=collection),
             geo.sphere("sw_pommel", 0.026, (0, 0.085, 0), 10, 6, gold, collection=collection)]
    parts[1].rotation_euler = (math.radians(90), 0, 0)
    parts[1].location = (0, -0.98, 0)
    return geo.join(parts, "fan_sword")


def shield(collection=None, color="#2a4d9b", emblem="#e8c547"):
    parts = [geo.rounded_box("sh_face", (0.5, 0.05, 0.62), (0, 0, 0), 0.04, mat=mat(color, 0.6), collection=collection),
             geo.rounded_box("sh_rim", (0.54, 0.04, 0.66), (0, 0.012, 0), 0.04, mat=mat("#9aa1a9", 0.3, 0.9), collection=collection),
             geo.box("sh_cross_v", (0.08, 0.06, 0.5), (0, -0.01, 0), mat(emblem, 0.4, 0.6), collection=collection),
             geo.box("sh_cross_h", (0.38, 0.06, 0.08), (0, -0.01, 0.08), mat(emblem, 0.4, 0.6), collection=collection)]
    return geo.join(parts, "fan_shield")


def staff(collection=None):
    wood = mat("#6b4a2b", 0.8)
    parts = [geo.cylinder("st_pole", 0.018, 1.55, (0, 0, 0.35), 10, wood, collection=collection),
             geo.cylinder("st_cap", 0.035, 0.06, (0, 0, 1.12), 10, mat("#c9a227", 0.35, 0.9), collection=collection)]
    o = geo.join(parts, "fan_staff")
    return o


def potion(collection=None):
    parts = [geo.sphere("po_flask", 0.07, (0, 0, 0.07), 16, 8, mat("#d63a6a", 0.1, emit=1.5), collection=collection),
             geo.cylinder("po_neck", 0.022, 0.06, (0, 0, 0.16), 10, mat("#cfe8ff", 0.05), collection=collection),
             geo.cylinder("po_cork", 0.025, 0.03, (0, 0, 0.205), 8, mat("#8a6a44", 0.9), collection=collection)]
    return geo.join(parts, "fan_potion")


# ----------------------------------------------------------------- environment
def courtyard(collection, rng):
    stone = mats.pixel("fan_cobbles", "#8b847a", rng, 0.12, 32, 0.95)
    ground = geo.box("fan_ground", (40, 40, 0.2), (0, 0, -0.1), stone, collection=collection)
    for d in ground.data.uv_layers.active.data:
        d.uv = (d.uv[0] * 24, d.uv[1] * 24)
    wall_m = mats.pixel("fan_wallstone", "#a39a8c", rng, 0.1, 32, 0.95)
    walls = [((0, 10), 24, 0), ((-12, 0), 20, 90), ((12, 0), 20, 90)]
    for i, ((x, y), length, yaw) in enumerate(walls):
        parts = [geo.box(f"fan_wall{i}", (length, 1.2, 5), (0, 0, 2.5), wall_m, collection=collection)]
        n = int(length / 1.2)
        for k in range(n):
            if k % 2 == 0:
                parts.append(geo.box(f"fan_merlon{i}_{k}", (0.6, 1.2, 0.7), (-length / 2 + 0.3 + k * 1.2, 0, 5.35), wall_m, collection=collection))
        o = geo.join(parts, f"fan_wall{i}")
        o.location, o.rotation_euler = (x, y, 0), (0, 0, math.radians(yaw))
    for i, (x, y) in enumerate([(-12, 10), (12, 10)]):
        geo.cylinder(f"fan_tower{i}", 2.0, 8, (x, y, 4), 20, wall_m, collection=collection)
        geo.cone(f"fan_roof{i}", 2.4, 3.2, (x, y, 9.6), 20, mat("#3d4f7a", 0.7), collection=collection)
    # gate in the back wall
    geo.box("fan_gate", (3.2, 1.3, 3.6), (0, 10, 1.8), mat("#2a1d14", 0.9), collection=collection)
    for k in range(5):
        geo.box(f"fan_portcullis{k}", (0.08, 0.1, 3.4), (-1.2 + k * 0.6, 9.3, 1.9), mat("#3a3a3a", 0.5, 0.8), collection=collection)
    # banners
    for i, x in enumerate((-6, 6)):
        geo.box(f"fan_banner{i}", (1.4, 0.05, 2.6), (x, 9.35, 3.3), mat("#9b2a2a" if i else "#2a4d9b", 0.9), collection=collection)
        geo.box(f"fan_banner_emblem{i}", (0.5, 0.06, 0.5), (x, 9.32, 3.6), mat("#e8c547", 0.4, 0.6), collection=collection)
    # well
    geo.cylinder("fan_well", 0.9, 0.8, (-6, 3, 0.4), 20, wall_m, collection=collection)
    geo.cylinder("fan_well_water", 0.75, 0.05, (-6, 3, 0.62), 20, mat("#2b5d8a", 0.1), collection=collection)
    for sx in (-1, 1):
        geo.box(f"fan_well_post{sx}", (0.12, 0.12, 1.8), (-6 + sx * 0.8, 3, 1.2), mat("#6b4a2b", 0.8), collection=collection)
    roof = geo.box("fan_well_roof", (2.0, 1.6, 0.1), (-6, 3, 2.15), mat("#8c3b2b", 0.8), collection=collection)
    roof.rotation_euler = (0, math.radians(8), 0)
    # torch brackets on the back wall (fire is added by scenes)
    for i, x in enumerate((-3, 3)):
        geo.cylinder(f"fan_torch{i}", 0.04, 0.5, (x, 9.3, 2.6), 8, mat("#4a3020", 0.8), collection=collection)
    return ground


def training_dummy(collection=None):
    wood, sack = mat("#7a5634", 0.85), mat("#c8b38a", 0.95)
    parts = [geo.cylinder("dm_post", 0.06, 1.7, (0, 0, 0.85), 10, wood, collection=collection),
             geo.cylinder("dm_body", 0.2, 0.7, (0, 0, 1.15), 14, sack, collection=collection),
             geo.sphere("dm_head", 0.15, (0, 0, 1.68), 14, 8, sack, collection=collection),
             geo.cylinder("dm_arms", 0.04, 0.9, (0, 0, 1.35), 8, wood, axis="X", collection=collection),
             geo.cylinder("dm_base", 0.3, 0.08, (0, 0, 0.04), 14, wood, collection=collection)]
    return geo.join(parts, "fan_dummy")


# ----------------------------------------------------------------- recipes
def recipes(ctx):
    out = []

    def model(aid, kind, name, fn, tags, attach=None):
        def build(c):
            col = c.collection(aid)
            fn(col)
            return c.save_model(aid, col, kind, name, GAME, tags=tags, extra={"attach": attach} if attach else None)
        return Recipe(aid, kind, name, build, GAME)
    hand = {"grip": "origin", "points": "-Y", "hold": "hand.R"}
    out += [model("fantasy.weapon.sword", "weapon", "Knight's sword", sword, ["one-handed"], hand),
            model("fantasy.weapon.shield", "weapon", "Heater shield", shield, ["off-hand"], {"grip": "origin", "hold": "forearm.L"}),
            model("fantasy.tool.staff", "tool", "Mage staff", staff, ["two-handed", "magic"], {"grip": "origin", "points": "+Z", "hold": "hand.R"}),
            model("fantasy.prop.potion", "prop", "Potion", potion, ["loot", "glow"]),
            model("fantasy.prop.training-dummy", "prop", "Training dummy", training_dummy, ["target"])]

    def env_build(c):
        col = c.collection("fantasy.env.courtyard")
        courtyard(col, c.rng)
        return c.save_model("fantasy.env.courtyard", col, "environment", "Castle courtyard", GAME, tags=["castle", "outdoor"])
    out.append(Recipe("fantasy.env.courtyard", "environment", "courtyard", env_build, GAME))
    return out


def rig_record(ch, kind):
    from engine import faces
    return {"skeleton": "canonical-humanoid", "type": kind, "bones": ch["bone_map"], "faceBones": faces.FACE_BONES,
            "height": ch["height"], "faceUnit": ch["face_unit"], "facing": 0.0}


def build_character(sheet, ctx):
    col = ctx.collection(f"cast.{sheet['id']}")
    spec = {**HEROES.get(sheet.get("look", sheet["id"]), HEROES["brann"]), **(sheet.get("overrides") or {})}
    ch = hero(f"cast_{sheet['id']}", spec, col)
    ch["collection"] = col
    ch["rig_record"] = rig_record(ch, spec["class"])
    return ch


def _first(col):
    return next(o for o in col.objects if o.parent is None)


# ----------------------------------------------------------------- showcase
def showcase(ctx):
    sc = ctx.scene
    library.append("fantasy.env.courtyard")
    brann = stage.cast("cast.brann")
    lyra = stage.cast("cast.lyra")
    F = 144
    HITS = [58, 82]
    dummy = _first(library.append("fantasy.prop.training-dummy"))
    dummy.location = (1.4, 0.4, 0)
    # Brann walks up to the dummy and strikes it twice.
    stage.place(brann, (-4.5, -1.2, 0), 90)
    stage.walk_path(brann, [(-4.5, -1.2), (-1.5, -0.4), (0.55, 0.25)], 1, 40)
    stage.turn_to(brann, 75, 40, 6)
    stage.play(brann, [("walk", 1, 42), ("idle", 40, F + 1), ("swing", HITS[0] - 10, HITS[0] + 14, 1), ("swing", HITS[1] - 10, HITS[1] + 14, 1),
                       ("cheer", 112, F + 1, 1, 6)], 1, F)
    stage.hold(brann, _first(library.append("fantasy.weapon.sword")), "hand.R", 2, pitch_deg=65)
    stage.hold(brann, _first(library.append("fantasy.weapon.shield")), "forearm.L", 2, offset=(0.09, -0.04, 0))
    for f in HITS:
        dummy.keyframe_insert("rotation_euler", frame=f)
        dummy.rotation_euler = (math.radians(9), math.radians(-6), 0)
        dummy.keyframe_insert("rotation_euler", frame=f + 3)
        dummy.rotation_euler = (math.radians(-4), math.radians(3), 0)
        dummy.keyframe_insert("rotation_euler", frame=f + 8)
        dummy.rotation_euler = (0, 0, 0)
        dummy.keyframe_insert("rotation_euler", frame=f + 14)
        vfx.dust_burst(sc, (1.3, 0.3, 1.2), f + 1, ctx.rng, count=10, size=0.04, color="#c8b38a")
    stage.expression(brann, "angry", 44)
    stage.expression(brann, "happy", 108)
    # Lyra stands by the treasure chest, thinks, then casts a sparkle spell on it.
    stage.place(lyra, (3.2, -0.6, 0), -37)
    staff_o = _first(library.append("fantasy.tool.staff"))
    stage.play(lyra, [("idle", 1, F + 1), ("think", 10, 58, 1), ("point", 92, 128, 1), ("talk", 128, F + 1, 1)], 1, F)
    stage.hold(lyra, staff_o, "hand.L", 2, pitch_deg=0)
    vfx.glow_orb(sc, (0, 0, 0), 1, F, radius=0.06, color="#7fd0ff", light_w=25, parent=None)
    orb = sc.objects["glow_orb"]
    orb.parent = staff_o
    orb.location = (0, 0, 1.2)
    stage.place_asset("fantasy.prop.treasure-chest", (2.45, -1.6, 0), 150, 0.8)
    vfx.sparkles(sc, (2.45, -1.6, 0.45), 100, F, ctx.rng, count=30, radius=0.5, color="#ffe48a")
    stage.expression(lyra, "thinking", 10)
    stage.expression(lyra, "smug", 96)
    stage.expression(lyra, "happy", 120)
    stage.blinks(brann, 1, F, ctx.rng)
    stage.blinks(lyra, 1, F, ctx.rng)
    # Torches on the back wall, CC0 props around the yard.
    for x in (-3, 3):
        vfx.fire(sc, (x, 9.3, 2.85), 1, F, ctx.rng, scale=0.5)
    stage.place_asset("fantasy.prop.barrel", (-3.2, 3.8, 0), 20)
    stage.place_asset("fantasy.prop.barrel", (-2.5, 4.4, 0), 70)
    stage.place_asset("fantasy.prop.lantern", (-2.85, 4.1, 0.82), 0)
    stage.place_asset("fantasy.prop.kite-shield", (5.5, 4.5, 0), -40)
    stage.place_asset("shared.prop.mossy-rocks", (-7.5, -2.5, 0), 30)
    pot = _first(library.append("fantasy.prop.potion"))
    pot.location = (-5.7, 2.4, 0.84)
    presets.apply_lighting(sc, "day", (0, 0, 1))
    cam = presets.shot(sc, "cam_main", "wide", (1.0, -0.3, 0), 1.8, 1, F, azim=-18, elev=11, move="orbit", amount=22, lens=36)
    sc.camera = cam
    steps = [["shared.sfx.footstep-stone", f] for f in range(5, 40, 9)]
    return {"frames": F, "audio": {"music": "shared.music.adventure-loop",
                                   "sfx": steps + [["shared.sfx.whoosh", f - 4] for f in HITS] + [["shared.sfx.impact", f] for f in HITS]
                                   + [["shared.sfx.magic", 98], ["shared.sfx.chime", 118]]},
            "credits": ["fantasy.prop.treasure-chest", "fantasy.prop.barrel", "fantasy.prop.lantern", "fantasy.prop.kite-shield",
                        "shared.prop.mossy-rocks"]}
