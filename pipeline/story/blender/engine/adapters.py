"""Discover game adapters: every pipeline/story/games/<id>/ folder with a
profile.json and an adapter.py is a game profile. Adding a game means adding
a folder; the engine never changes.

The adapter contract (adapter.py):
    recipes(ctx) -> [Recipe]         procedural library assets this game provides
    build_character(sheet, ctx) -> dict   a cast member from a character sheet:
        {"armature", "mesh", "bone_map", "height", "face_unit", "facing", "objects"}
    showcase(ctx) -> dict             builds the sample scene; returns {"frames", "camera", ...}
Optional:
    import_world(path, ctx)           e.g. Minecraft worlds via Mineways
    rig_map(armature) -> {canonical: bone}  exact map for this game's own rigs
"""
import importlib.util
import json
import os

GAMES = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "..", "games"))
REQUIRED = ("recipes", "build_character", "showcase")


def discover():
    out = {}
    for gid in sorted(os.listdir(GAMES)):
        d = os.path.join(GAMES, gid)
        prof, ad = os.path.join(d, "profile.json"), os.path.join(d, "adapter.py")
        if not (os.path.isfile(prof) and os.path.isfile(ad)):
            continue
        out[gid] = d
    return out


def load(gid):
    d = discover().get(gid)
    if not d:
        raise KeyError(f"no game profile {gid!r}; have: {', '.join(discover())}")
    spec = importlib.util.spec_from_file_location(f"sf_game_{gid.replace('-', '_')}", os.path.join(d, "adapter.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    with open(os.path.join(d, "profile.json"), encoding="utf-8") as f:
        mod.PROFILE = json.load(f)
    missing = [n for n in REQUIRED if not callable(getattr(mod, n, None))]
    if missing:
        raise TypeError(f"adapter {gid} is missing {', '.join(missing)}")
    return mod


class Recipe:
    """A procedural asset: build() makes it in an empty scene and returns
    {"files": [...], "record": {...}} via ctx helpers."""

    def __init__(self, asset_id, kind, name, build, games, tags=(), description=""):
        self.id, self.kind, self.name, self.build = asset_id, kind, name, build
        self.games, self.tags, self.description = list(games), list(tags), description
