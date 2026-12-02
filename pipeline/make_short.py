#!/usr/bin/env python3
"""Stage a 9:16 short (Reels / Shorts / TikTok) into the open ScreenFlow project from a config.

  make_short.py <config.json> [--apply] [--export "File name"]

Without flags the edits are PROPOSED for approval in the editor. --apply applies them
and --export renders + saves the MP4 to ~/Movies/ScreenFlow Studio; both need full
control (the AI-panel switch, or a server started with `sf-cli start --autopilot`).

Config (times are SOURCE ms; x/y/w/h are 0..1 of the recording):
  name      narration name: <narration>/<name>.wav and <name>.captions.json (from narrate.mjs)
  dir       work folder holding clips.json (from plan_edit.py); absolute or under ~/.screenflow
  focusX    which part of the wide screen fills the vertical frame when no camera move is active
  cam       [[start, end, scale, x, inMs], ...]   camera moves (scale 1 = pan, >1 = punch-in)
  autoFrame optional (default true): for every scale-1 move, measure where the content is and
            punch in just enough to fill the vertical frame instead of showing empty page;
            maxScale (default 1.45) limits how tight that gets
  blurs     [[start, end, x, y, w, h], ...]        private data to hide
  hook      [start, end, "headline"]               first-seconds headline
  pills     [[start, end, "label"], ...]           numbered feature labels
  end       [start, end, "title"]                  frosted end card
  cta       optional line under the end title, e.g. "Follow for more · example.com"
  music     optional music file (default music/short-bed.mp3 under ~/.screenflow)
  accent    optional brand colour (default #5b4cf0)
  musicVolume / voiceVolume  optional (defaults 0.34 / 2.0)
  summary   one line shown with the proposal / in the undo history
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sfcli import HOME, batch, batch_json, call as _call, work_path  # noqa: E402

args = sys.argv[1:]
if not args or args[0].startswith("--"):
    sys.exit(__doc__)
C = json.load(open(os.path.expanduser(args[0])))
APPLY = "--apply" in args
EXPORT = args[args.index("--export") + 1] if "--export" in args else None
if EXPORT and not APPLY:
    sys.exit("--export needs --apply (an export only contains applied edits).")

errors = []
staged = []


def call(tool, a):
    """Queue one staging step; everything is sent in one batch (fast)."""
    staged.append((tool, a))


def run(tool, a):
    ok, out = _call(tool, a)
    if not ok:
        errors.append(f"{tool}: {out[:200]}")
    return out


N = C["name"]
NARR = os.path.expanduser(os.environ.get("SCREENFLOW_NARRATION", os.path.join(HOME, "narration")))
ACCENT = C.get("accent", "#5b4cf0")

call("set_clips", json.load(open(os.path.join(work_path(C["dir"]), "clips.json"))))
call("set_auto_zoom", {"enabled": False})
call("set_frame", {"frame": {"fit": "cover", "focusX": C.get("focusX", 0.25), "focusY": 0.5, "padding": 0, "radius": 0, "shadow": 0}})
call("set_cursor_effect", {"cursor": {"theme": "subtle", "smoothing": 0.6, "ripple": {"enabled": True, "color": "#8b7cff", "size": 0.06}, "render": {"enabled": True, "size": 1.2, "style": "arrow"}}})
# The frame must be vertical before the content is measured.
run("set_aspect_ratio", {"aspect": "9:16"})
framing = {}
if C.get("autoFrame", True):
    pans = [(n, c) for n, c in enumerate(C["cam"]) if c[2] == 1.0]
    res = batch_json([("suggest_framing", {"start_ms": c[0], "end_ms": c[1], "x": c[3], "max_scale": C.get("maxScale", 1.45)}) for _, c in pans])
    for (n, c), r in zip(pans, res):
        if r["isError"]:
            print(f"  (framing not measured for {c[0]}-{c[1]} ms: {r['text'][:80]})")
            continue
        f = json.loads(r["text"])
        framing[n] = (f["scale"], f["x"], f["y"])
        print(f"  framing {c[0] / 1000:6.1f}-{c[1] / 1000:6.1f}s  x {c[3]:.2f} → {f['scale']}× at x {f['x']}, y {f['y']}")
for n, (s, e, k, x, i) in enumerate(C["cam"]):
    k2, x2, y = framing.get(n, (k, x, 0.5))
    call("add_zoom", {"zoom": {"start": s, "end": e, "scale": k2, "x": x2, "y": y, "follow": False, "easing": "easeInOutCubic", "inMs": i, "outMs": 600}})
for s, e, x, y, w, h in C.get("blurs", []):
    call("add_blur", {"blur": {"start": s, "end": e, "x": x, "y": y, "w": w, "h": h, "strength": 18}})
s, e, t = C["hook"]
call("add_text", {"text": {"start": s, "end": e, "kind": "text", "text": t, "x": 0.5, "y": 0.13, "fontSize": 70, "color": "#ffffff", "background": ACCENT, "weight": 800, "animIn": "pop", "animOut": "fade"}})
for i, (s, e, t) in enumerate(C["pills"]):
    call("add_text", {"text": {"start": s, "end": e, "kind": "step", "step": i + 1, "text": t, "x": 0.5, "y": 0.1, "fontSize": 52, "color": "#ffffff", "background": ACCENT, "weight": 800, "animIn": "pop", "animOut": "fade"}})
s, e, title = C["end"]
call("add_blur", {"blur": {"start": s, "end": e, "x": 0, "y": 0, "w": 1, "h": 1, "strength": 30}})
call("add_text", {"text": {"start": s, "end": e, "kind": "text", "text": title, "x": 0.5, "y": 0.42, "fontSize": 96, "color": "#ffffff", "background": "#141633", "weight": 800, "animIn": "pop", "animOut": "fade"}})
if C.get("cta"):
    call("add_text", {"text": {"start": s + 600, "end": e, "kind": "text", "text": C["cta"], "x": 0.5, "y": 0.52, "fontSize": 50, "color": "#ffffff", "background": ACCENT, "weight": 700, "animIn": "slide-up", "animOut": "fade"}})
caps = [c for c in json.load(open(os.path.join(NARR, f"{N}.captions.json")))["captions"] if c["start"] < s - 100]
call("add_captions", {"captions": caps, "replace": True})
call("set_caption_style", {"style": {"enabled": True, "preset": "bold-pop", "fontSize": 80, "color": "#ffffff", "highlightColor": "#facc15", "position": "bottom", "maxWords": 3, "uppercase": False, "background": None}})
call("import_media_file", {"path": os.path.join(NARR, f"{N}.wav"), "as": "voiceover"})
music = work_path(C.get("music", "music/short-bed.mp3"))
if os.path.exists(music):
    call("import_media_file", {"path": music, "as": "music"})
    call("set_audio_volume", {"track": "music", "settings": {"volume": C.get("musicVolume", 0.34), "fadeInMs": 300, "fadeOutMs": 1500}})
    call("set_audio_enhancement", {"enhance": {"ducking": True, "duckingDb": 9}})
else:
    print(f"  (no music file at {music}: skipped)")
call("set_audio_volume", {"track": "voiceover", "settings": {"volume": C.get("voiceVolume", 2.0)}})
call("set_sound_effects", {"sfx": {"enabled": True, "volume": 0.18, "zoom": True, "text": True, "cuts": False}})
call("apply_transition", {"transitions": {"intro": "none", "outro": "fade", "durationMs": 400}})

ok, _ = batch(staged)
if not ok:
    sys.exit("\nA staging step failed (see ERR above); nothing was applied. Fix the config and run again.")

summary = C.get("summary", f"{title}: 9:16 short")[:300]
if not APPLY:
    run("propose_staged_edits", {"summary": summary})
    sys.exit(1 if errors else 0)
run("apply_staged_edits", {"summary": summary})
if errors:
    sys.exit(1)
if EXPORT:
    out = run("render_video", {"format": "mp4", "resolution": "1080p", "fps": 30, "quality": "high"})
    if not errors:
        try:
            v = json.loads(out).get("validation", {})
            failed = [c["name"] + ": " + c["detail"] for c in v.get("checks", []) if not c["ok"]]
            print("  validation:", "passed" if v.get("ok") else f"FAILED {failed}")
        except ValueError:
            pass
        run("save_export_to_disk", {"file_name": EXPORT})
sys.exit(1 if errors else 0)
