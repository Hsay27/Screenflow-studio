"""Build armatures and skin rigid parts to them (one mesh, vertex groups,
Armature modifier): exports cleanly to GLB/FBX and plays canonical clips."""
import bpy


def armature(name, bones, collection=None):
    """bones: [{"name", "head", "tail", "parent"?, "roll"?}] in world space (rest)."""
    data = bpy.data.armatures.new(name)
    arm = bpy.data.objects.new(name, data)
    (collection or bpy.context.scene.collection).objects.link(arm)
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    eb = data.edit_bones
    for b in bones:
        e = eb.new(b["name"])
        e.head, e.tail = b["head"], b["tail"]
        e.roll = b.get("roll", 0.0)
        e.use_deform = b.get("deform", True)
    for b in bones:
        if b.get("parent"):
            eb[b["name"]].parent = eb[b["parent"]]
            eb[b["name"]].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    data.display_type = "STICK"
    return arm


def skin(arm, parts, name):
    """parts: [(mesh_obj, bone_name)] in rest position -> one skinned mesh."""
    objs = []
    for obj, bone in parts:
        vg = obj.vertex_groups.new(name=bone)
        vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
        objs.append(obj)
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    mesh = objs[0]
    mesh.name = name
    mesh.data.name = name
    mesh.parent = arm
    mod = mesh.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    return mesh


def build(name, bones, parts, collection=None):
    arm = armature(name, bones, collection)
    mesh = skin(arm, parts, f"{name}_mesh")
    if collection and mesh.name not in collection.objects:
        for c in mesh.users_collection:
            c.objects.unlink(mesh)
        collection.objects.link(mesh)
    return arm, mesh


def attach(obj, arm, bone):
    """Rigidly attach a separate object (weapon, prop) to a bone, keeping its place."""
    mw = obj.matrix_world.copy()
    obj.parent = arm
    obj.parent_type = "BONE"
    obj.parent_bone = bone
    bpy.context.view_layer.update()
    obj.matrix_world = mw
    return obj
