"""Inverse kinematics and placement maths. Pure Python (no bpy), so it is
unit-tested without Blender; retarget.py and motion.py call it with plain
tuples.

  two_bone(S, T, L1, L2, pole)   elbow/knee position for a two-bone chain
  look_angles(d)                 head yaw/pitch (degrees) to look along d
  ground_shift(points, floor)    how far to move a body so its lowest point rests on the floor
  smooth(values, k)              moving average (camera paths)
  route(a, b, blocked)           a detour round an obstacle on a straight walk
"""
import math


def _sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def _add(a, b):
    return tuple(x + y for x, y in zip(a, b))


def _mul(a, k):
    return tuple(x * k for x in a)


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _len(a):
    return math.sqrt(_dot(a, a))


def _norm(a):
    n = _len(a)
    return _mul(a, 1 / n) if n > 1e-12 else (0.0, 0.0, 0.0)


def two_bone(S, T, L1, L2, pole):
    """Shoulder S, target T, bone lengths L1 (upper) and L2 (lower), and a
    pole point the elbow bends towards. Returns (elbow, end): the end is T,
    or the nearest reachable point on the line S->T when T is out of reach.
    The elbow lies in the plane of S, T and the pole."""
    d_vec = _sub(T, S)
    d = _len(d_vec)
    reach = L1 + L2
    lo = abs(L1 - L2)
    u = _norm(d_vec) if d > 1e-9 else (0.0, 0.0, -1.0)
    d = min(max(d, lo + 1e-6), reach - 1e-6)
    end = _add(S, _mul(u, d))
    a = (L1 * L1 - L2 * L2 + d * d) / (2 * d)
    h = math.sqrt(max(0.0, L1 * L1 - a * a))
    # Bend direction: the pole's component perpendicular to the chain.
    p = _sub(pole, S)
    perp = _sub(p, _mul(u, _dot(p, u)))
    if _len(perp) < 1e-9:  # pole on the chain line: pick any perpendicular
        perp = (0.0, 0.0, 1.0) if abs(u[2]) < 0.9 else (1.0, 0.0, 0.0)
        perp = _sub(perp, _mul(u, _dot(perp, u)))
    perp = _norm(perp)
    elbow = _add(_add(S, _mul(u, a)), _mul(perp, h))
    return elbow, end


def look_angles(d, max_yaw=75.0, max_pitch=30.0):
    """(yaw, pitch) in degrees for a head that faces -Y in the character frame
    (+X is its left) to look along d. yaw > 0 turns left; pitch > 0 looks down
    (the clip convention). Clamped to what a neck can do."""
    x, y, z = d
    yaw = math.degrees(math.atan2(x, -y))
    pitch = -math.degrees(math.atan2(z, math.hypot(x, y)))
    return max(-max_yaw, min(max_yaw, yaw)), max(-max_pitch, min(max_pitch, pitch))


def ground_shift(zs, floor):
    """Vertical shift that puts the lowest of the heights `zs` on `floor`."""
    return floor - min(zs) if zs else 0.0


def smooth(values, k=4):
    """Centred moving average over 2k+1 samples (ends use what exists)."""
    out = []
    n = len(values)
    for i in range(n):
        lo, hi = max(0, i - k), min(n, i + k + 1)
        win = values[lo:hi]
        if isinstance(values[0], (tuple, list)):
            out.append(tuple(sum(v[j] for v in win) / len(win) for j in range(len(values[0]))))
        else:
            out.append(sum(win) / len(win))
    return out


def ease(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)


def route(a, b, blocked, clearance=0.8):
    """A walk from a to b (2D points) round one obstacle. blocked(p, q) returns
    the point where the segment p->q first hits something, or None. Returns
    the path [a, ..., b]: straight when clear, else through one waypoint beside
    the obstacle (the shorter clear side), else straight (nothing better)."""
    hit = blocked(a, b)
    if hit is None:
        return [a, b]
    d = (b[0] - a[0], b[1] - a[1])
    n = math.hypot(*d) or 1.0
    side = (-d[1] / n, d[0] / n)
    best = None
    for k in (1.0, 1.6, 2.4):
        for s in (1, -1):
            w = (hit[0] + side[0] * s * clearance * k, hit[1] + side[1] * s * clearance * k)
            if blocked(a, w) is None and blocked(w, b) is None:
                length = math.hypot(w[0] - a[0], w[1] - a[1]) + math.hypot(b[0] - w[0], b[1] - w[1])
                if best is None or length < best[0]:
                    best = (length, w)
        if best:
            return [a, best[1], b]
    return [a, b]


def segment_overlap(a0, a1, b0, b1):
    """Overlap of two frame ranges [a0, a1) and [b0, b1) in frames."""
    return max(0, min(a1, b1) - max(a0, b0))
