'use client';
/**
 * Browser-driven agent loop. Each model step goes through /api/ai (key stays
 * server-side); tool calls run locally against the project. History is
 * append-only and assistant content (incl. thinking blocks) is passed back
 * unchanged. Staged write operations become a proposal the user approves.
 */
import { describeOperation } from '@screenflow/edit-engine';
import { acceptProposal, editor, propose, updateProjectRecord } from '../editor/state';
import { clientOs, modKey } from '../platform';
import { createStore } from '../store';
import { executeTool, type DraftState, type ToolResultContent } from './executor';
import { buildAutoPlan, type AutoEditStyle } from './auto-plan';

type Block = Record<string, unknown> & { type: string };
interface ApiMessage {
  role: 'user' | 'assistant';
  content: string | Block[];
}

export type ChatItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; name: string; summary: string; isError: boolean; images: string[] }
  | { kind: 'notice'; tone: 'info' | 'error'; text: string }
  | { kind: 'proposal'; summary: string; items: string[] };

export interface AiState {
  items: ChatItem[];
  running: boolean;
  status: string;
  pendingExport: { details: string; resolve: (ok: boolean) => void } | null;
  configured: boolean | null;
  model: string;
  range: { start: number; end: number } | null;
  /** Streaming text of the current model step. */
  live: string;
  /** 'claude-code' = local Claude Code CLI (user login); 'api' = Claude API key. */
  backend: 'claude-code' | 'api' | null;
}

export const ai = createStore<AiState>({
  items: [],
  running: false,
  status: '',
  pendingExport: null,
  configured: null,
  model: '',
  range: null,
  live: '',
  backend: null,
});

let messages: ApiMessage[] = [];
let abort: AbortController | null = null;
let contextSent = false;
/** Claude Code CLI session id (continued with --resume). */
let ccSession: string | null = null;
const MAX_STEPS = 40;

const push = (item: ChatItem) => ai.setState((s) => ({ items: [...s.items, item] }));
/** Append an item to the AI transcript (used by the Claude Code bridge too). */
export const logAiItem = push;

export async function checkAiAvailability(): Promise<void> {
  try {
    const r = await fetch('/api/ai');
    const j = (await r.json()) as {
      configured: boolean;
      model: string;
      backend?: 'claude-code' | 'api' | null;
    };
    ai.setState({
      configured: j.configured,
      model: j.model,
      backend: j.backend ?? (j.configured ? 'api' : null),
    });
  } catch {
    ai.setState({ configured: false, backend: null });
  }
}

export function resetAiSession(): void {
  abort?.abort();
  messages = [];
  contextSent = false;
  ccSession = null;
  ai.setState({ items: [], running: false, status: '', pendingExport: null });
}

export function stopAi(): void {
  abort?.abort();
}

function contextNote(): string {
  const s = editor.getState();
  const p = s.project!;
  const lines = [`Playhead: output ${(s.playhead / 1000).toFixed(2)}s.`];
  const range = ai.getState().range;
  if (range)
    lines.push(
      `The user selected OUTPUT range ${(range.start / 1000).toFixed(2)}s–${(range.end / 1000).toFixed(2)}s: only edit within it.`,
    );
  if (!contextSent) {
    lines.push(
      `Project "${p.name}": ${(p.durationMs / 1000).toFixed(1)}s source recording, ${p.events ? `${p.events.clicks.filter((c) => c.phase === 'down').length} recorded clicks` : 'no click data'}.`,
    );
    const prefs = Object.entries(p.ai.preferences);
    if (prefs.length)
      lines.push(`Remembered preferences: ${prefs.map(([k, v]) => `${k}=${v}`).join('; ')}.`);
    const recent = p.ai.instructions.slice(-5).map((i) => i.text);
    if (recent.length)
      lines.push(
        `Earlier instructions in this project: ${recent.map((r) => `"${r}"`).join(', ')}.`,
      );
    const approved = p.ai.approvedPlans.slice(-3).map((a) => a.summary);
    if (approved.length) lines.push(`Previously approved AI edits: ${approved.join(' | ')}.`);
  }
  return `<editor_context>\n${lines.join('\n')}\n</editor_context>`;
}

type StepResult = {
  content: Block[];
  stop_reason: string;
  stop_details: { category?: string; explanation?: string } | null;
};

/** One model step via /api/ai. Streams text deltas (SSE) into `live`; JSON responses also accepted. */
async function step(signal: AbortSignal): Promise<StepResult> {
  const r = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages }),
    signal,
  });
  const type = r.headers.get('content-type') ?? '';
  if (!type.includes('text/event-stream')) {
    const j = (await r.json()) as Partial<StepResult> & { message?: string };
    if (!r.ok || !j.content) throw new Error(j.message ?? `AI request failed (${r.status})`);
    return {
      content: j.content,
      stop_reason: j.stop_reason ?? 'end_turn',
      stop_details: j.stop_details ?? null,
    };
  }
  const reader = r.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let live = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const event = /^event: (.+)$/m.exec(raw)?.[1];
      const data = /^data: (.+)$/m.exec(raw)?.[1];
      if (!event || !data) continue;
      const payload = JSON.parse(data) as Record<string, unknown>;
      if (event === 'delta') {
        live += String(payload.text ?? '');
        ai.setState({ live });
      } else if (event === 'message') {
        ai.setState({ live: '' });
        return payload as unknown as StepResult;
      } else if (event === 'error') {
        ai.setState({ live: '' });
        throw new Error(String(payload.message ?? 'AI stream failed'));
      }
    }
  }
  ai.setState({ live: '' });
  throw new Error('The AI stream ended unexpectedly.');
}

/** Send a user instruction and run the agent until it ends its turn. */
export async function sendToAi(text: string): Promise<void> {
  if (ai.getState().backend === 'claude-code') return sendViaClaudeCode(text);
  const s = editor.getState();
  if (!s.project || !s.edit || ai.getState().running) return;
  if (s.proposal) {
    push({ kind: 'notice', tone: 'error', text: 'Apply or reject the pending proposal first.' });
    return;
  }
  abort = new AbortController();
  const signal = abort.signal;
  ai.setState({ running: true, status: 'Thinking…' });
  push({ kind: 'user', text });
  const p = s.project;
  void updateProjectRecord({
    ai: {
      ...p.ai,
      instructions: [...p.ai.instructions, { at: new Date().toISOString(), text }].slice(-50),
    },
  });

  messages.push({ role: 'user', content: [{ type: 'text', text: `${contextNote()}\n\n${text}` }] });
  contextSent = true;
  const draft: DraftState = { base: s.edit, edit: s.edit, ops: [] };

  try {
    for (let i = 0; i < MAX_STEPS; i++) {
      ai.setState({ status: i === 0 ? 'Thinking…' : 'Working…' });
      const res = await step(signal);
      messages.push({ role: 'assistant', content: res.content });
      for (const b of res.content)
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim())
          push({ kind: 'assistant', text: b.text });

      if (res.stop_reason === 'refusal') {
        push({
          kind: 'notice',
          tone: 'error',
          text: `Claude declined this request${res.stop_details?.category ? ` (${res.stop_details.category})` : ''}.`,
        });
        break;
      }
      if (res.stop_reason === 'max_tokens') {
        push({
          kind: 'notice',
          tone: 'error',
          text: 'The response hit the output limit. Ask for a smaller change.',
        });
        break;
      }
      if (res.stop_reason === 'pause_turn') continue;
      const toolUses = res.content.filter((b) => b.type === 'tool_use') as (Block & {
        id: string;
        name: string;
        input: unknown;
      })[];
      if (res.stop_reason !== 'tool_use' || toolUses.length === 0) break;

      const results: Block[] = [];
      for (const tu of toolUses) {
        if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
        ai.setState({ status: `Running ${tu.name}…` });
        const out = await executeTool(tu.name, tu.input, draft, {
          confirmExport: (details) =>
            new Promise<boolean>((resolve) => ai.setState({ pendingExport: { details, resolve } })),
        });
        ai.setState({ pendingExport: null });
        push({
          kind: 'tool',
          name: tu.name,
          summary: out.summary,
          isError: out.isError,
          images: out.images ?? [],
        });
        results.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: out.content as ToolResultContent,
          ...(out.isError ? { is_error: true } : {}),
        });
      }
      messages.push({ role: 'user', content: results });
      if (i === MAX_STEPS - 1)
        push({ kind: 'notice', tone: 'error', text: 'Stopped after too many steps.' });
    }

    if (draft.ops.length && !draft.proposed) {
      const lastText = [...ai.getState().items].reverse().find((x) => x.kind === 'assistant');
      const summary =
        lastText && lastText.kind === 'assistant'
          ? lastText.text.split('\n')[0]!.slice(0, 160)
          : `${draft.ops.length} AI change(s)`;
      const err = propose(draft.ops, summary, 'ai');
      if (err)
        push({ kind: 'notice', tone: 'error', text: `Could not build the proposal: ${err}` });
      else push({ kind: 'proposal', summary, items: draft.ops.map(describeOperation) });
    }
  } catch (e) {
    if ((e as DOMException).name === 'AbortError')
      push({ kind: 'notice', tone: 'info', text: 'Stopped.' });
    else push({ kind: 'notice', tone: 'error', text: (e as Error).message });
    // Keep history valid: a dangling tool_use without results would break the next request.
    const last = messages[messages.length - 1];
    if (
      last?.role === 'assistant' &&
      Array.isArray(last.content) &&
      last.content.some((b) => b.type === 'tool_use')
    ) {
      messages.push({
        role: 'user',
        content: last.content
          .filter((b) => b.type === 'tool_use')
          .map((b) => ({
            type: 'tool_result',
            tool_use_id: b.id as string,
            content: 'Interrupted by the user.',
            is_error: true,
          })),
      });
    }
  } finally {
    // Staged edits that never became a proposal are dropped: stop previewing them.
    editor.setState({ aiDraft: null });
    ai.setState({ running: false, status: '', pendingExport: null });
    abort = null;
  }
}

/** Record an approved AI plan in project memory. */
export async function recordApproval(summary: string, ops: number): Promise<void> {
  const p = editor.getState().project;
  if (!p) return;
  await updateProjectRecord({
    ai: {
      ...p.ai,
      approvedPlans: [...p.ai.approvedPlans, { at: new Date().toISOString(), summary, ops }].slice(
        -30,
      ),
    },
  });
}

/** Apply the pending proposal as one undo step and remember it was approved. */
export function approveProposal(): void {
  const { proposal } = editor.getState();
  if (!proposal) return;
  void recordApproval(proposal.summary, proposal.ops.length);
  acceptProposal();
  editor.setState({
    toast: {
      kind: 'info',
      text: `Applied — undo anytime with ${modKey(clientOs())}Z or “Undo last AI edit”.`,
    },
  });
}

/** "Auto Edit My Video" without the model: deterministic plan → proposal. */
export async function runDeterministicAutoEdit(style: AutoEditStyle): Promise<void> {
  const s = editor.getState();
  if (!s.project || !s.edit) return;
  ai.setState({ running: true, status: 'Analyzing recording…' });
  push({ kind: 'user', text: `Auto edit (${style}) — offline rules` });
  try {
    const plan = await buildAutoPlan(s.project, s.edit, style);
    for (const n of plan.notes) push({ kind: 'assistant', text: n });
    const err = propose(plan.ops, `Auto edit: ${style}`, 'auto-edit');
    if (err) push({ kind: 'notice', tone: 'error', text: err });
    else
      push({
        kind: 'proposal',
        summary: `Auto edit: ${style}`,
        items: plan.ops.map(describeOperation),
      });
  } catch (e) {
    push({ kind: 'notice', tone: 'error', text: (e as Error).message });
  } finally {
    ai.setState({ running: false, status: '' });
  }
}

/** In-app chat through the user's local Claude Code CLI (no API key). */
async function sendViaClaudeCode(text: string): Promise<void> {
  const s = editor.getState();
  if (!s.project || !s.edit || ai.getState().running) return;
  const bridge = await import('../agent-bridge/client');
  abort = new AbortController();
  const signal = abort.signal;
  ai.setState({ running: true, status: 'Connecting to Claude Code…' });
  push({ kind: 'user', text });
  const p = s.project;
  void updateProjectRecord({
    ai: {
      ...p.ai,
      instructions: [...p.ai.instructions, { at: new Date().toISOString(), text }].slice(-50),
    },
  });
  try {
    bridge.setClaudeBridge(true);
    for (let i = 0; i < 50 && !bridge.claudeBridge.getState().connected; i++)
      await new Promise((r) => setTimeout(r, 100));
    if (!bridge.claudeBridge.getState().connected)
      throw new Error('Could not connect the editor to the Claude Code bridge.');
    if (!ccSession) contextSent = false;
    const message = `${contextNote()}\n\n${text}`;
    contextSent = true;
    ai.setState({ status: 'Claude Code is thinking…' });
    const r = await fetch('/api/claude-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, sessionId: ccSession }),
      signal,
    });
    if (!(r.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const j = (await r.json().catch(() => ({}))) as { message?: string };
      throw new Error(j.message ?? `Claude Code request failed (${r.status})`);
    }
    const reader = r.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let live = '';
    const flush = () => {
      ai.setState({ live: '' });
      live = '';
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const event = /^event: (.+)$/m.exec(raw)?.[1];
        const data = /^data: (.+)$/m.exec(raw)?.[1];
        if (!event || !data) continue;
        const d = JSON.parse(data) as Record<string, unknown>;
        if (event === 'session') ccSession = String(d.sessionId);
        else if (event === 'delta') {
          live += String(d.text ?? '');
          ai.setState({ live });
        } else if (event === 'text') {
          flush();
          push({ kind: 'assistant', text: String(d.text) });
        } else if (event === 'tool') {
          flush();
          ai.setState({ status: `Claude Code: ${String(d.name)}…` });
        } else if (event === 'done') {
          flush();
          if (d.sessionId) ccSession = String(d.sessionId);
          if (d.isError)
            push({
              kind: 'notice',
              tone: 'error',
              text: `Claude Code finished with an error (${String(d.subtype)}).`,
            });
        } else if (event === 'error') {
          flush();
          throw new Error(String(d.message));
        }
      }
    }
    // Propose anything staged but not yet proposed.
    const draft = bridge.bridgeDraft();
    if (draft && draft.ops.length && !draft.proposed) {
      const lastText = [...ai.getState().items].reverse().find((x) => x.kind === 'assistant');
      const summary =
        lastText && lastText.kind === 'assistant'
          ? lastText.text.split('\n')[0]!.slice(0, 160)
          : `${draft.ops.length} change(s) from Claude Code`;
      const err = propose(draft.ops, summary, 'ai');
      if (err)
        push({ kind: 'notice', tone: 'error', text: `Could not build the proposal: ${err}` });
      else {
        draft.proposed = true;
        push({ kind: 'proposal', summary, items: draft.ops.map(describeOperation) });
      }
    }
  } catch (e) {
    if ((e as DOMException).name === 'AbortError')
      push({ kind: 'notice', tone: 'info', text: 'Stopped.' });
    else push({ kind: 'notice', tone: 'error', text: (e as Error).message });
  } finally {
    ai.setState({ running: false, status: '', live: '', pendingExport: null });
    abort = null;
  }
}
