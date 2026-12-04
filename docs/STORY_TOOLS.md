# Story engine toolchain: what is installed, why, and what it was tested with

The external tools behind the gaming story engine
([`GAMING_STORY_ENGINE.md`](GAMING_STORY_ENGINE.md)). For each tool: what it
gives us, whether it runs on Windows on this hardware, what its licence
allows, and whether it is installed, deferred, or waiting for a decision.

Checked on 2026-12-04 on this machine: Windows 11 Home 10.0.26300, AMD Ryzen 7
7840HS (8 cores, 16 threads), 16 GB RAM, **NVIDIA GeForce RTX 4060 Laptop GPU,
8 GB, driver 621.47** (CUDA compute 8.9, so OptiX and CUDA both work) plus the
integrated Radeon 780M. 337 GB free on C: at the end of the session.

## Install

```powershell
pnpm story:setup              # everything: repo deps, tools, Python venv, render profile, doctor (asks first)
pnpm story:doctor             # verify every dependency, path, version and checksum (~20 s)
pnpm story:doctor --deep      # also render, export and round-trip for real (~30 s)
pnpm story:hardware           # re-inspect CPU/GPU/RAM/VRAM/disk, rewrite the render profile
pnpm story:demo               # moving-camera demo animation to MP4 (add --final for the final profile)
pnpm story:smoke              # dialogue scene: TTS, lip sync, HDRI, render, MP4
pnpm story:test               # unit tests for the helpers (no tools needed)
pnpm story:tools -Only rhubarb,piper   # (re)install single tools
```

`scripts/setup-story-env.ps1` is what `story:setup` runs (`-Yes` skips the
question, `-Deep` runs the deep doctor). It checks for Node 22.12+ and the
pinned pnpm, then runs `pnpm install --frozen-lockfile`. It lists what it will
download, with licences, and then runs `install-story-tools.ps1`,
`hardware.mjs` and `doctor.mjs`.

- Everything goes into `~/.screenflow/tools/` (override with
  `SCREENFLOW_HOME`). No admin rights, no PATH changes, no registry. Delete
  the folder to uninstall.
- Every download is pinned to a version and a SHA-256 in the script, and a
  mismatch stops the install. Re-running skips finished tools.
- `~/.screenflow/tools/tools.json` records each tool's version, path, source
  URL, checksum and licence. Scripts find tools through
  `pipeline/story/tools.mjs` (`tool('blender')`), never through PATH.
- Downloads are kept in `tools/_downloads/` (824 MB) for an offline
  reinstall. Deleting that folder is safe. The whole `tools/` folder is
  2.0 GB.
- Blender runs in **portable mode** (a `portable/` folder next to
  `blender.exe`), so its settings and add-ons stay in that folder. A Blender
  you install yourself keeps its own settings.

## Decisions

| Tool                                                                                             | Version                                       | Status                                              | Licence                                                                                                                                                        | Why                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Blender](https://github.com/blender/blender) + [bpy API](https://docs.blender.org/api/current/) | **5.2.5 LTS** (supported to July 2028)        | **installed, tested**                               | GPL-2.0-or-later for the program. Renders and scenes you make are yours, commercial use included                                                               | The renderer: scene building, rigs, animation, cameras and lighting from Python, headless (`blender -b`). EEVEE and Cycles both run on the RTX 4060. 5.3 is newer, but MCprep supports up to 5.2  |
| [FFmpeg](https://github.com/FFmpeg/FFmpeg) (BtbN build)                                          | **n8.1.4**, `autobuild-2026-12-03-12-48`, gpl | **installed, tested**                               | GPL-3.0 build (includes x264). It runs as a separate program and is not shipped with ScreenFlow, so the GPL does not apply to this repo                        | Mixes the dialogue track, encodes frames and audio to MP4, and probes results (`ffprobe`). A dated build, not the daily `latest`, so the checksum stays valid                                     |
| [Rhubarb Lip Sync](https://github.com/DanielSWolf/rhubarb-lip-sync)                              | **1.14.0**                                    | **installed, tested**                               | MIT; dependencies MIT/BSD/Boost. The lip-sync data it produces belongs to you                                                                                  | Mouth shapes (A–H, X) with timings from each dialogue line. `--dialogFile` passes the known text for better accuracy                                                                              |
| [Piper](https://github.com/rhasspy/piper) TTS (_additional_)                                     | **2023.11.14-2** (binary 1.2.0)               | **installed, tested**                               | MIT. This is the last MIT release; development moved to `OHF-Voice/piper1-gpl` (GPL-3.0, Python wheel only)                                                    | Free, offline, neural voices: no API key, nothing sent out. Replaces paid TTS for drafts, and for finished videos when the voice is good enough                                                   |
| Piper voice `en_US-libritts_r-medium`                                                            | 904 speakers                                  | **installed, tested**                               | Trained on LibriTTS-R, **CC BY 4.0**: commercial use with credit ("Voices: LibriTTS-R, CC BY 4.0")                                                             | One model, many distinct voices, one per character. Speakers can be chosen by measured pitch (see below)                                                                                          |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) + `ggml-base` (multilingual)              | build **b5907**, CPU x64                      | **installed, tested**                               | MIT (program and converted OpenAI weights). Runs offline                                                                                                       | Forced alignment: word times for Piper lines and your own recordings (DTW token timestamps, matched to the script). See [`DIALOGUE_AUDIO.md`](DIALOGUE_AUDIO.md)                                  |
| [MCprep](https://github.com/Moo-Ack-Productions/MCprep)                                          | **3.6.3**                                     | **installed, loads, tracking off**; assets not used | GPL-3.0 add-on. Its bundled Minecraft textures and mobs are **Mojang assets: using them needs your own legal copy of Minecraft** (its README says so)          | Minecraft-style materials, rigs, world-import cleanup for Mineways/jmc2obj. Waiting on a decision (see below)                                                                                     |
| [Poly Haven](https://polyhaven.com/)                                                             | API, assets on demand                         | **used, tested** (one HDRI)                         | Assets **CC0** (no attribution needed). API terms conflict between their pages; the GitHub README says free for any use with a "Powered by Poly Haven" credit  | Real sky lighting (HDRIs), and later textures and models for the original styles. Downloads are cached in `~/.screenflow/assets/polyhaven/` and md5-checked                                       |
| [Mineways](https://github.com/erich666/Mineways)                                                 | repo zip at commit `1746250` (2026-04-09)     | **installed, tested** with its built-in test world  | BSD-style (Minutor licence). Exported textures come from Minecraft resource packs: treat them as Mojang assets                                                 | Exports a Minecraft **world save** to OBJ/USD for Blender, scripted and headless. Real worlds need Minecraft Java Edition (not on this machine). The website's v14.02 refuses scripted downloads  |
| [Blockbench](https://github.com/JannisX11/blockbench)                                            | v5.2.4 (portable .exe available)              | **deferred**                                        | GPL-3.0 (the app). Models you make are yours                                                                                                                   | A tool for people to design blocky characters and props (exports glTF/OBJ). No command line, so nothing for the pipeline to automate. Install when you want to design original characters by hand |
| [Roblox Studio](https://create.roblox.com/) / [docs](https://create.roblox.com/docs)             | yours (detected: `version-7f4fdf0456f844a4`)  | **asset prep tested; Studio not driven**            | Proprietary, free, needs a Roblox account. Using Roblox assets **outside** Roblox is unclear in their terms                                                    | See "Roblox" below                                                                                                                                                                                |
| [Mixamo](https://www.mixamo.com/)                                                                | —                                             | **manual only**                                     | Free with an Adobe ID. Characters and animations are royalty-free for commercial projects. You must not share the raw files or use them to **train AI models** | Humanoid motion capture (walks, gestures, dances). No API and a login is needed, so it cannot be automated. The pipeline can import FBX files you download                                        |
| [uv](https://github.com/astral-sh/uv)                                                            | **0.13.9** (2026-11-17)                       | **installed, tested**                               | Apache-2.0 OR MIT                                                                                                                                              | Installs a private CPython and syncs the venv from a hash-locked file. No system Python, registry or PATH changes                                                                                 |
| CPython + venv (`~/.screenflow/tools/venv`)                                                      | **3.13.13** (same as Blender 5.2's Python)    | **installed, tested**                               | PSF-2.0; packages MIT (`fake-bpy-module-5.2` 20260730, `pytest` 9.2.0; see `pipeline/story/requirements.lock`)                                                 | Runs the existing Python pipeline scripts (they use only the standard library) and gives editors `bpy` type stubs for the Blender scripts. Blender itself uses its own bundled Python             |
| Windows speech (SAPI, `pipeline/say-win.ps1`, now with measured word timings and SSML)           | built into Windows                            | **tested**                                          | Part of Windows. Voices: Microsoft Hazel (en-GB), Zira (en-US)                                                                                                 | Offline TTS for tests with nothing to download (`demo.mjs --tts sapi`). Robotic; Piper sounds better                                                                                              |
| [ElevenLabs](https://elevenlabs.io/docs)                                                         | —                                             | **not used: needs your approval (paid)**            | The free plan has **no commercial licence** and needs attribution. Paid plans (Starter and up) include a commercial licence                                    | The most natural voices. `pipeline/narrate.mjs` already supports it. Piper is the free default until you decide                                                                                   |

## Test with real outputs (2026-12-04)

`node pipeline/story/smoke_test.mjs` runs the whole chain on an original
three-line exchange between two original characters. It writes
`story-smoke.mp4`, `captions.json` and `report.json` to
`~/.screenflow/story-smoke/<time>/`. Measured results:

| Step                                        | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Piper, 3 lines, 2 voices                    | About 0.5 s per line. 2.47 s, 2.08 s and 1.56 s of speech. Speakers picked by measured median pitch: 200 ≈ 123 Hz (low, "Max") and 60 ≈ 256 Hz (high, "Zoe")                                                                                                                                                                                                                                                                                                                                                                                    |
| FFmpeg dialogue track                       | The 3 lines placed at their start times and mixed into one 48 kHz track, 9.95 s, in 60 ms                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Rhubarb                                     | 10, 15 and 9 mouth cues per line, using shapes A, B, C, D, F, G and X. 1.5–3.3 s per line (varies between runs)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Poly Haven                                  | `kloofendal_48d_partly_cloudy_puresky` 1k HDRI (CC0), md5 matched the API                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Blender EEVEE, 1280×720, 24 fps             | 250 frames in 83 s, **0.32 s per frame on the RTX 4060** (OpenGL backend, confirmed from Blender). A very short render is slower per frame (1.38 s per frame for 24 frames) because shaders compile on first use                                                                                                                                                                                                                                                                                                                                |
| Blender Cycles, OptiX, 32 samples + denoise | **3.3 s per frame** at 720p (24 frames, including kernel load). About 10× slower than EEVEE; kept for a final-quality mode                                                                                                                                                                                                                                                                                                                                                                                                                      |
| FFmpeg encode                               | H.264 1280×720 24 fps yuv420p + AAC 48 kHz. 250 frames encoded in 1.5 s; 1.4 MB for 10.4 s                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Looked at the frames                        | A wide shot while both characters walk in with limb swing and shadows; over-the-shoulder close-ups on each line (180° rule kept); the mouth visibly changes with the Rhubarb shape; the sky lighting comes from the HDRI. Weakness: the second speaker's face is backlit and dark, so it needs a fill light                                                                                                                                                                                                                                     |
| **ScreenFlow**                              | In a separate editor (port 3210, its own bridge file and browser profile; the user's editor was not touched): `import_video_file` → `add_captions` (3 speaker-labelled lines) → `set_frame` full-bleed → `apply_staged_edits` → `render_video` → **validation 8/8 passed** (track, size, duration, audio, playable, 3 frames match the composition) → `save_export_to_disk` → `%USERPROFILE%\Videos\ScreenFlow Studio\Story engine smoke test.mp4`. A frame read back from that file shows Zoe's line, her open mouth and the subtitle lined up |

Not tested: MCprep features that use its bundled Minecraft assets (that needs
your Minecraft licence); MCprep's material prep was run on Mineways' test
world only. Blockbench, Mixamo and ElevenLabs are not installed or not used.
Roblox Studio is installed, but nothing here starts it or logs in.

## Asset library (2026-12-04, night)

Game profiles, the asset registry, verified downloads, procedural audio and
consistent cast members are described in [`ASSET_LIBRARY.md`](ASSET_LIBRARY.md).
Turning a script into a checked storyboard and an animatic is described in
[`STORYBOARD.md`](STORYBOARD.md).
The asset library uses the tools above as follows:

- **Blender** builds and renders everything through one entry point,
  `pipeline/story/blender/asset_job.py`.
- **FFmpeg** mixes the music and SFX into the showcase videos.
- **Mineways** exports feed the Minecraft profile's `import_world`.
- **uv** runs ruff once for Python lint, with no install into the venv.

## Development environment (2026-12-04, later)

### Hardware and render profile

`pipeline/story/hardware.mjs` reads CPU, RAM, GPUs, disks and power through
CIM, and real VRAM through `nvidia-smi` (CIM caps it at 4 GB). It then writes
`~/.screenflow/tools/render-profile.json`, which `demo.mjs` uses. On this
machine:

| Fact    | Value                                                                                                                                                    |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU     | Ryzen 7 7840HS, 8 cores / 16 threads; renders use 14, leaving 2 for the editor and encoder                                                               |
| RAM     | 15.3 GiB (4.6 GiB free with the editor and a browser open)                                                                                               |
| GPU     | RTX 4060 Laptop, 8188 MiB VRAM (7453 MiB free), driver 621.47, compute 8.9                                                                               |
| Disk    | C: 337 GiB free, D: 255 GiB, E: 336 GiB                                                                                                                  |
| Profile | tier **mid**: preview EEVEE 1280×720 at 24 fps, 16 samples; final EEVEE 1920×1080, 64 samples; Cycles device OptiX (about 10× slower, for special shots) |

The tiers: 12 GB+ VRAM renders finals in Cycles, 6–12 GB in EEVEE at 1080p,
smaller GPUs in EEVEE at 720p, and no GPU at 540p previews. Notes are added
for battery power, low free VRAM, under 16 GB RAM and under 20 GB disk.

### Doctor

`pnpm story:doctor` runs 28 checks, all OK on this machine. It checks Node,
the pinned pnpm, `node_modules` against the lock, and that every installed
version matches the installer's pin. Then it runs each tool:

- **Blender headless:** version, Python, the GPU EEVEE actually uses, and the
  Cycles OptiX device. Also portable mode, and MCprep enabled with tracking off.
- **FFmpeg:** version, ffprobe, and the libx264, aac and libvpx encoders.
- **Rhubarb:** version.
- **Piper:** it speaks, and both voice files match their pinned SHA-256.
- **Python:** Mineways, uv, and the venv (Python version, every locked package
  in sync, pytest).
- **Machine:** SAPI voices, the render profile against the GPUs present now,
  and disk space.
- **Optional:** Roblox Studio and Minecraft are detected, not required.

`--deep` adds 4 real-output checks, all OK in 31 s:

- one demo frame renders in 2.3 s on the RTX 4060;
- Mineways test world → Blender: 49 objects, 48,148 triangles, MCprep materials;
- the Roblox FBX round trip;
- a SAPI WAV.

### Demo animation (moving camera)

`pnpm story:demo` runs `pipeline/story/blender/demo_scene.py`. Everything in
the scene is generated:

- **Character:** a blocky character walks a curved path with arm and leg
  swing, hip bob and turns, then stops, turns and waves.
- **Environment:** a voxel valley with a dirt path, trees, rocks, a pond,
  hills, and a cabin with a roof and a lantern.
- **Light:** sun, a cool area fill, and a warm point light at the lantern.
- **Camera:** it aims at an empty that follows the character's chest. It
  dollies alongside, cranes up from 1.4 m to 4 m, then circles 110° and pulls
  back to reveal the cabin. Depth of field is on.
- **Narration:** Windows SAPI (Zira), placed 0.6 s in.

Measured: 192 frames at 1280×720 in 64 s, **0.336 s per frame** (EEVEE,
RTX 4060, OpenGL). The encode is H.264 + AAC, 8.00 s, 3.1 MB.

Two earlier renders had faults, which were fixed and checked again:

1. The path ended against the cabin, so the orbiting camera went through the
   roof and the lantern.
2. A stacked rock on the camera track hid the character at 3.5 s.

The blocky parts (render setup, pixel materials, blocks, character rig,
cameras) now live in `voxel_kit.py`, shared with `render_scene.py`. The smoke
test was re-run after this refactor: 253 frames at 0.341 s per frame, frames
checked.

### ScreenFlow import and export

This ran in a separate editor (port 3210, its own bridge file and Chrome
profile). Nothing was running on port 3000.

1. **Import.** `import_video_file` reported 8000 ms, 1280×720, 24 fps,
   `video/mp4;codecs=avc,aac`.
2. **Playback.** `get_contact_sheet` decoded 8 frames from 0.5 s to 7.5 s in
   the editor. They show the walk, the camera move and the orbit.
3. **Export.** `add_captions` (2 lines) → `apply_staged_edits` →
   `render_video` (720p, 24 fps). **Validation passed 11/11**: video and audio
   tracks, size, duration, playable, and 3 frames that match the composition
   and are not the raw recording.
4. **Save.** `save_export_to_disk` wrote
   `%USERPROFILE%\Videos\ScreenFlow Studio\Story engine demo (moving camera).mp4`.
5. **Check of the saved file.** ffprobe: H.264 1280×720 24 fps, AAC 48 kHz
   stereo, 8.000 s. Speech: mean −19.6 dB, peak −2.5 dB. Frames read back show
   the captions over ScreenFlow's default frame.

Afterwards only the two processes this session started were stopped: the
port-3210 server and its Chrome.

### Optional paths

- **Mineways, headless.** `Mineways.exe -m -s none <script>` runs a script
  that opens `[Block Test World]`, exports an OBJ and ends with `Close`. It
  takes 16 s and writes 1.2 MB of OBJ with textures.
  `pipeline/story/blender/import_mineways.py` imports it, runs MCprep
  `prep_materials`, keeps the pixels crisp and renders a still.
- **Roblox asset prep.** `pipeline/story/blender/export_roblox.py` takes any
  `.blend`, `.obj`, `.fbx` or `.glb` and:
  - applies transforms and scales to studs (1 stud = 0.28 m);
  - triangulates, and decimates any mesh over 20,000 triangles;
  - shrinks textures over 1024 px and checks the 2048-stud size limit;
  - exports FBX (Y up) with the textures beside it;
  - re-imports that FBX and fails if any limit or the size changed.

  In the self-test, an 81,408-triangle mesh became 19,600 triangles, a
  2048 px texture became 1024 px, and the size stayed 14.29 studs. The limits
  come from Roblox's mesh and texture specification pages, checked
  2026-12-04. One older copy of the texture page says 4096, so the texture
  limit is an option (`--max-texture`). Importing the FBX into Studio is a
  manual step.

## Problems found and how they were handled

1. **MCprep turns on usage tracking.** Its release code forces tracking on at
   every start ("User accepted on download", consent that an automated
   install never shows). It also sends an anonymous install ping (timestamp,
   MCprep and Blender versions, OS, language, install ID) before checking
   any setting. During the first install that ping may have gone out. No
   install ID came back and Blender exited right away, so it most likely did
   not complete, but this cannot be ruled out. Fix:
   `pipeline/story/blender/install_addon.py` now patches the local copy
   before the add-on is first enabled. MCprep then obeys its own saved
   `enable_tracking` setting, which is saved as off, and the install ping is
   skipped. To opt in, use MCprep's preferences in Blender. The installer
   stops if a future MCprep changes that code, so the patch cannot fail
   silently.
2. **Newer Piper voices do not work with the MIT Piper.** `en_US-joe-medium`
   (CC0) was trained for Piper 1.5 and fails with `"aɪ" is not a single
codepoint`. Only voices whose `.onnx.json` says `piper_version` 1.0–1.2
   work. The GPL Piper 1.9 runs them. It could now run in the venv, but it
   is GPL, so it was not installed.
3. **The latest Blender (5.3) is not supported by MCprep** (up to 5.2). Fixed
   by choosing 5.2 LTS, which also gets fixes until July 2028.
4. **FFmpeg `latest` builds change daily**, so a pinned checksum would break.
   Fixed by pinning a dated autobuild.
5. **Mineways' own site returns 403 to scripts**, and the repo zip at an
   older commit was deleted (404). Fixed by pinning the repo zip at commit
   `1746250` (SHA-256 in the installer).
6. **Mineways silently ignores forward-slash paths.** With `C:/...` paths the
   script logged "No errors or warnings" and wrote nothing. Backslash paths
   and CRLF line endings work, and the doctor writes its script that way.
7. **Blender exits 0 when a `--python` script fails**, so a broken scene
   looked like a finished render with no frames. Every headless call now
   passes `--python-exit-code 1`, and `demo.mjs` shows Blender's stderr.
8. **The `gpu` module is not ready in background mode until something has
   rendered.** The doctor renders one 16×16 EEVEE frame before it asks which
   GPU is in use.
9. **"Driver version is too old" from Cycles** comes from the HIP backend,
   which rejects the Radeon 780M's driver. It is harmless: OptiX and EEVEE use
   the RTX 4060. Update the AMD driver only if you want Cycles on the iGPU.
10. **Node 26 desktop-test failure** (a FileHandle left to the garbage
    collector in `remux.ts`). Fixed; see `GAMING_STORY_ENGINE.md` section 1.1.

## Rules these tools must follow (from `AGENTS.md`)

- **Media stays local.** Rendering, TTS (Piper), lip sync and encoding run on
  this machine. The only network calls are the pinned downloads and Poly
  Haven asset downloads (cached). ElevenLabs is used only if you approve it.
  MCprep's tracking is off.
- **Preview equals export.** Blender makes **source footage** (like the screen
  recorder does). ScreenFlow's `renderFrame()` stays the only compositor of
  the edit, and the validated export above proves the two fit together.
- **No secrets or third-party assets in the repo.** Tools, voices, HDRIs and
  any Minecraft or Mixamo files live in `~/.screenflow/`. The repo holds only
  scripts and pinned checksums.

## Decisions needed from you

1. **Minecraft assets.** Do you own **Minecraft Java Edition**? If yes, MCprep's
   materials and mob rigs and Mineways world exports become usable. Mojang's
   usage guidelines allow monetized videos made with the game's assets, with a
   "Not an official Minecraft product…" notice. If no, the voxel style stays
   fully original (what the smoke test renders).
2. **Roblox.** Two possible paths:
   (a) record real Roblox footage. A Luau cutscene script inside Roblox
   Studio, synced from this repo with [Rojo](https://github.com/rojo-rbx/rojo)
   (MPL-2.0), plays the scene, and ScreenFlow's desktop recorder captures the
   window. Roblox Studio is installed on this machine. This path also needs
   your login and your go-ahead to automate it.
   (b) an original "blocky avatar" style in Blender, with no Roblox assets.
   Path (b) has no legal grey area and can start now.
3. **ElevenLabs.** Stay with free Piper voices, or approve a paid plan for
   commercial-quality voices?
4. **Mixamo.** Are you willing to download motion files by hand with your
   Adobe ID? They would be stored in `~/.screenflow/assets/mixamo/` and never
   committed.

Sources checked for licences and terms on 2026-12-04: each project's GitHub
licence file and latest release (via the GitHub API); Blender 5.2 LTS release
page and the MCprep README (Blender support range, asset licence note); the
Mojang usage guidelines and the Minecraft help article on videos; the Mixamo
FAQ on helpx.adobe.com; the ElevenLabs help centre article "Can I publish the
content I generate on the platform?"; polyhaven.com/license,
polyhaven.com/our-api and the Poly-Haven/Public-API README; each Piper voice's
`MODEL_CARD` on Hugging Face (`rhasspy/piper-voices`).
