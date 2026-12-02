#!/usr/bin/env node
/**
 * ScreenFlow Studio MCP server (stdio).
 *
 * Lets an agent (Claude Code, Codex, any MCP client) drive the web editor:
 * every tool call is forwarded to the connected tab through the local agent
 * bridge (Next.js server), executed in the browser against the local project,
 * and the result (text + images) is returned.
 *
 * Whole flow, no clicks: import_video_file / import_project_folder →
 * editing tools (staged) → apply_staged_edits → render_video →
 * save_export_to_disk. Applying and exporting without the user's approval
 * needs FULL CONTROL (the switch in the AI panel, or SCREENFLOW_AUTOPILOT=1
 * on the web server); without it edits are proposed for approval.
 *
 * Start everything from a shell:  node apps/web/mcp/sf-cli.mjs start
 *
 * Connection: SCREENFLOW_BRIDGE_URL + SCREENFLOW_BRIDGE_TOKEN env vars, or
 * ~/.screenflow/agent-bridge.json (written by the web server, mode 0600).
 *
 *   claude mcp add screenflow -- node "<repo>/apps/web/mcp/screenflow-mcp.mjs"
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

function bridgeConfig() {
  if (process.env.SCREENFLOW_BRIDGE_URL && process.env.SCREENFLOW_BRIDGE_TOKEN) {
    return { url: process.env.SCREENFLOW_BRIDGE_URL, token: process.env.SCREENFLOW_BRIDGE_TOKEN };
  }
  try {
    const info = JSON.parse(
      readFileSync(
        process.env.SCREENFLOW_BRIDGE_INFO || join(homedir(), '.screenflow', 'agent-bridge.json'),
        'utf8',
      ),
    );
    if (typeof info.url === 'string' && typeof info.token === 'string')
      return { url: info.url, token: info.token };
  } catch {
    // not written yet
  }
  return null;
}

const NOT_RUNNING =
  'The ScreenFlow web editor is not reachable. Start it with `node apps/web/mcp/sf-cli.mjs start` (add --autopilot for full control), or ask the user to run `pnpm dev:web`, open the editor and turn on “Agent control” on the start page or in the AI panel.';

async function bridge(path, init = {}) {
  const cfg = bridgeConfig();
  if (!cfg) throw new Error(NOT_RUNNING);
  const res = await fetch(`${cfg.url}/api/agent-bridge/${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.token}`,
      ...(init.headers ?? {}),
    },
  }).catch(() => {
    throw new Error(NOT_RUNNING);
  });
  if (res.status === 401)
    throw new Error(
      'The ScreenFlow bridge token changed (web server restarted). Reload the editor tab so it reconnects, then retry.',
    );
  if (!res.ok) {
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ? String(detail.error) : `ScreenFlow bridge error ${res.status}`);
  }
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wait until the tab shows the given project in the editor (after open/import). */
async function waitForProject(id, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const s = await bridge('status').catch(() => null);
    if (s?.editorConnected && s.projectId === id) return true;
    await sleep(250);
  }
  return false;
}

/** Ask the web server to let the connected tab read these local files. */
async function grantFiles(paths) {
  const { grants } = await bridge('grant', { method: 'POST', body: JSON.stringify({ paths }) });
  return grants;
}

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv']);

const IMPORT_VIDEO_TOOL = {
  name: 'import_video_file',
  description:
    'Create a new project from any video file on this computer (mp4, mov, m4v, webm, mkv: a phone/camera clip, a screen capture, an AI-generated clip…) and open it in the editor. Returns the project id, duration and size. No cursor/click data exists for plain videos, so use manual zooms. For a recorder or scripted-tour folder (has project.json + events.json) use import_project_folder instead.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute path of the video file' },
      name: { type: 'string', description: 'Project name (default: the file name)' },
    },
    required: ['path'],
  },
};

const IMPORT_FOLDER_TOOL = {
  name: 'import_project_folder',
  description:
    'Create a new project from a ScreenFlow project folder on this computer (project.json + its media, optionally events.json with cursor/click data — written by the desktop recorder or the scripted-tour recorder) and open it in the editor. Click data enables automatic zoom, click ripples and a synthetic cursor.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute path of the folder containing project.json' },
      name: { type: 'string', description: 'Project name (default: the name in project.json)' },
    },
    required: ['path'],
  },
};

async function importProject(kind, args) {
  const path = resolve(String(args?.path ?? ''));
  let names;
  if (kind === 'video') {
    if (!VIDEO_EXT.has(extname(path).toLowerCase()))
      throw new Error(`Not a video file: ${basename(path)} (use mp4, mov, m4v, webm or mkv)`);
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`File not found: ${path}`);
    names = [basename(path)];
  } else {
    const manifestPath = join(path, 'project.json');
    if (!existsSync(manifestPath)) throw new Error(`No project.json in ${path}`);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    names = [
      'project.json',
      ...(manifest.tracks ?? []).map((t) => t.file),
      ...Object.values(manifest.files ?? {}).filter((f) => typeof f === 'string' && f),
    ].filter((n, i, all) => typeof n === 'string' && all.indexOf(n) === i);
    // Optional files (thumbnail, edit) may be absent; the importer reports missing media.
    names = names.filter((n) => basename(n) === n && existsSync(join(path, n)));
  }
  const grants = await grantFiles(names.map((n) => (kind === 'video' ? path : join(path, n))));
  const r = await bridge('call', {
    method: 'POST',
    body: JSON.stringify({
      name: 'import_project',
      input: {
        kind,
        ...(args?.name ? { name: String(args.name) } : {}),
        files: grants.map((g, i) => ({ name: names[i], grant: g.id })),
        open: true,
      },
    }),
  });
  const content = toMcpContent(r.content);
  if (r.isError) return { content, isError: true };
  let id = null;
  try {
    id = JSON.parse(content[0]?.text ?? '{}').id ?? null;
  } catch {
    id = null;
  }
  const opened = id ? await waitForProject(id) : false;
  content.push({
    type: 'text',
    text: opened
      ? 'The project is open in the editor: editing tools now act on it.'
      : 'The project was created but the editor did not report it open yet; call open_project with its id.',
  });
  return { content, isError: false };
}

const MEDIA_TYPES = {
  '.mp3': ['audio/mpeg', 'music'],
  '.wav': ['audio/wav', 'music'],
  '.m4a': ['audio/mp4', 'music'],
  '.aac': ['audio/aac', 'music'],
  '.ogg': ['audio/ogg', 'music'],
  '.flac': ['audio/flac', 'music'],
  '.png': ['image/png', 'background'],
  '.jpg': ['image/jpeg', 'background'],
  '.jpeg': ['image/jpeg', 'background'],
  '.webp': ['image/webp', 'background'],
};
const MAX_IMPORT = 4e9;

const IMPORT_TOOL = {
  name: 'import_media_file',
  description:
    'Add a local audio file (music or a recorded/generated voiceover: mp3, wav, m4a, aac, ogg, flac) or image (background: png, jpg, webp) from this computer to the open project and stage it. Audio becomes the music track (plays in OUTPUT time); images become the background, an image card (as: card — screenshots/proof in a phone mockup) or the background behind the person (as: person-background). Any size up to 4 GB.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute path of the file' },
      as: {
        type: 'string',
        enum: ['auto', 'music', 'voiceover', 'background', 'card', 'person-background'],
        description:
          'auto = audio→music, image→background. voiceover = narration on the output timeline (music ducks under it). card = image card (screenshot/proof) in a phone/browser frame; person-background = replace the background behind the person.',
      },
      at_ms: { type: 'number', description: 'card: SOURCE ms where it appears' },
      duration_ms: { type: 'number', description: 'card: how long it shows (default 3000)' },
      frame: { type: 'string', enum: ['phone', 'browser', 'card', 'none'] },
    },
    required: ['path'],
  },
};

/** The editor tab cannot read local paths: grant it this one file and hand over the grant. */
async function importMediaFile(args) {
  const path = resolve(String(args?.path ?? ''));
  const type = MEDIA_TYPES[extname(path).toLowerCase()];
  if (!type) throw new Error(`Unsupported file type: ${extname(path) || '(none)'}`);
  const st = statSync(path);
  if (!st.isFile()) throw new Error('Not a file');
  if (st.size > MAX_IMPORT) throw new Error('File is larger than 4 GB');
  // The server streams the file to the tab through a short-lived grant (no base64 copy).
  const [grant] = await grantFiles([path]);
  const r = await bridge('call', {
    method: 'POST',
    body: JSON.stringify({
      name: 'import_asset',
      input: {
        // Images can be background / card / person-background; audio is always music.
        kind:
          type[1] === 'background' && ['background', 'card', 'person-background'].includes(args?.as)
            ? args.as
            : type[1] === 'music' && args?.as === 'voiceover'
              ? 'voiceover'
              : type[1],
        ...(args?.at_ms !== undefined ? { at_ms: args.at_ms } : {}),
        ...(args?.duration_ms !== undefined ? { duration_ms: args.duration_ms } : {}),
        ...(args?.frame ? { frame: args.frame } : {}),
        name: basename(path),
        mime: type[0],
        grant: grant.id,
      },
    }),
  });
  return { content: toMcpContent(r.content), isError: !!r.isError };
}

const HIDDEN = new Set(['import_asset', 'import_project', 'import_source']);

const CLIP_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const ADD_CLIP_TOOL = {
  name: 'add_clip_from_file',
  description:
    'Add another video (b-roll, intro, outro, a second recording: mp4, mov, m4v, webm, mkv) or a still image (png, jpg, webp) from this computer to the OPEN project as extra footage, and stage it on the timeline at "start", "end" (default) or an OUTPUT ms, where the clip under it is split. A video keeps its own sound. Returns its source id and SOURCE range; reorder with move_clip, cut with trim/split tools.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute path of the video or image' },
      at: {
        description: '"start", "end", or an OUTPUT time in ms',
        anyOf: [
          { type: 'string', enum: ['start', 'end'] },
          { type: 'number', minimum: 0 },
        ],
      },
      still_ms: {
        type: 'number',
        description: 'Images: how long the still stays on screen (default 3000)',
      },
    },
    required: ['path'],
  },
};

async function addClipFromFile(args) {
  const path = resolve(String(args?.path ?? ''));
  const mime = CLIP_TYPES[extname(path).toLowerCase()];
  if (!mime) throw new Error(`Unsupported file type: ${extname(path) || '(none)'}`);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`File not found: ${path}`);
  const [grant] = await grantFiles([path]);
  const r = await bridge('call', {
    method: 'POST',
    body: JSON.stringify({
      name: 'import_source',
      input: {
        grant: grant.id,
        name: basename(path),
        mime,
        ...(args?.at !== undefined ? { at: args.at } : {}),
        ...(args?.still_ms !== undefined ? { still_ms: args.still_ms } : {}),
      },
    }),
  });
  return { content: toMcpContent(r.content), isError: !!r.isError };
}

const STATUS_TOOL = {
  name: 'screenflow_status',
  description:
    'Check whether a ScreenFlow tab is connected, which page and project it shows, and whether full control is on (apply/export without asking). Call this first.',
  inputSchema: { type: 'object', properties: {} },
};

/** Convert the editor's tool result into MCP content blocks. */
export function toMcpContent(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [{ type: 'text', text: JSON.stringify(content) }];
  return content.map((b) => {
    if (b && b.type === 'image' && b.source?.type === 'base64')
      return { type: 'image', data: b.source.data, mimeType: b.source.media_type };
    if (b && b.type === 'text') return { type: 'text', text: String(b.text) };
    return { type: 'text', text: JSON.stringify(b) };
  });
}

const server = new Server(
  { name: 'screenflow-studio', version: '0.1.0' },
  {
    capabilities: { tools: { listChanged: true } },
    instructions:
      'Tools to build and edit videos in the ScreenFlow Studio web editor. Start with screenflow_status. No project open? list_projects + open_project, or create one with import_video_file / import_project_folder. Then get_project_info / get_contact_sheet. ' +
      'To auto-edit in a style, read get_style_playbook first and follow it like a professional editor; find_dead_air finds pauses/still screens to cut. Zooms/texts/captions/blurs use SOURCE ms; trim/split/remove_timeline_range use OUTPUT ms. Write tools only STAGE edits. When done: if screenflow_status says full control is on, call apply_staged_edits, then render_video and save_export_to_disk to deliver the file; otherwise call propose_staged_edits with a short summary so the user can Apply or Reject them in the editor. ' +
      'Never invent visual details or speech: inspect frames and use get_audio_transcript.',
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  try {
    const { tools } = await bridge('tools');
    return {
      tools: [
        STATUS_TOOL,
        IMPORT_VIDEO_TOOL,
        IMPORT_FOLDER_TOOL,
        ADD_CLIP_TOOL,
        IMPORT_TOOL,
        ...tools
          .filter((t) => !HIDDEN.has(t.name))
          .map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.input_schema,
          })),
      ],
    };
  } catch {
    return { tools: [STATUS_TOOL] };
  }
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    if (name === 'screenflow_status') {
      const s = await bridge('status');
      const where = s.projectId
        ? `project “${s.project ?? s.projectId}” (id ${s.projectId}) is open in the editor`
        : 'no project is open (dashboard): use list_projects + open_project, or import_video_file / import_project_folder';
      const control = s.autopilot
        ? 'Full control is ON: apply_staged_edits and render_video run without asking the user.'
        : 'Full control is off: edits are proposed for the user to approve (propose_staged_edits), and exports ask first.';
      return {
        content: [
          {
            type: 'text',
            text: s.editorConnected
              ? `Connected to ScreenFlow Studio: ${where}. ${control}`
              : 'The web server is running but no ScreenFlow tab is connected. Run `node apps/web/mcp/sf-cli.mjs start`, or ask the user to open the editor and turn on “Agent control” on the start page or in the AI panel.',
          },
        ],
      };
    }
    if (name === 'import_media_file') return await importMediaFile(args);
    if (name === 'import_video_file') return await importProject('video', args);
    if (name === 'import_project_folder') return await importProject('folder', args);
    if (name === 'add_clip_from_file') return await addClipFromFile(args);
    if (HIDDEN.has(name)) throw new Error(`Unknown tool ${name}`);
    const r = await bridge('call', {
      method: 'POST',
      body: JSON.stringify({ name, input: args ?? {} }),
    });
    const content = toMcpContent(r.content);
    if (name === 'open_project' && !r.isError) {
      // Only answer once the editor really shows it, so the next call lands on it.
      const opened = await waitForProject(String(args?.id ?? ''));
      content.push({
        type: 'text',
        text: opened
          ? 'The project is open in the editor.'
          : 'The editor did not report the project open within 60 s; check screenflow_status.',
      });
      return { content, isError: !opened };
    }
    return { content, isError: !!r.isError };
  } catch (e) {
    return {
      content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }],
      isError: true,
    };
  }
});

await server.connect(new StdioServerTransport());

// The editor may start after Claude Code did: watch the bridge and tell the
// client to re-list tools when it becomes reachable (or goes away).
let lastCount = -1;
setInterval(async () => {
  let count = 1;
  try {
    const { tools } = await bridge('tools');
    count += tools.length;
  } catch {
    // editor not running
  }
  if (lastCount !== -1 && count !== lastCount)
    await server.sendToolListChanged().catch(() => undefined);
  lastCount = count;
}, 5000).unref();
