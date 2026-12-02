'use client';
/**
 * Small status pill for the agent bridge: off, connecting, connected, or
 * working (with the tool the agent is running right now). Shown in the
 * dashboard header and the editor toolbar so agent activity is never hidden.
 */
import { Bot } from 'lucide-react';
import { useEffect, useState } from 'react';
import { claudeBridge } from '@/lib/agent-bridge/status';
import { useStore } from '@/lib/store';

const WORKING_MS = 2500;

export function AgentPill({ onClick, title }: { onClick?: () => void; title?: string }) {
  const b = useStore(claudeBridge, (s) => s);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!b.lastAt) return;
    const left = b.lastAt + WORKING_MS - Date.now();
    if (left <= 0) return setWorking(false);
    setWorking(true);
    const t = setTimeout(() => setWorking(false), left);
    return () => clearTimeout(t);
  }, [b.lastAt]);

  const full = b.autopilot || b.serverAutopilot;
  const state = !b.enabled ? 'off' : !b.connected ? 'connecting' : working ? 'working' : 'on';
  const label =
    state === 'off'
      ? 'Agent off'
      : state === 'connecting'
        ? 'Connecting…'
        : state === 'working'
          ? `Claude · ${(b.lastTool ?? '').replace(/_/g, ' ')}`
          : 'Agent connected';
  const dot =
    state === 'off'
      ? 'bg-fg-subtle'
      : state === 'connecting'
        ? 'bg-warn'
        : state === 'working'
          ? 'animate-pulse bg-accent'
          : 'bg-ok';

  return (
    <button
      type="button"
      onClick={onClick}
      title={
        title ??
        (state === 'off'
          ? 'No agent is connected to this tab'
          : `${b.calls} tool call(s) handled${b.lastSummary ? ` · last: ${b.lastSummary}` : ''}`)
      }
      data-testid="agent-pill"
      data-state={state}
      className={`inline-flex max-w-[260px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
        state === 'working'
          ? 'border-accent/50 bg-accent/15 text-fg'
          : 'border-border bg-surface-2 text-fg-muted hover:border-border-strong hover:text-fg'
      }`}
    >
      <Bot className="h-3.5 w-3.5 shrink-0" />
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <span className="truncate">{label}</span>
      {full && state !== 'off' && (
        <span className="shrink-0 rounded-full bg-warn/20 px-1.5 text-[10px] text-warn">
          full control
        </span>
      )}
    </button>
  );
}
