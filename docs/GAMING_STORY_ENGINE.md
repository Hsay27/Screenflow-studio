# Gaming story engine: from a story script to a finished animated video

Design and roadmap for extending ScreenFlow Studio into a system that takes a
story script and produces a cinematic animated video in a game style
(voxel/Minecraft-like, blocky-avatar/Roblox-like, and more later). It covers
characters, environments, camera, dialogue, voices, sound effects, music,
subtitles, editing and export.

Status on 2026-12-04: **design plus a tested toolchain.** The external tools
(Blender 5.2 LTS, FFmpeg, Rhubarb Lip Sync, Piper voices, MCprep, Poly Haven)
are installed by one pinned script, and a smoke test took them from text to a
validated ScreenFlow export. See [`STORY_TOOLS.md`](STORY_TOOLS.md). None of
the engine packages in section 3 is built yet. Branch:
`feature/gaming-story-engine`.

**Renderer decision (revised 2026-12-04):** Blender, run headless, is the
renderer. It replaces the in-browser Three.js renderer of the first draft.
Reasons: much higher quality (EEVEE and Cycles on the RTX 4060), MCprep and
Mineways for the Minecraft path, Mixamo FBX import, and it was measured
working on this machine. The cost is a Python layer (bpy) next to the
TypeScript engine. The story documents stay TypeScript and JSON, and Blender
reads a plain JSON scene description.

Read `AGENTS.md` first. Every rule there still applies. Section 4 explains
how this design keeps each of them.

---

## 1. Baseline on the Windows machine (measured 2026-12-04)

Windows 11 Home (10.0.26300), Node **26.14.0** (the repo was last verified on
22.23), pnpm 10.34.9, Google Chrome. All commands were run fresh with
`turbo --force` (no cache).

| Check                            | Result                                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile` | ok (pnpm warns that build scripts of electron-winstaller, onnxruntime-node, protobufjs and uiohook-napi are not approved; this is the existing behaviour)                                        |
| `pnpm typecheck`                 | pass, 7/7 packages                                                                                                                                                                               |
| `pnpm lint`                      | pass, 7/7 packages                                                                                                                                                                               |
| `pnpm format:check`              | pass                                                                                                                                                                                             |
| `pnpm build`                     | pass. The two known Turbopack "dynamic filesystem access" warnings (`lib/agent-bridge/relay.ts`, and the `execFile` in `lib/server/save-export.ts`)                                              |
| `pnpm test`                      | **failed at baseline** (desktop exited 1 on an unhandled FileHandle error under Node 26). **Fixed** later the same day: 209 tests pass (desktop 51, with a new `remux.test.ts`). See section 1.1 |
| Web browser tests (`test:e2e`)   | 4 pass, 22 skipped. The skipped ones need `SF_FIXTURE_PROJECT` / `SF_FIXTURE_VIDEO`, and there is no fixture recording on this machine. See section 1.1                                          |

### 1.1 Existing failures and gaps (not caused by this work)

1. **Desktop unit tests failed on Node 26 — fixed.** Vitest reported
   `A FileHandle object was closed during garbage collection` for
   `screen.webm.remux.webm`. Cause: mediabunny's `FilePathTarget` opens its
   file as soon as it is constructed and closes it only when the output
   finalizes, so a remux that gives up early (the "live WebM with no tracks"
   case in `input.test.ts`) left the handle to the garbage collector, which
   Node 24+ treats as an error. `apps/desktop/src/main/remux.ts` now opens the
   file itself, writes through a `StreamTarget` and always closes it.
   `src/main/__tests__/remux.test.ts` covers the give-up path, the fallback
   path and a real 1 s VP8 remux (2 of its 3 tests fail on the old code).
   Desktop: 51/51 on Node 26.14, 3 runs.
2. **The browser tests need a fixture recording.** `SF_FIXTURE_PROJECT` is
   produced by the desktop e2e run, which posts real clicks into the recorder
   window and takes over the screen for a while. It was not run in this
   session. To run it:
   `pnpm --filter @screenflow/desktop test:e2e`, then
   `SF_FIXTURE_PROJECT=<folder> pnpm --filter @screenflow/web test:e2e`.
3. **No Python on this machine (at baseline).** `python` is the Microsoft
   Store stub. Now solved without touching the system: the story installer
   puts a private CPython 3.13.13 (matching Blender's bundled Python) and a
   hash-locked venv in `~/.screenflow/tools/venv` via uv; the existing
   pipeline scripts run with it (`venvScriptspython.exe pipelinemake_short.py`).
4. **No ffmpeg or Blender on PATH.** Both are now installed, pinned, by
   `scripts/install-story-tools.ps1` into `~/.screenflow/tools/` (deliberately
   not on PATH; scripts find them through `tools.json`).

---

## 2. What already exists and gets reused

The story engine is a new **capture source** plus a **director** in front of
the existing editor. Most of the work after rendering is already built.

| Need in a story video                        | Existing piece                                                                                                       | Reuse                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Final timeline, cuts, trims, reorder         | `edit-engine` operations, `set_clips`, `move_clip`, `remove_timeline_range`                                          | as is                                                                            |
| Title cards, end cards, extra footage        | `edit.extras` (`add_scene`, `add_clip_from_file`), `SourceFrames`                                                    | as is: a scene title card is an `add_scene`                                      |
| Subtitles                                    | `add_captions`, six caption styles, word timing (`timedWords`)                                                       | as is; add an optional speaker field (G3)                                        |
| Text, callouts, counters, arrows             | `add_text` and the overlay kinds                                                                                     | as is: chapter names, "3 days later…"                                            |
| Voice                                        | `pipeline/narrate.mjs` (ElevenLabs with word timings, Windows voices via `say-win.ps1`, caching, -20 dBFS levelling) | generalise to one voice per character (G3); Piper added as a free local provider |
| Fitting picture to voice                     | the audio-first idea in `measure_beats.py` / `plan_edit.py`                                                          | same idea, in TypeScript, inside the story timing solver                         |
| Music                                        | `set_music`, `generate_music` (generated + MusicGen), ducking under voice                                            | as is                                                                            |
| Sound effects                                | `lib/audio/sfx.ts` (generated pop/whoosh/click), `set_sfx`                                                           | synthesis code reused; cue placement is new (G4)                                 |
| Mixing, limiter, loudness                    | `lib/export/audio-mix.ts`                                                                                            | as is                                                                            |
| Export MP4/WebM up to 4K60 + validation      | `lib/export/exporter.ts`, `validate.ts`                                                                              | as is                                                                            |
| Decoding and validating the rendered footage | mediabunny + WebCodecs, `validate.ts`                                                                                | as is: the Blender MP4 is imported like any video and the export is validated    |
| Agent control, no clicks                     | MCP server, `sf-cli`, HTTP API, full control (`--autopilot`)                                                         | new story tools are added the same way                                           |
| Editing judgement                            | `get_style_playbook`, `check_retention`, `review_script`                                                             | add a "story" playbook                                                           |
| Formats (16:9, 9:16 shorts)                  | `set_aspect_ratio`, `suggest_framing`                                                                                | as is; the renderer can also render natively in 9:16                             |
| Easing curves                                | `zoom-engine` easing                                                                                                 | camera moves reuse them                                                          |

### 2.1 Limits of the current engine that matter here

- **A project needs a main recording.** `SourceFrames.open` throws when the
  manifest has no `screen` track, and the source timeline assumes the main
  recording is `[0, duration)`. Decision: the full story render **is** the
  main track. Re-rendering one shot means re-encoding the whole video, so a
  per-shot render cache keeps that fast (G6).
- **One voiceover track and one music track.** Several character voices are
  mixed into one dialogue stem before import (G3). That works today with no
  engine change.
- **Sound effects fire only on zooms, texts and cuts.** Effects placed at
  chosen times ("door slams at 12.4 s") need a new `audio.cues` list (G4).
- **No transitions between clips** (PLAN task 2.5). Camera cuts inside a
  scene are rendered in 3D, so this is needed only for fades between scenes.
- **No keyframes** (PLAN 3.3). Not needed: all motion lives in the 3D
  renderer.
- Schema caps (`extras` ≤ 100, `texts` ≤ 1000, `captions` ≤ 5000) are enough
  for videos up to about 20 minutes.

---

## 3. Architecture

```
 story.md (you write)        story-engine (pure TS, no DOM)                 renderer (Blender, headless)      existing editor
┌────────────────────┐   ┌──────────────────────────────────────────┐   ┌───────────────────────────┐   ┌──────────────────────┐
│ front matter:      │   │ S1 parse      → StoryScript   (Zod)       │   │ S5 scene.json → bpy scene  │   │ S6 import as project │
│  style, cast,      │   │ S2 direct     → ShotPlan      (shots,     │   │    (game style module)     │   │    add_captions      │
│  voices, locations │ → │                 camera, blocking)         │ → │    frame n at t = n / fps  │ → │    set_voiceover     │
│ scenes: dialogue,  │   │ S3 voice      → Piper/TTS + Rhubarb cues  │   │    EEVEE or Cycles (GPU)   │   │    set_music, cues   │
│  actions, cues     │   │ S4 time+anim  → ActionTimeline (tracks)   │   │    PNG → FFmpeg → MP4      │   │    add_scene titles  │
└────────────────────┘   └──────────────────────────────────────────┘   │    + story-render.json     │   │ S7 review → render   │
                                                                         └───────────────────────────┘   │    → save_export     │
                                                                                                          └──────────────────────┘
```

**S1, parse.** A plain-text screenplay with YAML front matter is parsed into
a `StoryScript`: characters, locations, scenes, and beats (dialogue, action,
narration, sound cue, music cue). The parser is deterministic and works
offline. Prose ("make a story about two friends who find a cave") is turned
into this format by the agent (Claude), and the result must pass the same
Zod validation. The format is shown in section 5.

**S2, direct.** Pure rules, no model: turn beats into shots. An establishing
shot for each new location, the speaker framed in a single or
over-the-shoulder shot, a reaction shot when a line ends with a strong
emotion, the 180° rule kept across a conversation, cuts on line boundaries,
and minimum and maximum shot lengths. It also decides blocking: where each
character stands and the paths they walk. The agent can override any shot.

**S3, voice.** One TTS call per dialogue line, using each character's voice:
Piper (free, offline, one LibriTTS-R speaker per character) by default, and
ElevenLabs only if you approve a paid plan. Lines are cached by text, voice
and speed exactly like `narrate.mjs`. Rhubarb Lip Sync turns each line into
timed mouth shapes (A–H, X), using the known text. The result is one
dialogue stem WAV, plus mouth cues and timings per line. Tested:
`pipeline/story/smoke_test.mjs`.

**S4, timing and animation.** Audio comes first: the measured line lengths
fix the timeline, and actions and camera moves are fitted around them. This
is the same principle `plan_edit.py` uses for product videos. The output is
an `ActionTimeline`: per character, keyframed tracks (position, facing,
look-at, gesture, emote, mouth/viseme from word timings), plus a camera
track per shot. Everything is in output ms, so no third clock is introduced.

**S5, render.** The `ActionTimeline` is written as a JSON scene description.
Headless Blender (`blender -b --factory-startup --python …`) builds the scene
from it with the chosen game style module and renders frame `n` at time
`n / fps`, never from the wall clock. Randomness is seeded, so two renders
of the same input give the same frames. Camera cuts are timeline markers
bound to cameras. EEVEE is the default (0.32 s per 720p frame measured on the
RTX 4060), and Cycles with OptiX is the final-quality mode (3.3 s per frame
at 32 samples). Frames are written as PNG and encoded with the pinned FFmpeg,
together with the dialogue stem, into an MP4. A `story-render.json` file sits
next to it with shot boundaries and the screen position of each character's
head over time. That data is used for caption placement, `review_story` and
optional zooms. A working prototype of this stage is
`pipeline/story/blender/render_scene.py`.

**S6, import.** The render becomes a normal project: the video as the
`screen` track, the dialogue stem as the voiceover, captions from the word
timings (labelled by speaker), music, sound cues, and title or chapter cards
as `add_scene`. Every step is an existing tool, staged and then applied.

**S7, review and export.** `review_story` checks the result (G6), then the
existing `render_video` and `save_export_to_disk` deliver it.

### 3.1 Where the code goes

| Module                                                        | Kind                  | Holds                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/story-format`                                       | new package, Zod only | `StoryScript`, `Character`, `Location`, `Beat`, `Shot`, `ShotPlan`, `ActionTimeline`, `StoryRenderManifest`; versions and migrations like `project-format`                                                                                                                   |
| `packages/story-engine`                                       | new package, pure TS  | `parseStory`, `directStory` (shot grammar, blocking), `solveTiming`, `compileTimeline`, camera planner; easing from `zoom-engine`; no DOM, fully unit-tested                                                                                                                 |
| `pipeline/story/blender/styles/`                              | new, Python (bpy)     | one module per game style implementing the `GameStyle` contract (section 3.3): `voxel` (original, or Minecraft assets via MCprep when you own Minecraft), `blocky_avatar` (Roblox-like, original). Rigs, palettes, procedural textures, animation clips, environment presets |
| `pipeline/story/blender/render_scene.py`                      | exists (prototype)    | scene.json → bpy scene → frames. To be split into a style-agnostic core plus the style modules                                                                                                                                                                               |
| `pipeline/story/tools.mjs`, `scripts/install-story-tools.ps1` | exist                 | pinned install of Blender, FFmpeg, Rhubarb, Piper, voices and MCprep; tool lookup through `~/.screenflow/tools/tools.json`                                                                                                                                                   |
| `apps/web/lib/ai/tool-defs.ts`, `executor.ts`                 | existing, extended    | story tools (section 3.2)                                                                                                                                                                                                                                                    |
| `apps/web/mcp/screenflow-mcp.mjs`                             | existing, extended    | MCP-side tools that need the disk or the network: `generate_dialogue_audio` (TTS keys live in `~/.screenflow/`)                                                                                                                                                              |
| `pipeline/story/make_story.mjs`                               | new script, Node      | the whole chain from one command: parse → direct → voice → render → import → edit → export                                                                                                                                                                                   |
| `pipeline/examples/story/`                                    | new                   | sample scripts (original characters only)                                                                                                                                                                                                                                    |

Blender runs as a local program, so rendering is an **MCP-side** step, like
`import_media_file` today. The MCP server, or `make_story.mjs`, runs Blender
and FFmpeg, then hands the MP4 to the browser with the existing
`import_video_file` path. The browser never starts processes, and the in-app
AI gets no new process or file access (rule 4). Python code for Blender is
tested with Blender's own Python (`blender -b --python-exit-code 1 --python
<tests>`), because this machine has no system Python.

### 3.2 New tools

Each tool follows the rule 1 recipe, and each description states its clock.

| Tool                      | Where    | Does                                                                                                                                                  |
| ------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parse_story`             | browser  | screenplay text → validated `StoryScript`, or line-numbered errors                                                                                    |
| `plan_story`              | browser  | `StoryScript` (+ optional overrides) → `ShotPlan`, with a readable shot list                                                                          |
| `generate_dialogue_audio` | MCP side | Piper (or approved ElevenLabs) per line and character → dialogue stem, Rhubarb mouth cues, timings (runs programs, so never in the in-app AI: rule 4) |
| `render_story`            | MCP side | `ShotPlan` + timings → Blender render → MP4 + `story-render.json` → `import_video_file` → new project, opened                                         |
| `preview_story_shot`      | MCP side | renders a few frames of one shot with the same Blender code, returned as images for the agent to look at                                              |
| `assemble_story`          | browser  | stages captions (by speaker), voiceover, music, cues and title cards from the story on the open project                                               |
| `review_story`            | browser  | renders output frames at every shot and caption change and reports problems (G6)                                                                      |

### 3.3 The `GameStyle` interface (sketch)

A style is a Python module that Blender imports (`pipeline/story/blender/styles/<id>.py`):

```python
STYLE = "voxel"                        # id used in story front matter
LABEL = "Voxel (block world)"          # shown in UI; never a game's brand name
def build_character(spec, rng) -> Rig  # Rig: root, hips, neck, armL/R, legL/R pivots + mouth/eyes objects
def build_location(spec, rng)          # seeded, deterministic world (presets: village, cave, ...)
def mouth_shape(rig, rhubarb_shape)    # A-H/X → face change (scale, texture swap or shape key)
def gesture(rig, name, frame, seconds) # walk, idle, talk, wave, point, jump, sit, ...; may use Mixamo FBX if present
def lighting(scene, time_of_day, hdri) # HDRI (Poly Haven, CC0) + sun + fill
CAMERA = {"lens_wide": 30, "lens_close": 55}
```

The prototype in `render_scene.py` already does all of this inline for the
voxel style. A new style is one module. The scene core, the TypeScript
engine and ScreenFlow do not change.

---

## 4. How the rules in `AGENTS.md` are kept

1. **One edit model.** The story video becomes a normal project. Every change
   after import is an `EditOperation`. The story documents (`StoryScript`,
   `ShotPlan`) are inputs to the renderer, like a recording is an input to
   the editor. They are not a second edit model. New engine features
   (`audio.cues`, caption `speaker`) go through the full recipe: schema,
   operation, drawing or mixing, tool, executor case, test.
2. **Preview equals export.** `renderFrame()` stays the only compositor of
   the edit. The 3D renderer produces source footage, like the desktop
   recorder does. It is a capture stage, not a second compositor, and its
   output is decoded by `SourceFrames` like any other video.
   `preview_story_shot` renders with the same Blender code as
   `render_story`. The smoke test confirmed it: ScreenFlow's export
   validation compared exported frames with a fresh composite of the Blender
   footage and passed.
3. **Two clocks.** The story timeline is output ms. Once rendered, the story
   video is the main recording, so on import its time is both source and
   output time until someone cuts it. Captions from word timings are written
   in source ms, as `narrate.mjs` does.
4. **Media stays local.** Rendering (Blender), voices (Piper), lip sync
   (Rhubarb) and encoding (FFmpeg) run on this machine, and storage stays in
   `~/.screenflow` and the browser. Only TTS lines go to ElevenLabs, and only
   if you approve it. MCprep's usage tracking is off (see `STORY_TOOLS.md`).
   The in-app AI gets no new network or process tools.
5. **Bridge security.** No new HTTP endpoints are planned. If one becomes
   necessary, it gets both checks and a case in the security test.
6. **Honest tools.** Tools report what was rendered and measured: real frame
   images, real audio lengths. `parse_story` marks details the agent invented
   when expanding prose (`inferred: true`), so the user can see them.
7. **Next.js 16.** No routing changes are planned. Read `apps/web/AGENTS.md`
   before adding any.
8. **Secrets.** TTS keys stay in `~/.screenflow/`. Stories that use real
   people's names stay in `~/.screenflow/stories/`, not in `pipeline/`.

---

## 5. The story script format

Markdown with YAML front matter, readable by a person and parsed
deterministically. A sample of what the user writes:

```markdown
---
title: The Lost Mine
style: voxel # voxel | blocky-avatar
format: 16:9 # 16:9 | 9:16
cast:
  - id: max
    name: Max
    look: { skin: '#c68863', shirt: '#2e7dd7', pants: '#3b3b8f', hair: brown }
    voice: { provider: elevenlabs, voice: Adam }
  - id: zoe
    name: Zoe
    look: { skin: '#8d5524', shirt: '#d7342e', pants: '#222222', hair: black }
    voice: { provider: say, voice: 'Microsoft Zira Desktop' }
locations:
  village: { preset: village, time: day }
  mine: { preset: cave, time: night, torches: true }
music: { mood: adventure }
---

## Scene 1: village

Max and Zoe stand by the well. [sfx: birds]

MAX (excited): Did you see the map? There's a mine under the hill!
ZOE (doubtful): Every map you find says that.

> Max pulls out a map. Zoe leans in.
> MAX: This one has an X.

## Scene 2: mine

[music: tense] [title: "That night…"]

> Max and Zoe walk in with torches.
> ZOE (whisper): Did you hear that?
> [sfx: rumble]
```

- `## Scene N: <location>` starts a scene at a declared location.
- `NAME (emotion): line` is dialogue. The emotion drives the face, the
  gesture and the voice settings.
- `> …` is an action line. A small verb vocabulary (walk to, turn to, pick
  up, point at, jump, sit, wave, run away) maps to animations. The agent
  rewrites any verb it does not know into known ones, and the parser
  reports unknown verbs instead of guessing.
- `[sfx: …]`, `[music: …]` and `[title: …]` are cues.
- Optional per-scene overrides: `[shot: wide]`, `[camera: orbit max]`.

---

## 6. Characters, environments, camera

**Characters.** Rigs are hierarchies of boxes (root, torso, head, two arms,
two legs), which suits both blocky styles and keeps everything procedural.
Animation is procedural plus a small clip library: walk and run cycles,
idle breathing, talking head motion, wave, point, jump, sit, look-at with
neck limits. Lip sync swaps mouth textures from word timings (ElevenLabs
returns character timings) or from audio amplitude for the free voices.
Emotions set the brows, the eyes and the default gesture.

**Environments.** Seeded voxel worlds built from presets (village, forest,
cave, castle, desert, ocean shore). Greedy meshing and instancing keep
draw calls low. Lighting covers time of day, fog, sky, and torch point
lights. The same seed gives the same world every time.

**Camera.** Shot types: extreme wide, wide, medium, close-up,
over-the-shoulder, two-shot, POV, top-down. Moves: static, dolly, orbit,
crane, follow, handheld shake (seeded), with `zoom-engine` easing. Rules:
the 180° line per conversation, look room in front of the speaker, an
establishing shot for each new location, no cut shorter than about 1.2 s
unless it is an action beat, and cuts aligned to dialogue boundaries plus
a short offset.

---

## 7. Game styles and intellectual property

Minecraft is a trademark of Mojang/Microsoft and Roblox is a trademark of
Roblox Corporation. This project must not copy their assets.

- The built-in styles use **original, procedurally generated** models,
  textures and sounds that evoke a genre (block worlds, blocky avatars).
  They contain no textures, models, skins, logos, fonts, sounds or music
  from either game, and no recognisable characters (no Steve, no Creeper,
  no default Roblox avatar).
- UI labels describe the look ("Voxel world", "Blocky avatar"). The game
  names appear only in documentation as a description of the genre.
- **Minecraft-asset path (opt-in, needs your licence).** MCprep ships
  Minecraft textures and mob rigs, and Mineways exports real world saves.
  Both need your own copy of Minecraft (Java Edition for Mineways). Mojang's
  usage guidelines allow monetized videos that use game assets, as long as
  they don't sell game content and carry a "Not an official Minecraft product.
  Not approved by or associated with Mojang or Microsoft." notice. Those
  assets stay in `~/.screenflow/` and are never committed. A story chooses
  this path with `style: voxel-mc`; plain `voxel` stays fully original.
- **Roblox.** Using Roblox assets outside Roblox is unclear in its terms, so
  `blocky_avatar` stays original. Real Roblox footage would come from inside
  Roblox: a Luau cutscene synced with Rojo, played in Roblox Studio and
  captured by the ScreenFlow desktop recorder (G7.2, needs your Roblox
  account).
- **Mixamo** motions can drive the rigs in renders. The raw FBX files are
  never redistributed or committed, and are never used to train models, per
  Adobe's terms.

---

## 8. Roadmap

Each task has a "done when" test, in the style of `docs/PLAN.md`. A task is
done only when the four checks pass, its own tests pass, and the result was
actually rendered and looked at.

### G0, foundation (this session)

- [x] Branch `feature/gaming-story-engine` created from `main`.
- [x] This document.
- [x] Baseline measured on the Windows machine (section 1).
- [x] Toolchain researched (capabilities, Windows fit on this hardware,
      licences), installed by one pinned script
      (`scripts/install-story-tools.ps1`) and tested end to end with real
      outputs by `pipeline/story/smoke_test.mjs`: Piper → FFmpeg → Rhubarb →
      Poly Haven → Blender EEVEE/Cycles → MP4 → ScreenFlow import, captions
      and validated export (8/8). Details and decisions: `STORY_TOOLS.md`.
- [ ] Decide the open questions in section 10 and in `STORY_TOOLS.md` with
      the user.
- [x] Fix the Node 26 desktop-test failure (section 1.1, item 1): `pnpm test`
      is green again (209 tests), with a regression test.
- [x] Local development environment, one command (`pnpm story:setup`):
      repo dependencies, the pinned tools above plus Mineways, uv, CPython
      3.13.13 and a hash-locked venv, a hardware probe that writes the render
      profile (`pipeline/story/hardware.mjs`) and a doctor that checks every
      dependency, path, version and checksum and runs each tool
      (`pnpm story:doctor`, 28 checks; `--deep` adds 4 real-output tests).
- [x] Demo animation rendered headless (`pnpm story:demo`): a walking
      character, a voxel valley with a cabin, sun + fill + practical light, and
      a moving camera (dolly, crane, orbit), Windows SAPI narration, MP4.
      Imported into ScreenFlow, frames checked, captioned, exported
      (validation 11/11) and saved.
- [x] Shared Blender module `pipeline/story/blender/voxel_kit.py` (render
      setup, pixel materials, blocks, character rig, cameras) used by both
      `render_scene.py` and `demo_scene.py`: the seed of the G2 style module.
- [x] Compatibility checks for the optional paths: Mineways exports its
      built-in test world headless and it imports into Blender with MCprep
      materials; `export_roblox.py` prepares any model for Roblox Studio's
      importer (studs, 20k triangles, 1024 px textures) and round-trips it.

- [x] **Gaming asset library** (`docs/ASSET_LIBRARY.md`). It has these parts:
  - **Game profiles:** five independent adapters (minecraft, roblox,
    tactical, fantasy, generic), discovered from
    `pipeline/story/games/<id>/`.
  - **Library:** a reusable library in `~/.screenflow/assets/library` with a
    validated record per asset (id, version, files with sha256, games, rig,
    source, licence, attribution) and a `registry.json` index.
  - **Engine:** a canonical humanoid skeleton with automatic bone mapping
    (Roblox R15/R6 maps, Mixamo- and Unreal-style names, numbered joints,
    an upright test for quadrupeds), 11 data clips with layering,
    armature-space retargeting, face bones with 9 expressions and Rhubarb
    mouth shapes, lighting and camera presets, and VFX.
  - **Imports:** GLB, glTF, FBX, OBJ and .blend.
  - **Downloads:** verified sources only (Khronos pinned to commit and
    sha256, Poly Haven md5-checked).
  - **Audio:** procedural SFX and music.
  - **Cast sheets:** 10 sheets with build locks (`cast check`).
  - **Samples:** a showcase video per profile, rendered and checked by eye.
  - **Tests:** `pnpm story:test` 17/17, `pnpm story:pytest` 12/12.

### G1, story format and director (pure TypeScript)

**Status 2026-12-04:** most of G1 is built, in a different shape from the
plan below. It is in `pipeline/story/storyboard/` (Node ESM with a
versioned JSON Schema, run by `pnpm story:board`), not in
`packages/story-format`. See [`STORYBOARD.md`](STORYBOARD.md).

- Built: the versioned schema and validator; a parser for natural scripts;
  rules plus the `/storyboard` refinement pass in Claude Code; pre-render
  checks; series continuity; a frame-accurate schedule; the Blender
  director; animatics.
- Not done as written: the 180° rule test, and moving it to a TypeScript
  package. The tasks below stay open until those are done or dropped.

- [ ] **G1.1** `packages/story-format`: schemas, version 1, migration hook,
      tests for valid and invalid documents.
- [ ] **G1.2** `parseStory`: the format in section 5, line-numbered errors,
      unknown verbs reported. _Done when:_ the sample script parses to the
      expected `StoryScript`, and ten malformed scripts each give the right
      error and line.
- [ ] **G1.3** `directStory`: shot grammar and blocking. _Done when:_ unit
      tests prove the 180° rule holds across a conversation, every new
      location opens with an establishing shot, no shot is shorter than the
      minimum, and every speaker is on screen during their line.
- [ ] **G1.4** `solveTiming` + `compileTimeline` from given line lengths.
      _Done when:_ action and camera keys never overlap the wrong line, and
      the total length equals the sum of lines plus the planned pauses
      (±1 frame).

### G2, renderer MVP: voxel style

Starting point: the prototype `render_scene.py` already renders two
original characters with walk-in, idle, mouth shapes from Rhubarb, a wide
shot and over-the-shoulder close-ups, voxel ground and trees, and HDRI
lighting. G2 turns it into a structured, tested renderer.

- [ ] **G2.1** Split `render_scene.py` into a style-agnostic core and
      `styles/voxel.py` (section 3.3): one rig, walk, idle, talk and point,
      two location presets (village, cave), and a fill light (the prototype
      backlights one speaker).
- [ ] **G2.2** `story-render.json` (shot boundaries, head screen positions)
      and Blender-Python unit tests. _Done when:_ rendering the same scene
      twice gives identical PNG hashes at 10 sampled frames, and 30 s of
      1080p30 renders with EEVEE in a measured time (the 720p prototype runs
      at 0.32 s per frame).
- [ ] **G2.3** `render_story` and `preview_story_shot` MCP-side tools; the
      render becomes a project. _Done when:_ a 10 s, two-shot story is
      rendered, imported, `get_project_info` shows the right duration and
      size, and `render_video` validation passes (already true for the smoke
      test, done by hand). _Progress:_ `render --clips` writes scene clips
      and an edit plan, and `pnpm story:edit` imports them through the MCP
      server ([`STORY_EDIT.md`](STORY_EDIT.md)). The MCP-side tools are
      still to do.

### G3, voice, subtitles, one command

- [ ] **G3.1** `generate_dialogue_audio`, built from `narrate.mjs`: a voice
      per character, line cache, one levelled stem, word timings.
      _Progress:_ `pnpm story:board voices` does this for storyboards
      (Windows speech, Piper, ElevenLabs behind a switch, recordings;
      measured or force-aligned word timings; cache; checks):
      [`DIALOGUE_AUDIO.md`](DIALOGUE_AUDIO.md). The MCP tool is still to do.
- [ ] **G3.2** Caption `speaker` field (schema default `null`, so old
      projects load unchanged) and per-speaker colour in the caption style.
      Full rule 1 recipe plus compositor test.
- [x] **G3.3** Lip sync: Rhubarb cues drive the mouth (working in the
      prototype); add texture-swap faces and expressions per emotion.
      _Done:_ bone, shape-key (simple, ARKit, Oculus presets) and texture
      mouths; expressions; blinks.
- [ ] **G3.4** `assemble_story` and `pipeline/story/make_story.mjs`.
      _Done when:_ `node pipeline/story/make_story.mjs pipeline/examples/story/lost-mine.md --provider piper`
      produces a validated MP4 in `%USERPROFILE%\Videos\ScreenFlow Studio\`
      with no clicks. Subtitles match the spoken lines, and a person has
      watched it. _Progress:_ the assembly is built: `pnpm story:edit` turns
      a render into a branded, captioned, scored episode in ScreenFlow
      Studio, and exports and checks it. `pnpm story:e2e` runs script to
      checked MP4 on Windows ([`STORY_EDIT.md`](STORY_EDIT.md)). Still to
      do: the single command from a script, and a person watching it.

### G4, cinematography and sound

- [ ] **G4.1** Camera moves (dolly, orbit, crane, follow, shake) and more
      shot types. _Progress:_ the storyboard renderer has ten presets
      (establishing, close-up, over-the-shoulder, tracking, first-person,
      third-person, reveal, slow dolly, orbit, action) that avoid scenery
      ([`ANIMATION_ENGINE.md`](ANIMATION_ENGINE.md)); the editor-side tools
      are still to do.
- [ ] **G4.2** `audio.cues` in the edit (sound at an output time, with gain),
      mixed in `audio-mix.ts`, shown on the timeline, with an `add_audio_cue`
      tool. Effects can come from the generator or from a local pack in
      `~/.screenflow/sfx/`.
- [ ] **G4.3** Scene transitions: PLAN task 2.5 (crossfade, dip to black)
      done in the shared engine, so screen videos get it too.
- [ ] **G4.4** A `story` editing playbook for `get_style_playbook`.

### G5, second style and more content

- [ ] **G5.1** `blocky-avatar` style (Roblox-like): a different rig and
      proportions, studs and bevels, obby and city presets. _Done when:_ the
      same story renders in both styles with no change to the story file.
      _Progress:_ the `roblox` profile has original R15 and R6 rigs, a
      studded baseplate, an obby park and a house; the story renderer (G2)
      does not use profiles yet.
- [ ] **G5.2** More gestures, emotions, presets (forest, castle, desert,
      shore), weather (rain, snow) and time of day. _Progress:_ 46 actions
      (climbing, sitting, fighting, doors, mining, giving, emotions as body
      layers), weather (rain, snow, leaves, fireflies, dust, embers), fog
      and time of day that changes during a scene; a third environment, the
      backyard. Forest, castle, desert and shore are still to do.
- [ ] **G5.3** `docs/GAME_STYLES.md`: how to add a style. _Progress:_ the
      adapter contract and "adding a game means adding a folder" are in
      `docs/ASSET_LIBRARY.md`.

### G6, quality and scale

- [ ] **G6.1** `review_story`: speaker out of frame, subtitles over a face
      (uses head positions from `story-render.json`), shots that are too
      short or too long, silent stretches, 9:16 safe zone. _Progress:_ each
      scene is checked in Blender before rendering (floating, sinking,
      clipping, missing textures, broken rigs, framing, camera inside a
      character) and its frames afterwards (black, flat).
- [ ] **G6.2** Per-shot render cache, so changing one line re-renders only
      the shots it touches. _Progress:_ per scene: a manifest of hashes,
      `--resume` and `--scene`; a scene that fails does not stop the others.
- [x] **G6.3** One story, two formats: 16:9 and a 9:16 short (native
      vertical framing, not a crop). _Done:_ `production/reframe.mjs` plans
      the cameras again for 9:16 (one character at a time, closer, travel
      followed) and Blender renders only the Short's frames, at 60 fps
      ([`PRODUCTION.md`](PRODUCTION.md)).
- [x] **G6.5** YouTube production queue: an episode and 3–5 Shorts per
      job, previews validated before the final render, moments (twist,
      emotional, funny, action), thumbnails, titles, descriptions, tags,
      chapters and captions, saved for review, never uploaded
      (`pnpm story:produce`, [`PRODUCTION.md`](PRODUCTION.md)).
- [ ] **G6.4** Story projects on disk (needs PLAN task 1.4).

### G7, optional backends

- [ ] **G7.1** `voxel-mc` style: MCprep materials and rigs, and Mineways
      world exports, once you confirm a Minecraft licence (section 7).
- [ ] **G7.2** Roblox capture adapter: Luau cutscene runner synced with
      Rojo, recorded by the desktop recorder (needs Roblox Studio and your
      account).
- [ ] **G7.3** Mixamo motion import: retarget a downloaded FBX onto the
      blocky rigs.

---

## 9. Testing strategy

- **Unit (Vitest):** parser, director rules, timing solver, timeline
  compiler, style builders (rig bone counts, deterministic world seeds),
  schema migrations.
- **Determinism:** the same plan renders to the same frame hashes. The tests
  compare at fixed timestamps, with a small tolerance for GPU differences.
- **Toolchain (`pipeline/story/smoke_test.mjs`):** real Piper, FFmpeg,
  Rhubarb, Poly Haven and Blender outputs, checked with ffprobe and by
  looking at frames. Passes on this machine (see `STORY_TOOLS.md`).
- **Editor:** render → `import_video_file` → captions → `render_video`
  validation, in an isolated editor. No fixture recording is needed, so this
  runs on this machine.
- **Watching:** every phase ends with a person watching a real render.
  Render stats and frame checks are not enough to call a video good.

---

## 10. Open questions for the user

1. ~~**Voice provider.**~~ Decided 2026-12-04: free Piper first. Keep the
   voice layer provider-agnostic so a more realistic voice (a paid service
   needs approval, or a newer free model) can be swapped in later.
2. **Target length and format first.** A 30–60 s vertical short or a
   3–10 minute 16:9 episode? This changes how much cinematography G2 needs.
3. **How close to the games.** Decided 2026-12-04:
   - **Minecraft.** The user has a Minecraft account but not Java Edition,
     and no edition is installed on this PC. Use Minecraft-style **player
     characters**: player skin PNGs (64×64 layout) on the voxel rig, which
     already has the same proportions. Environments stay original. MCprep's
     bundled Mojang textures and real Mineways worlds are not used.
   - **Roblox.** Use **real Roblox footage**, made in Roblox Studio
     (installed): cutscenes scripted in Luau and synced with Rojo, recorded
     by ScreenFlow's desktop recorder. Studio is also used to make textures
     and more characters. The user signs in to Studio themselves; the
     pipeline never handles the password.
   - **Mixamo.** Still open: download motions by hand with an Adobe ID?
4. ~~**Node version.**~~ Settled: the Node 26 failure is fixed, so either
   Node 22 LTS or Node 26 works.
