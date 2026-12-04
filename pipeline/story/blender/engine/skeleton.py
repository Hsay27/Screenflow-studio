"""The canonical humanoid skeleton every rig is mapped onto. Pure Python (no bpy).

All animation clips are written once against these bone names and retargeted
to any rig (block, R6, R15, stylized, imported) through a bone map
{canonical name: rig bone name}. A rig may lack bones (a block rig has no
forearm); clips simply skip them.

Character frame: the character faces -Y, +Z is up, +X is the character's
LEFT (so ".L" bones sit at +X). The canonical rest pose is an "I-pose": arms
hanging straight down, legs straight, feet pointing forward.
"""

CANONICAL = [
    "root", "hips", "spine", "chest", "neck", "head",
    "shoulder.L", "upper_arm.L", "forearm.L", "hand.L",
    "shoulder.R", "upper_arm.R", "forearm.R", "hand.R",
    "thigh.L", "shin.L", "foot.L",
    "thigh.R", "shin.R", "foot.R",
]

PARENT = {
    "root": None, "hips": "root", "spine": "hips", "chest": "spine", "neck": "chest", "head": "neck",
    "thigh.L": "hips", "shin.L": "thigh.L", "foot.L": "shin.L",
    "thigh.R": "hips", "shin.R": "thigh.R", "foot.R": "shin.R",
}
for _s in ("L", "R"):
    PARENT[f"shoulder.{_s}"] = "chest"
    PARENT[f"upper_arm.{_s}"] = f"shoulder.{_s}"
    PARENT[f"forearm.{_s}"] = f"upper_arm.{_s}"
    PARENT[f"hand.{_s}"] = f"forearm.{_s}"

# Rest direction of each bone (head -> tail) in the character frame.
REST_DIR = {
    "root": (0, -1, 0), "hips": (0, 0, 1), "spine": (0, 0, 1), "chest": (0, 0, 1),
    "neck": (0, 0, 1), "head": (0, 0, 1),
    "shoulder.L": (1, 0, 0), "shoulder.R": (-1, 0, 0),
    "thigh.L": (0, 0, -1), "shin.L": (0, 0, -1), "foot.L": (0, -1, 0),
    "thigh.R": (0, 0, -1), "shin.R": (0, 0, -1), "foot.R": (0, -1, 0),
}
for _s in ("L", "R"):
    for _b in ("upper_arm", "forearm", "hand"):
        REST_DIR[f"{_b}.{_s}"] = (0, 0, -1)

# The minimum a rig needs to be driven by the clips.
REQUIRED = ["hips", "head"]


def chain_order(names):
    """Canonical names sorted parents-first."""
    def depth(n):
        d = 0
        while PARENT.get(n):
            n = PARENT[n]
            d += 1
        return d
    return sorted(names, key=lambda n: (depth(n), CANONICAL.index(n)))


def nearest_mapped_parent(name, mapped):
    """The closest canonical ancestor of `name` that the rig has, or None."""
    p = PARENT.get(name)
    while p and p not in mapped:
        p = PARENT.get(p)
    return p
