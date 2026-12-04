"""Rhubarb mouth shapes onto faces: every shape has an entry in every preset,
atlas tiles do not overlap, and a mouth shows the shape that started last."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "blender"))

from engine import visemes  # noqa: E402


def test_every_preset_covers_every_rhubarb_shape():
    for name, table in visemes.PRESETS.items():
        assert set(table) == set(visemes.SHAPES), name
        for shape, weights in table.items():
            assert all(0.0 <= w <= 1.0 for w in weights.values()), (name, shape)


def test_open_shapes_open_wider_than_closed_ones():
    simple = visemes.PRESETS["simple"]
    assert simple["D"]["Open"] > simple["C"]["Open"] > simple["B"]["Open"]
    assert simple["A"] == {"Closed": 1.0} and simple["X"] == {}
    arkit = visemes.PRESETS["arkit"]
    assert arkit["D"]["jawOpen"] > arkit["C"]["jawOpen"] > arkit["B"]["jawOpen"]


def test_atlas_tiles_are_distinct_and_inside_the_texture():
    offsets = {visemes.tile_offset(s) for s in visemes.SHAPES}
    assert len(offsets) == len(visemes.SHAPES)
    for x, y in offsets:
        assert 0 <= x < 1 and 0 <= y < 1
    # X (rest) is the top-left tile; an unknown shape shows rest.
    assert visemes.tile_offset("X") == (0.0, 2 / 3)
    assert visemes.tile_offset("?") == visemes.tile_offset("X")


def test_a_mouth_shows_the_cue_that_started_last():
    cues = [{"start": 0.0, "value": "X"}, {"start": 0.1, "value": "D"}, {"start": 0.3, "value": "A"}]
    table = visemes.PRESETS["simple"]
    assert visemes.weights_at(cues, 0.05, table) == {}
    assert visemes.weights_at(cues, 0.2, table)["Open"] == 1.0
    assert visemes.weights_at(cues, 0.3, table) == {"Closed": 1.0}
    assert visemes.weights_at([], 1.0, table) == {}
