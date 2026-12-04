"""IK and placement maths (engine/ik.py) and the new blending options in
clips.pose_at. Pure Python (no Blender)."""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "blender"))

from engine import clips, ik  # noqa: E402


def dist(a, b):
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def test_two_bone_reaches_a_target_in_range_with_exact_bone_lengths():
    S, T = (0.0, 0.0, 1.4), (0.2, -0.35, 1.0)
    elbow, end = ik.two_bone(S, T, 0.3, 0.28, (0.2, 0.4, 0.4))
    assert dist(end, T) < 1e-9
    assert abs(dist(S, elbow) - 0.3) < 1e-9 and abs(dist(elbow, end) - 0.28) < 1e-9


def test_two_bone_elbow_bends_towards_the_pole():
    S, T = (0.0, 0.0, 0.0), (0.0, -0.4, 0.0)
    for pole, sign in (((0, -0.2, 1.0), 1), ((0, -0.2, -1.0), -1)):
        elbow, _ = ik.two_bone(S, T, 0.3, 0.3, pole)
        assert elbow[2] * sign > 0.1


def test_two_bone_out_of_reach_stretches_straight_towards_the_target():
    S, T = (0.0, 0.0, 0.0), (0.0, -2.0, 0.0)
    elbow, end = ik.two_bone(S, T, 0.3, 0.3, (0, 0, -1))
    assert abs(dist(S, end) - 0.6) < 1e-5 and end[1] < 0 and abs(end[0]) < 1e-9
    assert abs(dist(S, elbow) - 0.3) < 1e-6


def test_look_angles_follow_the_clip_convention_and_clamp():
    yaw, pitch = ik.look_angles((0, -1, 0))
    assert abs(yaw) < 1e-9 and abs(pitch) < 1e-9
    yaw, _ = ik.look_angles((1, -1, 0))  # to the character's left (+X)
    assert abs(yaw - 45) < 1e-9
    _, pitch = ik.look_angles((0, -1, -1))  # down
    assert abs(pitch - 30) < 1e-9  # clamped from 45
    yaw, _ = ik.look_angles((0, 1, 0))  # straight behind: the neck stops at 75
    assert abs(abs(yaw) - 75) < 1e-9


def test_route_goes_round_an_obstacle_on_the_clear_side():
    # A wall from y=-1 to y=0.6 across x=2: the walk from (0,0) to (4,0) must pass below it.
    def blocked(p, q):
        if (p[0] - 2) * (q[0] - 2) > 0:
            return None
        u = (2 - p[0]) / (q[0] - p[0])
        y = p[1] + (q[1] - p[1]) * u
        return (2.0, y) if -1.0 <= y <= 0.6 else None
    path = ik.route((0, 0), (4, 0), blocked)
    assert len(path) == 3 and path[1][1] > 0.6
    assert ik.route((0, 0), (4, 0), lambda p, q: None) == [(0, 0), (4, 0)]


def test_smooth_keeps_length_and_averages():
    out = ik.smooth([0, 0, 10, 0, 0], 1)
    assert len(out) == 5 and abs(out[2] - 10 / 3) < 1e-9
    pts = ik.smooth([(0, 0), (1, 1), (2, 2)], 1)
    assert pts[1] == (1.0, 1.0)


def test_rate_and_offset_change_where_a_clip_is_sampled():
    walk = clips.get("walk")
    base = {"clip": walk, "start": 10, "end": 100, "layer": 0}
    a, _ = clips.pose_at([{**base, "rate": 2.0}], 16)
    b, _ = clips.pose_at([base], 22)
    assert a["thigh.L"] == b["thigh.L"], "double speed: 6 frames in = 12 clip frames"
    c, _ = clips.pose_at([{**base, "offset": 12}], 10)
    d, _ = clips.pose_at([base], 22)
    assert c["thigh.L"] == d["thigh.L"]


def test_additive_layers_add_on_top_of_what_is_below():
    idle, slump = clips.get("idle"), clips.get("slump")
    assert slump["additive"]
    pl = [{"clip": idle, "start": 0, "end": 200, "layer": 0},
          {"clip": slump, "start": 0, "end": 200, "layer": 3, "additive": True}]
    both, _ = clips.pose_at(pl, 40)
    only, _ = clips.pose_at(pl[:1], 40)
    add = clips.sample_track(slump["tracks"]["chest"], 40, slump["frames"], True)
    assert all(abs(x - (y + z)) < 1e-9 for x, y, z in zip(both["chest"], only["chest"], add))


def test_weight_and_separate_fades():
    p = {"clip": clips.get("wave"), "start": 10, "end": 50, "fade_in": 10, "fade_out": 0, "weight": 0.5}
    assert abs(clips.weight_at(p, 14) - 0.25) < 1e-9
    assert abs(clips.weight_at(p, 49) - 0.5) < 1e-9


def test_support_turns_the_ground_lock_off_for_jumps_and_on_for_lying():
    jump, lie = clips.get("jump"), clips.get("lie")
    lock, body = clips.support([{"clip": jump, "start": 0, "end": 30}], 15)
    assert lock == 0.0 and body == 0.0
    lock, body = clips.support([{"clip": lie, "start": 0, "end": 30}], 15)
    assert lock == 1.0 and body == 1.0
    lock, _ = clips.support([{"clip": clips.get("idle"), "start": 0, "end": 30}], 15)
    assert lock == 1.0


def test_natural_speed_matches_the_walk_and_run_paces():
    # Path speeds the schedule uses for 1.8 m characters (hips ~0.9 m): walk 1.4 m/s, run 3.6 m/s.
    walk = clips.natural_speed(clips.get("walk"), 0.9)
    run = clips.natural_speed(clips.get("run"), 0.9)
    sprint = clips.natural_speed(clips.get("sprint"), 0.9)
    assert 1.1 < walk < 1.8 and 2.6 < run < 4.6 and sprint > run
    assert clips.natural_speed(clips.get("wave"), 0.9) == 0.0


def test_every_new_clip_has_metadata_the_director_reads():
    for cid in clips.ALL:
        info = clips.info(cid)
        assert info["layer"] in ("base", "full", "upper", "add"), cid
        if info["reach"]:
            assert info["reach"]["hand"] in ("L", "R", "both") and 0 <= info["reach"]["frame"] <= info["frames"]
        for k in ("contact", "release"):
            if info[k] is not None:
                assert 0 <= info[k] <= info["frames"], (cid, k)
    for emotion, cid in clips.EMOTION_BODY.items():
        assert clips.get(cid)["additive"], f"{emotion} body language must add on top"
    left = clips.get("punch_left")
    assert "upper_arm.L" in left["tracks"] and left["contact"] == clips.get("punch")["contact"]
