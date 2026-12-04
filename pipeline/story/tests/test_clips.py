"""Clip library: every clip is well-formed data on the canonical skeleton, and
layering/fading in pose_at behaves as documented. Pure Python (no Blender)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "blender"))

from engine import clips  # noqa: E402
from engine.skeleton import CANONICAL  # noqa: E402


def test_every_clip_is_valid_data():
    assert set(clips.ALL) >= {"idle", "walk", "run", "wave", "talk", "point", "cheer", "jump", "think", "aim", "swing"}
    for cid in clips.ALL:
        c = clips.get(cid)
        assert c["id"] == cid and c["frames"] > 0 and isinstance(c["loop"], bool)
        for bone, keys in c["tracks"].items():
            assert bone in CANONICAL, f"{cid}: {bone} is not a canonical bone"
            frames = [k[0] for k in keys]
            assert frames == sorted(frames) and 0 <= frames[0] and frames[-1] <= c["frames"], f"{cid}/{bone}: key frames"
            assert all(len(k[1]) == 3 for k in keys)
        for k in c["root"]:
            assert len(k[1]) == 3


def test_looping_clips_end_where_they_start():
    for cid in clips.ALL:
        c = clips.get(cid)
        if not c["loop"]:
            continue
        for bone, keys in c["tracks"].items():
            a = clips.sample_track(keys, 0, c["frames"], True)
            b = clips.sample_track(keys, c["frames"] - 1e-6, c["frames"], False)
            assert all(abs(x - y) < 1.0 for x, y in zip(a, b)), f"{cid}/{bone} jumps at the loop point"


def test_upper_layer_wins_and_fades():
    walk, wave = clips.get("walk"), clips.get("wave")
    pl = [{"clip": walk, "start": 0, "end": 100, "layer": 0},
          {"clip": wave, "start": 10, "end": 60, "layer": 1, "fade": 4}]
    before, _ = clips.pose_at(pl, 5)
    full, _ = clips.pose_at(pl, 30)
    expect = clips.sample_track(wave["tracks"]["upper_arm.R"], 20, wave["frames"], wave["loop"])
    assert full["upper_arm.R"] == expect, "the wave (layer 1) owns the right arm"
    assert full["thigh.L"] == clips.sample_track(walk["tracks"]["thigh.L"], 30, walk["frames"], True), "legs keep walking"
    fading, _ = clips.pose_at(pl, 10)  # first frame of the wave: 1/4 blended
    walk_arm = clips.sample_track(walk["tracks"]["upper_arm.R"], 10, walk["frames"], True)
    wave_arm = clips.sample_track(wave["tracks"]["upper_arm.R"], 0, wave["frames"], False)
    assert all(abs(f - (w + (v - w) * 0.25)) < 1e-9 for f, w, v in zip(fading["upper_arm.R"], walk_arm, wave_arm))
    assert before["upper_arm.R"] == clips.sample_track(walk["tracks"]["upper_arm.R"], 5, walk["frames"], True)


def test_jump_moves_the_root_up_and_back():
    j = clips.get("jump")
    _, mid = clips.pose_at([{"clip": j, "start": 0, "end": 30}], 15)
    _, end = clips.pose_at([{"clip": j, "start": 0, "end": 31}], 30)
    assert mid[2] > 0.4 and abs(end[2]) < 1e-9
