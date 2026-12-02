/**
 * Server-side relay between an external agent (Claude Code via the ScreenFlow
 * MCP server) and the editor tab that holds the project. Tools still execute
 * IN THE BROWSER (local media); this only forwards calls and results.
 *
 * - External callers authenticate with a random token stored in
 *   ~/.screenflow/agent-bridge.json (0600) — readable only by this OS user.
 * - The editor tab connects same-origin (SSE) and only while the user has
 *   turned on "Agent control".
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';

export interface PendingCall {
  id: string;
  name: string;
  input: unknown;
  resolve: (r: { content: unknown; isError: boolean }) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Fires when the tab does not even confirm it received the call. */
  ackTimer: ReturnType<typeof setTimeout> | null;
}

/** A healthy tab confirms a call at once; a frozen or stale one never does. */
export const ACK_TIMEOUT_MS = 8000;

/** What the connected tab is showing; reported by the tab itself (same-origin). */
export interface EditorPageState {
  page: 'dashboard' | 'editor';
  projectId: string | null;
  project: string | null;
  /** The tab applies edits and exports without asking (user switch or server env). */
  autopilot: boolean;
}

interface EditorConn extends EditorPageState {
  id: string;
  send: (event: string, data: unknown) => void;
}

/** A local file the editor tab may fetch once an agent asked to import it. */
export interface FileGrant {
  path: string;
  name: string;
  bytes: number;
  expires: number;
}

interface RelayState {
  token: string;
  editor: EditorConn | null;
  pending: Map<string, PendingCall>;
  baseUrl: string | null;
  infoWritten: boolean;
  activity: number;
  grants: Map<string, FileGrant>;
}

const g = globalThis as unknown as { __screenflowRelay?: RelayState };

export function relay(): RelayState {
  g.__screenflowRelay ??= {
    token: process.env.SCREENFLOW_BRIDGE_TOKEN || randomBytes(32).toString('hex'),
    editor: null,
    pending: new Map(),
    baseUrl: null,
    infoWritten: false,
    activity: 0,
    grants: new Map(),
  };
  // A server that was hot-reloaded from an older build has no grant table yet.
  g.__screenflowRelay.grants ??= new Map();
  return g.__screenflowRelay;
}

/** Full control without asking for every edit/export: opt-in when the server is started. */
export function serverAutopilot(): boolean {
  return /^(1|true|on|yes)$/i.test(process.env.SCREENFLOW_AUTOPILOT ?? '');
}

export const BRIDGE_INFO_PATH =
  process.env.SCREENFLOW_BRIDGE_INFO || join(homedir(), '.screenflow', 'agent-bridge.json');

/** Persist {url, token} so a locally started MCP server can find this editor. */
export async function writeBridgeInfo(baseUrl: string): Promise<void> {
  const r = relay();
  if (r.infoWritten && r.baseUrl === baseUrl) {
    // Another server (e.g. an e2e run on a different port) may have replaced
    // the file since; only skip when it still points at this server.
    const onDisk = await readFile(BRIDGE_INFO_PATH, 'utf8').catch(() => '');
    if (onDisk.includes(r.token) && onDisk.includes(baseUrl)) return;
  }
  r.baseUrl = baseUrl;
  await mkdir(dirname(BRIDGE_INFO_PATH), { recursive: true, mode: 0o700 });
  await writeFile(
    BRIDGE_INFO_PATH,
    JSON.stringify({ url: baseUrl, token: r.token, pid: process.pid }, null, 2),
    { mode: 0o600 },
  );
  r.infoWritten = true;
}

export function checkToken(header: string | null): boolean {
  const m = /^Bearer ([a-f0-9]{64})$/.exec(header ?? '');
  if (!m) return false;
  const a = Buffer.from(m[1]!);
  const b = Buffer.from(relay().token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function attachEditor(conn: EditorConn): void {
  const r = relay();
  // Latest tab wins; the previous one is told it was replaced.
  r.editor?.send('replaced', {});
  r.editor = conn;
}

export function detachEditor(id: string): void {
  const r = relay();
  if (r.editor?.id === id) r.editor = null;
}

/** The tab reports which page/project it shows (it changes without reconnecting). */
export function updateEditorState(id: string, state: EditorPageState): boolean {
  const r = relay();
  if (r.editor?.id !== id) return false;
  Object.assign(r.editor, state);
  return true;
}

// ------------------------------------------------------------------ file grants

/** Media and project files an agent may hand to the editor; nothing else is served. */
export const GRANTABLE_EXT = new Set([
  '.mp4',
  '.m4v',
  '.mov',
  '.webm',
  '.mkv',
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
  '.flac',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.json',
]);
const GRANT_TTL_MS = 10 * 60_000;
const MAX_GRANTS = 200;

/**
 * Let the connected editor tab read one local file (an agent asked to import
 * it). Only callers holding the bridge token reach this; the id is a random
 * 128-bit capability that expires after 10 minutes.
 */
export async function grantFile(path: string): Promise<{ id: string; grant: FileGrant }> {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Path must be absolute');
  if (!GRANTABLE_EXT.has(extname(path).toLowerCase()))
    throw new Error(`File type ${extname(path) || '(none)'} cannot be imported`);
  const st = await stat(path).catch(() => null);
  if (!st || !st.isFile()) throw new Error(`Not a file: ${path}`);
  const r = relay();
  const now = Date.now();
  for (const [k, v] of r.grants) if (v.expires <= now) r.grants.delete(k);
  if (r.grants.size >= MAX_GRANTS) throw new Error('Too many pending imports; try again later');
  const id = randomBytes(16).toString('hex');
  const grant: FileGrant = {
    path,
    name: basename(path),
    bytes: st.size,
    expires: now + GRANT_TTL_MS,
  };
  r.grants.set(id, grant);
  return { id, grant };
}

export function takeGrant(id: string | null): FileGrant | null {
  if (!id || !/^[a-f0-9]{32}$/.test(id)) return null;
  const g = relay().grants.get(id);
  if (!g) return null;
  if (g.expires <= Date.now()) {
    relay().grants.delete(id);
    return null;
  }
  return g;
}

const LONG_TOOLS = new Set([
  'render_video',
  'detect_scene_changes',
  'detect_silence',
  'suggest_auto_edit_plan',
  'transcribe_audio',
  'find_dead_air',
  'save_export_to_disk',
  'generate_music',
  'import_project',
  'import_source',
]);

/** Forward a tool call to the editor tab and wait for its result. */
export function callEditor(
  name: string,
  input: unknown,
): Promise<{ content: unknown; isError: boolean }> {
  const r = relay();
  r.activity = Date.now();
  if (!r.editor) {
    return Promise.resolve({
      content:
        'No ScreenFlow tab is connected. Run `node apps/web/mcp/sf-cli.mjs start` to open one, or ask the user to open the web editor and turn on “Agent control” on the start page or in the AI panel.',
      isError: true,
    });
  }
  const id = randomBytes(8).toString('hex');
  const timeoutMs = LONG_TOOLS.has(name) ? 15 * 60_000 : 3 * 60_000;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      r.pending.delete(id);
      resolve({
        content: `The editor did not answer ${name} within ${timeoutMs / 1000}s.`,
        isError: true,
      });
    }, timeoutMs);
    // Without this, a tab that is frozen, discarded by the browser or still
    // running code from before a reload would block the agent for minutes.
    const ackTimer = setTimeout(() => {
      clearTimeout(timer);
      r.pending.delete(id);
      resolve({
        content: `The ScreenFlow tab did not respond to ${name} within ${ACK_TIMEOUT_MS / 1000} s. It is frozen, in the background of a sleeping browser, or was open while the app was updated. Reload that tab (it reconnects by itself), or run \`node apps/web/mcp/sf-cli.mjs start\` to open a fresh one.`,
        isError: true,
      });
    }, ACK_TIMEOUT_MS);
    r.pending.set(id, { id, name, input, resolve, timer, ackTimer });
    r.editor!.send('call', { id, name, input });
  });
}

/** The tab received the call and queued it (execution may still take long). */
export function ackCall(id: string): boolean {
  const p = relay().pending.get(id);
  if (!p) return false;
  if (p.ackTimer) clearTimeout(p.ackTimer);
  p.ackTimer = null;
  return true;
}

export function completeCall(id: string, content: unknown, isError: boolean): boolean {
  const r = relay();
  const p = r.pending.get(id);
  if (!p) return false;
  clearTimeout(p.timer);
  if (p.ackTimer) clearTimeout(p.ackTimer);
  r.pending.delete(id);
  p.resolve({ content, isError });
  return true;
}
