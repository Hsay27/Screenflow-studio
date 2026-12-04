# What is not done

An honest list of what this project does not do yet, what was built but not
verified, and what is known to be rough. Written on 2026-11-13. The ordered
task list with acceptance tests is in [`PLAN.md`](PLAN.md); this file is the
plain-language summary. Update both when something here gets finished.

## Not built

### Making a video in one step

- **No single spec file.** A video still takes several commands (measure the
  narration, plan the cuts, narrate, import, run a recipe, export). One file
  in, one video out is task 1.1.
- **One recipe only.** `pipeline/make_short.py` makes a 9:16 short. The 16:9
  product-demo recipe exists only as one-off scripts outside the repo
  (task 1.2).
- **Beats are written by hand.** Action times and narration lines in
  `beats.json` are typed per video (task 1.5).
- **Narration is a script, not a tool.** An MCP client cannot generate a
  voiceover by itself; it has to run `pipeline/narrate.mjs` (task 3.6).
- **No review tool.** Nothing checks an edit for text that overflows,
  captions covering labels, or unblurred private data before export
  (task 1.6).

### Recording

- **Tour recording needs outside software.** `pipeline/tourlib.py` depends on
  a separate browser-automation server and on macOS `screencapture`. An
  in-repo recorder is task 1.3.
- **Windows and Linux.** The desktop recorder builds for Windows but has never
  been run there. Linux is untested.

### Editing

- **No picture-in-picture.** An added clip replaces the picture while it
  plays; it cannot sit on top of the main video (task 2.3).
- **No transitions between clips.** Only a fade at the very start and end
  (task 2.5). Animated story episodes work around this: FFmpeg makes each
  transition as its own short clip ([`STORY_EDIT.md`](STORY_EDIT.md)).
- **No keyframes.** Texts and images cannot move, scale or rotate over time
  (task 3.3).
- **No brand kit.** Colours, fonts, logo, intro and outro are set per video
  (task 3.1). Custom fonts are not supported (task 3.2).
- **No caption translation** (task 3.5).
- **Loudness is estimated, not measured.** There is no true -14 LUFS
  mastering, and noise reduction is a simple filter and gate (task 3.4).
- **Analysis covers the main recording only.** Transcription, silence
  detection, scene detection and dead-air detection ignore added clips.
- **Added clips show raw timeline numbers.** The properties of an added clip
  show its position on the internal source timeline instead of the time
  inside the clip.

### Projects and platform

- **Projects live in one browser profile.** An edit cannot be moved to
  another machine, browser or profile; only the original recording folder is
  portable (task 1.4).
- **Duplicating a project shares its asset files.** Deleting the original
  breaks the copy's music and added footage.
- **No render queue.** One export at a time; no batch of formats from one
  edit (task 4.1).
- **No stable public API.** The local HTTP API works with the bridge token
  but is unversioned (task 4.4). Everything is loopback-only by design; there
  is no remote access (task 4.5).
- **No auto-update, cloud sync, accounts or billing.**

### Interface

- **Editor side panels were polished, not redesigned.** They are still dense
  and assume the user knows video editing.
- **No light theme.**
- **No narrow-window layout.** The editor needs a window at least 1024 px
  wide; phones and small tablets cannot edit.
- **Accessibility is partial.** Keyboard focus, dialog focus trapping, text
  contrast and reduced motion are handled. A full screen-reader pass was not
  done, and the timeline cannot be operated by keyboard alone.
- **No first-run tour.** The "What next?" panel is the only guidance.

## Built but not verified

- **Tour recording from the repo copy.** `pipeline/tourlib.py` and
  `build_project.py` were copied from working scripts with paths made
  configurable. They were not re-run from the repo.
- **The Claude API-key path.** The AI editor was exercised through a Claude
  Code login. The path that uses `ANTHROPIC_API_KEY` was never run.
- **Real code signing and the release workflow.** Unsigned builds work;
  signing, notarization and the GitHub release workflow were never run.
- **Subjective quality.** Audio enhancement, cursor effects and caption
  styles are tested for correctness, not for how good they look or sound.
- **Preview sound of added clips.** Export audio for an added clip was
  measured on a real file. The live preview's sound for added clips was not
  listened to.
- **Browser tests in CI.** They pass locally in real Chrome; CI runs only
  typecheck, lint, unit tests and builds (task 4.2).
- **`pipeline/frames.swift`.** It needs a Swift toolchain that matches the
  macOS SDK. Where it does not, use the `inspect_video_frames` tool.

- **Gaming asset library, untested paths.**
  - Roblox `rig_map` and `import_world` have not been run on a real Roblox
    Studio export (that needs your Studio sign-in).
  - Minecraft `import_world` has not been run on one of your worlds.
  - `pnpm story:assets import` has not been run on an FBX from Mixamo or
    another rigging tool. The GLB path was run on the Khronos models.

- **Script to storyboard ([`STORYBOARD.md`](STORYBOARD.md)).**
  - Tested on three example scripts (Minecraft, Roblox, generic adventure),
    not on a wider set of real scripts. The rules-only draft needs the
    Claude Code pass (`/storyboard`) to stage scenes well.
  - Animatics and `--quality preview` have been rendered and looked at (the
    three animation samples). `--quality final` runs the same code at 1080p
    and 64 samples but has not been reviewed.
  - Continuity across episodes is unit-tested (inventory, look, voice,
    relationships). No real episode 2 has been written and rendered.
  - Cameras avoid characters (in the schedule) and scenery (Blender rays and
    a frame-coverage test in the director). Props hidden by scenery are not
    detected.

- **3D animation engine ([`ANIMATION_ENGINE.md`](ANIMATION_ENGINE.md)).**
  - Clips are procedural keyframes, not motion capture. They read clearly
    but are stiff next to hand animation. Mixamo clips are not wired in
    (waiting on your yes or no).
  - Verified on three ~25 s samples, one per game. Other environments
    (fantasy courtyard, tactical, studio) have no doors, seats or ladders yet.
  - A walk whose end is closer than 0.7 m to an obstacle is not routed round
    it. Stage people on the open side; the QA reports a character inside
    scenery.
  - The QA is a set of measurements (ground gap, overlaps, bones, framing,
    black or flat frames). It does not judge whether a pose looks natural.
    Looking at the frames is still needed.

- **Dialogue and audio ([`DIALOGUE_AUDIO.md`](DIALOGUE_AUDIO.md)).**
  - ElevenLabs has not been called from the story engine: it is off until
    you switch it on, and characters written for it speak with their local
    fallback.
  - Only two Windows voices are installed (Hazel, Zira, both female);
    male characters use Piper speakers for now.
  - Forced alignment (whisper.cpp) is good to about ±100 ms per word; very
    short words next to a misheard one can still be short in the karaoke.
  - Your own recordings were tested with a generated take, not a real
    microphone recording.

## Known rough edges

- In dev mode a tab that was open while source files changed keeps stale
  code. Calls to it fail after 8 s with a message to reload it.
- Full control assumes the agent has the project to itself. Applying is
  refused while the person is mid-drag, but nothing merges simultaneous
  edits.
- The web build prints one harmless Turbopack warning about dynamic file
  access in `lib/agent-bridge/relay.ts`.
- There is no licence file. Until one is added, the code is public to read
  but not licensed for reuse.
