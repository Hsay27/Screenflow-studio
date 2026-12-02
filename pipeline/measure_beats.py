#!/usr/bin/env python3
"""Measure how long each narrated line takes, so the edit can be cut to the voice.

  measure_beats.py <rec_dir> <name> [--provider elevenlabs|say] [--voice V] [--speed S]

Reads <rec_dir>/beats.json — [{"a": action time (s), "ui": settle time (s), "text": line or ""}] —
speaks every non-empty line in its own 12 s window and writes <rec_dir>/durations.txt
(seconds per spoken line, in order). Speech is cached by narrate.mjs, so measuring and
the final narration never bill the same line twice.
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sfcli import HOME, node_bin, work_path  # noqa: E402

if len(sys.argv) < 3:
    sys.exit(__doc__)
rec, name = work_path(sys.argv[1]), sys.argv[2]
extra = sys.argv[3:]
N = os.path.expanduser(os.environ.get("SCREENFLOW_NARRATION", os.path.join(HOME, "narration")))
os.makedirs(N, exist_ok=True)

lines = [b["text"] for b in json.load(open(os.path.join(rec, "beats.json"))) if b["text"]]
WINDOW = 12000
script = {
    "outputDurationMs": len(lines) * WINDOW,
    "clips": [[0, len(lines) * WINDOW, 0, 1]],
    "segments": [{"start": i * WINDOW + 200, "maxEnd": (i + 1) * WINDOW - 200, "text": t} for i, t in enumerate(lines)],
}
path = os.path.join(N, f"{name}-measure.json")
json.dump(script, open(path, "w"))
here = os.path.dirname(os.path.abspath(__file__))
subprocess.run([node_bin(), os.path.join(here, "narrate.mjs"), path, *extra], check=True)
segs = json.load(open(os.path.join(N, f"{name}-measure.captions.json")))["segments"]
durs = [(s["end"] - s["start"]) / 1000 for s in segs]
too_long = [lines[i][:50] for i, d in enumerate(durs) if d > (WINDOW - 400) / 1000]
if too_long:
    sys.exit(f"These lines are longer than {WINDOW // 1000}s — split them: {too_long}")
open(os.path.join(rec, "durations.txt"), "w").write(" ".join(f"{d:.2f}" for d in durs))
print(f"{len(durs)} lines, {sum(durs):.1f}s of speech → {os.path.join(rec, 'durations.txt')}")
