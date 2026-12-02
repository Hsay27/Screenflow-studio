# ScreenFlow Studio — master plan

The living plan for this product. Any agent on any account continues from
here. Keep it current: tick tasks as they are finished and add one line to
the session log at the bottom.

## Goal

**An agent builds a finished, professional-looking video from a short brief,
fast, and a person can step into a real editor at any moment.**

- Any kind of video: product demos, tutorials, vertical shorts, talking-head
  reels, announcements.
- Fully controllable from outside: MCP tools, a CLI, and a local HTTP API with
  a token. The same tools serve Claude Code, Codex and scripts.
- Local-first: media never leaves the machine; only chosen frames and text go
  to a model.
- Easy to change: one edit model, one renderer, every feature added the same
  way (see `AGENTS.md`, "Rules that must not be broken").

## How it fits together

```
 capture ─────────────── engine ───────────────── control ──────────── pipeline
 desktop recorder        project-format (schemas)   tool-defs.ts (69 tools)  tour → project
 scripted tours          edit-engine (operations)   executor.ts (browser)    beats → voice + cuts
 any video file          zoom-engine                agent bridge (loopback)  recipe → staged edits
                         video-engine (renderFrame) MCP server + sf-cli      apply → export → save
                         export + validation        full control switch
```

The editor is a web app because the browser gives hardware video decode and
encode (WebCodecs), private local storage (OPFS) and on-device models
(Whisper, MediaPipe) with nothing to install. Agents reach it through a
loopback relay: tool calls go MCP server → Next.js relay → the browser tab,
where they run against local media.

## State on 2026-11-13 (all measured that day)

| Area                        | Result                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck, lint, format     | pass on all 7 packages                                                                                                                                            |
| Unit tests                  | 196 pass (shared 11, project-format 12, zoom-engine 19, edit-engine 27, video-engine 21, desktop 47, web 59)                                                      |
| Browser tests (real Chrome) | 20 pass, 6 skipped (opt-in: real Claude, model downloads, extra fixtures)                                                                                         |
| Full control                | An MCP client went from an empty dashboard to a saved, validated MP4 with one click (turning the switch on); with `--autopilot`, zero                             |
| Pipeline                    | A product-tour short (58 s, 1080×1920, 64 operations) staged, applied, exported and saved in 22 s, headless, validation passed                                    |
| Export speed                | 96 s of 720p in about 8 s; 4K60 in real Chrome passes                                                                                                             |
| Not verified                | Windows runtime, code signing, the Claude API-key path, tour recording in this repo's copy of `tourlib.py` (copied unchanged from the working script, not re-run) |

What exists today, in one list: recorder with cursor and click capture; import
of recorder folders, tour folders and any video; multitrack timeline; click
driven auto zoom and manual camera moves; backgrounds, device frames, aspect
presets with full-bleed 9:16; cursor effects and synthetic cursor; webcam
layouts; texts, steps, lists, counters, arrows, circles; six caption styles;
blur regions; image cards in phone and browser mockups; person segmentation;
clip speed; hook clips; voiceover and music tracks with ducking, leveling,
noise gate and a limiter; generated music and sound effects; local Whisper
transcription; 18 editing-style playbooks; retention and script checks; MP4
and WebM export to 4K60 with automatic validation; multi-clip projects
(extra videos, stills, blank title and end scenes); automatic framing for
vertical video; 69 agent tools.

## Now — phase 1: one-command video factory

The aim of this phase: `one spec file in → finished video out`, for the two
formats already proven by hand (vertical short, 16:9 product demo).

- [ ] **1.1 One spec, one command.** `pipeline/make_video.py <spec.json>` runs
      measure → plan → narrate → import → recipe → apply → export. The spec
      holds: source (tour folder, recorder folder or video), beats with
      narration, voice, music, brand colours, format (`short-9x16`,
      `demo-16x9`), output name. Each stage is skipped when its output is
      newer than its inputs.
      _Done when:_ one command reproduces the existing product-tour short from a
      spec, a second spec makes a 16:9 demo, and a test runs the whole thing
      with `--provider say` against the fixture recording.
- [ ] **1.2 Recipes as data.** Move the operation list out of `make_short.py`
      into `pipeline/recipes/<name>.json` with variables (accent colour, hook,
      labels, camera path). Add `demo-16x9` from the working 16:9 edit in
      `~/.screenflow/contacts-rec/ops/look.json` and
      `~/.screenflow/crm-rec/run_edit.py`.
      _Done when:_ `make_short.py` is a thin wrapper and both recipes produce
      a validated export.
- [ ] **1.3 Tour recorder inside the repo.** `pipeline/record_tour.mjs` with
      Playwright (already a dev dependency): opens the product in its own
      Chrome, runs a tour written as JSON steps, records the viewport, logs
      actions and private-data boxes. Removes the dependency on the external
      automation server and on macOS `screencapture`.
      _Done when:_ a tour of a public demo page produces a project folder
      that `import_project_folder` accepts, with clicks that line up
      (`inspect_timestamp` on three clicks).
- [ ] **1.4 Projects on disk.** Today a project lives in one browser profile.
      Add `export_project_folder {path}` (writes `edit.json`, assets and the
      manifest next to the media) and make `import_project_folder` restore
      them, so a project moves between machines, profiles and accounts.
      _Done when:_ export → fresh profile → import gives an identical
      `get_timeline` and an identical rendered frame.
- [ ] **1.5 Draft beats automatically.** `pipeline/draft_beats.py` reads the
      tour log, proposes `a` and `ui` per action, and leaves `text` for the
      agent to write after looking at frames.
      _Done when:_ its output for `short-rec` matches the hand-written
      `beats.json` action times within 150 ms.
- [ ] **1.6 Review before export.** A `review_video` tool renders output
      frames at every cut, text and caption change and reports text that
      overflows the frame, captions covering labels, text outside the 9:16
      safe zone, private data without a blur, and stale stretches.
      _Done when:_ it flags each of those in a seeded bad edit and returns
      clean on the product-tour short.

## Next — phase 2: build anything (multi-clip timeline)

Done on 2026-11-13 with one design decision worth knowing: there is still ONE
source timeline. The main recording is `[0, duration)`; every added video,
still or blank scene (`edit.extras`) owns its own later range. Clips, texts,
captions, zooms and blurs point into those ranges exactly as they point into
the recording, so no existing code path needed a second time base.

- [x] **2.1 Sources in the edit.** `ExtraSourceSchema`, operations
      `add_source`, `remove_source`, `update_source`; `sourceSegments`,
      `locateSource`, `sourceEnd` in `edit-engine/timeline.ts`. Old projects
      load unchanged (`extras` defaults to empty).
- [x] **2.2 Frames from several sources.** `SourceFrames` feeds export,
      validation and rendered previews; the live preview keeps one media
      element per added video. An added clip's own sound is mixed only while
      it is on screen.
- [x] **2.4 Scenes without footage.** Title and end cards: `add_scene` tool,
      "Title scene" in the Media panel.
- [x] **2.6 Tools.** `add_clip_from_file`, `add_scene`, `remove_source`,
      `update_source`, `move_clip`, `discard_staged_edits`; browser tests in
      `e2e/multi-clip.spec.ts`.
- [ ] **2.3 Overlay video track.** B-roll and picture-in-picture ABOVE the
      main track (today an added clip replaces the picture while it plays).
      Needs a second decode per frame and position/size/fit on the overlay.
- [ ] **2.5 Transitions between clips.** Crossfade, slide, zoom-through.
      Needs two source frames at a cut (`SourceFrames.frameAt` gives both).
- [ ] **2.7 Loose ends.** Clip properties show raw SOURCE ms for added
      clips (show time inside the clip); transcription, silence and scene
      detection cover the main recording only; duplicating a project shares
      asset files with the original, so deleting the original breaks the
      copy's music and added footage.

## Then — phase 3: professional finish

- [ ] **3.1 Brand kit.** Colours, fonts, logo, intro and outro stored once and
      applied by every recipe and style (`set_brand`, `get_brand`).
- [ ] **3.2 Custom fonts** in the compositor (loaded once, embedded in export).
- [ ] **3.3 Keyframes.** Position, scale, opacity and rotation over time for
      texts, images and clips; more text animations.
- [ ] **3.4 Loudness.** Master to -14 LUFS (measured, not estimated); better
      denoise than the high-pass and gate.
- [ ] **3.5 Captions.** Translation to other languages, per-word emphasis
      chosen from the script, emoji rules per style.
- [ ] **3.6 Voice.** Narration as a tool (`generate_voiceover`) so MCP clients
      do not need the Python scripts; voice presets per brand.
- [ ] **3.7 Template gallery.** Ready projects (launch video, feature tour,
      testimonial, changelog) an agent fills in.

## Later — phase 4: speed, scale, product

- [ ] **4.1 Render queue.** `sf-cli render --all` exports several projects or
      formats (16:9, 9:16, 1:1) from one edit in one run.
- [ ] **4.2 Browser tests in CI** with a small committed fixture recording.
- [ ] **4.3 Windows verification** of recorder and packaging; code signing.
- [ ] **4.4 Stable HTTP API.** Versioned `/api/v1` with named API keys and
      scopes for other software (the bridge token works today, see
      `docs/CLAUDE_CODE.md`).
- [ ] **4.5 Optional remote use.** Editor reachable beyond localhost with real
      authentication. Today everything is deliberately loopback-only.

## Interface (done 2026-11-13, keep in this shape)

- **Start page:** three ways to begin (a video, a recording folder, an agent),
  drop a video or folder anywhere, agent card with the Agent control and Full
  control switches, project cards with generated thumbnails, format and
  duration badges, inline rename, search from four projects up.
- **Editor:** agent status pill in the toolbar (off, connecting, connected,
  working with the current tool), approve bar on the preview (Apply all /
  Reject / Details) so a proposal never hides in a side panel, live line with
  the agent's last action, shortcuts overlay (`?`), timeline height that
  follows the window.
- In-app dialogs (`components/Dialog.tsx`: `confirmDialog`, `promptDialog`,
  `useFocusTrap`) replace browser popups. Use them for every new prompt.
- Still to do: light theme, and a narrow-window layout (the editor needs
  1024 px today).

## Known issues

- `tourlib.py` needs the external automation server and macOS (task 1.3).
- The web build prints one Turbopack warning about dynamic file access in
  `lib/agent-bridge/relay.ts`. It is harmless for a local app.
- In dev mode, a tab that was open while editor source files changed can keep
  a stale bridge connection. Calls to it now fail after 8 s with a message
  that says to reload the tab; it reconnects by itself.
- The plain-language list of everything missing or unverified is
  [`NOT_DONE.md`](NOT_DONE.md).

## Session log

- **2026-11-04 → 11-12** (earlier sessions): recorder, editor, compositor,
  export, AI editor, MCP server, creator and product-demo styles; four
  product videos made with ad hoc scripts in `~/.screenflow`.
- **2026-11-13**: full control added (dashboard-level bridge, `list_projects`,
  `open_project`, `import_video_file`, `import_project_folder`,
  `apply_staged_edits`, full-control switch, `sf-cli start/status/batch`,
  20-minute CLI timeout so exports no longer time out). Pipeline scripts
  moved into `pipeline/` with configurable paths, plus `measure_beats.py` and
  `make_short.py`. Export validator no longer fails correct full-bleed
  exports. Lint and format made green. Handoff written: `AGENTS.md`,
  `CLAUDE.md`, this plan, `docs/PIPELINE.md`, `scripts/setup.sh`, `.mcp.json`.
  Later the same day: interface pass (start page redesign, drag and drop,
  agent card and status pill, approve bar on the preview, generated
  thumbnails, shortcuts overlay) with two new browser tests.
  Quality pass after that: `suggest_framing` tool and `autoFrame` in
  `make_short.py` (vertical shorts no longer show half-empty pages; dialogs
  are never cut), dead-tab detection (a tab must confirm a call within 8 s),
  apply refused while the person is dragging, media imports of any size
  through file grants, in-app confirm and prompt dialogs with focus trap,
  visible keyboard focus, AA contrast for small text, reduced-motion support,
  "What next?" quick actions, empty-track hints, voiceover row on the
  timeline. Then multi-clip projects (phase 2.1, 2.2, 2.4, 2.6): extra
  videos, stills and blank scenes on one source timeline, in preview,
  export and validation; verified on a five-part build whose added clip's
  sound is heard only while it is on screen.
- **2026-11-13**: Pingsetu Academy Ep 02 (Omnichannel Inbox short, 60 s,
  9:16) built end to end: read-only staging tour with phone/e-mail redaction
  in the page, HTML motion-graphics intro and end card added as clips,
  ElevenLabs Hinglish voice, captions on three source clocks. Fixed two
  compositor bugs found on the way, each with a test: the cursor, halo and
  ripples were drawn over added video/image clips (track clamped past the
  recording), and spotlight segments darkened their region instead of
  everything around it (`roundRectPath` reset the even-odd path). Browser
  tests not run: the `SF_FIXTURE_PROJECT` folder is not on this machine.
- **2026-12-02**: Windows support (Windows 11, Node 22.23.5, pnpm 10.34.9).
  `scripts/setup.ps1` (setup.sh for PowerShell, also fetches the Electron
  binary); `.mcp.json` launches the MCP server with `node` instead of `bash`.
  `sf-cli start`: PATH joined with the OS delimiter (was ":"), start-up probe
  waits up to 60 s per request / 5 min total for the first compile, Chrome
  per-user and Edge (x86) paths, no console window. Exports save to
  `%USERPROFILE%\Videos\ScreenFlow Studio` (same as the recorder) and reveal in
  File Explorer (`explorer /select`); Export panel and the AI's undo toast use
  OS-specific words (Videos/File Explorer/Ctrl). Claude Code found at
  `%USERPROFILE%\.local\bin\claude.exe`. The desktop `safeJoin` test now
  compares OS-format paths and covers Windows traversal forms. Verified on
  Windows: four checks green (156 unit tests), save-export + reveal through the
  live server (file selected in Explorer; outside paths and cross-origin
  refused), recorder launches.
  Later the same day, e2e on Windows: Windows helpers for the e2e tests
  (`mouse-win.ps1` posts real clicks only into the recorder's own window,
  `keys-win.ps1` sends Ctrl+Shift+R only while the recorder is in front,
  `say-win.ps1` makes speech with System.Speech), so the click, shortcut and
  Whisper tests now run on Windows too; four e2e path bugs fixed (`/`-only
  path splitting in `features.spec.ts`, `more.spec.ts`,
  `integration.spec.ts`). Desktop e2e: 6 passed (11/11 real clicks matched,
  max 1.78 pt / 10 ms off; system audio recorded; shortcut start/stop), 3
  skipped (macOS permission UI ×2, opt-in long recording). Web e2e with that
  recording as `SF_FIXTURE_PROJECT` and a System.Speech clip as
  `SF_FIXTURE_VIDEO`: 22 passed, 4 skipped (real Claude ×2, person image,
  MusicGen). Pipeline on Windows: `narrate.mjs --provider say` uses Windows
  voices through `pipeline/say-win.ps1` (verified: 2-line script → 9 s WAV +
  word-timed captions); `sfcli.py` finds `C:\Program Files\nodejs\node.exe`;
  `build_project.py` writes the real platform; `tourlib.py` recording stays
  macOS-only and now says so on Windows (DRY=1 rehearsal works) — task 1.3
  (in-repo Playwright recorder) would make it cross-platform. Claude Code
  2.1.334 installed by the user (`%USERPROFILE%\.local\bin\claude.exe`):
  `/api/ai` reports backend `claude-code`, and the REAL Claude Code e2e passed
  (instruction → `set_background` → proposal → apply, 9.9 s). Still open on
  Windows: the `screenflow` MCP needs a full VS Code restart, the API-key
  REAL Claude test has no key (by design), person-image/MusicGen tests need
  `SF_FIXTURE_PERSON_IMAGE`.
