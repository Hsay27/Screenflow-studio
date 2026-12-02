# AI Video Editing Agent

Status: **implemented**. It has been verified end to end with a scripted model
(the browser e2e test intercepts `/api/ai`). It has **not** been run against the
live Claude API in this environment, because no API key was available.

## Architecture

```
Browser (editor)                                   Next.js server
 ├─ AiPanel (chat, Auto Edit, approvals)            └─ POST /api/ai  (one model step)
 ├─ lib/ai/agent.ts   — tool loop, append-only          ├─ same-origin check, zod body validation
 │                      history, proposals              ├─ Anthropic SDK, key from env / `ant auth`
 ├─ lib/ai/executor.ts — runs tools on LOCAL media      ├─ model claude-opus-5-5, adaptive thinking,
 │                      and project state               │   effort high, SSE text deltas + final message
 └─ lib/ai/auto-plan.ts — deterministic baseline        └─ fallbacks: "default" (server-side-fallback-2026-07-01)
```

- **The key never reaches the browser.** The browser drives the loop because
  the tools act on media stored locally in OPFS. Each request carries the
  conversation, and the server performs one model step.
- **One edit model:** write tools reuse `EditOperationSchema` from
  `@screenflow/edit-engine` (converted with `z.toJSONSchema`), so the model can
  only express edits the engine accepts. Invalid input comes back as an
  `is_error` tool result, which the model can correct.
- **Staging, then approval:** write tools apply to a _draft_ copy of the edit.
  When the turn ends, the draft becomes a proposal. The editor previews it
  (timeline and canvas) and the user chooses **Apply** or **Reject**. Applying
  is one undo step tagged `ai`, and `undo_last_ai_edit` reverts it.
- **Gated actions:** `render_video` blocks until the user approves in the panel.
  The tool set has no shell, filesystem or network tools.
- **Prompt-cache friendly:** the system prompt and tool list are frozen and
  deterministic. Per-turn context (playhead, selected range, remembered
  preferences) goes into the user message.

## Backends

- **Claude Code (default when installed):** your local Claude Code login, no API key. The editor can be driven from the AI panel or from Claude Code in a terminal through the MCP server. See `CLAUDE_CODE.md`.
- **Claude API:** set `ANTHROPIC_API_KEY` in `apps/web/.env.local` (or set `SCREENFLOW_AI_BACKEND=api`).
- **Offline:** deterministic Auto Edit rules only.

## Tools (38)

- **Inspection:** `get_project_info`, `get_timeline`, `inspect_video_frames`
  (raw or rendered output), `inspect_timestamp`, `get_contact_sheet`,
  `get_cursor_events`, `get_audio_transcript`, `detect_silence`,
  `detect_scene_changes`, `suggest_auto_edit_plan`, `preview_edits`,
  `validate_export`.
- **Staged writes:** `add_zoom`, `update_zoom`, `remove_zoom`, `set_auto_zoom`,
  `trim_clip`, `split_clip`, `remove_timeline_range`, `set_background`,
  `set_frame`, `set_aspect_ratio`, `set_output`, `add_text`, `update_text`,
  `remove_text`, `add_captions`, `set_cursor_effect`, `set_webcam_position`,
  `set_audio_volume`, `set_audio_enhancement`, `add_blur`, `apply_transition`.
- **Actions:** `propose_staged_edits`, `undo_last_ai_edit`, `remember_preference`, `render_video`
  (requires approval).

## Honesty guarantees

- Frames are decoded from the real file at the requested timestamps
  (Mediabunny/WebCodecs) and sent as images. The model never receives all
  frames.
- Silence comes from decoded-audio RMS, scene changes from frame differences,
  and clicks from `events.json`.
- **Transcript:** `get_audio_transcript` returns the opt-in local Whisper
  transcript (generated in the Captions panel; may contain recognition errors),
  else existing captions, else says none exists. The model is told never to
  invent visual details, timestamps or dialogue.

## Memory

Each project record stores recent instructions, remembered preferences, and
summaries of approved plans. These are injected as context at the start of an
AI session.

## Auto Edit My Video

With a key, Claude analyzes the recording (contact sheet, clicks, silences),
uses `suggest_auto_edit_plan` as a baseline, adapts it, verifies it with
`preview_edits`, and stages a plan. Without a key, the same deterministic plan
is proposed directly. It applies a style preset, generates click-driven auto
zoom, and trims idle time and silences (it never removes the whole video).

## Not done

- Visual element detection (finding a "Save button" by appearance) is left to the model inspecting frames.
- The AI never triggers transcription itself (it's a heavy, opt-in download); it asks the user.
