"""Blender-side access to the asset library in ~/.screenflow/assets/library.

Each asset is a folder named by its id with an asset.json record (see
pipeline/story/library/registry.mjs for the schema) and its files. The Node
CLI writes registry.json as an index; Blender reads the asset.json files
directly so a build can use assets made earlier in the same run.
"""
import hashlib
import json
import os

import bpy

HOME = os.environ.get("SCREENFLOW_HOME") or os.path.join(os.path.expanduser("~"), ".screenflow")
LIB = os.path.join(HOME, "assets", "library")


def asset_dir(asset_id):
    return os.path.join(LIB, asset_id)


def record(asset_id):
    p = os.path.join(asset_dir(asset_id), "asset.json")
    if not os.path.exists(p):
        raise KeyError(f"asset not in library: {asset_id} (run: pnpm story:assets build / fetch)")
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def exists(asset_id):
    return os.path.exists(os.path.join(asset_dir(asset_id), "asset.json"))


def file(asset_id, role=None):
    r = record(asset_id)
    for f in r["files"]:
        if role is None or f["role"] == role:
            return os.path.join(asset_dir(asset_id), f["path"])
    raise KeyError(f"{asset_id} has no file with role {role}")


def data(asset_id):
    with open(file(asset_id, "data"), encoding="utf-8") as f:
        return json.load(f)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def stable_hashes(files):
    """Hashes that define an asset's content. Blender writes .blend files with
    run-specific bytes, so when a GLB of the same model exists the .blend is
    left out (versions and cast locks then change only when content does)."""
    has_glb = any(f["role"] == "glb" for f in files)
    return [f["sha256"] for f in files if not (has_glb and f["role"] == "blend")]


def append(asset_id, collection=None):
    """Append an asset's .blend collection (named by the asset id) into the scene."""
    path = file(asset_id, "blend")
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        if asset_id not in src.collections:
            raise KeyError(f"{path} has no collection named {asset_id}")
        dst.collections = [asset_id]
    col = dst.collections[0]
    (collection or bpy.context.scene.collection).children.link(col)
    return col


def write_asset(asset_id, record_fields, files):
    """Write asset.json for files already saved in the asset folder.

    files: [{"role", "path" (relative), "format"?}] -> sha256 and size are added here."""
    d = asset_dir(asset_id)
    out = []
    for f in files:
        p = os.path.join(d, f["path"])
        out.append({**f, "sha256": sha256(p), "bytes": os.path.getsize(p)})
    rec = {"id": asset_id, "version": 1, **record_fields, "files": out}
    prev = os.path.join(d, "asset.json")
    if os.path.exists(prev):
        try:
            with open(prev, encoding="utf-8") as fh:
                old = json.load(fh)
            same = stable_hashes(old.get("files", [])) == stable_hashes(out)
            rec["version"] = old.get("version", 1) if same else old.get("version", 1) + 1
            rec["createdAt"] = old.get("createdAt", rec.get("createdAt"))
        except (OSError, ValueError):
            pass
    with open(prev, "w", encoding="utf-8") as fh:
        json.dump(rec, fh, indent=2)
    return rec
