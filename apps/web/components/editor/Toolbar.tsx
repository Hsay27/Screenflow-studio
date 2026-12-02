'use client';

import {
  ArrowLeft,
  Check,
  CloudOff,
  Download,
  Keyboard,
  Loader2,
  Redo2,
  Sparkles,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import type { AspectPreset } from '@screenflow/project-format';
import { apply, editor, redo, undo, updateProjectRecord } from '@/lib/editor/state';
import { useStore } from '@/lib/store';
import { AgentPill } from '../agent/AgentPill';
import { promptDialog } from '../Dialog';
import { Button } from '../ui';

const ASPECTS: { value: AspectPreset; label: string }[] = [
  { value: '16:9', label: '16:9 · YouTube' },
  { value: '9:16', label: '9:16 · Reels/Shorts' },
  { value: '1:1', label: '1:1 · Square' },
  { value: '4:3', label: '4:3 · Presentation' },
  { value: 'original', label: 'Original' },
  { value: 'custom', label: 'Custom…' },
];

export function Toolbar() {
  const name = useStore(editor, (s) => s.project?.name ?? '');
  const aspect = useStore(editor, (s) => s.edit?.output.aspect ?? '16:9');
  const size = useStore(editor, (s) =>
    s.edit ? `${s.edit.output.width}×${s.edit.output.height}` : '',
  );
  const saveStatus = useStore(editor, (s) => s.saveStatus);
  const quality = useStore(editor, (s) => s.previewQuality);
  useStore(editor, (s) => s.historyVersion);
  const history = editor.getState().history;
  const aiOpen = useStore(editor, (s) => s.aiOpen);

  const setAspect = async (v: AspectPreset) => {
    if (v === 'custom') {
      const parse = (raw: string) => /^(\d{2,4})\s*[x×*]\s*(\d{2,4})$/.exec(raw.trim());
      const raw = await promptDialog({
        title: 'Custom output size',
        message: 'Width × height in pixels, for example 1080×1350.',
        defaultValue: size,
        confirmLabel: 'Use this size',
        validate: (value) => (parse(value) ? null : 'Type two numbers like 1080×1350.'),
      });
      const m = raw ? parse(raw) : null;
      if (m)
        apply(
          [{ op: 'set_aspect_ratio', aspect: 'custom', width: Number(m[1]), height: Number(m[2]) }],
          `Custom size ${m[1]}×${m[2]}`,
        );
      return;
    }
    apply([{ op: 'set_aspect_ratio', aspect: v }], `Aspect ratio ${v}`);
  };

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
      <Link
        href="/"
        className="rounded-md p-1.5 text-fg-muted hover:bg-surface-2 hover:text-fg"
        aria-label="Back to projects"
      >
        <ArrowLeft className="h-4 w-4" />
      </Link>
      <input
        aria-label="Project name"
        defaultValue={name}
        key={name}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v && v !== name) void updateProjectRecord({ name: v });
        }}
        className="w-56 truncate rounded-md bg-transparent px-2 py-1 text-sm font-medium outline-none hover:bg-surface-2 focus:bg-surface-2"
      />
      <span
        className="flex items-center gap-1 text-[11px] text-fg-subtle"
        data-testid="save-status"
      >
        {saveStatus === 'saved' && (
          <>
            <Check className="h-3 w-3 text-ok" /> Saved
          </>
        )}
        {(saveStatus === 'saving' || saveStatus === 'unsaved') && (
          <>
            <Loader2 className="h-3 w-3 animate-spin" /> Saving
          </>
        )}
        {saveStatus === 'error' && (
          <>
            <CloudOff className="h-3 w-3 text-rec" /> Save failed
          </>
        )}
      </span>
      <div className="mx-2 h-5 w-px bg-border" />
      <Button
        variant="ghost"
        size="sm"
        aria-label="Undo"
        title={history.past.at(-1)?.label ?? 'Undo'}
        disabled={!history.canUndo}
        onClick={undo}
      >
        <Undo2 className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Redo"
        title={history.future.at(-1)?.label ?? 'Redo'}
        disabled={!history.canRedo}
        onClick={redo}
      >
        <Redo2 className="h-4 w-4" />
      </Button>
      <div className="flex-1" />
      <AgentPill onClick={() => editor.setState({ aiOpen: true })} />
      <select
        aria-label="Aspect ratio"
        value={aspect}
        onChange={(e) => void setAspect(e.target.value as AspectPreset)}
        className="rounded-md border border-border bg-surface-2 px-2 py-1 text-xs"
      >
        {ASPECTS.map((a) => (
          <option key={a.value} value={a.value}>
            {a.label}
          </option>
        ))}
      </select>
      <span className="font-mono text-[11px] text-fg-subtle">{size}</span>
      <select
        aria-label="Preview quality"
        value={quality}
        onChange={(e) => editor.setState({ previewQuality: e.target.value as typeof quality })}
        className="rounded-md border border-border bg-surface-2 px-2 py-1 text-xs"
      >
        <option value="full">Preview: Full</option>
        <option value="half">Preview: Half</option>
        <option value="quarter">Preview: Quarter</option>
      </select>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts (?)"
        onClick={() => editor.setState({ helpOpen: true })}
      >
        <Keyboard className="h-4 w-4" />
      </Button>
      <Button
        variant={aiOpen ? 'primary' : 'secondary'}
        size="sm"
        onClick={() => editor.setState({ aiOpen: !aiOpen })}
        data-testid="ai-toggle"
      >
        <Sparkles className="h-3.5 w-3.5" /> AI Editor
      </Button>
      <Button
        variant="primary"
        size="sm"
        onClick={() => editor.setState({ tool: 'export' })}
        data-testid="export-open"
      >
        <Download className="h-3.5 w-3.5" /> Export
      </Button>
    </header>
  );
}
