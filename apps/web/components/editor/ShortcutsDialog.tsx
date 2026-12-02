'use client';
/** Keyboard shortcuts overlay (press ? in the editor). */
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { editor } from '@/lib/editor/state';
import { useStore } from '@/lib/store';
import { useFocusTrap } from '../Dialog';

const GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: 'Playback',
    keys: [
      ['Space', 'Play / pause'],
      ['← →', 'Step one frame'],
      ['Shift ← →', 'Jump one second'],
    ],
  },
  {
    title: 'Editing',
    keys: [
      ['S', 'Split the clip at the playhead'],
      ['Delete', 'Delete the selection'],
      ['Shift click', 'Select several items'],
      ['Esc', 'Clear selection / stop drawing'],
    ],
  },
  {
    title: 'History',
    keys: [
      ['⌘Z / Ctrl Z', 'Undo'],
      ['⇧⌘Z / Ctrl Y', 'Redo'],
    ],
  },
  {
    title: 'Timeline',
    keys: [
      ['+ −', 'Zoom the timeline in / out'],
      ['?', 'Show this list'],
    ],
  },
];

export function ShortcutsDialog() {
  const open = useStore(editor, (s) => s.helpOpen);
  const panel = useRef<HTMLDivElement>(null);
  useFocusTrap(panel, open);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') editor.setState({ helpOpen: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onClick={() => editor.setState({ helpOpen: false })}
      data-testid="shortcuts-dialog"
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="w-full max-w-xl rounded-[var(--radius-panel)] border border-border bg-surface p-5 shadow-[var(--shadow-panel)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Keyboard shortcuts</h2>
          <button
            type="button"
            aria-label="Close shortcuts"
            className="rounded-md p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => editor.setState({ helpOpen: false })}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {GROUPS.map((g) => (
            <div key={g.title}>
              <div className="mb-2 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">
                {g.title}
              </div>
              <dl className="space-y-1.5">
                {g.keys.map(([k, what]) => (
                  <div key={k} className="flex items-center justify-between gap-3 text-xs">
                    <dt className="text-fg-muted">{what}</dt>
                    <dd>
                      <kbd className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-fg">
                        {k}
                      </kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
