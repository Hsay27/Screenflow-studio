"""Materials: flat colours, pixel-art textures, image textures (with alpha),
emission. Names are prefixed by the caller so assets never share materials
by accident."""
import bpy


def lin(h, a=1.0):
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return (*[c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb], a)


def _new(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    return m, m.node_tree, m.node_tree.nodes.get("Principled BSDF")


def flat(name, color, rough=0.8, metal=0.0, emit=0.0, alpha=1.0):
    m, nt, b = _new(name)
    b.inputs["Base Color"].default_value = lin(color) if isinstance(color, str) else color
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = lin(color) if isinstance(color, str) else color
        b.inputs["Emission Strength"].default_value = emit
    if alpha < 1:
        b.inputs["Alpha"].default_value = alpha
        m.surface_render_method = "BLENDED"
    m.diffuse_color = lin(color) if isinstance(color, str) else color
    return m


def noisy(name, color, color2, scale=2.0, rough=0.85, bump=0.0):
    """Two colours mixed by procedural noise in object space (grass, wood,
    stone that do not look flat), with optional bump. No image files."""
    m, nt, b = _new(name)
    b.inputs["Roughness"].default_value = rough
    co = nt.nodes.new("ShaderNodeTexCoord")
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = scale
    nz.inputs["Detail"].default_value = 6.0
    nt.links.new(co.outputs["Object"], nz.inputs["Vector"])
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.35
    ramp.color_ramp.elements[0].color = lin(color)
    ramp.color_ramp.elements[1].position = 0.7
    ramp.color_ramp.elements[1].color = lin(color2)
    nt.links.new(nz.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], b.inputs["Base Color"])
    if bump:
        bn = nt.nodes.new("ShaderNodeBump")
        bn.inputs["Strength"].default_value = bump
        nt.links.new(nz.outputs["Fac"], bn.inputs["Height"])
        nt.links.new(bn.outputs["Normal"], b.inputs["Normal"])
    m.diffuse_color = lin(color)
    return m


def pixel(name, color, rng, noise=0.15, size=16, rough=0.9):
    """A size x size noise texture around one colour, sampled nearest-pixel."""
    img = bpy.data.images.new(f"{name}_px", size, size)
    base = lin(color)
    px = []
    for _ in range(size * size):
        k = 1 + rng.uniform(-noise, noise)
        px += [min(1, base[0] * k), min(1, base[1] * k), min(1, base[2] * k), 1]
    img.pixels = px
    return image(name, img, rough=rough)


def image(name, img, closest=True, alpha=False, rough=0.85, emit=0.0):
    """Material from an image (bpy image or file path)."""
    if isinstance(img, str):
        img = bpy.data.images.load(img, check_existing=True)
    m, nt, b = _new(name)
    b.inputs["Roughness"].default_value = rough
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Closest" if closest else "Linear"
    nt.links.new(tex.outputs["Color"], b.inputs["Base Color"])
    if alpha:
        nt.links.new(tex.outputs["Alpha"], b.inputs["Alpha"])
        m.surface_render_method = "DITHERED"
    if emit:
        nt.links.new(tex.outputs["Color"], b.inputs["Emission Color"])
        b.inputs["Emission Strength"].default_value = emit
    return m


def emission(name, color, strength=5.0):
    m, nt, b = _new(name)
    b.inputs["Base Color"].default_value = lin(color)
    b.inputs["Emission Color"].default_value = lin(color)
    b.inputs["Emission Strength"].default_value = strength
    return m


def save_png(img, path):
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    return path
