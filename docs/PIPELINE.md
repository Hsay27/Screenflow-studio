# Video pipeline: from a product to a finished video

How a video is built end to end by an agent, with nobody clicking in the
editor. Every step is a script in [`pipeline/`](../pipeline) or an editor tool
(see `node apps/web/mcp/sf-cli.mjs list`).

```
 capture                 script + voice                 edit                      deliver
┌──────────────┐   ┌───────────────────────┐   ┌──────────────────────┐   ┌────────────────────┐
│ tourlib.py   │   │ beats.json (you write)│   │ import_project_folder│   │ render_video       │
│ build_project│ → │ measure_beats.py      │ → │ make_short.py        │ → │ save_export_to_disk│
│  or recorder │   │ plan_edit.py          │   │  (batch of tools)    │   │ ~/Movies/ScreenFlow│
│  or any video│   │ narrate.mjs           │   │ apply_staged_edits   │   │  Studio/<name>.mp4 │
└──────────────┘   └───────────────────────┘   └──────────────────────┘   └────────────────────┘
```

Verified on 2026-11-13: a product-tour short (58 s, 1080×1920, 64 edit
operations, voiceover, music, captions, privacy blurs) was imported, staged,
applied, exported and saved in **22 seconds** by
`make_short.py --apply --export`, in a headless browser, with export
validation passing.

## What you need

| Thing                                    | Why                                        | Where                                                  |
| ---------------------------------------- | ------------------------------------------ | ------------------------------------------------------ |
| Node 22.12+, pnpm 10                     | everything                                 | `source scripts/env.sh`                                |
| Chrome or Edge                           | the editor runs in it                      | installed app                                          |
| Python 3                                 | pipeline scripts                           | system `python3`                                       |
| ElevenLabs API key (optional)            | natural voiceover                          | `~/.screenflow/elevenlabs.key` or `ELEVENLABS_API_KEY` |
| macOS `say`                              | free fallback voice, used for timing tests | built in                                               |
| A browser-automation server (tours only) | drives the product while it is recorded    | see step 1                                             |

Work files live outside the repo in `~/.screenflow/` (override with
`SCREENFLOW_HOME`). One folder per recording, plus shared `narration/` and
`music/`:

```
~/.screenflow/
  <name>-rec/     screen.mov, tour-log.json, beats.json, durations.txt, clips.json, project/
  narration/      <name>.json (timed script), <name>.wav, <name>.captions.json, cache/
  music/          background tracks (mp3/wav)
  tours/          product-specific tour scripts (kept out of the repo: they name real data)
  elevenlabs.key  API key, mode 0600
```

## 0. Start the editor

```bash
source scripts/env.sh
node apps/web/mcp/sf-cli.mjs start --autopilot      # add --headless for no window
node apps/web/mcp/sf-cli.mjs status
```

`--autopilot` only takes effect when this command starts the server. If a
server is already running, turn on **Full control** in the editor's AI panel
instead.

## 1. Capture

Pick one source.

**A. Scripted product tour** (best for demos: gives click data, so zooms,
ripples and a smooth synthetic cursor come for free).

```bash
python3 pipeline/examples/tour_template.py <tab-id> 120      # copy and adapt first
python3 pipeline/build_project.py 0 ~/.screenflow/my-product-rec "My Product Tour"
```

- `tourlib.py` records exactly the page viewport with macOS `screencapture`
  and logs every hover and click with its time and position. It also samples
  visible phone numbers and emails, and `build_project.py` turns those into
  blur boxes (`pii-blurs.json`).
- It talks to a browser-automation HTTP server (`SCREENFLOW_TOUR_API`, default
  `http://127.0.0.1:8800/api`) that accepts
  `{"cmd": "eval"|"click"|"hover"|"press"|"keys"|"goto"|"front", "args": [tab, …]}`.
  It is a separate local program and not part of this repo;
  replacing it with an in-repo Playwright recorder is task 1.3 in `PLAN.md`.
- Tours must be **read-only**: open views and panels, type a draft and clear
  it. Never send, save or delete real data.
- `build_project.py <latency_ms>`: how long after the tour clock started the
  first video frame was captured. Start with `0`, then check one click with
  the `inspect_timestamp` tool: if the click ripple leads or trails the UI
  change, rebuild with the difference.

**B. The desktop recorder** (`pnpm dev:desktop`) writes a project folder to
`~/Movies/ScreenFlow Studio/<date>_<id>/`.

**C. Any video file** (phone, camera, screen capture, AI-generated clip):
no build step, see step 4.

## 2. Script and voice

Write `beats.json` in the recording folder, one entry per action:

```json
[
  {
    "a": 1.25,
    "ui": 2.3,
    "text": "Messages all over the place? Here is one inbox for all of them."
  },
  { "a": 4.51, "ui": 2.0, "text": "Smart views show who is waiting. So nobody gets ignored." },
  { "a": 27.15, "ui": 0.6, "text": "" }
]
```

- `a`: when the action happens in the recording (seconds). Take it from the
  clicks in `project/events.json` or the `get_cursor_events` tool.
- `ui`: how long the screen needs to settle after the action.
- `text`: the narration line; empty for an action nobody talks over.
- Writing rules (from `docs/PRODUCT_VIDEO_RESEARCH.md`): lead with the problem
  or outcome, one idea per short sentence, sell the benefit instead of
  describing the screen, end on the product name and one call to action.

```bash
# how long does each line take to say?            → <rec>/durations.txt
python3 pipeline/measure_beats.py my-product-rec my-product --provider elevenlabs --voice Monika
# cut dead time, stretch still holds to fit the voice → <rec>/clips.json + narration/my-product.json
python3 pipeline/plan_edit.py ~/.screenflow/my-product-rec my-product 58.6   # 58.6 = end of footage, s
# the final voiceover and word-timed captions      → narration/my-product.wav, .captions.json
node pipeline/narrate.mjs ~/.screenflow/narration/my-product.json --provider elevenlabs --voice Monika
```

- Use `--provider say` for free timing tests; switch to `elevenlabs` for the
  real voice. Speech is cached per line, voice and speed, so re-timing never
  bills the same line twice.
- `plan_edit.py` keeps cursor travel, clicks and UI animation in real time and
  only slows the still hold after an action when a line needs more time.
- `narrate.mjs` levels speech to -20 dBFS with a -1 dBFS limiter and never
  lets a caption span a cut. `--speed 0.9` is calmer; `--caption-chars 32`
  sets caption length.

## 3. Import

```bash
node apps/web/mcp/sf-cli.mjs call import_project_folder \
  '{"path":"/Users/you/.screenflow/my-product-rec/project","name":"My Product Tour"}'
```

The project is created and opened; editing tools now act on it. For a plain
video use `import_video_file`. `list_projects` and `open_project` switch
between existing projects.

## 4. Edit

**Vertical short from a config** (proven recipe: full-bleed 9:16, camera that
follows the action, hook headline, numbered feature labels, bold captions,
music under the voice, blurs, end card):

```bash
cp pipeline/examples/short.config.example.json ~/.screenflow/my-product-rec/short.json   # then edit
python3 pipeline/make_short.py ~/.screenflow/my-product-rec/short.json                    # propose only
python3 pipeline/make_short.py ~/.screenflow/my-product-rec/short.json --apply --export "My Product - Short"
```

`python3 pipeline/make_short.py` with no arguments prints every config field.

**Anything else** is the agent editing directly with the tools, the way a
professional editor would:

1. `get_project_info`, `get_contact_sheet`, `get_cursor_events` — watch first.
2. `get_style_playbook {style}` — one of 18 styles (SaaS demo, tutorial,
   talking-head reel, podcast clip, onboarding, sales demo, …) with pacing,
   zoom and caption rules.
3. `suggest_auto_edit_plan`, `find_dead_air`, `transcribe_audio`,
   `generate_music` — baselines to adapt.
4. Stage edits (`add_zoom`, `add_text`, `add_captions`, `set_clips`, …). For
   many edits write a JSON list and run `sf-cli batch`.
5. `check_retention` and `preview_edits` — fix stale stretches and anything
   covered or cut wrongly before applying.
6. `apply_staged_edits` (full control) or `propose_staged_edits`.

### More than one piece of footage

```bash
SF="node apps/web/mcp/sf-cli.mjs"
$SF call add_scene '{"at":"start","duration_ms":3000,"title":"My Product","subtitle":"in one minute"}'
$SF call add_clip_from_file '{"path":"/abs/b-roll.mp4","at":12000}'     # cut in at 12 s of the OUTPUT
$SF call add_clip_from_file '{"path":"/abs/logo.png","at":"end","still_ms":2500}'
$SF call get_timeline                                                    # sources + which source each clip plays
```

Each added video, still or scene gets its own SOURCE range (returned by the
tool). Texts and captions on it use times inside that range. Trim it with the
output-time tools (`remove_timeline_range`, `trim_clip`), reorder with
`move_clip`, drop it with `remove_source`. A video keeps its own sound;
`update_source {volume}` changes it. Use `suggest_framing` when a vertical
frame shows half-empty pages.

## 5. Deliver

```bash
node apps/web/mcp/sf-cli.mjs call render_video '{"format":"mp4","resolution":"1080p","fps":30,"quality":"high"}'
node apps/web/mcp/sf-cli.mjs call save_export_to_disk '{"file_name":"My Product - Short"}'
```

`render_video` returns a validation report (dimensions, duration, audio, and
sampled frames compared against a fresh composite). Treat `validation.ok:
false` as a failed export and read the failing check. Files are never
overwritten: a second save becomes `… (2).mp4`.

## Testing without touching the user's editor

The user may have their own editor running on port 3000 with its bridge file
at `~/.screenflow/agent-bridge.json`. For experiments, run a second, isolated
editor:

```bash
export SCREENFLOW_BRIDGE_INFO=/tmp/sf-test/bridge.json        # every sf-cli call in this shell uses it
pnpm --filter @screenflow/web build                           # --prod needs a build; two dev servers cannot share the folder
node apps/web/mcp/sf-cli.mjs start --port 3210 --prod --autopilot --headless --profile /tmp/sf-test/profile
```

Stop it afterwards by killing only the processes you started (the `next start`
on your port and the Chrome with your `--user-data-dir`).

## Known limits

- Tour recording is macOS-only and depends on an external automation server
  (task 1.3).
- `beats.json` and the short's camera moves, labels and blur boxes are written
  by hand or by the agent per video; there is no one-file spec yet (task 1.1).
- Added clips replace the picture while they play. Picture-in-picture and
  transitions between clips are not built yet (tasks 2.3, 2.5).
- Projects live in the browser profile that imported them. The recording
  folder on disk is the durable source; edits are not written back to disk yet
  (task 1.4).
