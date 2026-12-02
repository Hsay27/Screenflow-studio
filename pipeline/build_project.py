#!/usr/bin/env python3
"""Turn screen.mov + tour-log.json into a ScreenFlow project folder.

  build_project.py <latency_ms> <recording_dir> [project name]
latency_ms = how long after T0 the video's first frame was captured (sync).
"""
import json
import math
import os
import shutil
import struct
import sys
import uuid
from datetime import datetime, timedelta, timezone

if len(sys.argv) < 3:
    sys.exit("usage: build_project.py <latency_ms> <recording_dir> [project name]")
HERE = os.path.expanduser(sys.argv[2])
NAME = sys.argv[3] if len(sys.argv) > 3 else "Product tour"
LAT = float(sys.argv[1]) if len(sys.argv) > 1 else 0.0
log = json.load(open(os.path.join(HERE, "tour-log.json")))
W, H = log["geo"]["w"], log["geo"]["h"]

b = open(os.path.join(HERE, "screen.mov"), "rb").read()
i = b.find(b"mvhd")
ts, dur = struct.unpack(">II", b[i + 16 : i + 24]) if b[i + 4] == 0 else struct.unpack(">IQ", b[i + 24 : i + 36])
DUR = dur / ts * 1000

def ease(p):
    return 0.5 - 0.5 * math.cos(math.pi * max(0, min(1, p)))

pointer = []
clicks = []
# Actions: a 'move' followed by a 'click' within 1 s is a click; otherwise a hover.
L = [(t - LAT, k, x, y) for t, k, x, y in log["log"]]
actions = []
for i, (t, k, x, y) in enumerate(L):
    if k != "move":
        continue
    nxt = L[i + 1] if i + 1 < len(L) else None
    if nxt and nxt[1] == "click" and nxt[0] - t < 1.2 * 1000:
        actions.append(("click", nxt[0] - 50, x, y, nxt[0]))
    else:
        actions.append(("hover", t + 50, x, y, None))  # the page hovered right after logging

cur = (W * 0.62, H * 0.55)
t_prev = 0.0
for kind, arrive, x, y, tclick in actions:
    dist = math.hypot(x - cur[0], y - cur[1])
    dur = min(1400.0, max(550.0, 420.0 + dist * 0.55))  # human-like: longer moves take longer
    start = max(arrive - dur, t_prev + 250.0)
    dur = max(300.0, arrive - start)
    tt = t_prev
    while tt < start:
        pointer.append([round(max(0, tt)), cur[0] / W, cur[1] / H])
        tt += 100
    # gentle arc, perpendicular to the direction of travel
    dx, dy = x - cur[0], y - cur[1]
    n = math.hypot(dx, dy) or 1.0
    px_, py_ = -dy / n, dx / n
    arc = min(30.0, dist * 0.04)
    steps = max(2, int(dur // 16))
    for j in range(steps + 1):
        p = j / steps
        e = p * p * (3 - 2 * p)  # smoothstep ease-in-out
        bow = math.sin(math.pi * p) * arc
        pointer.append([round(max(0, start + p * dur)), (cur[0] + dx * e + px_ * bow) / W, (cur[1] + dy * e + py_ * bow) / H])
    cur = (x, y)
    t_prev = arrive
    if tclick is not None:
        clicks.append({"t": round(max(0, tclick)), "x": x / W, "y": y / H, "button": "left", "phase": "down", "clickCount": 1})
        clicks.append({"t": round(max(0, tclick + 90)), "x": x / W, "y": y / H, "button": "left", "phase": "up", "clickCount": 1})
tt = t_prev
while tt < DUR:
    pointer.append([round(tt), cur[0] / W, cur[1] / H])
    tt += 200
pointer.sort(key=lambda p: p[0])
pointer = [p for p in pointer if p[0] <= DUR]

proj = os.path.join(HERE, "project")
os.makedirs(proj, exist_ok=True)
shutil.copyfile(os.path.join(HERE, "screen.mov"), os.path.join(proj, "screen.mov"))
events = {
    "schemaVersion": 1,
    "meta": {"pointerSource": "scripted-tour", "clickSource": "scripted-tour", "captureBounds": {"x": 0, "y": 0, "width": W, "height": H}},
    "pointer": pointer,
    "clicks": clicks,
    "scroll": [],
    "geometry": [],
}
json.dump(events, open(os.path.join(proj, "events.json"), "w"))
now = datetime.now(timezone.utc)
manifest = {
    "format": "screenflow-project",
    "schemaVersion": 1,
    "id": str(uuid.uuid4()),
    "name": NAME,
    "createdAt": now.isoformat().replace("+00:00", "Z"),
    "app": {"name": "ScreenFlow Studio (scripted tour)", "version": "1", "platform": {"win32": "win32", "darwin": "darwin"}.get(sys.platform, "linux")},
    "recording": {
        "status": "complete",
        "startedAt": now.isoformat().replace("+00:00", "Z"),
        "endedAt": (now + timedelta(milliseconds=DUR)).isoformat().replace("+00:00", "Z"),
        "durationMs": DUR,
        "pauses": [],
    },
    "source": {"kind": "window", "captureSourceId": "workstation-chrome", "name": NAME, "display": None, "captureSize": {"width": W, "height": H}},
    "tracks": [{"id": "screen", "kind": "screen", "file": "screen.mov", "mimeType": "video/quicktime;codecs=avc1", "offsetMs": 0, "durationMs": DUR, "bytes": os.path.getsize(os.path.join(proj, "screen.mov")), "video": {"width": W, "height": H, "frameRate": 60}}],
    "sync": {"clock": "performance-now", "originMs": 0},
    "cursor": {"capture": "hidden", "coordinateSpace": "normalized-capture"},
    "inputTracking": {"enabled": True, "pointer": True, "clicks": True, "pointerSampleHz": 60},
    "capabilities": {"autoZoom": "available", "systemAudio": False},
    "files": {"thumbnail": None, "events": "events.json", "edit": None},
}
json.dump(manifest, open(os.path.join(proj, "project.json"), "w"), indent=1)
print(json.dumps({"durationMs": round(DUR), "pointer": len(pointer), "clicks": len(clicks) // 2, "latency": LAT, "dir": proj}))

# ---- PII blur ranges (source ms, normalized boxes), merged across snapshots
def key(b):
    return tuple(round(v * 200) for v in b)  # ~0.5% grid
tracks = {}
snaps = [(t - LAT, boxes) for t, boxes in log.get("pii", [])]
for i, (t, boxes) in enumerate(snaps):
    nxt = snaps[i + 1][0] if i + 1 < len(snaps) else t + 600
    for b in boxes:
        k = key(b)
        tr = tracks.setdefault(k, [])
        if tr and t - tr[-1][1] < 1500:
            tr[-1][1] = nxt
        else:
            tr.append([t, nxt, b])
blurs = []
for k, ranges in tracks.items():
    for s, e, b in ranges:
        pad = 0.004
        blurs.append({"start": max(0, round(s - 700)), "end": round(min(DUR, e + 500)), "x": max(0, b[0] - pad), "y": max(0, b[1] - pad), "w": b[2] + 2 * pad, "h": b[3] + 2 * pad})
json.dump(blurs, open(os.path.join(HERE, "pii-blurs.json"), "w"), indent=0)
print(json.dumps({"piiBlurs": len(blurs)}))
