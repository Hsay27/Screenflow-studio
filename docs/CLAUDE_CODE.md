# Using Claude Code as the AI editor (no API key)

ScreenFlow Studio's AI editor can run on **your own Claude Code login** instead
of a Claude API key. There are two ways to use it, and both share one bridge.

```
Claude Code (terminal)  ──stdio──▶  ScreenFlow MCP server ──HTTP+token──▶  Next.js relay ──SSE──▶  editor tab
AI panel (browser) ──▶ /api/claude-code ──spawns──▶ `claude -p` (your login) ──▶ same MCP server ──▶ …
```

All tools run **in the browser** against the local project. Write tools only
**stage** edits; you approve them in the editor (Apply / Reject), and every
applied change is one undo step.

## 1. From your terminal (this Claude Code)

1. Start the editor: `pnpm dev:web` and open a project.
2. Turn on **Agent control**, on the start page (“Let an agent build it”) or
   in the editor's **AI Editor** panel.
3. Register the MCP server once. It is already registered for the
   `Video Editing ` folder; to add it elsewhere:

   ```bash
   claude mcp add screenflow -- node "<repo>/apps/web/mcp/screenflow-mcp.mjs"
   ```

4. Start a new Claude Code session (or run `/mcp`) and ask, for example:
   "Look at my recording and zoom into the important clicks."
   Claude Code gets 45+ tools (`screenflow_status`, `get_contact_sheet`,
   `inspect_video_frames`, `add_zoom`, …, `propose_staged_edits`).

Without restarting, the same tools are available from a shell:

```bash
node apps/web/mcp/sf-cli.mjs list
node apps/web/mcp/sf-cli.mjs call get_contact_sheet '{"count":8}'   # images saved as JPEG files
```

## 2. From the editor's AI panel

If the `claude` CLI is installed (`~/.local/bin/claude`, PATH, or
`SCREENFLOW_CLAUDE_BIN`), the AI panel uses it automatically: "Chat here uses
your Claude Code login — no API key". The server runs it headless:

```
claude -p --output-format stream-json --include-partial-messages \
  --tools "" --strict-mcp-config --mcp-config <temp> --allowedTools mcp__screenflow \
  --append-system-prompt <editor instructions> [--resume <session>]
```

- `--tools ""` turns off every built-in tool: no shell, no file access, no web.
- Only the ScreenFlow MCP server is loaded, and it runs in an empty temp
  directory.
- Follow-up messages continue the same Claude Code session (`--resume`).
- To force a backend, set `SCREENFLOW_AI_BACKEND`: `api` uses the API key,
  `none` uses the offline rules only.

## Full control: the whole flow with no clicks (Nov 2026)

The bridge now lives at app level, so it also works on the dashboard, and an
agent can run everything itself:

```bash
node apps/web/mcp/sf-cli.mjs start --autopilot     # server + connected tab; --headless for no window
node apps/web/mcp/sf-cli.mjs call import_video_file '{"path":"/abs/clip.mp4"}'
node apps/web/mcp/sf-cli.mjs batch edits.json      # [["set_aspect_ratio",{"aspect":"9:16"}], …]
node apps/web/mcp/sf-cli.mjs call apply_staged_edits '{"summary":"Vertical cut"}'
node apps/web/mcp/sf-cli.mjs call render_video '{"format":"mp4","resolution":"1080p"}'
node apps/web/mcp/sf-cli.mjs call save_export_to_disk '{"file_name":"My video"}'
```

- `list_projects`, `open_project {id}`: work with no project open.
- `import_video_file {path}`: any mp4, mov, m4v, webm or mkv becomes a project.
- `import_project_folder {path}`: a recorder or scripted-tour folder
  (`project.json` + media + `events.json`). Files of any size: the server
  streams them to the tab through a 10-minute, single-file grant.
- `apply_staged_edits {summary}`: applies everything staged as one undoable
  step and saves. `render_video` then exports without the approval dialog.
- `sf-cli start` opens the editor with `?agent=1`, which turns the bridge
  switch on for that browser profile.

- `add_clip_from_file {path, at}`, `add_scene {title, at}`: more footage in
  one project (other videos, stills, blank title and end cards);
  `move_clip`, `remove_source`, `update_source` arrange it.
- `suggest_framing`: zoom and position that fill a vertical frame with the
  content of a wide recording. `discard_staged_edits`: start over.

**Full control is opt-in.** Applying and exporting without approval work only
when the user turned on the **Full control** switch in the AI panel, or the
web server was started with `SCREENFLOW_AUTOPILOT=1` (`sf-cli start
--autopilot`). Otherwise `apply_staged_edits` returns an error and the agent
must use `propose_staged_edits`. `screenflow_status` says which mode is on.

### HTTP API (any software, local API token)

The MCP server is a thin client of a local HTTP API. Anything on this
computer can use it with the token in `~/.screenflow/agent-bridge.json`
(`{"url", "token"}`, mode 0600, rewritten when the server restarts):

```bash
TOKEN=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.screenflow/agent-bridge.json')))['token'])")
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/agent-bridge/status
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/agent-bridge/tools     # names + JSON schemas
curl -s -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"get_project_info","input":{}}' http://localhost:3000/api/agent-bridge/call
```

`POST /call` returns `{content, isError}`; images come back as base64 blocks.
`POST /grant {"paths": [...]}` creates the file grants used by imports. All
endpoints answer on loopback only.

## Tools added for creator workflows (Nov 2026)

- `import_media_file {path}` (MCP-side): adds a local audio (music or
  voiceover) or image (background) file from this computer and stages it.
- `transcribe_audio`: runs local Whisper in the editor and stages captions.
- `get_style_playbook`, `find_dead_air`, `check_retention`, `review_script`:
  editing judgement grounded in what top creators do
  ([CREATOR_RESEARCH.md](CREATOR_RESEARCH.md)).
- `save_export_to_disk {file_name}`: writes the latest export to
  `~/Movies/ScreenFlow Studio/` with no download dialog. The browser tab must
  be connected; the endpoint is same-origin only and never overwrites a file.
- Staged edits show **live** in the preview, with a banner, before anything is
  proposed. The "Agent control" switch is remembered
  across reloads.

## Security

- **Relay endpoints** (`/api/agent-bridge/*`) answer only on loopback hosts.
- **External agents** need the random 256-bit token in
  `~/.screenflow/agent-bridge.json`. The file is mode 0600, so only your OS
  user can read it.
- **The editor tab** connects same-origin, and only while the switch is on. If
  you open a newer tab, it replaces the connection.
- **No new access:** tool inputs are validated with the same Zod schemas as
  manual edits. Applying edits and rendering need your approval in the UI
  unless you turned on full control.
- **File grants** (project imports) can only be created with the bridge
  token, only for media and JSON files, expire after 10 minutes, and are
  readable only by the same-origin editor tab.

## Verified (2026-11-04)

- **MCP path:** a real MCP client started the server exactly as Claude Code
  does.
  - It saw 38 tools and the connection status.
  - It got 2 real frames as JPEG images.
  - It staged a zoom and a background.
  - A bad trim came back as a validation error.
  - The proposal appeared in the editor and Apply worked (e2e test).
- **Real Claude Code via the AI panel:** "Change the background to a dark
  purple gradient" led to Claude Code calling `set_background`, then
  `propose_staged_edits`. The proposal appeared and Apply worked. This took
  about 6 s, with no API key.
- **This session:** the terminal session that built the app used `sf-cli` to
  read the contact sheet and the clicks. It staged a callout and a background,
  checked a rendered preview, and proposed the changes in the open editor.
