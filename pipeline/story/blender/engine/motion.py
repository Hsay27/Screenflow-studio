"""Character positioning against the real scene geometry: walks that go
round obstacles, feet that follow the terrain, characters that keep apart.

The schedule (storyboard/timing.mjs) plans positions from named marks; it
cannot see the terrain or a crate in the way. Before the keys are set, the
director runs them through here:

  route_track(sc, track, ...)   detours round scenery on each walk
  settle_track(sc, track, ...)  every position on the ground below it, with
                                extra keys along each walk so the body
                                follows slopes and block steps
"""
import math

import bpy
from mathutils import Vector

from . import ik

STEP = 0.4  # metres between ground samples along a walk
RAY_HITS = 96  # surfaces a ray may pass through (characters standing in the way have many)
MAX_STEP = 0.55  # a walk steps up at most this much between samples (not onto a bench or a crate)
UP = 1.25  # metres above the planned height that a ground ray starts (a block step is 1)


def _skip(obj, ignore):
    top = obj
    while top.parent:
        top = top.parent
    return obj in ignore or top in ignore or top.type == "CAMERA" or obj.hide_render


def ground_z(sc, dg, x, y, z_hint, ignore):
    """Height of the walkable surface under (x, y) near z_hint, or None.
    Starts a little above z_hint so a ray does not land on a roof or tree top."""
    o = Vector((x, y, z_hint + UP))
    d = Vector((0, 0, -1))
    left = UP + 3.0
    for _ in range(RAY_HITS):
        hit, loc, nrm, _i, obj, _m = sc.ray_cast(dg, o, d, distance=left)
        if not hit:
            return None
        if _skip(obj, ignore) or nrm.z < 0.5 or obj.name.startswith(("mc_water", "sf_fx", "sf_weather")):
            step = o.z - loc.z + 0.01
            o, left = Vector((x, y, loc.z - 0.01)), left - step
            continue
        return loc.z
    return None


def first_hit(sc, dg, a, b, heights, ignore, end_margin=0.7):
    """Where a straight walk from a to b (x, y, z) first runs into scenery
    (rays at knee and chest height), or None. Hits within end_margin of b
    do not count: the walk ends next to what it walks to."""
    a3, b3 = Vector(a), Vector(b)
    flat = Vector((b3.x - a3.x, b3.y - a3.y, 0))
    length = flat.length
    if length < 0.3:
        return None
    d = flat.normalized()
    for h in heights:
        o = Vector((a3.x, a3.y, a3.z + h)) + d * 0.2
        left = length - end_margin - 0.2
        for _ in range(RAY_HITS):
            if left <= 0:
                break
            hit, loc, nrm, _i, obj, _m = sc.ray_cast(dg, o, d, distance=left)
            if not hit:
                break
            if _skip(obj, ignore) or nrm.z > 0.7:
                step = (loc - o).length + 0.02
                o, left = loc + d * 0.02, left - step
                continue
            return (loc.x, loc.y)
    return None


def _yaw(a, b):
    return math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) + 90


class hidden:
    """Take objects out of the scene's ray casts for a while (characters
    standing where a ray goes are not ground and not walls)."""

    def __init__(self, objs):
        self.objs = [o for o in objs if not o.hide_viewport]

    def __enter__(self):
        for o in self.objs:
            o.hide_viewport = True
        bpy.context.view_layer.update()
        return self

    def __exit__(self, *exc):
        for o in self.objs:
            o.hide_viewport = False
        bpy.context.view_layer.update()
        return False


def route_track(sc, track, height, ignore, report):
    """Detour each planned walk (track["moves"]: [f0, f1, from, to, kind]) round
    scenery. Adds a waypoint key and the turns at it; notes it in report."""
    if not track.get("moves"):
        return
    dg = bpy.context.evaluated_depsgraph_get()
    heights = (0.15 * height, 0.27 * height, 0.5 * height, 0.8 * height)  # low enough for a bench seat
    for mv in track["moves"]:
        f0, f1, a, b = mv[0], mv[1], mv[2], mv[3]
        if len(mv) > 4 and mv[4] in ("climb", "fall", "jump"):
            continue

        def blocked(p, q, z=a[2]):
            return first_hit(sc, dg, (p[0], p[1], z), (q[0], q[1], z), heights, ignore)
        path = ik.route((a[0], a[1]), (b[0], b[1]), blocked)
        if len(path) < 3:
            continue
        w = path[1]
        la = math.hypot(w[0] - a[0], w[1] - a[1])
        lb = math.hypot(b[0] - w[0], b[1] - w[1])
        fw = f0 + round((f1 - f0) * la / (la + lb))
        wz = a[2] + (b[2] - a[2]) * la / (la + lb)
        track["keys"].append([fw, [w[0], w[1], wz]])
        # Face the first leg, then turn onto the second at the waypoint.
        y1, y2 = _yaw(a, w), _yaw(w, b)
        track["yaw"] = [k for k in track["yaw"] if not (f0 < k[0] <= f1)]
        track["yaw"] += [[min(fw, f0 + 5), y1], [max(f0 + 6, fw - 3), y1], [min(f1, fw + 4), y2]]
        report.append({"from": [round(a[0], 2), round(a[1], 2)], "to": [round(b[0], 2), round(b[1], 2)],
                       "via": [round(w[0], 2), round(w[1], 2)], "frames": [f0, f1]})


def settle_track(sc, track, ignore):
    """Put every planned position on the ground below it. Walks get a key every
    STEP metres so the body follows slopes and steps. Frames inside
    track["fixed"] ([s, e] ranges: climbing, jumping, falling) are left alone."""
    keys = sorted(track["keys"], key=lambda k: k[0])
    if not keys:
        return
    dg = bpy.context.evaluated_depsgraph_get()
    fixed = track.get("fixed", [])

    def is_fixed(f):
        return any(s <= f <= e for s, e in fixed)

    walks = [(m[0], m[1]) for m in track.get("moves", []) if len(m) < 5 or m[4] in ("walk", "run", "sprint")]

    def walking(f):  # jumps land on high platforms; walks do not step onto furniture
        return any(s < f <= e for s, e in walks)

    dense = []
    for i, (f, p) in enumerate(keys):
        dense.append([f, list(p)])
        if i + 1 < len(keys):
            f2, q = keys[i + 1]
            d = math.hypot(q[0] - p[0], q[1] - p[1])
            n = int(d / STEP)
            if n > 1 and f2 - f > n and not is_fixed(f) and not is_fixed(f2):
                for k in range(1, n):
                    u = k / n
                    dense.append([f + round((f2 - f) * u), [p[j] + (q[j] - p[j]) * u for j in range(3)]])
    out = []
    for f, p in sorted(dense, key=lambda k: k[0]):
        if not is_fixed(f):
            z = ground_z(sc, dg, p[0], p[1], p[2], ignore)
            prev = out[-1][1][2] if out and not is_fixed(out[-1][0]) else None
            if z is not None and prev is not None and z - prev > MAX_STEP and walking(f):
                z = prev  # furniture in the way, not ground to walk up onto
            if z is not None:
                p = [p[0], p[1], z]
        if out and out[-1][0] == f:
            out[-1] = [f, p]
        else:
            out.append([f, p])
    track["keys"] = out


def separation(positions, min_gap=0.55):
    """Pairs of characters standing closer than min_gap (centre to centre) at
    the same frame: [(a, b, frame, distance)]. positions: {id: {frame: (x, y, z)}}."""
    ids = sorted(positions)
    out = []
    for i, a in enumerate(ids):
        for b in ids[i + 1:]:
            for f, p in positions[a].items():
                q = positions[b].get(f)
                if q is None:
                    continue
                d = math.hypot(p[0] - q[0], p[1] - q[1])
                if d < min_gap and abs(p[2] - q[2]) < 1.0:
                    out.append((a, b, f, round(d, 2)))
                    break
    return out
