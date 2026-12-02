# pipeline/

Scripts that build a finished video through the editor's tools. The full
walkthrough is [`docs/PIPELINE.md`](../docs/PIPELINE.md).

| File               | Does                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tourlib.py`       | Records a scripted, read-only tour of a web product: video + action log + private-data boxes                                                                             |
| `build_project.py` | Turns `screen.mov` + `tour-log.json` into a project folder with cursor and click data                                                                                    |
| `measure_beats.py` | Speaks each narration line once to learn its length (`durations.txt`)                                                                                                    |
| `plan_edit.py`     | Cuts dead time and fits the footage to the voice (`clips.json`, timed script)                                                                                            |
| `narrate.mjs`      | Voiceover track + word-timed captions (ElevenLabs, macOS `say`, or Windows voices via `say-win.ps1`)                                                                     |
| `tighten.mjs`      | Removes silent gaps from an existing narrated edit                                                                                                                       |
| `make_short.py`    | Stages a 9:16 short from a config; `--apply --export` delivers the MP4                                                                                                   |
| `sfcli.py`         | Helpers: find Node, call one tool, run a batch                                                                                                                           |
| `frames.swift`     | Exact frames from a `.mov` without the editor. Needs a Swift toolchain that matches the macOS SDK; where it does not (this machine), use the `inspect_video_frames` tool |
| `examples/`        | A tour template and a short config to copy                                                                                                                               |

Work files (recordings, narration, music, keys) live in `~/.screenflow/`, not here.

## Windows

- `narrate.mjs --provider say` uses the built-in Windows voices through
  `say-win.ps1` (list them with
  `powershell -File pipeline\say-win.ps1 -ListVoices`, pick one with
  `--voice "Microsoft Zira Desktop"`). ElevenLabs works the same as on macOS.
- `sfcli.py`, `build_project.py`, `plan_edit.py`, `measure_beats.py`,
  `tighten.mjs` and `make_short.py` use no macOS-only commands (`sfcli.py`
  finds Node in `C:\Program Files\nodejs` if it is not on PATH).
- `tourlib.py` records with macOS `screencapture`, so it stops with a message
  on Windows (`DRY=1` still rehearses a tour). Record the product with the
  desktop recorder instead (`pnpm dev:desktop`; it captures cursor and clicks)
  and import that folder.
- `frames.swift` is macOS-only; use the `inspect_video_frames` tool.
