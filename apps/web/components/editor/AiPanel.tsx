'use client';

import { Check, Loader2, RotateCcw, Send, Sparkles, Square, Undo2, Wand2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  ai,
  approveProposal,
  checkAiAvailability,
  resetAiSession,
  runDeterministicAutoEdit,
  sendToAi,
  stopAi,
} from '@/lib/ai/agent';
import type { AutoEditStyle } from '@/lib/ai/auto-plan';
import { EDIT_STYLES, editStyle, playbookText } from '@/lib/ai/edit-styles';
import { editor, rejectProposal, undoLastAiEdit, toast } from '@/lib/editor/state';
import { useStore } from '@/lib/store';
import { claudeBridge, toggleAutopilot, toggleClaudeBridge } from '@/lib/agent-bridge/client';
import { Button, formatTime } from '../ui';

const EXAMPLES = [
  'Automatically zoom into important clicks',
  'Remove unnecessary pauses',
  'Add a dark purple gradient background',
  'Make this a vertical 9:16 reel',
  'Make the zoom a little slower',
];

export function AiPanel() {
  const state = useStore(ai, (s) => s);
  const proposal = useStore(editor, (s) => s.proposal);
  const playhead = useStore(editor, (s) => s.playhead);
  const [text, setText] = useState('');
  const [style, setStyle] = useState<AutoEditStyle>('professional-saas-demo');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.configured === null) void checkAiAvailability();
  }, [state.configured]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [state.items.length, state.status]);

  const submit = () => {
    const t = text.trim();
    if (!t || state.running) return;
    setText('');
    void sendToAi(t);
  };

  const apply = approveProposal;

  const autoEdit = () => {
    const st = editStyle(style);
    if (state.configured)
      void sendToAi(
        `Auto edit my video as a "${st.label}", the way a professional editor would.\n\n${playbookText(st)}\n\n` +
          'Work like an editor: 1) watch first — get_contact_sheet, get_cursor_events, get_audio_transcript, detect_scene_changes; ' +
          '2) take suggest_auto_edit_plan (style look, zoom timing, measured dead-air cuts) as the baseline and keep only what serves this video; ' +
          '3) add what the playbook asks for that rules cannot do: a real title, step labels / benefit callouts written from what is actually on screen, captions from the transcript, blur for personal data; ' +
          '4) run check_retention and fix every stale stretch (punch-in, text pop, cut or b-roll) — top creators change something on screen every ~3 s; ' +
          '5) check the result with preview_edits at the key moments and fix anything covered or cut wrongly; 6) stage everything and propose it with a one-line summary.',
      );
    else void runDeterministicAutoEdit(style);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="ai-panel">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles className="h-4 w-4 text-accent" /> AI Editor
        </div>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            title="Undo last AI edit"
            onClick={() => toast('info', undoLastAiEdit())}
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="sm" title="New AI session" onClick={resetAiSession}>
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Close AI panel"
            onClick={() => editor.setState({ aiOpen: false })}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <ClaudeCodeConnection backend={state.backend} />

      <div className="border-b border-border px-4 py-3">
        <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">
          Auto Edit My Video
        </div>
        <div className="flex gap-1.5">
          <select
            aria-label="Auto edit style"
            value={style}
            onChange={(e) => setStyle(e.target.value as AutoEditStyle)}
            className="min-w-0 flex-1 rounded-lg border border-border bg-surface-2 px-2 py-1.5 text-xs"
          >
            {(['creator', 'screen'] as const).map((kind) => (
              <optgroup
                key={kind}
                label={
                  kind === 'creator'
                    ? 'Creator videos (camera / talking-head)'
                    : 'Screen recordings'
                }
              >
                {EDIT_STYLES.filter((s) => s.kind === kind).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <Button
            variant="primary"
            size="sm"
            disabled={state.running || !!proposal}
            onClick={autoEdit}
            data-testid="auto-edit"
          >
            <Wand2 className="h-3.5 w-3.5" /> Auto edit
          </Button>
        </div>
        <p className="mt-1 text-[10.5px] text-fg-subtle">
          {editStyle(style).description}.{' '}
          {state.backend === 'claude-code'
            ? 'Claude (via your Claude Code login) analyzes frames, clicks and audio, then proposes a plan.'
            : state.configured
              ? 'Claude analyzes frames, clicks and audio, then proposes a plan.'
              : 'Runs offline rules (no Claude connection).'}
        </p>
        <details className="mt-1.5 text-[10.5px] text-fg-muted" data-testid="style-playbook">
          <summary className="cursor-pointer text-fg-subtle hover:text-fg">
            How a pro editor cuts this
          </summary>
          <p className="mt-1 text-fg-subtle">For: {editStyle(style).audience}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {editStyle(style).playbook.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </details>
      </div>

      <div
        ref={listRef}
        className="min-h-[180px] flex-1 space-y-2.5 overflow-y-auto px-4 py-3"
        data-testid="ai-transcript"
      >
        {state.configured === false && (
          <div className="rounded-lg border border-warn/30 bg-warn/10 p-2.5 text-xs text-warn">
            Claude isn&apos;t configured on the server. Add <code>ANTHROPIC_API_KEY=…</code> to{' '}
            <code>apps/web/.env.local</code> (never exposed to the browser) and restart{' '}
            <code>pnpm dev:web</code>. Auto Edit still works with offline rules.
          </div>
        )}
        {state.items.length === 0 && (
          <div className="text-xs text-fg-subtle">
            <p className="mb-2">
              Tell the AI what to do. It inspects real frames, clicks and audio, stages validated
              edits, and waits for your approval. Examples:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLES.map((e) => (
                <button
                  key={e}
                  type="button"
                  onClick={() => setText(e)}
                  className="rounded-full border border-border px-2 py-0.5 hover:border-accent/50 hover:text-fg"
                >
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}
        {state.items.map((it, i) => {
          if (it.kind === 'user')
            return (
              <div key={i} className="ml-6 rounded-xl rounded-br-sm bg-accent/20 px-3 py-2 text-sm">
                {it.text}
              </div>
            );
          if (it.kind === 'assistant')
            return (
              <div key={i} className="mr-4 text-sm whitespace-pre-wrap text-fg">
                {it.text}
              </div>
            );
          if (it.kind === 'notice')
            return (
              <div
                key={i}
                className={`rounded-lg px-2.5 py-1.5 text-xs ${it.tone === 'error' ? 'bg-rec/10 text-rec' : 'bg-surface-2 text-fg-muted'}`}
              >
                {it.text}
              </div>
            );
          if (it.kind === 'tool')
            return (
              <div
                key={i}
                className={`text-[11px] ${it.isError ? 'text-rec' : 'text-fg-subtle'}`}
                data-testid="ai-tool"
              >
                <span className="font-mono">⚙ {it.name}</span> — {it.summary}
                {it.images.length > 0 && (
                  <div className="mt-1 flex gap-1 overflow-x-auto">
                    {it.images.map((src, j) => (
                      <img key={j} src={src} className="h-14 rounded border border-border" alt="" />
                    ))}
                  </div>
                )}
              </div>
            );
          return (
            <div
              key={i}
              className="rounded-xl border border-accent/40 bg-accent/5 p-3"
              data-testid="ai-proposal"
            >
              <div className="text-xs font-semibold text-accent">Proposed edits</div>
              <ul className="mt-1 list-disc pl-4 text-[11.5px] text-fg-muted">
                {it.items.map((x, j) => (
                  <li key={j}>{x}</li>
                ))}
              </ul>
            </div>
          );
        })}
        {state.running && state.live && (
          <div className="mr-4 text-sm whitespace-pre-wrap text-fg" data-testid="ai-live">
            {state.live}
            <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-accent align-middle" />
          </div>
        )}
        {state.running && (
          <div className="flex items-center gap-1.5 text-xs text-fg-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {state.status}
          </div>
        )}
        {state.pendingExport && (
          <div
            className="rounded-xl border border-warn/40 bg-warn/10 p-3 text-xs"
            data-testid="ai-export-approval"
          >
            <div className="font-semibold text-warn">Approve export?</div>
            <div className="mt-1 text-fg-muted">{state.pendingExport.details}</div>
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                variant="primary"
                onClick={() => state.pendingExport!.resolve(true)}
              >
                Export
              </Button>
              <Button size="sm" onClick={() => state.pendingExport!.resolve(false)}>
                Decline
              </Button>
            </div>
          </div>
        )}
      </div>

      {proposal && (
        <div
          className="border-t border-accent/40 bg-accent/10 px-4 py-3"
          data-testid="proposal-actions"
        >
          <div className="text-xs font-medium">{proposal.summary}</div>
          <div className="mt-0.5 text-[11px] text-fg-muted">
            {proposal.ops.length} change(s) — previewing in the editor. Nothing is applied until you
            approve.
          </div>
          <div className="mt-2 flex gap-2">
            <Button variant="primary" size="sm" onClick={apply} data-testid="proposal-apply">
              <Check className="h-3.5 w-3.5" /> Apply
            </Button>
            <Button size="sm" onClick={rejectProposal} data-testid="proposal-reject">
              <X className="h-3.5 w-3.5" /> Reject
            </Button>
          </div>
        </div>
      )}

      <div className="border-t border-border p-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] text-fg-subtle">
          Scope:
          {state.range ? (
            <>
              <span className="font-mono text-fg">
                {formatTime(state.range.start)}–{formatTime(state.range.end)}
              </span>
              <button
                type="button"
                className="text-accent"
                onClick={() => ai.setState({ range: null })}
              >
                clear
              </button>
            </>
          ) : (
            <span>whole video</span>
          )}
          <button
            type="button"
            className="ml-auto text-accent"
            onClick={() =>
              ai.setState({
                range: {
                  start: playhead,
                  end: Math.max(playhead + 1000, state.range?.end ?? playhead + 5000),
                },
              })
            }
          >
            set start at playhead
          </button>
          <button
            type="button"
            className="text-accent"
            onClick={() =>
              ai.setState({
                range: { start: Math.min(state.range?.start ?? 0, playhead - 500), end: playhead },
              })
            }
          >
            set end
          </button>
        </div>
        <div className="flex gap-1.5">
          <textarea
            aria-label="Instruction for the AI editor"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder={
              state.configured === false
                ? 'AI not configured — see note above'
                : 'e.g. “Focus on the Save button at 12 seconds”'
            }
            disabled={state.configured === false}
            className="min-w-0 flex-1 resize-none rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 text-sm outline-none focus:border-accent"
            data-testid="ai-input"
          />
          {state.running ? (
            <Button variant="danger" onClick={stopAi} aria-label="Stop">
              <Square className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={submit}
              disabled={!text.trim() || state.configured === false || !!proposal}
              aria-label="Send"
            >
              <Send className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function ClaudeCodeConnection({ backend }: { backend: 'claude-code' | 'api' | null }) {
  const b = useStore(claudeBridge, (s) => s);
  const full = b.autopilot || b.serverAutopilot;
  return (
    <div className="border-b border-border px-4 py-3" data-testid="claude-code-connection">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <span
            className={`h-2 w-2 rounded-full ${b.connected ? 'bg-ok' : b.enabled ? 'bg-warn' : 'bg-fg-subtle'}`}
          />
          Agent control
          <span className="font-normal text-fg-subtle">· Claude Code can edit here</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={b.enabled}
          aria-label="Let Claude Code control this editor"
          onClick={() => toggleClaudeBridge(!b.enabled)}
          className={`relative h-5 w-9 shrink-0 rounded-full transition ${b.enabled ? 'bg-accent' : 'bg-surface-3'}`}
          data-testid="claude-bridge-toggle"
        >
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition ${b.enabled ? 'left-[18px]' : 'left-0.5'}`}
          />
        </button>
      </div>
      <p
        className="mt-1 text-[10.5px] leading-relaxed text-fg-subtle"
        data-testid="claude-bridge-status"
      >
        {backend === 'claude-code' ? 'Chat here uses your Claude Code login — no API key. ' : ''}
        {b.connected
          ? `Connected · ${b.calls} tool call(s) handled. Claude Code in your terminal can now inspect and stage edits here (MCP server “screenflow”); ${full ? 'full control is on, so it can apply and export by itself.' : 'you approve every change.'}`
          : b.enabled
            ? 'Connecting…'
            : 'Off. Turn on to let Claude Code (terminal or this panel) work on this project. Edits are staged for your approval unless you turn on full control.'}
        {b.message ? ` ${b.message}` : ''}
      </p>
      {b.enabled && (
        <div className="mt-2 flex items-center justify-between gap-2" data-testid="autopilot-row">
          <div className="text-[11px] font-medium">
            Full control
            <span className="ml-1 font-normal text-fg-subtle">
              {b.serverAutopilot
                ? '· on for this server (SCREENFLOW_AUTOPILOT)'
                : '· apply edits and export without asking'}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={full}
            aria-label="Full control: apply edits and export without asking"
            disabled={b.serverAutopilot}
            onClick={() => toggleAutopilot(!b.autopilot)}
            className={`relative h-5 w-9 shrink-0 rounded-full transition ${full ? 'bg-warn' : 'bg-surface-3'} ${b.serverAutopilot ? 'opacity-60' : ''}`}
            data-testid="autopilot-toggle"
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition ${full ? 'left-[18px]' : 'left-0.5'}`}
            />
          </button>
        </div>
      )}
    </div>
  );
}
