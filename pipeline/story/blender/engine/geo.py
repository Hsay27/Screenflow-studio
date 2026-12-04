"""Small mesh builders with UVs. Every builder returns a linked mesh object
placed in world space (rest pose)."""
import bmesh
import bpy
from mathutils import Matrix, Vector

# Faces in a fixed order with corners (bottom-left, bottom-right, top-right,
# top-left) as seen from outside, so UV rectangles map the "right way up".
# Character frame: front = -Y, character's right = -X, top = +Z.
_FACES = {
    "front": ((-1, -1, -1), (1, -1, -1), (1, -1, 1), (-1, -1, 1)),
    "back": ((1, 1, -1), (-1, 1, -1), (-1, 1, 1), (1, 1, 1)),
    "right": ((-1, 1, -1), (-1, -1, -1), (-1, -1, 1), (-1, 1, 1)),
    "left": ((1, -1, -1), (1, 1, -1), (1, 1, 1), (1, -1, 1)),
    "top": ((-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)),
    "bottom": ((-1, 1, -1), (1, 1, -1), (1, -1, -1), (-1, -1, -1)),
}


def link(obj, collection=None):
    (collection or bpy.context.scene.collection).objects.link(obj)
    return obj


def mc_skin_rects(w, h, d, u, v):
    """Minecraft skin layout for a box w x h x d (pixels) at texture offset (u, v)."""
    return {
        "top": (u + d, v, w, d), "bottom": (u + d + w, v, w, d),
        "right": (u, v + d, d, h), "front": (u + d, v + d, w, h),
        "left": (u + d + w, v + d, d, h), "back": (u + d + w + d, v + d, w, h),
    }


def box(name, size, center=(0, 0, 0), mat=None, uv_rects=None, tex_size=(64, 64), collection=None):
    """Box with per-face UVs. uv_rects: {face: (x, y, w, h)} in texture pixels
    (y down, like an image editor), else every face gets the full 0-1 square."""
    hx, hy, hz = (s / 2 for s in size)
    cx, cy, cz = center
    verts, faces, uvs = [], [], []
    for fname, corners in _FACES.items():
        i = len(verts)
        verts += [(cx + x * hx, cy + y * hy, cz + z * hz) for x, y, z in corners]
        faces.append((i, i + 1, i + 2, i + 3))
        if uv_rects:
            x, y, w, h = uv_rects[fname]
            tw, th = tex_size
            u0, u1, v0, v1 = x / tw, (x + w) / tw, 1 - (y + h) / th, 1 - y / th
            if fname == "bottom":  # Minecraft stores the bottom face flipped vertically
                v0, v1 = v1, v0
            uvs.append(((u0, v0), (u1, v0), (u1, v1), (u0, v1)))
        else:
            uvs.append(((0, 0), (1, 0), (1, 1), (0, 1)))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    layer = me.uv_layers.new(name="UVMap")
    for poly, quad in zip(me.polygons, uvs):
        for li, co in zip(poly.loop_indices, quad):
            layer.data[li].uv = co
    o = bpy.data.objects.new(name, me)
    if mat:
        me.materials.append(mat)
    return link(o, collection)


def _from_bmesh(name, bm, mat=None, collection=None, smooth=False):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    o = bpy.data.objects.new(name, me)
    if mat:
        me.materials.append(mat)
    return link(o, collection)


def rounded_box(name, size, center=(0, 0, 0), radius=0.02, segments=2, mat=None, collection=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0, calc_uvs=True)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if radius > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=min(radius, min(size) * 0.45), segments=segments,
                        profile=0.5, affect="EDGES")
    bmesh.ops.translate(bm, vec=Vector(center), verts=bm.verts)
    return _from_bmesh(name, bm, mat, collection, smooth=segments > 1)


def cylinder(name, radius, depth, center=(0, 0, 0), segments=16, mat=None, axis="Z", radius2=None,
             collection=None, smooth=True):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=radius,
                          radius2=radius if radius2 is None else radius2, depth=depth, calc_uvs=True)
    if axis == "X":
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(1.5707963, 3, "Y"))
    elif axis == "Y":
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(1.5707963, 3, "X"))
    bmesh.ops.translate(bm, vec=Vector(center), verts=bm.verts)
    return _from_bmesh(name, bm, mat, collection, smooth)


def sphere(name, radius, center=(0, 0, 0), segments=24, rings=12, mat=None, scale=(1, 1, 1), collection=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=radius, calc_uvs=True)
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector(center), verts=bm.verts)
    return _from_bmesh(name, bm, mat, collection, smooth=True)


def cone(name, radius, depth, center=(0, 0, 0), segments=16, mat=None, collection=None):
    return cylinder(name, radius, depth, center, segments, mat, radius2=0.0, collection=collection)


def join(objs, name):
    """Join meshes into one object (keeps materials and vertex groups)."""
    objs = [o for o in objs if o and o.type == "MESH"]
    if not objs:
        return None
    if len(objs) == 1:
        objs[0].name = name
        return objs[0]
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    objs[0].name = name
    return objs[0]


def blocks_mesh(name, cells, mat, collection=None, size=1.0, face_mats=None, solid=None):
    """Unit cubes at integer cells (x, y, z = top face height) merged into one mesh,
    with hidden faces between neighbouring cubes removed.

    face_mats: {"top", "side", "bottom"} materials instead of one `mat` (grass, logs).
    solid: extra cells that hide faces but are not drawn (neighbouring meshes)."""
    cellset = set(cells) | set(solid or ())
    verts, faces, uvs, idx = [], [], [], []
    slot = {"top": 0, "side": 1, "bottom": 2}
    for x, y, z in cells:
        for fname, corners, nb in (
            ("front", _FACES["front"], (x, y - 1, z)), ("back", _FACES["back"], (x, y + 1, z)),
            ("right", _FACES["right"], (x - 1, y, z)), ("left", _FACES["left"], (x + 1, y, z)),
            ("top", _FACES["top"], (x, y, z + 1)), ("bottom", _FACES["bottom"], (x, y, z - 1)),
        ):
            if nb in cellset:
                continue
            i = len(verts)
            verts += [((x + cx * 0.5) * size, (y + cy * 0.5) * size, (z - 0.5 + cz * 0.5) * size) for cx, cy, cz in corners]
            faces.append((i, i + 1, i + 2, i + 3))
            uvs.append(((0, 0), (1, 0), (1, 1), (0, 1)))
            idx.append(slot["top"] if fname == "top" else slot["bottom"] if fname == "bottom" else slot["side"])
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    layer = me.uv_layers.new(name="UVMap")
    for poly, quad in zip(me.polygons, uvs):
        for li, co in zip(poly.loop_indices, quad):
            layer.data[li].uv = co
    o = bpy.data.objects.new(name, me)
    if face_mats:
        for k in ("top", "side", "bottom"):
            me.materials.append(face_mats.get(k) or face_mats.get("side"))
        for poly, s in zip(me.polygons, idx):
            poly.material_index = s
    elif mat:
        me.materials.append(mat)
    return link(o, collection)


def voxel_sprite(name, rows, palette, voxel=0.04, grip=(0, 0), depth=1, collection=None):
    """Extrude pixel art into voxels. rows: strings, top row first, '.' = empty;
    palette: {char: material}. The sprite lies in the XZ plane; `grip` (col, row
    from the bottom) ends up at the origin."""
    h = len(rows)
    by_char = {}
    for r, line in enumerate(rows):
        for c, ch in enumerate(line):
            if ch != "." and ch in palette:
                by_char.setdefault(ch, []).append((c - grip[0], 0, (h - 1 - r) - grip[1]))
    parts = []
    for ch, cells in by_char.items():
        cells3 = [(x, y + d, z + 1) for x, y, z in cells for d in range(depth)]
        o = blocks_mesh(f"{name}_{ch}", cells3, palette[ch], collection, size=voxel)
        parts.append(o)
    obj = join(parts, name)
    if obj:
        # blocks_mesh centres cells on integer x/y and puts z on top faces; shift so the grip voxel centre is the origin.
        obj.data.transform(Matrix.Translation((0, -voxel * (depth - 1) / 2, -voxel / 2)))
    return obj
