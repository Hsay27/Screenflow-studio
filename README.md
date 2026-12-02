# ScreenFlow Studio

Local-first screen recorder (Electron) + cinematic demo editor (Next.js) with
click-driven automatic zoom, real video export, local speech-to-text and a
Claude-powered AI editor.

**Core workflow:** record screen → capture cursor/clicks → import (direct
transfer or folder) → automatic zoom → edit → export. It works end to end and is
covered by automated tests on real recordings ([Verification](#verification)).

**Working on this repo (people and agents):** start with
[`AGENTS.md`](AGENTS.md); the roadmap is [`docs/PLAN.md`](docs/PLAN.md) and the
agent-driven video workflow is [`docs/PIPELINE.md`](docs/PIPELINE.md).
`bash scripts/setup.sh` installs and checks everything.
What is missing or unverified is listed plainly in
[`docs/NOT_DONE.md`](docs/NOT_DONE.md).

```
apps/
  desktop/           Electron recorder (React + Vite via electron-vite)
  web/               Next.js editor: dashboard, editor, export, AI editor, /api/ai
packages/
  shared/            Recording state machine, geometry/coordinate mapping, Result type
  project-format/    Zod schemas + migrations: project.json, events.json, edit.json (v2)
  zoom-engine/       Easing, viewport clamping, auto-zoom generation, camera evaluation
  edit-engine/       Typed edit operations, timeline mapping, undo history, presets
  video-engine/      Shared deterministic compositor (preview == export)
  ui/                Design tokens (Tailwind v4 @theme)
pipeline/            Scripted tour → narration → edit → export, through the editor tools
scripts/             setup.sh (install + checks), env.sh (Node on PATH), mcp.sh (MCP launcher)
docs/
  PLAN.md                      Master plan: state, roadmap, session log
  NOT_DONE.md                  What is not built, not verified, or rough
  PIPELINE.md                  Building a video end to end with an agent
  AI_EDITOR.md                 AI editor architecture
  DESKTOP_INPUT_AND_MEDIA.md   Cursor/click tracking, webcam, system audio
  DESKTOP_BRIDGE.md            Secure local desktop → browser transfer protocol
  RELEASE.md                   Packaging, signing/notarization, release workflow
  CLAUDE_CODE.md               Using your Claude Code login / MCP server as the AI editor
```

## Requirements

- Node.js **≥ 22.12** (tested with 22.23.4) and pnpm **10**
- Recorder: macOS 13+ or Windows 10/11 (tested on macOS 26.7 arm64, two displays)
- Editor: a current **Chrome or Edge** on desktop (needs WebCodecs + writable OPFS)

## Install & run

```bash
cd screenflow-studio
pnpm install
pnpm dev:desktop   # recorder
pnpm dev:web       # editor at http://localhost:3000
```

### Windows

```powershell
winget install --id OpenJS.NodeJS.22 -e                       # Node 22 (then open a new terminal)
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1     # pnpm, dependencies, Electron, checks
pnpm dev:web                                                  # editor at http://localhost:3000
pnpm dev:desktop                                              # recorder
```

- Recordings and saved exports go to `%USERPROFILE%\Videos\ScreenFlow Studio`
  (macOS: `~/Movies/ScreenFlow Studio`).
- Shortcuts use **Ctrl** where macOS uses **⌘**: Ctrl+Shift+R record/stop,
  Ctrl+Shift+P pause, Ctrl+Z / Ctrl+Y undo/redo.
- No screen or Accessibility permission is needed for screen and click
  capture. Microphone and camera follow Settings → Privacy & security.
- The Claude Code login is used by the AI editor when `claude.exe` is on PATH
  or in `%USERPROFILE%\.local\bin` (the native installer's location); otherwise
  set `SCREENFLOW_CLAUDE_BIN`.
- Keep the repo outside OneDrive if you can (for example `C:\dev`): Next.js is
  much slower on a synced folder.

### AI editor — Claude Code (no API key)

If Claude Code is installed and logged in, the AI editor uses **your Claude Code
login** automatically. You can also drive the open editor from Claude Code in
your terminal through the bundled MCP server. See
[`docs/CLAUDE_CODE.md`](docs/CLAUDE_CODE.md).

### AI editor — Claude API key (alternative)

```bash
cp apps/web/.env.example apps/web/.env.local   # then set ANTHROPIC_API_KEY=...
```

The key is read **only by the Next.js server route** (`/api/ai`) and is never
sent to the browser. Without a key, everything else works. "Auto Edit My Video"
then falls back to deterministic offline rules. The model is `claude-opus-5-5`;
override it with `SCREENFLOW_AI_MODEL`. Responses stream into the AI panel.

## Using it

1. **Record** (`pnpm dev:desktop`).
   - Click New recording and pick a display or a window.
   - Optional: microphone, camera, system audio, and "Track cursor & clicks".
   - Start, then Pause / Resume / Stop. You can also use the shortcuts
     `⌘/Ctrl+Shift+R` and `⌘/Ctrl+Shift+P` (configurable) or the menu-bar/tray
     item.
   - Recordings are saved to `~/Movies/ScreenFlow Studio/<date>_<id>/`.
2. **Open in Web Editor.** The recorder hands the project to the browser over a
   token-protected `127.0.0.1` connection. Click **Import now** on the
   dashboard. You can also click **Choose folder** and select the recording
   folder. Media is copied into the browser's private storage (OPFS); nothing
   is uploaded.
3. **Edit.** Auto zoom is generated from the recorded clicks. The tools are
   Media, Auto Zoom, Manual Zoom, Cursor, Background, Camera, Audio, Captions,
   Text, Effects and Export.
   - Timeline: drag, resize, trim, split (S), delete (Del), shift-click to
     multi-select, with snapping.
   - ⌘Z / ⇧⌘Z to undo/redo, Space to play, ←/→ to step frames.
   - Everything autosaves, and a reload restores it.
4. **Audio.** Volume, fades and background music, plus voice leveling, noise
   reduction, music ducking and "remove silent pauses".
5. **Captions.** Write them manually, or use **Transcribe speech (local)**,
   which runs Whisper in your browser, then **Replace captions with transcript**.
6. **AI Editor** (toolbar). Type an instruction, or use **Auto Edit My Video**
   (SaaS Demo / Quick Showcase / Tutorial / Social Reel / Cinematic). The AI
   inspects real frames, clicks, audio and the transcript. It stages validated
   edits, previews them, and waits for **Apply / Reject**. You can limit it to a
   time range.
7. **Export** to MP4 (H.264/AAC) or WebM (VP9/Opus), at 720p–4K and 24–60 fps,
   with progress and cancel. If the browser offers a save dialog, the export
   streams straight to the file. Every export is validated automatically.

## Checks & tests

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm format:check   # 7 packages, 196 unit tests
pnpm build

# Desktop e2e (real display; needs Screen Recording + Accessibility permission and an UNLOCKED screen)
pnpm --filter @screenflow/desktop test:e2e
# Long-recording memory test (opt-in)
SF_LONG_RECORDING_SECONDS=1800 pnpm --filter @screenflow/desktop exec playwright test -g long

# Web e2e in installed Chrome against a real recording (export one from the desktop e2e first):
SF_E2E_EXPORT_DIR=/tmp/sf-fix pnpm --filter @screenflow/desktop exec playwright test -g clicks
pnpm --filter @screenflow/desktop build   # needed by the desktop→web integration test
SF_FIXTURE_PROJECT=/tmp/sf-fix/<project-folder> pnpm --filter @screenflow/web test:e2e
# With ANTHROPIC_API_KEY in apps/web/.env.local, the "REAL Claude" test also runs.
```

## Packaging

```bash
pnpm --filter @screenflow/desktop package:mac   # dmg (arm64 + x64)
pnpm --filter @screenflow/desktop package:win   # NSIS installer (also builds on macOS, no Wine needed)
```

Signing and notarization are driven by environment variables. They activate
only when Apple ID or API-key credentials (macOS) and `CSC_LINK` (Windows) are
present, and unsigned builds keep working. `.github/workflows/release.yml`
builds the macOS dmg and Windows installer on `v*` tags. See `docs/RELEASE.md`.

## Architecture highlights

- **Recording.**
  - `getDisplayMedia` resolves only to the source picked in the app's own UI.
  - MediaRecorder sends 1-second chunks over IPC. Main writes them in order,
    with backpressure, to `.inprogress/`, plus a crash-recovery journal.
  - On stop, the file is remuxed into a seekable WebM without re-encoding.
    The manifest and events are written atomically.
- **Cursor & clicks.**
  - The cursor position is polled at 60 Hz.
  - Mouse buttons and the wheel come from a global hook that runs only while
    recording. Keyboard events are never subscribed.
  - Events share an absolute clock, are mapped to the pause-free timeline, and
    are normalized to the captured display.
- **Direct transfer (LocalBridge).**
  - It runs on demand only, bound to `127.0.0.1`, and stops after 10 minutes
    idle.
  - Each grant is a single-project bearer token valid for 10 minutes. The token
    is passed in the URL fragment and cleared from the address bar.
  - Strict checks: Host, Origin, CORS, and a list of allowed files.
- **One edit model.** Every change, manual or AI, is a Zod-validated
  `EditOperation` applied by `edit-engine`. That gives undo/redo, autosave and
  timeline visibility for free. Effects are anchored in source time, and cuts
  are clips.
- **Auto zoom** (rule-based, not ML).
  - Clicks are filtered, then clustered in time and space.
  - Each cluster gets a lead-in and a hold.
  - Cooldown chaining pans between nearby zooms instead of flickering.
  - Double clicks get extra emphasis.
  - The camera is deterministic: it follows a smoothed cursor, clamps at the
    edges (no black borders), and gives manual zooms priority over AI, and AI
    over auto.
- **Compositor.** `renderFrame()` draws everything in the frame and is shared
  by preview and export:
  - background, padding, shadow, rounded corners, device frame
  - zoomed screen, blur, spotlight
  - cursor effects
  - webcam, texts and steps, captions, fades
- **Export.** Mediabunny decodes the original files, frames are composited and
  encoded with WebCodecs, and audio is mixed offline: cuts, volume, fades, voice
  leveling, gating and high-pass filtering, and ducked music. Codecs are chosen
  by capability detection, with honest fallbacks.
- **Speech-to-text.**
  - Whisper (tiny, base or small) runs through transformers.js in a Web Worker,
    using WebGPU when available, otherwise WASM.
  - It's opt-in and runs locally. Only the model weights are downloaded, once.
- **AI editor.**
  - Claude tool calling with 37 tools, streamed over SSE.
  - The browser runs the tool loop, since the media is local. The server route
    holds the key.
  - History is append-only, and server-side refusal fallback
    (`fallbacks: "default"`) is on.
  - No shell, filesystem or network tools.

## Security & privacy

- **Electron:**
  - `contextIsolation` and `sandbox` are on, and `nodeIntegration` is off.
  - The preload exposes a narrow API.
  - Every IPC call checks its sender and validates its payload with Zod.
  - A strict CSP and custom protocols are used.
  - Navigation, popups and webviews are blocked.
  - Local error logs redact tokens and home paths.
- **Input tracking** can be turned off per recording, runs only while
  recording, and never captures the keyboard.
- **Local-first editing:** media stays in OPFS and IndexedDB. Transcription
  runs on-device.
- **`/api/ai`** rejects cross-origin requests and validates its input. The AI
  sees only selected frames and metadata, and only when you use it.
- **Sensitive-region blur** is burned into exports.

## Verification

Run on 2026-11-04: macOS 26.7 arm64 with two displays, Google Chrome, Node 22.23.

| Area                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit tests              | **116 pass**: shared 11, project-format 12, zoom-engine 18, edit-engine 14, video-engine 6, desktop 47, web 8                                                                                                                                                                                                                                                                                                                                                                                              |
| Desktop e2e (8 passing) | Record / pause / resume / stop; real clicks (11 OS clicks, ~0 position error, ≤ 8 ms timing error), cursor, webcam and system audio; global shortcut ⌘⇧R (a real key chord); window capture with auto-zoom correctly disabled; screen- and mic-denied UI; LocalBridge hand-off; renderer error logging                                                                                                                                                                                                     |
| Web e2e (10 passing)    | Import, auto zoom and pixels; background and aspect; split, delete and undo; persistence after reload; MP4 export with validation; offline Auto Edit; scripted AI agent loop (JSON and SSE); AI route security; direct import via a LocalBridge stub; timeline drag (moved exactly 1.0 s) and resize; WebM export with cancel; audio-enhancement export; **Whisper transcribing real speech** ("Welcome to the dashboard, click export to save your video.", tiny model on WebGPU) → captions; 4K60 export |
| Cross-app               | The real desktop app's LocalBridge serves a project. The real web editor in Chrome imports it over loopback, and its 11 clicks appear on the timeline                                                                                                                                                                                                                                                                                                                                                      |
| Export                  | MP4 720p: 286 frames in 2.1 s. **4K60 MP4: 572 frames in 9.0 s** (H.264 at 3840×2160 on this Mac). WebM VP9 720p. All validated: duration, dimensions, audio, and frames match a fresh composite but not the raw recording                                                                                                                                                                                                                                                                                 |
| 10-min recording        | Memory flat (871 → 713 MB). The screen was mostly static, so only 49 MB was written                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Packaging               | macOS `--dir` app boots with no Node in the renderer and the native hook loads. Windows `--dir` and an NSIS installer (116 MB) were built on macOS. **Neither was run on Windows**                                                                                                                                                                                                                                                                                                                         |

## Feature status

✅ verified by automated tests · 🟡 implemented, not verified automatically · ⬜ not implemented

| Feature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Status                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Recording (display and window), pause/resume, state machine, incremental writes, crash recovery                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ✅                                                                                                                      |
| Cursor/click/scroll tracking, coordinate mapping, events.json                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✅ macOS · 🟡 Windows                                                                                                   |
| Webcam track, system audio                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | ✅ macOS 26 · 🟡 Windows, older macOS                                                                                   |
| Global shortcuts, tray controls, low-disk auto-stop, display-disconnect handling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | ✅ shortcuts · 🟡 tray, low-disk, disconnect                                                                            |
| Permission onboarding (screen, mic, camera, accessibility)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | ✅ granted and denied paths (denied simulated via test override)                                                        |
| Direct desktop → browser transfer (LocalBridge)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ✅                                                                                                                      |
| Local error/crash logging, "Open logs folder"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✅                                                                                                                      |
| Web import, OPFS, dashboard, reload recovery, missing-media relink                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ✅ import/reload · 🟡 relink, rename/duplicate                                                                          |
| Auto zoom engine (8 types), manual zoom, focus-region drawing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✅ engine/generation/manual · 🟡 focus-drawing UI                                                                       |
| Multitrack timeline: drag, resize, trim, split, delete, snapping, multi-select, waveforms                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ✅ drag/resize/split/delete/undo · 🟡 snapping, multi-select                                                            |
| Backgrounds, frame styling, aspect presets (fit, never stretch)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ✅                                                                                                                      |
| Cursor effects (ripple, highlight, spotlight, trail, scroll, themes, smoothing)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 🟡 (rendered in compositor tests)                                                                                       |
| Webcam overlay controls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 🟡                                                                                                                      |
| Audio: volume, mute, fades, music, silence removal, **voice leveling, noise reduction (high-pass + gate), ducking**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | ✅ DSP unit-tested + export · 🟡 subjective quality                                                                     |
| Speech-to-text (local Whisper) → captions; AI transcript tool                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✅                                                                                                                      |
| Text, callouts, steps, animations, manual captions, blur, transitions, presets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 🟡 (presets unit-tested)                                                                                                |
| Export MP4/WebM, 720p–4K, 24–60 fps, progress, cancel, validation, history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | ✅ · 🟡 streaming-to-file save dialog                                                                                   |
| AI editor: 45+ tools, streaming, plan approval, Auto Edit, memory, range scope, export approval, undo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | ✅ **real Claude via your Claude Code login** (in-app + MCP) · ✅ scripted model · Claude API-key path not run (no key) |
| **Creator content** (from studying 100 creator reels — [docs/CREATOR_RESEARCH.md](docs/CREATOR_RESEARCH.md)): import any phone/camera video, 7 creator styles + 11 screen styles (incl. Screen Tutorial Reel) with pro-editor playbooks, fill-frame 9:16, stacked screen/face layout, Keyword / One-word / Bold-pop / Karaoke / serif captions, hook / CTA / save / follow / series / chapter templates, hand-drawn circles & arrows, build-up lists (✓/✕/numbered), count-up proof numbers, generated sound effects (pop/whoosh/click), hook slot (best moment → start), brand accent, 9:16 platform safe zones, **on-device person segmentation (MediaPipe: background blur/colour/image, text behind you)**, **image cards in phone/browser mockups**, **music library (generated royalty-free + AI MusicGen)**, **shot-list planner** | ✅ unit + e2e (video import → talking-head reel) · 🟡 subjective look                                                   |
| Claude tools for creators: `transcribe_audio`, `get_style_playbook`, `find_dead_air`, `check_retention`, `review_script`, `import_media_file`, `save_export_to_disk`, live preview of staged edits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ✅ e2e (MCP) · 🟡 transcribe/review via real Claude                                                                     |
| Packaging: macOS app, Windows installer, env-driven signing/notarization, release workflow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | ✅ builds · 🟡 Windows runtime, real signing, workflow run                                                              |
| 30-minute recording test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Excluded at the user's request                                                                                          |
| Auto-update, cloud sync, billing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | ⬜ (out of scope for the local-first MVP)                                                                               |

## Known limitations

- **Recordings are WebM.** QuickTime can't play them; the editor, Chrome and VLC
  can. Exports can be MP4.
- **The OS cursor is baked into the video.** Effects are overlays, so the
  cursor is never duplicated. Full cursor replacement isn't offered.
- **Editing needs current Chrome or Edge** (WebCodecs + writable OPFS). Safari
  and Firefox can't edit.
- **Transparent backgrounds** survive only in WebM.
- **Noise reduction is classic DSP** (high-pass filter + adaptive gate), not ML
  denoising. Whisper can make recognition errors, and its first use downloads
  40–250 MB.
- **The AI editor ran on real Claude through Claude Code** (your login). The separate Claude API-key path wasn't exercised.
- **Clicks on macOS need Accessibility permission.** Without it, only the
  cursor position is recorded.
- **Windows builds are untested on Windows.** Linux is untested.

## Licensing notes

These are used as unmodified dependencies: Mediabunny (MPL-2.0), uiohook-napi
(MIT), transformers.js (Apache-2.0), and Whisper ONNX weights (MIT, downloaded
at runtime from the Hugging Face hub).
