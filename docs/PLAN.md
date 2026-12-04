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

## Branch: gaming story engine

Design and roadmap for story script → animated game-style video (voxel and
blocky-avatar styles, voices, subtitles, music, export) on branch
`feature/gaming-story-engine`: [`GAMING_STORY_ENGINE.md`](GAMING_STORY_ENGINE.md).
Its tasks (G0–G7) are tracked in that file. The toolchain, the dev
environment, the gaming asset library
([`ASSET_LIBRARY.md`](ASSET_LIBRARY.md)) and the script-to-storyboard engine
with animatics ([`STORYBOARD.md`](STORYBOARD.md)) and the 3D animation engine
([`ANIMATION_ENGINE.md`](ANIMATION_ENGINE.md)), dialogue and audio
([`DIALOGUE_AUDIO.md`](DIALOGUE_AUDIO.md)) and the edit in ScreenFlow Studio
([`STORY_EDIT.md`](STORY_EDIT.md)) are built. Next: one command from script
to saved video (G3.4), and a person watching a final-quality episode.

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
- **2026-12-04**: branch `feature/gaming-story-engine`; design and roadmap
  written in `docs/GAMING_STORY_ENGINE.md` (no code yet). Baseline on
  Windows 11, Node 26.14.0, fresh (`turbo --force`): typecheck, lint,
  format and build pass; 206 unit tests pass but `pnpm test` exits 1 because
  of an unhandled FileHandle-GC error in the desktop suite on Node 26
  (`remux.ts`, reproduced 3/3; a cancel-the-output fix did not help and was
  reverted). Browser tests: 4 passed, 22 skipped (no `SF_FIXTURE_PROJECT` on
  this machine; the desktop e2e that makes one was not run). Python is not
  installed here (Store stub only), so the Python pipeline scripts cannot run.
- **2026-12-04** (later): story toolchain. Researched Blender, MCprep,
  Mineways, Rhubarb, FFmpeg, Blockbench, Roblox Studio, Poly Haven, Mixamo
  and ElevenLabs (capabilities, Windows fit, licences; `docs/STORY_TOOLS.md`).
  `scripts/install-story-tools.ps1` installs pinned, checksum-verified
  Blender 5.2.5 LTS (portable), FFmpeg n8.1.4, Rhubarb 1.14.0, Piper 1.2 (MIT)
  with the LibriTTS-R voice (CC BY 4.0) and MCprep 3.6.3 into
  `~/.screenflow/tools` (MCprep's forced usage tracking patched off locally).
  `pipeline/story/smoke_test.mjs` verified the chain with real outputs:
  Piper (2 voices) → FFmpeg → Rhubarb → Poly Haven HDRI → Blender EEVEE at
  0.32 s/frame for 720p on the RTX 4060 (Cycles OptiX 3.3 s/frame) → MP4 →
  ScreenFlow import and captions → export validation 8/8, saved, frames
  inspected. Deferred pending user decisions: Mineways and MCprep assets
  (need Minecraft), Roblox Studio, Mixamo (manual), ElevenLabs (paid).
  Renderer decision changed from in-browser Three.js to headless Blender
  (`docs/GAMING_STORY_ENGINE.md`).
- **2026-12-04** (evening): story engine development environment.
  - **Setup:** `pnpm story:setup` (`scripts/setup-story-env.ps1`) installs
    repo deps and the pinned tools, now also Mineways (repo commit 1746250),
    uv 0.13.9, CPython 3.13.13 and a hash-locked venv. It then writes a render
    profile from a hardware probe (`pipeline/story/hardware.mjs`: RTX 4060
    8 GB → EEVEE 1080p finals, Cycles OptiX available) and runs
    `pnpm story:doctor`. The doctor reports 28 checks, plus 4 real-output
    checks with `--deep`, all OK.
  - **Demo:** `pnpm story:demo` renders a moving-camera demo headless (walking
    character, voxel valley, sun/fill/practical light, dolly → crane → orbit,
    SAPI narration). 192 frames at 0.336 s per frame. Imported into ScreenFlow
    (port 3210, isolated), frames checked, captioned, exported with validation
    11/11 and saved.
  - **Optional paths verified:** Mineways headless export of its test world →
    Blender + MCprep, and `export_roblox.py` (studs, 20k triangles, 1024 px,
    FBX round trip).
  - **Shared code:** `voxel_kit.py` is now used by both Blender scripts.
  - **Fixes:** the Node 26 desktop-test failure (`remux.ts` now owns its file
    handle; new `remux.test.ts`), and Blender script errors now fail the run
    (`--python-exit-code 1`).
  - **Checks:** typecheck, lint, test (209) and format pass;
    `pnpm story:test` 7/7; web e2e 4 pass / 22 skipped (no fixture recording,
    same as baseline).
- **2026-12-04** (night): gaming asset library (`docs/ASSET_LIBRARY.md`).
  - **Profiles:** five game profiles as independent adapters in
    `pipeline/story/games/` (minecraft, roblox, tactical, fantasy, generic),
    found by folder.
  - **Engine** (`pipeline/story/blender/engine/`): canonical skeleton, bone
    auto-mapping (R15/R6, Mixamo- and Unreal-style names, an upright test),
    11 data clips with layers, retargeting, face bones with expressions and
    visemes, presets, VFX.
  - **Library:** records with sha256, version, licence, attribution and rig
    info, validated, with a `registry.json` index.
  - **Downloads:** pinned Khronos RiggedFigure and Fox, and nine Poly Haven
    CC0 props.
  - **Audio:** procedural SFX and music.
  - **Cast:** 10 cast sheets with build locks (`cast check`), plus
    turnarounds.
  - **Samples:** one showcase video per profile, rendered with EEVEE at
    720p (40–50 s each) and frames checked.
  - **World import:** Minecraft `import_world` tested on Mineways' Block
    Test World.
  - **Checks:** typecheck, lint, test (209) and format pass;
    `pnpm story:test` 17/17; `pnpm story:pytest` 12/12; ruff (pyflakes
    rules) clean. Web e2e was not re-run: no editor code changed.
- **2026-12-04** (day): script-to-storyboard engine (`docs/STORYBOARD.md`).
  - **Flow:** `pnpm story:board`: draft (rules), refine in Claude Code
    (`/storyboard`, no model API), check, render. Code in
    `pipeline/story/storyboard/`.
  - **Storyboard:** versioned schema (`screenflow.storyboard` v1, JSON Schema
    2020-12) with characters, voices, places with named marks, scenes,
    shots, beats, cameras, lighting, music, sounds, effects, estimated and
    measured lengths, and Shorts.
  - **Checks before rendering:**
    - missing assets, unsupported actions (with the nearest supported one)
      and character typos;
    - staging: unknown marks, two characters on one spot, someone between
      the camera and its subject;
    - fidelity: every spoken line matched to its script line;
    - continuity, and length.
  - **Continuity:** series bible in `~/.screenflow/stories/series/`. An
    example episode 2 (`minecraft-pickaxe-returns.md`) is refused until
    episode 1 is committed, because the pickaxe changed hands.
  - **Render:** Piper voices, Rhubarb lip sync, a frame schedule, the
    Blender director (EEVEE animatic), an FFmpeg mix, and
    `storyboard.html`/`.md`. The director turns cameras away from scenery
    with ray casts.
  - **Examples:** Minecraft, Roblox and generic adventure animatics
    (29.8 s, 25.2 s and 49.7 s) rendered and checked frame by frame.
  - **Fixes found in the frames:**
    - imported rigs (Fig) were moved in their glTF parent's rotated space,
      so Fig was 8 m underground; cast members now move by a "mover";
    - imported rig height is now measured from the skinned mesh (cast.fig
      v5: 1.45 m);
    - night lighting is readable;
    - wide shots of a place frame the people in it.
  - **Checks:** typecheck, lint, test (209) and format pass;
    `pnpm story:test` 33/33; `pnpm story:pytest` 12/12; ESLint on
    `pipeline/story/storyboard` and ruff (F, E9) on the Blender code are
    clean. Web e2e was not re-run: no editor code changed.

- **2026-12-04** (late): 3D animation engine (`docs/ANIMATION_ENGINE.md`).
  - **Actions:** 46 on the canonical skeleton for every rig: locomotion with
    sprint, jump, fall, climb; sit, stand up, knock-down, get up; talk,
    listen, look-at; pick up, hold, give, drop, place; punch, kick, block,
    react; five emotions as additive body layers; gestures; mining, doors,
    pushing.
  - **Motion:** layered blending with crossfades, stride-matched speed (no
    foot sliding), two-bone arm IK with poles, look-at that turns the body
    past the neck, a ground lock, seat pins, held and dropped objects,
    ground snapping with characters hidden from the rays, routing round
    scenery.
  - **Cameras:** ten presets (establishing, close-up, over-the-shoulder,
    tracking, first-person, third-person, reveal, slow dolly, orbit, action).
    They are checked against the scene along their path and for foreground
    clutter.
  - **Worlds:** time of day that changes during a scene, height fog, baked
    weather (rain, snow, leaves, fireflies, dust, embers), and a look per
    game style. Doors, seats and ladders are added to the meadow and the obby
    park, plus a new generic backyard environment and two generic cast
    members (Sam, Mira).
  - **Reuse:** each scene starts from a style template (`shared.template.*`);
    every clip is an asset-marked Action (`shared.actions.canonical`).
  - **Scenes:** one Blender process per scene, a manifest of hashes,
    `--resume` and `--scene`. A failed scene is reported with the command
    to redo it, and the rest are kept.
  - **Visual checks before rendering:** floating and sinking, clipping,
    missing textures, broken rigs, framing, and a camera inside a character.
    Black and flat frames are checked after rendering.
  - **Samples:** three original stories at 1280×720, 24 fps, all 0 QA
    errors, inspected frame by frame:
    - Minecraft `minecraft-race-to-the-lookout`: 24.9 s, rendered in 206 s;
    - Roblox `roblox-obby-rematch`: 24.6 s, 259 s;
    - generic `generic-lantern-night`: 26.0 s, 211 s.
  - **Fixed from the frames:**
    - cameras flying into trees (only the first frame was checked);
    - close-ups cropping block heads (now sized by the head);
    - over-the-shoulder shots behind posts;
    - a tracking camera passing through a character;
    - looks behind the body;
    - walking over a bench;
    - Rex standing inside a platform (the ground ray stopped inside his own
      mesh);
    - R15 rigs floating 9 cm (rest height measured differently from posed
      height);
    - rain too sparse to see;
    - an FFmpeg mix that never ended when two scenes shared a looping track;
    - face bones reported as broken.
  - **Checks:** typecheck, lint, 147 unit tests, format, 41 story tests, 24
    Python tests and ruff pass. The e2e browser tests were not run (no
    editor code changed).

- **2026-12-04** (night): dialogue and audio (`docs/DIALOGUE_AUDIO.md`).
  - **Voice providers:**
    - Windows speech, with measured word timings and SSML delivery;
    - Piper (offline neural, CC BY 4.0);
    - ElevenLabs, off until switched on in `~/.screenflow/voice.json`,
      with a local fallback per character and a per-run character cap;
    - your own recordings.
  - **Shared code:** the voice code is shared with `narrate.mjs` through
    `pipeline/tts/`. Windows narration now gets real word timings
    instead of estimates.
  - **Per character:** voice, speed, pitch (Rubber Band), volume, language,
    emotion and direction delivery, pronunciations (subtitles keep the
    script's words).
  - **Before animation:** speech is made first, trimmed and levelled to −20
    dBFS. Word timings come from the voice, from forced alignment
    (whisper.cpp, installed, MIT), or are an estimate that is labelled as
    one. The cache never re-makes or re-bills a line; timing changes
    re-time cached audio.
  - **Faces:** Rhubarb mouth shapes drive bones, shape keys (simple, ARKit,
    Oculus) or a pixel mouth texture. The words drive head dips, question
    tilts, listener nods and mirrored expressions. Shot / reverse-shot
    singles are framed on the audience side, and close shots aim at the
    real head.
  - **Sound:** landing, cloth, door creak and thud effects; meadow, park,
    night, rain and indoor ambience; voices, effects and a bed that ducks
    under speech.
  - **Subtitles:** word-timed karaoke (.ass, burned in), .vtt with word
    timestamps, and .srt.
  - **Checks on the delivered track:** overlap, clipping and cut-offs,
    speaker and voice identity, placement by cross-correlation, subtitle
    timing, lip-sync range.
  - **Sample:** `generic-firefly-count`, Sam and Mira talking (Windows
    Zira; Piper fallback for an ElevenLabs voice). 21.6 s at 1280×720,
    24 fps, 0 QA errors, 0 dialogue errors. Every line is within 5 ms of its
    plan, and the mouths open and close at the cued times in the frames.
  - **Fixed from the output:**
    - numbers heard as digits;
    - the last word running past the speech;
    - stale cached timings;
    - squeezed words;
    - close-ups missing a seated face;
    - singles showing the back of the speaker's head;
    - music too loud under dialogue;
    - the subtitle font path escape.
  - **Checks:** typecheck, lint, 209 unit tests, format, 57 story tests
    (one runs the real tools), 28 Python tests and ruff pass. The e2e
    browser tests were not run (no editor code changed).
- **2026-12-04** (night, later): animated episodes edited in ScreenFlow
  Studio (`docs/STORY_EDIT.md`).
  - **Render side:** `story:board render --clips` writes one MP4 per scene
    with its own dialogue, effects and ambience (no music, slate or
    burned-in subtitles), and `clips/edit-plan.json`. Scenes take an
    optional `transition` (cut, crossfade, dip, wipe).
  - **Editor side:** `pnpm story:edit` goes through the MCP server only:
    - import the scenes;
    - add FFmpeg-made transition clips, shortened to stay clear of words;
    - turn off auto zoom, cursor effects and edit sounds; make the frame
      full-bleed;
    - add title and end cards with the logo, and a watermark;
    - set the cut list;
    - add karaoke captions on the measured word timings;
    - add music that ducks under the scenes' speech, with fades;
    - check the draft and render preview frames;
    - apply (full control) or propose;
    - export, save and check the file.
  - **Editor changes (rule 1):**
    - caption `words` timings, used by the word-highlight presets;
    - `ducksMusic` on added video clips, in the preview and the export;
    - `get_timeline` lists image cards;
    - fix: an image card on an added scene past the main recording was
      rejected.
  - **Checks on the saved MP4:** format, size, fps and length; no black
    or flat frames; scenes full-bleed against their clips; captions drawn;
    music under the title; every spoken line found within 60 ms.
  - **`pnpm story:e2e`** (Windows): render a two-scene test story, edit it
    in a separate headless editor with full control, export, check, and
    stop only what it started. It passes from a fresh render in 48 s
    (1280×720, 24 fps, 17.96 s, a dip between the scenes, every line
    heard 26 ms after its plan). Frames looked at by eye.
  - **Checks:** typecheck, lint, 213 unit tests, format, 65 story tests,
    28 Python tests and ruff (F, E9) pass. Browser tests: 4 pass. The 22
    that need a fixture were skipped, because there is no
    `SF_FIXTURE_PROJECT` recording on this machine. The two
    `SF_FIXTURE_VIDEO` tests pass with the exported episode as the
    fixture.
