"""Map an arbitrary rig's bone names onto the canonical skeleton. Pure Python.

    auto_map(bones) -> {"map": {canonical: bone}, "unmapped": [...], "humanoid": bool, "notes": [...]}

`bones` is a list of {"name", "parent" (name or None), "head" (x, y, z) in the
character frame (+X = character's left, +Z up)}. Positions are optional but
make side detection and the humanoid test reliable.

Works in three passes: (1) names: known conventions (Mixamo, Unreal, Rigify
DEF, Roblox R6/R15, Blender defaults, numbered joints); (2) chains: fill
gaps by walking down from a known bone (upper arm -> forearm -> hand,
thigh -> shin -> foot, hips -> ... -> head); (3) checks: upright body.
An explicit override map always wins (see merge_overrides).
"""
import re

SKIP = re.compile(r"(finger|thumb|index|middle|ring|pinky|toe|ball|twist|roll|_end$|end$|nub|ik|pole|target|"
                  r"tail|ear|eye|jaw|tongue|teeth|brow|lip|hair|cape|weapon|prop|helper|ctrl|mch)", re.I)


def tokens(name):
    """'mixamorig:LeftUpLeg' -> ['left', 'up', 'leg']; 'DEF-upper_arm.L' -> ['upper', 'arm', 'l']."""
    n = name.split(":")[-1].split("|")[-1]
    n = re.sub(r"^(def|org|mch|bip0*1|b)[-_ ]", "", n, flags=re.I)
    n = re.sub(r"([a-z])([A-Z])", r"\1 \2", n)
    n = re.sub(r"([A-Za-z])(\d)", r"\1 \2", n)
    return [t for t in re.split(r"[^a-z0-9]+", n.lower()) if t and t not in ("mixamorig", "bip", "armature", "rig")]


def side_of(name, head=None):
    t = tokens(name)
    if "left" in t or "l" in t or "lft" in t or name.lower().startswith("left"):
        return "L"
    if "right" in t or "r" in t or "rgt" in t or name.lower().startswith("right"):
        return "R"
    if head is not None and abs(head[0]) > 1e-4:
        return "L" if head[0] > 0 else "R"
    return None


def _kind(name):
    """Which canonical bone family a name suggests, or None."""
    t = set(tokens(name))
    j = "".join(tokens(name))
    j = re.sub(r"(left|right|lft|rgt)", "", j)
    j = re.sub(r"\d+", "", j)
    jt = {x for x in t if not x.isdigit()} - {"left", "right", "l", "r", "joint", "jnt", "bone"}
    if j in ("humanoidrootpart", "root", "rootjoint", "armature") or jt == {"root"}:
        return "root"
    if jt & {"hips", "hip", "pelvis"} or j in ("lowertorso",):
        return "hips"
    if jt & {"neck"}:
        return "neck"
    if jt & {"head"} and not jt & {"top", "end", "nub"}:
        return "head"
    if jt & {"shoulder", "clavicle", "collar"}:
        return "shoulder"
    if jt & {"hand", "wrist"}:
        return "hand"
    if jt & {"forearm"} or ("arm" in jt and jt & {"lower", "lo", "fore"}) or "elbow" in jt:
        return "forearm"
    if "upperarm" in jt or ("arm" in jt and jt & {"upper", "up"}) or jt == {"arm"} or jt == {"u", "arm"}:
        return "upper_arm"
    if jt & {"foot", "ankle"}:
        return "foot"
    if jt & {"thigh", "upleg", "upperleg"} or ("leg" in jt and jt & {"upper", "up"}):
        return "thigh"
    if jt & {"shin", "calf", "knee", "lowerleg"} or ("leg" in jt and jt & {"lower", "lo"}):
        return "shin"
    if jt == {"leg"}:
        return "leg"  # ambiguous: thigh or shin, decided by the chain
    if jt & {"spine", "abdomen", "torso", "back"} or j in ("uppertorso",):
        return "chest" if j in ("uppertorso", "chest", "upperchest") else "spine"
    if jt & {"chest"}:
        return "chest"
    return None


def _depths(bones):
    by = {b["name"]: b for b in bones}
    out = {}
    for b in bones:
        d, p = 0, b.get("parent")
        while p and p in by and d < 200:
            d, p = d + 1, by[p].get("parent")
        out[b["name"]] = d
    return out


def _children(bones):
    ch = {b["name"]: [] for b in bones}
    for b in bones:
        if b.get("parent") in ch:
            ch[b["parent"]].append(b["name"])
    return ch


def _descendants(ch, n):
    out, stack = 0, list(ch.get(n, []))
    while stack:
        x = stack.pop()
        out += 1
        stack += ch.get(x, [])
    return out


def _main_child(ch, n, skip_names=True):
    """The child that continues a limb: not a finger/twist/end bone, most descendants."""
    kids = [c for c in ch.get(n, []) if not (skip_names and SKIP.search(c))] or ch.get(n, [])
    if not kids:
        return None
    return max(kids, key=lambda c: (_descendants(ch, c), -len(c)))


def auto_map(bones, overrides=None):
    by = {b["name"]: b for b in bones}
    depth = _depths(bones)
    ch = _children(bones)
    m, notes = {}, []

    def put(canon, name):
        if canon not in m and name not in m.values():
            m[canon] = name

    # Pass 1: names. Shallowest bone of each family wins (twist/end bones are skipped).
    fam = {}
    for b in bones:
        n = b["name"]
        if SKIP.search(n) and not re.search(r"(upperarm|forearm)", n, re.I):
            continue
        k = _kind(n)
        if k:
            fam.setdefault(k, []).append(n)
    for k in ("root", "hips", "neck", "head", "chest"):
        if k in fam:
            put(k, min(fam[k], key=lambda n: depth[n]))
    for k in ("shoulder", "upper_arm", "forearm", "hand", "thigh", "shin", "foot"):
        for n in sorted(fam.get(k, []), key=lambda n: depth[n]):
            s = side_of(n, by[n].get("head"))
            if s:
                put(f"{k}.{s}", n)
    # Plain "Leg" (Mixamo's shin, or a numbered leg chain): resolved per side below.
    for n in sorted(fam.get("leg", []), key=lambda n: depth[n]):
        s = side_of(n, by[n].get("head"))
        if s:
            put(f"thigh.{s}" if f"thigh.{s}" not in m else f"shin.{s}", n)
    # Numbered chains ("arm_joint_L_1"): several upper_arm candidates per side -> walk the chain.
    spine_names = sorted(fam.get("spine", []) + fam.get("chest", []), key=lambda n: depth[n])

    # Pass 2: chains.
    for s in ("L", "R"):
        for top, rest in (("upper_arm", ("forearm", "hand")), ("thigh", ("shin", "foot"))):
            cur = m.get(f"{top}.{s}")
            for k in rest:
                if not cur:
                    break
                nxt = _main_child(ch, cur)
                key = f"{k}.{s}"
                if key not in m and nxt and nxt not in m.values():
                    m[key] = nxt
                cur = m.get(key)
        # Shoulder: the parent of the upper arm, if it is not the chest/spine.
        ua = m.get(f"upper_arm.{s}")
        if ua and f"shoulder.{s}" not in m:
            p = by[ua].get("parent")
            if p and p not in m.values() and _kind(p) not in ("spine", "chest", "neck") and side_of(p, by[p].get("head")) == s:
                m[f"shoulder.{s}"] = p

    # Hips: the common ancestor of both thighs, else the shallowest spine bone.
    if "hips" not in m:
        thighs = [m.get("thigh.L"), m.get("thigh.R")]
        if all(thighs):
            p = by[thighs[0]].get("parent")
            if p:
                m["hips"] = p
                notes.append(f"hips inferred as the parent of the thighs: {p}")
        elif spine_names:
            m["hips"] = spine_names.pop(0)
    # Spine/chest/neck: the bones on the path from hips to head (or to the arms' parent).
    head = m.get("head")
    top = head
    if not top and m.get("upper_arm.L"):
        top = by[m.get("shoulder.L") or m["upper_arm.L"]].get("parent")
    if top and m.get("hips"):
        path, p = [], by[top].get("parent") if top == head else top
        while p and p != m["hips"] and len(path) < 20:
            path.append(p)
            p = by[p].get("parent")
        path.reverse()  # hips-side first
        if p == m["hips"] and path:
            if "neck" not in m and head and len(path) >= 2:
                m["neck"] = path.pop()
            elif "neck" in m and m["neck"] in path:
                path.remove(m["neck"])
            path = [p for p in path if p not in m.values()]
            if path and "spine" not in m:
                m["spine"] = path[0]
            if len(path) >= 2 and "chest" not in m:
                m["chest"] = path[-1]
            elif len(path) == 1 and "chest" not in m and "spine" in m and m["spine"] == path[0]:
                pass
    if "head" not in m and m.get("neck"):
        nxt = _main_child(ch, m["neck"])
        if nxt:
            m["head"] = nxt
            notes.append(f"head inferred as the child of the neck: {nxt}")

    if overrides:
        m = merge_overrides(m, overrides)

    # Pass 3: is this an upright humanoid?
    humanoid = all(k in m for k in ("hips", "head")) and any(k in m for k in ("thigh.L", "thigh.R"))
    if humanoid and all(by[m[k]].get("head") for k in ("hips", "head")):
        hp, hh = by[m["hips"]]["head"], by[m["head"]]["head"]
        hz, hd = hp[2], hh[2]
        legs = [by[m[k]]["head"][2] for k in ("foot.L", "foot.R", "shin.L", "shin.R") if k in m and by[m[k]].get("head")]
        low = min(legs) if legs else hz - 1
        across = ((hh[0] - hp[0]) ** 2 + (hh[1] - hp[1]) ** 2) ** 0.5
        # Upright: the head is well above the hips AND the hips->head line is mostly vertical
        # (a quadruped holding its head up passes the first test, not the second).
        if not (hd - hz > 0.5 * max(hz - low, 1e-6) and hd - hz > across):
            humanoid = False
            notes.append("head is not above the hips: not an upright humanoid (quadruped or lying down)")
    unmapped = [b["name"] for b in bones if b["name"] not in m.values()]
    return {"map": m, "unmapped": unmapped, "humanoid": humanoid, "notes": notes}


def merge_overrides(m, overrides):
    """Overrides: {canonical: bone_name or None}; None removes a mapping."""
    out = {k: v for k, v in m.items() if k not in overrides}
    used = set(out.values())
    for k, v in overrides.items():
        if v:
            if v in used:
                out = {kk: vv for kk, vv in out.items() if vv != v}
            out[k] = v
    return out


# Known rigs, used by adapters for exact maps (no guessing).
R15 = {
    "root": "HumanoidRootPart", "hips": "LowerTorso", "chest": "UpperTorso", "head": "Head",
    "upper_arm.L": "LeftUpperArm", "forearm.L": "LeftLowerArm", "hand.L": "LeftHand",
    "upper_arm.R": "RightUpperArm", "forearm.R": "RightLowerArm", "hand.R": "RightHand",
    "thigh.L": "LeftUpperLeg", "shin.L": "LeftLowerLeg", "foot.L": "LeftFoot",
    "thigh.R": "RightUpperLeg", "shin.R": "RightLowerLeg", "foot.R": "RightFoot",
}
R6 = {
    "root": "HumanoidRootPart", "hips": "Torso", "head": "Head",  # R6 has one torso part
    "upper_arm.L": "Left Arm", "upper_arm.R": "Right Arm",
    "thigh.L": "Left Leg", "thigh.R": "Right Leg",
}
