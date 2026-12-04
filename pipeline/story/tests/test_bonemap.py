"""Bone auto-mapping against real rig conventions. Run: pnpm story:pytest"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "blender"))
from engine.bonemap import R15, auto_map, merge_overrides, tokens  # noqa: E402


def rig(spec):
    """spec: [(name, parent, (x, y, z))] -> bones list."""
    return [{"name": n, "parent": p, "head": h} for n, p, h in spec]


def mixamo():
    p = "mixamorig:"
    s = [(p + "Hips", None, (0, 0, 1.0)), (p + "Spine", p + "Hips", (0, 0, 1.1)), (p + "Spine1", p + "Spine", (0, 0, 1.2)),
         (p + "Spine2", p + "Spine1", (0, 0, 1.3)), (p + "Neck", p + "Spine2", (0, 0, 1.5)), (p + "Head", p + "Neck", (0, 0, 1.6)),
         (p + "HeadTop_End", p + "Head", (0, 0, 1.8))]
    for side, x in (("Left", 1), ("Right", -1)):
        s += [(p + f"{side}Shoulder", p + "Spine2", (0.05 * x, 0, 1.45)), (p + f"{side}Arm", p + f"{side}Shoulder", (0.15 * x, 0, 1.45)),
              (p + f"{side}ForeArm", p + f"{side}Arm", (0.4 * x, 0, 1.45)), (p + f"{side}Hand", p + f"{side}ForeArm", (0.65 * x, 0, 1.45)),
              (p + f"{side}HandIndex1", p + f"{side}Hand", (0.7 * x, 0, 1.45)),
              (p + f"{side}UpLeg", p + "Hips", (0.1 * x, 0, 0.95)), (p + f"{side}Leg", p + f"{side}UpLeg", (0.1 * x, 0, 0.5)),
              (p + f"{side}Foot", p + f"{side}Leg", (0.1 * x, 0, 0.08)), (p + f"{side}ToeBase", p + f"{side}Foot", (0.1 * x, -0.1, 0.02))]
    return rig(s)


def test_tokens():
    assert tokens("mixamorig:LeftUpLeg") == ["left", "up", "leg"]
    assert tokens("DEF-upper_arm.L") == ["upper", "arm", "l"]
    assert tokens("arm_joint_L_1") == ["arm", "joint", "l", "1"]


def test_mixamo_maps_every_bone_family():
    r = auto_map(mixamo())
    m = r["map"]
    assert r["humanoid"]
    assert m["hips"] == "mixamorig:Hips" and m["head"] == "mixamorig:Head" and m["neck"] == "mixamorig:Neck"
    assert m["upper_arm.L"] == "mixamorig:LeftArm" and m["forearm.L"] == "mixamorig:LeftForeArm"
    assert m["hand.R"] == "mixamorig:RightHand" and m["shoulder.R"] == "mixamorig:RightShoulder"
    assert m["thigh.L"] == "mixamorig:LeftUpLeg" and m["shin.L"] == "mixamorig:LeftLeg" and m["foot.L"] == "mixamorig:LeftFoot"
    assert m["spine"] == "mixamorig:Spine" and m["chest"] == "mixamorig:Spine2"
    assert "mixamorig:LeftHandIndex1" in r["unmapped"]


def test_unreal_mannequin():
    s = [("root", None, (0, 0, 0)), ("pelvis", "root", (0, 0, 1)), ("spine_01", "pelvis", (0, 0, 1.1)),
         ("spine_02", "spine_01", (0, 0, 1.2)), ("spine_03", "spine_02", (0, 0, 1.3)), ("neck_01", "spine_03", (0, 0, 1.5)),
         ("head", "neck_01", (0, 0, 1.6))]
    for sd, x in (("l", 1), ("r", -1)):
        s += [(f"clavicle_{sd}", "spine_03", (0.05 * x, 0, 1.45)), (f"upperarm_{sd}", f"clavicle_{sd}", (0.15 * x, 0, 1.45)),
              (f"upperarm_twist_01_{sd}", f"upperarm_{sd}", (0.2 * x, 0, 1.45)),
              (f"lowerarm_{sd}", f"upperarm_{sd}", (0.4 * x, 0, 1.45)), (f"hand_{sd}", f"lowerarm_{sd}", (0.65 * x, 0, 1.45)),
              (f"thigh_{sd}", "pelvis", (0.1 * x, 0, 0.95)), (f"calf_{sd}", f"thigh_{sd}", (0.1 * x, 0, 0.5)),
              (f"foot_{sd}", f"calf_{sd}", (0.1 * x, 0, 0.08)), (f"ball_{sd}", f"foot_{sd}", (0.1 * x, -0.1, 0.0))]
    m = auto_map(rig(s))["map"]
    assert m["root"] == "root" and m["hips"] == "pelvis" and m["head"] == "head"
    assert m["shoulder.L"] == "clavicle_l" and m["upper_arm.L"] == "upperarm_l" and m["forearm.L"] == "lowerarm_l"
    assert m["shin.R"] == "calf_r" and m["foot.R"] == "foot_r"
    assert m["spine"] == "spine_01" and m["chest"] == "spine_03" and m["neck"] == "neck_01"


def test_roblox_r15_names_map_exactly():
    s = [("HumanoidRootPart", None, (0, 0, 0.9)), ("LowerTorso", "HumanoidRootPart", (0, 0, 0.9)),
         ("UpperTorso", "LowerTorso", (0, 0, 1.1)), ("Head", "UpperTorso", (0, 0, 1.5))]
    for side, x in (("Left", 1), ("Right", -1)):
        s += [(f"{side}UpperArm", "UpperTorso", (0.4 * x, 0, 1.4)), (f"{side}LowerArm", f"{side}UpperArm", (0.4 * x, 0, 1.15)),
              (f"{side}Hand", f"{side}LowerArm", (0.4 * x, 0, 0.9)), (f"{side}UpperLeg", "LowerTorso", (0.15 * x, 0, 0.85)),
              (f"{side}LowerLeg", f"{side}UpperLeg", (0.15 * x, 0, 0.5)), (f"{side}Foot", f"{side}LowerLeg", (0.15 * x, 0, 0.1))]
    r = auto_map(rig(s))
    assert r["humanoid"]
    for k, v in R15.items():
        assert r["map"][k] == v, (k, r["map"].get(k), v)


def test_numbered_joint_chain_like_khronos_rigged_figure():
    s = [("torso_joint_1", None, (0, 0, 0.69)), ("torso_joint_2", "torso_joint_1", (0, 0, 0.86)),
         ("torso_joint_3", "torso_joint_2", (0, 0, 1.08)), ("neck_joint_1", "torso_joint_3", (0, 0, 1.13)),
         ("neck_joint_2", "neck_joint_1", (0, 0, 1.19))]
    for sd, x in (("L", 1), ("R", -1)):
        s += [(f"arm_joint_{sd}_1", "torso_joint_3", (0.09 * x, 0, 1.07)), (f"arm_joint_{sd}_2", f"arm_joint_{sd}_1", (0.31 * x, 0, 0.96)),
              (f"arm_joint_{sd}_3", f"arm_joint_{sd}_2", (0.45 * x, 0, 0.88)),
              (f"leg_joint_{sd}_1", "torso_joint_1", (0.07 * x, 0, 0.61)), (f"leg_joint_{sd}_2", f"leg_joint_{sd}_1", (0.08 * x, 0, 0.35)),
              (f"leg_joint_{sd}_3", f"leg_joint_{sd}_2", (0.08 * x, 0, 0.09)), (f"leg_joint_{sd}_5", f"leg_joint_{sd}_3", (0.08 * x, 0, 0.02))]
    r = auto_map(rig(s), overrides={"head": "neck_joint_2", "neck": "neck_joint_1"})
    m = r["map"]
    assert m["upper_arm.L"] == "arm_joint_L_1" and m["forearm.L"] == "arm_joint_L_2" and m["hand.L"] == "arm_joint_L_3"
    assert m["thigh.R"] == "leg_joint_R_1" and m["shin.R"] == "leg_joint_R_2" and m["foot.R"] == "leg_joint_R_3"
    assert m["hips"] == "torso_joint_1" and m["head"] == "neck_joint_2"
    assert r["humanoid"]


def test_quadruped_is_not_called_humanoid():
    # Fox-like: hips and head at the same height, legs below.
    s = [("b_Hip_01", None, (0, 0.3, 0.5)), ("b_Spine01_02", "b_Hip_01", (0, 0.1, 0.55)), ("b_Neck_04", "b_Spine01_02", (0, -0.25, 0.55)),
         ("b_Head_05", "b_Neck_04", (0, -0.36, 0.6))]
    for sd, x in (("Left", 1), ("Right", -1)):
        s += [(f"b_{sd}UpperArm_06", "b_Spine01_02", (0.07 * x, -0.18, 0.49)), (f"b_{sd}ForeArm_07", f"b_{sd}UpperArm_06", (0.07 * x, -0.17, 0.26)),
              (f"b_{sd}Leg01_15", "b_Hip_01", (0.07 * x, 0.3, 0.49)), (f"b_{sd}Leg02_16", f"b_{sd}Leg01_15", (0.07 * x, 0.27, 0.3)),
              (f"b_{sd}Foot01_17", f"b_{sd}Leg02_16", (0.07 * x, 0.38, 0.16))]
    r = auto_map(rig(s))
    assert r["map"]["head"] == "b_Head_05"
    assert not r["humanoid"]


def test_quadruped_with_raised_head_is_not_humanoid():
    # The real Khronos Fox holds its head well above its hips, but far in front of them.
    s = [("b_Hip_01", None, (0, 0.35, 0.45)), ("b_Spine01_02", "b_Hip_01", (0, 0.15, 0.5)), ("b_Neck_04", "b_Spine01_02", (0, -0.25, 0.62)),
         ("b_Head_05", "b_Neck_04", (0, -0.42, 0.78))]
    for sd, x in (("Left", 1), ("Right", -1)):
        s += [(f"b_{sd}UpperArm_06", "b_Spine01_02", (0.07 * x, -0.18, 0.45)), (f"b_{sd}ForeArm_07", f"b_{sd}UpperArm_06", (0.07 * x, -0.17, 0.22)),
              (f"b_{sd}Leg01_15", "b_Hip_01", (0.07 * x, 0.35, 0.42)), (f"b_{sd}Leg02_16", f"b_{sd}Leg01_15", (0.07 * x, 0.32, 0.25)),
              (f"b_{sd}Foot01_17", f"b_{sd}Leg02_16", (0.07 * x, 0.4, 0.08))]
    r = auto_map(rig(s))
    assert not r["humanoid"]
    assert any("not an upright humanoid" in n for n in r["notes"])


def test_overrides_win_and_none_removes():
    m = merge_overrides({"head": "a", "neck": "b"}, {"head": "b", "neck": None})
    assert m == {"head": "b"}
