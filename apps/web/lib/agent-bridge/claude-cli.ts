/**
 * Server-only helpers to run the user's installed Claude Code CLI headless as
 * the AI editor backend — no API key; it uses the user's own Claude Code login.
 * The spawned session is locked down: no built-in tools (no shell/files/web),
 * only the ScreenFlow MCP server, in an empty temp working directory.
 */
import { access, mkdtemp, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export async function findClaudeBinary(): Promise<string | null> {
  // Windows: the native installer puts claude.exe in %USERPROFILE%\.local\bin.
  // An npm-installed claude.cmd is not used: Node cannot spawn .cmd files
  // without a shell, and these arguments must never pass through one.
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const candidates = [
    process.env.SCREENFLOW_CLAUDE_BIN,
    ...(process.env.PATH ?? '').split(delimiter).map((d) => join(d, exe)),
    join(homedir(), '.local', 'bin', exe),
    ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin/claude', '/usr/local/bin/claude']),
  ].filter((c): c is string => !!c);
  for (const c of candidates) {
    try {
      await access(c, constants.X_OK);
      return c;
    } catch {
      // try next
    }
  }
  return null;
}

export function mcpScriptPath(): string {
  return resolve(process.cwd(), 'mcp', 'screenflow-mcp.mjs');
}

/** Temp dir with an MCP config pointing the CLI at our bridge (token stays in a 0600 file). */
export async function prepareRun(
  bridgeUrl: string,
  token: string,
): Promise<{ cwd: string; mcpConfig: string }> {
  const cwd = await mkdtemp(join(tmpdir(), 'screenflow-claude-'));
  const mcpConfig = join(cwd, 'mcp.json');
  await writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        screenflow: {
          command: process.execPath,
          args: [mcpScriptPath()],
          env: { SCREENFLOW_BRIDGE_URL: bridgeUrl, SCREENFLOW_BRIDGE_TOKEN: token },
        },
      },
    }),
    { mode: 0o600 },
  );
  return { cwd, mcpConfig };
}

export const CLAUDE_CODE_APPEND_PROMPT = `You are acting as the AI video editor inside ScreenFlow Studio. The user is talking to you from the editor's AI panel.
You can ONLY use the screenflow MCP tools (mcp__screenflow__*). You have no shell, file or web access.
Start with screenflow_status if unsure. Ground every statement in tool results: inspect frames (get_contact_sheet, inspect_video_frames, inspect_timestamp), clicks (get_cursor_events), audio (detect_silence, get_audio_transcript). Never invent visual details or speech.
Zooms/texts/captions/blurs use SOURCE ms; trim_clip/split_clip/remove_timeline_range use OUTPUT ms.
Write tools only STAGE changes. When you have staged a coherent set, call propose_staged_edits with a one-line summary so the user can Apply or Reject in the editor. Only call render_video if the user asked to export (they must approve it in the UI).
Reply concisely in the user's language.`;
