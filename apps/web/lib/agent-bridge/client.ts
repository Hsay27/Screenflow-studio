'use client';
/**
 * Browser-side half of the Claude Code bridge. While enabled, this tab
 * subscribes to tool calls relayed from an agent (MCP server → Next.js relay),
 * executes them locally with the same executor as the in-app AI, and posts the
 * results back.
 *
 * - The connection lives at app level, so it also works on the dashboard:
 *   an agent can list, open and import projects with no project open.
 * - Write tools only stage a draft; the user approves it, unless they turned
 *   on FULL CONTROL (or the server runs with SCREENFLOW_AUTOPILOT=1), in which
 *   case the agent may apply edits and export without asking.
 */
import { describeOperation } from '@screenflow/edit-engine';
import { ai, logAiItem } from '../ai/agent';
import { executeTool, type DraftState } from '../ai/executor';
import { toolByName } from '../ai/tool-defs';
import { editor } from '../editor/state';
import { runAppTool } from './app-tools';
import { AUTOPILOT_KEY, BRIDGE_KEY, claudeBridge, type BridgeState } from './status';

export { claudeBridge, type BridgeState };

let es: EventSource | null = null;
let connId: string | null = null;
let draft: DraftState | null = null;
let draftProjectId: string | null = null;
let queue: Promise<void> = Promise.resolve();
let lastReported = '';

/** Full control is on for this tab (user switch or server-wide setting). */
export function autopilotOn(): boolean {
  const s = claudeBridge.getState();
  return s.autopilot || s.serverAutopilot;
}

/** Current staged-but-unproposed draft (for the in-app Claude Code chat). */
export function bridgeDraft(): DraftState | null {
  return draft;
}

export function resetBridgeDraft(): void {
  draft = null;
  editor.setState({ aiDraft: null });
}

/** Id of the project the editor page is showing right now, if any. */
function openProjectId(): string | null {
  if (typeof window === 'undefined') return null;
  const id = editor.getState().project?.id;
  return id && window.location.pathname === `/editor/${id}` ? id : null;
}

function navigate(href: string): void {
  // Registered by <AgentBridgeHost/>: a client-side navigation keeps this
  // connection (and the pending tool result) alive. Fallback: full page load.
  const soft = (window as unknown as { __screenflowNavigate?: (href: string) => void })
    .__screenflowNavigate;
  if (soft) soft(href);
  else window.location.assign(href);
}

function ensureDraft(): DraftState | null {
  const s = editor.getState();
  const id = openProjectId();
  if (!s.edit || !id) return null;
  if (draftProjectId !== id) {
    draft = null;
    draftProjectId = id;
  }
  if (draft && draft.ops.length > 0) return draft;
  // Continue from a pending proposal so earlier staged changes aren't lost.
  if (s.proposal)
    draft = { base: s.edit, edit: s.proposal.edit, ops: [...s.proposal.ops], proposed: true };
  else draft = { base: s.edit, edit: s.edit, ops: [] };
  return draft;
}

async function handleCall(call: { id: string; name: string; input: unknown }): Promise<void> {
  let content: unknown;
  let isError = true;
  let summary = `${call.name} failed`;
  claudeBridge.setState({ lastTool: call.name, lastSummary: null, lastAt: Date.now() });
  try {
    [content, isError, summary] = await runCall(call);
  } catch (e) {
    // Always answer: a call that never gets a result blocks the agent for minutes.
    content = `${call.name} failed in the editor: ${(e as Error).message}`;
  }
  claudeBridge.setState((s) => ({
    calls: s.calls + 1,
    lastTool: call.name,
    lastSummary: summary,
    lastAt: Date.now(),
  }));
  await fetch('/api/agent-bridge/result', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: call.id, content, isError }),
  }).catch(() => undefined);
}

async function runCall(call: {
  name: string;
  input: unknown;
}): Promise<[unknown, boolean, string]> {
  let content: unknown;
  let isError = true;
  let summary = 'no project open';
  if (toolByName(call.name)?.kind === 'app') {
    const out = await runAppTool(call.name, call.input, { navigate, openProjectId });
    logAiItem({
      kind: 'tool',
      name: `Claude Code → ${call.name}`,
      summary: out.summary,
      isError: out.isError,
      images: [],
    });
    content = out.content;
    isError = out.isError;
    summary = out.summary;
  } else {
    const d = ensureDraft();
    content =
      'No project is open in the editor. Call list_projects then open_project, or create one with import_video_file / import_project_folder.';
    if (d) {
      const out = await executeTool(call.name, call.input, d, {
        confirmExport: (details) =>
          autopilotOn()
            ? Promise.resolve(true)
            : new Promise<boolean>((resolve) =>
                ai.setState({ pendingExport: { details, resolve } }),
              ),
        autopilot: autopilotOn,
      });
      ai.setState({ pendingExport: null });
      logAiItem({
        kind: 'tool',
        name: `Claude Code → ${call.name}`,
        summary: out.summary,
        isError: out.isError,
        images: out.images ?? [],
      });
      if (call.name === 'propose_staged_edits' && !out.isError) {
        const p = editor.getState().proposal;
        if (p)
          logAiItem({ kind: 'proposal', summary: p.summary, items: p.ops.map(describeOperation) });
      }
      content = out.content;
      isError = out.isError;
      summary = out.summary;
    }
  }
  return [content, isError, summary];
}

/** Tell the relay which page/project this tab shows, so agents can wait for it. */
function reportState(force = false): void {
  if (!es || !connId || typeof window === 'undefined') return;
  const id = openProjectId();
  const state = {
    connId,
    page: window.location.pathname.startsWith('/editor/') ? 'editor' : 'dashboard',
    projectId: id,
    project: id ? (editor.getState().project?.name ?? null) : null,
    autopilot: autopilotOn(),
  };
  const key = JSON.stringify(state);
  if (!force && key === lastReported) return;
  lastReported = key;
  void fetch('/api/agent-bridge/state', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: key,
  }).catch(() => {
    lastReported = '';
  });
}

/** Called by <AgentBridgeHost/> whenever the route changes. */
export function bridgePageChanged(): void {
  reportState();
}

const REMEMBER_KEY = BRIDGE_KEY;

function remember(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // storage unavailable: the switch still works for this session
  }
}

function remembered(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** The user's switch: also remembered, so reloading the editor doesn't drop Claude Code. */
export function toggleClaudeBridge(enabled: boolean): void {
  remember(REMEMBER_KEY, enabled);
  setClaudeBridge(enabled);
}

/** The user's "Full control" switch (remembered). */
export function toggleAutopilot(enabled: boolean): void {
  remember(AUTOPILOT_KEY, enabled);
  claudeBridge.setState({ autopilot: enabled });
  reportState();
}

/** Reconnect on load if the user left the switch on. */
export function restoreClaudeBridge(): void {
  if (remembered(AUTOPILOT_KEY) && !claudeBridge.getState().autopilot)
    claudeBridge.setState({ autopilot: true });
  if (remembered(REMEMBER_KEY)) setClaudeBridge(true);
}

export function setClaudeBridge(enabled: boolean): void {
  if (!enabled) {
    es?.close();
    es = null;
    connId = null;
    lastReported = '';
    claudeBridge.setState({ enabled: false, connected: false, message: null });
    return;
  }
  if (es) return;
  const project = editor.getState().project?.name ?? '';
  es = new EventSource(`/api/agent-bridge/stream?project=${encodeURIComponent(project)}`);
  claudeBridge.setState({ enabled: true, message: null });
  es.addEventListener('hello', (e) => {
    const hello = JSON.parse((e as MessageEvent).data) as {
      connId: string;
      serverAutopilot?: boolean;
    };
    connId = hello.connId;
    claudeBridge.setState({
      connected: true,
      message: null,
      serverAutopilot: !!hello.serverAutopilot,
    });
    reportState(true);
  });
  es.addEventListener('call', (e) => {
    const call = JSON.parse((e as MessageEvent).data) as {
      id: string;
      name: string;
      input: unknown;
    };
    // Confirm receipt at once, so the relay can tell a busy tab from a dead one.
    void fetch('/api/agent-bridge/ack', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: call.id }),
    }).catch(() => undefined);
    // Execute calls one at a time, in order.
    queue = queue.then(() => handleCall(call)).catch(() => undefined);
  });
  es.addEventListener('replaced', () => {
    es?.close();
    es = null;
    connId = null;
    claudeBridge.setState({
      enabled: false,
      connected: false,
      message: 'Another editor tab took over the Claude Code connection.',
    });
  });
  es.onerror = () => claudeBridge.setState({ connected: false });
}

editor.subscribe(() => {
  // Applying/rejecting a proposal starts a fresh draft for the next request.
  if (draft?.proposed && !editor.getState().proposal) draft = null;
  // A project finished loading (or was closed): let waiting agents know.
  reportState();
});
