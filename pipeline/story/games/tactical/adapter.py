"""Stylized tactical-shooter profile: smooth low-poly operators (helmet,
vest, backpack, knee pads), original stylized rifle and pistol, a training
compound (containers, sandbags, concrete walls, pop-up targets) and neon
dusk lighting. Real-world CC0 props from Poly Haven are placed when they are
in the library (pnpm story:assets fetch).

All characters and weapons are original designs, not copies of any game's.
"""
import math

from engine import geo, humanoid, library, mats, presets, stage, vfx
from engine.adapters import Recipe

GAME = ["tactical"]
_M = {}


def mat(color, rough=0.6, metal=0.0, emit=0.0):
    key = (color, rough, metal, emit)
    try:
        if key in _M and _M[key].name:
            return _M[key]
    except ReferenceError:
        pass
    _M[key] = mats.flat(f"tac_{color.lstrip('#')}_{int(rough * 100)}_{int(metal * 10)}_{int(emit)}", color, rough, metal, emit)
    return _M[key]


# ----------------------------------------------------------------- operators
OPERATORS = {
    "vega": {"height": 1.82, "build": "broad", "hair": "none",
             "palette": {"skin": "#b07a55", "top": "#55603f", "bottom": "#3f4632", "shoes": "#2a2622", "hands": "#2b2b2b",
                         "hair": "#1b1410", "eyes": "#2a1c12"},
             "gear": {"helmet": "#5d6848", "vest": "#3a4130", "accent": "#ff7a1a", "pack": "#4a523a", "visor": None}},
    "kato": {"height": 1.72, "build": "slim", "hair": "short",
             "palette": {"skin": "#e2b895", "top": "#2c3a55", "bottom": "#232c40", "shoes": "#1e1e22", "hands": "#1e1e22",
                         "hair": "#141414", "eyes": "#1e2a3a"},
             "gear": {"helmet": None, "cap": "#1f2a3d", "vest": "#1f2a3d", "accent": "#2ee6d6", "pack": None, "visor": "#2ee6d6"}},
}


def outfit_fn(gear):
    def outfit(J, spec, M, col):
        H, hh = J["H"], J["head_h"]
        out = []
        acc = mat(gear["accent"], 0.4, emit=2.0)
        if gear.get("helmet"):
            hm = geo.sphere("tac_helmet", hh * 0.56, (0, 0.01 * H, J["head"] + hh * 0.66), 20, 10, mat(gear["helmet"], 0.7),
                            scale=(1.0, 1.08, 0.72), collection=col)
            out.append((hm, "head"))
            out.append((geo.rounded_box("tac_helmet_rim", (hh * 1.1, hh * 1.12, hh * 0.08), (0, 0.01 * H, J["head"] + hh * 0.6), 0.01,
                                        mat=mat(gear["helmet"], 0.7), collection=col), "head"))
            out.append((geo.box("tac_helmet_stripe", (hh * 0.1, hh * 0.9, hh * 0.04), (0, 0.01 * H, J["head"] + hh * 1.06), acc, collection=col), "head"))
        if gear.get("cap"):
            out.append((geo.rounded_box("tac_cap", (hh * 0.9, hh * 0.92, hh * 0.3), (0, 0.01 * H, J["head"] + hh * 0.95), 0.02,
                                        mat=mat(gear["cap"], 0.8), collection=col), "head"))
            out.append((geo.box("tac_cap_brim", (hh * 0.7, hh * 0.4, hh * 0.04), (0, -hh * 0.55, J["head"] + hh * 0.84), mat(gear["cap"], 0.8),
                                collection=col), "head"))
        if gear.get("visor"):
            out.append((geo.box("tac_visor", (hh * 0.84, hh * 0.05, hh * 0.09), (0, -hh * 0.45, J["head"] + hh * 0.72),
                                mat(gear["visor"], 0.2, emit=4.0), collection=col), "head"))
        vw, vd = J["torso_w"] * 1.1, J["torso_d"] * 1.45
        out.append((geo.rounded_box("tac_vest", (vw, vd, (J["neck"] - J["waist"]) * 0.92), (0, 0, (J["neck"] + J["waist"]) / 2 - 0.01 * H),
                                    0.02, mat=mat(gear["vest"], 0.85), collection=col), "chest"))
        for i, x in enumerate((-0.32, 0, 0.32)):
            out.append((geo.rounded_box(f"tac_pouch{i}", (vw * 0.26, 0.05 * H * 0.5, 0.07 * H), (x * vw, -vd / 2 - 0.012 * H, J["waist"] + 0.06 * H),
                                        0.01, mat=mat(gear["vest"], 0.9), collection=col), "spine"))
        out.append((geo.box("tac_vest_tag", (vw * 0.3, 0.004, 0.025 * H), (vw * 0.18, -vd / 2 - 0.002, J["chest"] + 0.05 * H), acc, collection=col), "chest"))
        if gear.get("pack"):
            out.append((geo.rounded_box("tac_pack", (vw * 0.8, 0.12 * H * 0.6, (J["neck"] - J["waist"]) * 0.7),
                                        (0, vd / 2 + 0.035 * H, J["chest"] - 0.01 * H), 0.03, mat=mat(gear["pack"], 0.9), collection=col), "chest"))
        out.append((geo.box("tac_belt", (J["torso_w"] * 0.98, J["torso_d"] * 1.05, 0.035 * H), (0, 0, J["pelvis"] + 0.035 * H), mat("#26231f", 0.7),
                            collection=col), "hips"))
        for s, x in (("L", 1), ("R", -1)):
            out.append((geo.rounded_box(f"tac_knee{s}", (J["limb"] * 1.35, J["limb"] * 0.7, 0.07 * H), (x * J["hx"], -J["limb"] * 0.55, J["knee"] - 0.02 * H),
                                        0.012, mat=mat("#26231f", 0.7), collection=col), f"shin.{s}"))
        return out
    return outfit


def operator(prefix, spec, collection=None):
    ch = humanoid.build(prefix, spec, outfit_fn(spec["gear"]), collection)
    return ch


# ----------------------------------------------------------------- weapons (original, stylized; built pointing -Y, grip at origin)
def rifle(collection=None, accent="#ff7a1a"):
    body, metal, acc = mat("#2b2f36", 0.45, 0.3), mat("#1b1d21", 0.35, 0.8), mat(accent, 0.4, emit=1.5)
    parts = [
        geo.rounded_box("rf_receiver", (0.055, 0.36, 0.085), (0, -0.1, 0.06), 0.008, mat=body, collection=collection),
        geo.rounded_box("rf_handguard", (0.06, 0.24, 0.07), (0, -0.39, 0.06), 0.01, mat=body, collection=collection),
        geo.cylinder("rf_barrel", 0.012, 0.22, (0, -0.6, 0.065), 10, metal, axis="Y", collection=collection),
        geo.cylinder("rf_muzzle", 0.02, 0.05, (0, -0.72, 0.065), 8, metal, axis="Y", collection=collection),
        geo.rounded_box("rf_stock", (0.045, 0.2, 0.1), (0, 0.17, 0.035), 0.01, mat=body, collection=collection),
        geo.rounded_box("rf_mag", (0.035, 0.055, 0.13), (0, -0.17, -0.04), 0.006, mat=metal, collection=collection),
        geo.rounded_box("rf_grip", (0.032, 0.045, 0.1), (0, 0.0, -0.03), 0.006, mat=body, collection=collection),
        geo.cylinder("rf_scope", 0.02, 0.14, (0, -0.1, 0.13), 12, metal, axis="Y", collection=collection),
        geo.box("rf_stripe", (0.058, 0.12, 0.012), (0, -0.39, 0.095), acc, collection=collection),
    ]
    parts[5].rotation_euler = (math.radians(-12), 0, 0)
    parts[6].rotation_euler = (math.radians(15), 0, 0)
    return geo.join(parts, "tac_rifle")


def pistol(collection=None, accent="#2ee6d6"):
    body, acc = mat("#23262b", 0.45, 0.4), mat(accent, 0.4, emit=1.5)
    parts = [
        geo.rounded_box("ps_slide", (0.03, 0.18, 0.038), (0, -0.07, 0.05), 0.005, mat=body, collection=collection),
        geo.rounded_box("ps_grip", (0.028, 0.045, 0.1), (0, 0.0, 0.0), 0.006, mat=body, collection=collection),
        geo.box("ps_stripe", (0.032, 0.06, 0.008), (0, -0.1, 0.07), acc, collection=collection),
    ]
    parts[1].rotation_euler = (math.radians(15), 0, 0)
    return geo.join(parts, "tac_pistol")


# ----------------------------------------------------------------- environment
def container(name, loc, yaw, color, collection):
    L, W, H = 6.06, 2.44, 2.59
    m = mat(color, 0.55, 0.3)
    parts = [geo.box(f"{name}_body", (L, W, H), (0, 0, H / 2), m, collection=collection)]
    for i in range(1, 20):  # corrugation ribs
        x = -L / 2 + i * L / 20
        parts.append(geo.box(f"{name}_rib{i}", (0.08, W + 0.04, H - 0.2), (x, 0, H / 2), m, collection=collection))
    o = geo.join(parts, name)
    o.location, o.rotation_euler = loc, (0, 0, math.radians(yaw))
    return o


def sandbags(name, start, length, rows, collection, yaw=0.0):
    bags = []
    m = mat("#9a8a63", 0.95)
    n = int(length / 0.55)
    for r in range(rows):
        for i in range(n - (r % 2)):
            x = i * 0.55 + (0.275 if r % 2 else 0)
            bags.append(geo.rounded_box(f"{name}_{r}_{i}", (0.56, 0.36, 0.16), (x, 0, 0.08 + r * 0.15), 0.06, segments=2, mat=m, collection=collection))
    o = geo.join(bags, name)
    o.location, o.rotation_euler = start, (0, 0, math.radians(yaw))
    return o


def target(name, loc, collection):
    """Pop-up practice target: a board on a hinge (origin at the hinge)."""
    board = geo.rounded_box(f"{name}_board", (0.55, 0.04, 0.8), (0, 0, 0.55), 0.02, mat=mat("#e8e2d0", 0.8), collection=collection)
    ring1 = geo.cylinder(f"{name}_ring", 0.18, 0.012, (0, -0.025, 0.65), 24, mat("#d9442b", 0.6), axis="Y", collection=collection)
    ring2 = geo.cylinder(f"{name}_bull", 0.07, 0.016, (0, -0.03, 0.65), 16, mat("#f2f2f2", 0.6), axis="Y", collection=collection)
    o = geo.join([board, ring1, ring2], name)
    base = geo.box(f"{name}_base", (0.7, 0.3, 0.15), (loc[0], loc[1], 0.075), mat("#3a3a3a", 0.8), collection=collection)
    o.location = (loc[0], loc[1], 0.15)
    return o, base


def compound(collection, rng):
    ground = geo.box("tac_ground", (60, 60, 0.2), (0, 0, -0.1), mats.pixel("tac_concrete", "#a29e95", rng, 0.07, 32, 0.95),
                     collection=collection)
    for d in ground.data.uv_layers.active.data:
        d.uv = (d.uv[0] * 20, d.uv[1] * 20)
    for i, (x, y, l, yaw) in enumerate([(0, 12, 30, 0), (-15, 0, 24, 90), (15, 0, 24, 90)]):
        w = geo.box(f"tac_wall{i}", (l, 0.4, 3.2), (0, 0, 1.6), mat("#8d8a82", 0.9), collection=collection)
        w.location, w.rotation_euler = (x, y, 0), (0, 0, math.radians(yaw))
        cap = geo.box(f"tac_wallcap{i}", (l, 0.5, 0.15), (0, 0, 3.25), mat("#6f6c66", 0.9), collection=collection)
        cap.location, cap.rotation_euler = (x, y, 0), (0, 0, math.radians(yaw))
    container("tac_container_a", (-7, 7.5, 0), 0, "#2f5d8a", collection)
    container("tac_container_b", (-7, 7.5, 2.59), 8, "#b5502d", collection)
    container("tac_container_c", (6, 8, 0), -5, "#3f6b3a", collection)
    sandbags("tac_sandbags_a", (-0.8, -1.6, 0), 2.6, 3, collection, yaw=90)
    sandbags("tac_sandbags_b", (2.5, 3.0, 0), 3.2, 4, collection, yaw=20)
    for i, (x, y) in enumerate([(-12, -6), (12, -6), (-12, 9), (12, 9)]):  # floodlight poles
        geo.cylinder(f"tac_pole{i}", 0.08, 6, (x, y, 3), 8, mat("#3a3a3a", 0.6, 0.6), collection=collection)
        geo.box(f"tac_lamp{i}", (0.6, 0.3, 0.25), (x, y, 6.1), mat("#fff2c4", 0.3, emit=12.0), collection=collection)
    return ground


# ----------------------------------------------------------------- recipes
def recipes(ctx):
    out = []

    def model(aid, kind, name, fn, tags):
        def build(c):
            col = c.collection(aid)
            fn(col)
            return c.save_model(aid, col, kind, name, GAME, tags=tags, extra={"attach": {"grip": "origin", "points": "-Y", "hold": "hand.R"}})
        return Recipe(aid, kind, name, build, GAME)
    out += [model("tactical.weapon.rifle", "weapon", "Stylized rifle", rifle, ["two-handed", "stylized"]),
            model("tactical.weapon.pistol", "weapon", "Stylized pistol", pistol, ["one-handed", "stylized"])]

    def env_build(c):
        col = c.collection("tactical.env.compound")
        compound(col, c.rng)
        return c.save_model("tactical.env.compound", col, "environment", "Training compound", GAME, tags=["outdoor", "dusk", "cover"])
    out.append(Recipe("tactical.env.compound", "environment", "compound", env_build, GAME))

    def rig_build(c):
        col = c.collection("tactical.rig.operator")
        spec = {**OPERATORS["vega"], "palette": {k: "#8c8c8c" for k in OPERATORS["vega"]["palette"]}}
        ch = humanoid.build("tac_op", spec, outfit_fn(OPERATORS["vega"]["gear"]), col)
        return c.save_model("tactical.rig.operator", col, "rig", "Operator base rig", GAME, tags=["humanoid", "gear"],
                            extra={"rig": rig_record(ch, "operator")})
    out.append(Recipe("tactical.rig.operator", "rig", "operator", rig_build, GAME))
    return out


def rig_record(ch, kind):
    from engine import faces
    return {"skeleton": "canonical-humanoid", "type": kind, "bones": ch["bone_map"], "faceBones": faces.FACE_BONES,
            "height": ch["height"], "faceUnit": ch["face_unit"], "facing": 0.0}


def build_character(sheet, ctx):
    col = ctx.collection(f"cast.{sheet['id']}")
    base = OPERATORS.get(sheet.get("look", sheet["id"]), OPERATORS["vega"])
    spec = {**base, **(sheet.get("overrides") or {})}
    ch = operator(f"cast_{sheet['id']}", spec, col)
    ch["collection"] = col
    ch["rig_record"] = rig_record(ch, "operator")
    return ch


# ----------------------------------------------------------------- showcase
def showcase(ctx):
    sc = ctx.scene
    library.append("tactical.env.compound")
    vega = stage.cast("cast.vega")
    kato = stage.cast("cast.kato")
    F = 144
    SHOTS = [74, 84, 94]
    # Vega advances to the sandbags with the rifle up, then hits three targets.
    stage.place(vega, (-5.5, -0.9, 0), 90)
    stage.walk_path(vega, [(-5.5, -0.9), (-3.4, -1.0), (-1.6, -1.0)], 1, 60)
    stage.play(vega, [("walk", 1, 62), ("idle", 60, F + 1), ("aim", 1, F + 1, 1, 6)], 1, F)
    rf = library.append("tactical.weapon.rifle")
    gun = next(o for o in rf.objects if o.parent is None)
    stage.hold(vega, gun, "hand.R", 70, offset=(0.0, -0.02, 0.0))
    vfx.muzzle_flash(sc, gun, (0, -0.76, 0.065), SHOTS, size=0.22)
    targets = []
    for i, (x, y) in enumerate([(4.6, -2.2), (5.6, -0.4), (5.0, 1.5)]):
        t, _ = target(f"tac_target{i}", (x, y), None)
        t.rotation_euler = (0, 0, math.radians(-90))  # faces -X, towards the shooter
        targets.append(t)
    for t, f in zip(targets, SHOTS):
        t.keyframe_insert("rotation_euler", frame=f + 1)
        t.rotation_euler = (math.radians(-85), 0, math.radians(-90))
        t.keyframe_insert("rotation_euler", frame=f + 5)
        vfx.dust_burst(sc, (t.location.x, t.location.y, 0.8), f + 1, ctx.rng, count=8, size=0.03, color="#e8e2d0")
    stage.expression(vega, "angry", 1)
    stage.expression(vega, "smug", SHOTS[-1] + 6)
    # Kato covers from the second sandbag line, then turns and talks to Vega.
    stage.place(kato, (-0.2, 2.6, 0), 90)
    pc = library.append("tactical.weapon.pistol")
    pistol_o = next(o for o in pc.objects if o.parent is None)
    stage.play(kato, [("idle", 1, F + 1), ("think", 20, 68, 1), ("talk", SHOTS[-1] + 14, F + 1, 1)], 1, F)
    stage.hold(kato, pistol_o, "hand.L", 2, pitch_deg=55)
    stage.turn_to(kato, -21, SHOTS[-1] + 4, 10)  # faces Vega
    stage.expression(kato, "thinking", 20)
    stage.expression(kato, "happy", SHOTS[-1] + 12)
    stage.blinks(vega, 1, F, ctx.rng)
    stage.blinks(kato, 1, F, ctx.rng)
    # CC0 props from Poly Haven when present (pnpm story:assets fetch).
    stage.place_asset("tactical.prop.military-crate", (-3.6, 0.6, 0), 15)
    stage.place_asset("tactical.prop.ammo-box", (-0.9, 0.2, 0), -30)
    stage.place_asset("tactical.prop.road-barrier", (2.0, 4.2, 0), 10)
    stage.place_asset("tactical.prop.oil-drum", (-5.5, 3.5, 0), 0)
    presets.apply_lighting(sc, "golden_hour", (0, 0, 1))
    cam = presets.shot(sc, "cam_main", "wide", (0.9, -0.3, 0), 1.8, 1, F, azim=-8, elev=10, move="orbit", amount=16, lens=32)
    sc.camera = cam
    steps = [["shared.sfx.footstep-stone", f] for f in range(6, 60, 11)]
    return {"frames": F, "audio": {"music": "shared.music.tension-loop",
                                   "sfx": steps + [["shared.sfx.stylized-shot", f] for f in SHOTS]
                                   + [["shared.sfx.impact", f + 3] for f in SHOTS] + [["shared.sfx.click", 66]]},
            "credits": ["tactical.prop.military-crate", "tactical.prop.ammo-box", "tactical.prop.road-barrier", "tactical.prop.oil-drum"]}

