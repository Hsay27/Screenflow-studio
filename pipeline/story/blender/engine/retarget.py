"""Drive any armature with canonical clips (see clips.py, skeleton.py).

    d = Driver(armature_obj, bone_map, facing_deg=0)
    d.bake(placements, frame_start, frame_end)   # keyframes the mapped bones

Works in the armature's own space, so it does not matter how the rig was
built or imported (Y-up glTF, rotated parents, centimetre scale). Each frame:
1. clips.pose_at() gives local rotations per canonical bone (character frame);
2. those are chained down the canonical hierarchy into character-frame deltas;
3. limb bones are first aligned to the canonical I-pose (so a T-pose rig and
   a block rig play the same clip the same way), then the delta is applied;
4. the result is turned back into each bone's local pose (matrix_basis).
Bones that are not mapped keep their rest pose relative to their parent.

Controls per frame (bake(..., ctl=fn(frame) -> dict), all in the mover's
local space, i.e. the character's own frame before it is moved and turned):
  look   (direction, weight)       head and chest turn to look along it
  reach  {"L"|"R": (point, weight)} arm IK: the hand goes to the point (two
                                   bones with a pole when the rig has a
                                   forearm, else the one-piece arm aims at it)
  lock   0..1                      the lowest foot is held on the floor
  body   0..1                      ... or the lowest point of the whole body (lying)
  pin    (hips height, weight)     hips held at a height (sitting on a seat)
"""
import math

from mathutils import Euler, Matrix, Quaternion, Vector

from . import clips as clip_lib
from . import ik, skeleton

# Only limbs are re-aimed to the I-pose; the torso keeps the rig's own rest.
ALIGN = {f"{b}.{s}" for b in ("upper_arm", "forearm", "thigh", "shin") for s in ("L", "R")}
LEGS = [f"{b}.{s}" for b in ("thigh", "shin", "foot") for s in ("L", "R")]
LIMB_RADIUS = 0.06  # of the character height: a horizontal limb rests this far above the floor


class Driver:
    def __init__(self, arm, bone_map, facing_deg=0.0, align=True):
        self.arm = arm
        bones = arm.data.bones
        self.map = {c: n for c, n in bone_map.items() if n in bones and c in skeleton.PARENT}
        self.canon_of = {n: c for c, n in self.map.items()}
        mw = arm.matrix_world
        self.face = Quaternion((0, 0, 1), math.radians(facing_deg))
        self.C = mw.to_quaternion().inverted() @ self.face  # character frame -> armature space
        self.Ci = self.C.inverted()
        self.order = []
        stack = [b for b in bones if b.parent is None]
        while stack:
            b = stack.pop(0)
            self.order.append(b)
            stack += list(b.children)
        self.rest = {b.name: b.matrix_local.copy() for b in bones}
        self.rest_inv = {k: v.inverted() for k, v in self.rest.items()}
        self.align = {}
        for c, n in self.map.items():
            q = Quaternion()
            if align and c in ALIGN:
                b = bones[n]
                d_rest = (b.tail_local - b.head_local)
                if d_rest.length > 1e-9:
                    d_can = self.C @ Vector(skeleton.REST_DIR[c])
                    q = d_rest.normalized().rotation_difference(d_can.normalized())
            self.align[n] = q
        # Hip height in world units, for scaling root offsets (clips assume 1 m hips).
        wz = [(mw @ b.head_local).z for b in bones] + [(mw @ b.tail_local).z for b in bones]
        hips = self.map.get("hips") or self.map.get("root")
        self.hip_h = ((mw @ bones[hips].head_local).z - min(wz)) if hips else 1.0
        self.hip_h = max(self.hip_h, 1e-3)
        self.to_arm = mw.inverted().to_3x3()  # world vector -> armature space (incl. scale)
        # The driver is made with the mover at the origin, so the armature's world
        # matrix is also armature space -> mover space.
        self.rel = mw.copy()
        self.rel_inv = mw.inverted()
        self.length = {n: (bones[n].tail_local - bones[n].head_local).length for n in self.canon_of}
        self.height = max(wz) - min(wz) if wz else 1.8
        self.legs = [self.map[c] for c in LEGS if c in self.map]
        # The rest pose's lowest point, measured exactly as _lowest measures a
        # posed one (a flat foot bone rests on its thickness): otherwise rigs
        # with horizontal foot bones would stand that thickness off the floor.
        r = LIMB_RADIUS * self.height

        def low_of(n):
            h, t = self.rel @ bones[n].head_local, self.rel @ bones[n].tail_local
            d = t - h
            flat = 1.0 - abs(d.z) / d.length if d.length > 1e-9 else 0.0
            return min(h.z, t.z) - r * flat
        self.rest_low = min(low_of(n) for n in self.legs) if self.legs else None
        self.prev_q = {}
        for pb in arm.pose.bones:
            if pb.name in self.canon_of:
                pb.rotation_mode = "QUATERNION"

    def _deltas(self, local):
        """Character-frame world deltas for all canonical bones."""
        D = {}
        for c in skeleton.chain_order(list(skeleton.PARENT)):
            r = local.get(c)
            q = Euler(clip_lib.deg(r), "XYZ").to_quaternion() if r else Quaternion()
            p = skeleton.PARENT[c]
            D[c] = (D[p] @ q) if p else q
        return D

    def _solve(self, D, off, reach):
        """Hierarchical pass: armature-space matrices per bone, with arm IK."""
        pose_m, out = {}, {}
        hips = self.map.get("hips") or self.map.get("root")
        ik_end = {}
        for b in self.order:
            n = b.name
            if b.parent:
                pn = b.parent.name
                base = pose_m[pn] @ self.rest_inv[pn] @ self.rest[n]
            else:
                base = self.rest[n].copy()
            c = self.canon_of.get(n)
            if c is None:
                pose_m[n] = base
                continue
            d_arm = self.C @ D[c] @ self.Ci
            q = d_arm @ self.align[n] @ self.rest[n].to_quaternion()
            head = base.translation.copy()
            if n == hips:
                head += off
            side = c[-1] if c.startswith(("upper_arm.", "forearm.")) else None
            if side and side in reach:
                T, w = reach[side]
                if c.startswith("upper_arm."):
                    fore = self.map.get(f"forearm.{side}")
                    if fore:
                        sgn = 1 if side == "L" else -1
                        pole = head + self.to_arm @ (self.face @ Vector((0.35 * sgn, 0.45, -1.0)))
                        elbow, end = ik.two_bone(tuple(head), tuple(T), self.length[n], self.length[fore], tuple(pole))
                        want, ik_end[side] = Vector(elbow) - head, Vector(end)
                    else:
                        want = T - head
                else:
                    want = ik_end.get(side, T) - head
                cur = q @ Vector((0, 1, 0))
                if want.length > 1e-6:
                    fix = cur.rotation_difference(want.normalized())
                    q = Quaternion().slerp(fix, w) @ q
            m = Matrix.Translation(head) @ q.to_matrix().to_4x4()
            pose_m[n] = m
            out[n] = base.inverted() @ m
        return pose_m, out

    def _lowest(self, pose_m, body):
        """Lowest point (mover-space z) of the legs, or of the whole body when
        lying; a limb lying flat rests on its thickness, not its centre line."""
        names = list(self.canon_of) if body else self.legs
        r = LIMB_RADIUS * self.height
        low = None
        for n in names:
            if self.canon_of[n] == "root":
                continue
            m = pose_m[n]
            h = self.rel @ m.translation
            t = self.rel @ (m @ Vector((0, self.length[n], 0)))
            d = t - h
            flat = 1.0 - abs(d.z) / d.length if d.length > 1e-9 else 0.0
            z = min(h.z, t.z) - r * flat
            low = z if low is None else min(low, z)
        return low

    def pose(self, local, root_offset, ctl=None):
        """Return {bone name: matrix_basis} for the mapped bones."""
        ctl = ctl or {}
        look = ctl.get("look")
        if look and look[1] > 1e-3:
            d = self.face.inverted() @ Vector(look[0])
            yaw, pitch = ik.look_angles(tuple(d))
            w = look[1]
            local = dict(local)
            for bone, ky, kp in (("head", 0.7, 0.8), ("chest", 0.3, 0.2)):
                v = list(local.get(bone, [0.0, 0.0, 0.0]))
                v[0] += pitch * kp * w
                v[2] += yaw * ky * w
                local[bone] = v
        D = self._deltas(local)
        off = self.to_arm @ (self.face @ (Vector(root_offset) * self.hip_h))
        reach = {}
        for side, (p, w) in (ctl.get("reach") or {}).items():
            if w > 1e-3:
                reach[side] = (self.rel_inv @ Vector(p), w)
        pose_m, out = self._solve(D, off, reach)
        lock, body = ctl.get("lock", 0.0), ctl.get("body", 0.0)
        pin = ctl.get("pin")
        hips = self.map.get("hips") or self.map.get("root")
        dz = 0.0
        if self.rest_low is not None and (lock > 1e-3 or body > 1e-3):
            low = self._lowest(pose_m, body > 0.5)
            dz = (self.rest_low - low) * max(lock, body)
        if pin and pin[1] > 1e-3 and hips:
            now = (self.rel @ pose_m[hips].translation).z
            dz = dz * (1 - pin[1]) + (pin[0] - now) * pin[1]
        if abs(dz) > 1e-5:
            off = off + self.to_arm @ Vector((0, 0, dz))
            pose_m, out = self._solve(D, off, reach)
        self.last = pose_m
        return out

    def bake(self, placements, frame_start, frame_end, step=1, ctl=None):
        """Keyframe the mapped bones from a clip timeline (frames are scene frames).
        ctl(frame) -> controls (see the module notes); without it the feet are
        held on the floor except while a clip that leaves it plays."""
        pb = self.arm.pose.bones
        hips = self.map.get("hips") or self.map.get("root")
        for f in range(frame_start, frame_end + 1, step):
            local, root = clip_lib.pose_at(placements, f)
            lock, body = clip_lib.support(placements, f)
            c = {"lock": lock, "body": body}
            if ctl:
                c.update(ctl(f) or {})
            for n, basis in self.pose(local, root, c).items():
                q = basis.to_quaternion()
                prev = self.prev_q.get(n)
                if prev is not None and prev.dot(q) < 0:
                    q.negate()
                self.prev_q[n] = q
                p = pb[n]
                p.rotation_quaternion = q
                p.keyframe_insert("rotation_quaternion", frame=f)
                if n == hips:
                    p.location = basis.translation
                    p.keyframe_insert("location", frame=f)

    def hip_height(self):
        """Height of the hips above the floor in the rest pose (mover space)."""
        hips = self.map.get("hips") or self.map.get("root")
        z = (self.rel @ self.rest[hips].translation).z if hips else 1.0
        return z - (self.rest_low or 0.0)

    def rest_pose_matrices(self):
        """Pose with no clip: the rig re-aimed to the canonical I-pose."""
        return self.pose({}, (0, 0, 0))


def facing_from_map(arm, bone_map):
    """Guess the facing (degrees about Z) from where the rig's left/right bones are."""
    mw = arm.matrix_world
    b = arm.data.bones
    for l, r in (("thigh.L", "thigh.R"), ("upper_arm.L", "upper_arm.R"), ("shoulder.L", "shoulder.R"), ("foot.L", "foot.R")):
        if bone_map.get(l) in b and bone_map.get(r) in b:
            v = (mw @ b[bone_map[l]].head_local) - (mw @ b[bone_map[r]].head_local)
            if math.hypot(v.x, v.y) > 1e-6:
                return math.degrees(math.atan2(v.y, v.x))  # +X (left) of the character frame
    return 0.0
