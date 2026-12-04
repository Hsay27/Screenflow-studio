# ScreenFlow Studio — instructions for any agent or model

Read this first. It is the single entry point for Claude Code, Codex, or any
other coding agent, on any account. `CLAUDE.md` only imports this file.

## What this is

A local-first platform for **building videos with an agent**: product demos,
tutorials, vertical shorts, talking-head reels. A person can also use it by
hand as a normal editor.

- `apps/desktop` — Electron screen recorder (cursor and click capture).
- `apps/web` — Next.js editor: timeline, compositor preview, export, AI panel.
- `packages/*` — the shared engine: project format, edit operations, zoom,
  compositor (`renderFrame`, used by preview and export alike).
- `apps/web/mcp` — the control surface: an MCP server and a CLI (`sf-cli`).
  69 tools cover import, inspection, editing, extra footage, apply, export
  and save.
- `pipeline/` — scripts that turn a scripted product tour and a narration
  script into a finished video through those tools.

The master plan, with what is done and what to build next, is
[`docs/PLAN.md`](docs/PLAN.md). The end-to-end video workflow is
[`docs/PIPELINE.md`](docs/PIPELINE.md).

## Start of every session

```bash
source scripts/env.sh          # Node is in ~/.local/node/bin, NOT on PATH by default
bash scripts/setup.sh          # install + typecheck + unit tests (safe to re-run)
```

On Windows (PowerShell), Node is on PATH after `winget install OpenJS.NodeJS.22`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1   # same steps, plus the Electron binary
```

Then read the "Now" section of `docs/PLAN.md` and continue from the first
unchecked task. Do not re-plan from scratch.

## Run and control the editor

```bash
node apps/web/mcp/sf-cli.mjs start                # server + a connected browser tab
node apps/web/mcp/sf-cli.mjs start --autopilot    # full control: no approval clicks
node apps/web/mcp/sf-cli.mjs status
node apps/web/mcp/sf-cli.mjs list                 # every tool with a one-line description
node apps/web/mcp/sf-cli.mjs call <tool> '<json>'
node apps/web/mcp/sf-cli.mjs batch calls.json     # many calls over one connection (fast)
```

- The MCP server is registered for this repo in `.mcp.json` (server name
  `screenflow`). In an MCP client, call `screenflow_status` first.
- **Full control** lets an agent apply edits and export without a person
  approving. It is on when the user flips the "Full control" switch in the AI
  panel, or when the server was started with `--autopilot`
  (`SCREENFLOW_AUTOPILOT=1`). Without it, finish with `propose_staged_edits`.
- Whole flow with no clicks: `import_video_file` or `import_project_folder`
  → editing tools (they stage) → `apply_staged_edits` → `render_video` →
  `save_export_to_disk`. Finished files land in `~/Movies/ScreenFlow Studio/`
  (macOS) or `%USERPROFILE%\Videos\ScreenFlow Studio\` (Windows).
- Any other software can use the same tools over HTTP with the local API
  token: see "HTTP API" in `docs/CLAUDE_CODE.md`.
- After changing editor source while a tab is open, reload that tab before
  calling tools: a stale tab keeps an old connection and calls hang.
- A dev server may already be running on port 3000 for the user. Never kill a
  process you did not start. For your own experiments use another port and a
  separate `SCREENFLOW_BRIDGE_INFO` file (see `docs/PIPELINE.md`, "Testing
  without touching the user's editor").

## Checks (definition of done)

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm format:check
SF_FIXTURE_PROJECT="$HOME/Movies/ScreenFlow Studio/2026-11-04_16-40-30_3df452" \
  pnpm --filter @screenflow/web test:e2e          # real Chrome, about 3 minutes
```

A task is done when: the four checks pass, the browser tests pass, a new
behaviour has its own test, and `docs/PLAN.md` is updated (tick the task, add
a line to the session log). Report failures with their output; never mark
something verified that was not run.

## Rules that must not be broken

1. **One edit model.** Every change to a project, by hand or by an agent, is a
   Zod-validated `EditOperation` applied by `packages/edit-engine`. Never
   mutate an edit object directly. A new capability means: schema in
   `project-format`, operation in `edit-engine`, drawing in `video-engine`,
   tool in `apps/web/lib/ai/tool-defs.ts`, case in `executor.ts`, a test.
2. **Preview equals export.** Only `renderFrame()` in `packages/video-engine`
   draws pixels. Do not add a second rendering path.
3. **Two clocks.** Zooms, texts, captions and blurs use SOURCE ms (time in the
   original recording). Trims, splits and removals use OUTPUT ms (time on the
   edited timeline). Say which one in every tool description.
   Added clips, stills and scenes (`edit.extras`) each own a range of SOURCE
   time after the main recording; use `locateSource()` and `SourceFrames`
   instead of assuming one video file.
4. **Media stays local.** Video lives in the browser's private storage (OPFS);
   nothing is uploaded. The in-app AI gets no shell, file or network tools.
5. **The bridge is loopback-only.** Agent endpoints need the token from
   `~/.screenflow/agent-bridge.json`; tab endpoints are same-origin. Keep both
   checks on any new endpoint and add it to the security test.
6. **Honest tools.** Tools return what was measured: real frames, real
   transcripts, real validation. Never invent on-screen content or speech.
7. **Next.js 16 is not the Next.js in your training data.** Read
   `apps/web/AGENTS.md` and the docs in `node_modules/next/dist/docs/` before
   changing routing or server code.
8. **Secrets stay out of the repo.** API keys live in `~/.screenflow/` or
   `apps/web/.env.local`. Tour scripts that name real customers or staging
   data stay in `~/.screenflow/tours/`, not in `pipeline/`.

## Where things are

| Need                                                           | Look at                                                                                           |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| What to build next                                             | `docs/PLAN.md`                                                                                    |
| What is missing or unverified                                  | `docs/NOT_DONE.md`                                                                                |
| Make a video end to end                                        | `docs/PIPELINE.md`, `pipeline/`                                                                   |
| Tool list and schemas                                          | `apps/web/lib/ai/tool-defs.ts`                                                                    |
| What a tool does                                               | `apps/web/lib/ai/executor.ts`, `apps/web/lib/agent-bridge/app-tools.ts`                           |
| Edit operations                                                | `packages/edit-engine/src/operations.ts`                                                          |
| Project and edit schemas                                       | `packages/project-format/src/`                                                                    |
| Drawing                                                        | `packages/video-engine/src/compositor.ts`                                                         |
| Export and validation                                          | `apps/web/lib/export/`                                                                            |
| Frames from any source (recording, added clip, still, scene)   | `apps/web/lib/media/source-frames.ts`                                                             |
| Adding footage and title scenes                                | `apps/web/lib/editor/sources.ts`                                                                  |
| Editing styles and playbooks                                   | `apps/web/lib/ai/edit-styles.ts`, `docs/CREATOR_RESEARCH.md`, `docs/PRODUCT_VIDEO_RESEARCH.md`    |
| Agent bridge and security                                      | `apps/web/lib/agent-bridge/`, `docs/CLAUDE_CODE.md`                                               |
| Recorder                                                       | `apps/desktop/src/main/`, `docs/DESKTOP_INPUT_AND_MEDIA.md`                                       |
| Gaming story engine (design, roadmap)                          | `docs/GAMING_STORY_ENGINE.md`                                                                     |
| Story toolchain (Blender, FFmpeg, Rhubarb, Piper, MCprep)      | `docs/STORY_TOOLS.md`, `scripts/install-story-tools.ps1`, `pipeline/story/`                       |
| Story dev environment (setup, doctor, render profile, demo)    | `pnpm story:setup`, `pnpm story:doctor`, `pipeline/story/hardware.mjs`, `pipeline/story/demo.mjs` |
| Gaming asset library (game profiles, registry, cast sheets)    | `docs/ASSET_LIBRARY.md`, `pnpm story:assets`, `pnpm story:showcase`, `pipeline/story/games/`      |
| Script → storyboard → checks → animatic (`/storyboard`)        | `docs/STORYBOARD.md`, `pnpm story:board`, `pipeline/story/storyboard/`                            |
| 3D animation: actions, IK, cameras, worlds, QA, scene renders  | `docs/ANIMATION_ENGINE.md`, `pipeline/story/blender/engine/`                                      |
| Dialogue: voices, word timings, lip sync, subtitles, mix       | `docs/DIALOGUE_AUDIO.md`, `pipeline/story/voice/`, `pipeline/tts/`                                |
| Story episode edited in the editor (`story:edit`, `story:e2e`) | `docs/STORY_EDIT.md`, `pipeline/story/edit/`                                                      |
| YouTube production queue: episodes, Shorts, thumbnails, text   | `docs/PRODUCTION.md`, `pnpm story:produce`, `/produce`, `pipeline/story/production/`              |

## Git

Commit only when the user asks. When they do, run the checks above, commit
small, working steps directly on `main` and push `main`. Do not create feature
branches or pull requests unless the user asks for one.
