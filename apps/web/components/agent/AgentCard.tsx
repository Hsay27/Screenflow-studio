'use client';
/**
 * "Let an agent build it" card on the dashboard: turn the agent connection on
 * for this browser, choose whether it may apply and export without asking,
 * and copy the one command that starts everything from a terminal.
 */
import { Bot, Check, Copy, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { claudeBridge } from '@/lib/agent-bridge/status';
import { useStore } from '@/lib/store';

const START = 'node apps/web/mcp/sf-cli.mjs start';

function Switch({
  checked,
  onChange,
  label,
  tone = 'accent',
  disabled,
  testId,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  tone?: 'accent' | 'warn';
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      data-testid={testId}
      className={`relative h-5 w-9 shrink-0 rounded-full transition disabled:opacity-50 ${
        checked ? (tone === 'warn' ? 'bg-warn' : 'bg-accent') : 'bg-surface-3'
      }`}
    >
      <span
        className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition ${checked ? 'left-[18px]' : 'left-0.5'}`}
      />
    </button>
  );
}

export function AgentCard() {
  const b = useStore(claudeBridge, (s) => s);
  const [copied, setCopied] = useState(false);
  const full = b.autopilot || b.serverAutopilot;

  // The bridge code is heavy (editor + AI); load it only when it is needed.
  const setAgent = async (on: boolean) =>
    (await import('@/lib/agent-bridge/client')).toggleClaudeBridge(on);
  const setFull = async (on: boolean) =>
    (await import('@/lib/agent-bridge/client')).toggleAutopilot(on);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(START);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard blocked: the command is still visible to select by hand
    }
  };

  return (
    <div
      className="flex flex-col rounded-[var(--radius-panel)] border border-border bg-surface p-5"
      data-testid="agent-card"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Bot className="h-4 w-4 text-accent" /> Let an agent build it
      </h2>
      <p className="mt-1.5 text-xs leading-relaxed text-fg-muted">
        Claude Code (or any MCP client) can import footage, edit, and export here. Ask it for a
        video in plain words.
      </p>

      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-medium">Agent control</div>
          <div className="truncate text-[11px] text-fg-subtle">
            {b.connected
              ? `Connected · ${b.calls} tool call(s)`
              : b.enabled
                ? 'Connecting…'
                : 'Off for this browser'}
          </div>
        </div>
        <Switch
          checked={b.enabled}
          onChange={(v) => void setAgent(v)}
          label="Agent control"
          testId="dashboard-agent-toggle"
        />
      </div>

      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-xs font-medium">
            <ShieldAlert className="h-3.5 w-3.5 text-warn" /> Full control
          </div>
          <div className="text-[11px] text-fg-subtle">
            {b.serverAutopilot
              ? 'On for this server'
              : full
                ? 'Applies edits and exports without asking'
                : 'Off: you approve every edit and export'}
          </div>
        </div>
        <Switch
          checked={full}
          onChange={(v) => void setFull(v)}
          label="Full control: apply edits and export without asking"
          tone="warn"
          disabled={!b.enabled || b.serverAutopilot}
          testId="dashboard-autopilot-toggle"
        />
      </div>

      <div className="mt-4 flex-1" />
      <div className="text-[11px] text-fg-subtle">Start everything from a terminal:</div>
      <button
        type="button"
        onClick={() => void copy()}
        title="Copy command"
        className="mt-1 flex items-center gap-2 rounded-lg border border-border bg-canvas px-2.5 py-1.5 text-left font-mono text-[11px] text-fg-muted hover:border-border-strong hover:text-fg"
      >
        <span className="min-w-0 flex-1 truncate">{START}</span>
        {copied ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}
