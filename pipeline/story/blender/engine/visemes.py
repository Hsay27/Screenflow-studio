"""Rhubarb mouth shapes and how faces show them (pure tables, no Blender).

Rhubarb Lip Sync shapes: A closed (M B P), B slightly open (K S T EE),
C open (EH AE), D wide open (AA), E rounded (AO ER), F puckered (UW OW W),
G teeth on lip (F V), H tongue up (L), X rest.
"""
SHAPES = "XABCDEFGH"

# Rhubarb shape -> shape-key weights, per naming scheme.
PRESETS = {
    # The generated mouth (mouths.build_shapekey_mouth).
    "simple": {
        "X": {}, "A": {"Closed": 1.0}, "B": {"Open": 0.2, "Wide": 0.4}, "C": {"Open": 0.5, "Wide": 0.3},
        "D": {"Open": 1.0, "Wide": 0.2}, "E": {"Open": 0.55, "Round": 0.5}, "F": {"Round": 1.0, "Open": 0.15},
        "G": {"Open": 0.15, "Wide": 0.5}, "H": {"Open": 0.45},
    },
    # Apple ARKit blend shapes (common on imported facial rigs).
    "arkit": {
        "X": {}, "A": {"mouthClose": 0.6, "mouthPressLeft": 0.5, "mouthPressRight": 0.5},
        "B": {"jawOpen": 0.12, "mouthStretchLeft": 0.3, "mouthStretchRight": 0.3},
        "C": {"jawOpen": 0.35, "mouthStretchLeft": 0.2, "mouthStretchRight": 0.2},
        "D": {"jawOpen": 0.7}, "E": {"jawOpen": 0.35, "mouthFunnel": 0.5},
        "F": {"mouthPucker": 0.8, "jawOpen": 0.1}, "G": {"mouthRollLower": 0.5, "jawOpen": 0.1},
        "H": {"jawOpen": 0.3},
    },
    # Oculus / Ready Player Me visemes.
    "oculus": {
        "X": {"viseme_sil": 1.0}, "A": {"viseme_PP": 1.0}, "B": {"viseme_kk": 0.8}, "C": {"viseme_E": 1.0},
        "D": {"viseme_aa": 1.0}, "E": {"viseme_O": 1.0}, "F": {"viseme_U": 1.0}, "G": {"viseme_FF": 1.0},
        "H": {"viseme_nn": 1.0},
    },
}

# Expressions on a shape-key mouth (the eyes and brows stay on face bones).
EXPRESSION_KEYS = {
    "simple": {"happy": {"Smile": 0.8}, "smug": {"Smile": 0.5}, "sad": {"Frown": 0.8}, "angry": {"Frown": 0.5},
               "scared": {"Frown": 0.4, "Open": 0.2}, "surprised": {"Open": 0.35, "Round": 0.4}},
    "arkit": {"happy": {"mouthSmileLeft": 0.7, "mouthSmileRight": 0.7}, "sad": {"mouthFrownLeft": 0.7, "mouthFrownRight": 0.7},
              "angry": {"browDownLeft": 0.7, "browDownRight": 0.7}, "surprised": {"browInnerUp": 0.8, "jawOpen": 0.2}},
}
BLINK_KEYS = (("eyeBlinkLeft", "eyeBlinkRight"), ("Blink",), ("blink",))

# Texture mouths: a 3x3 atlas of 16 px tiles in SHAPES order, left to right, top to bottom.
ATLAS_COLS, ATLAS_ROWS, TILE = 3, 3, 16


def tile_offset(shape):
    """UV offset that shows one shape's tile through a plane mapped to one tile."""
    i = SHAPES.index(shape) if shape in SHAPES else 0
    col, row = i % ATLAS_COLS, ATLAS_ROWS - 1 - i // ATLAS_COLS
    return (col / ATLAS_COLS, row / ATLAS_ROWS)


def weights_at(cues, t, table):
    """Shape-key weights a mouth shows at time t (s): the cue that started last."""
    current = "X"
    for c in cues:
        if c["start"] <= t + 1e-9:
            current = c["value"]
        else:
            break
    return dict(table.get(current, {}))
