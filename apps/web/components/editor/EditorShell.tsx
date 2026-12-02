'use client';

import { AlertTriangle, FolderOpen } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { restoreClaudeBridge } from '@/lib/agent-bridge/client';
import { Playback, playback } from '@/lib/editor/playback';
import { editor, flushSave, loadProject, redo, undo, apply, toast } from '@/lib/editor/state';
import { indexFolderFiles } from '@/lib/import-project';
import { missingMedia, relinkMedia } from '@/lib/storage/projects';
import { useStore } from '@/lib/store';
import { Button } from '../ui';
import { AiPanel } from './AiPanel';
import { Preview } from './Preview';
import { PropertiesPanel } from './PropertiesPanel';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Sidebar } from './Sidebar';
import { Timeline } from './Timeline';
import { Toolbar } from './Toolbar';
import { deleteSelection, splitAtPlayhead } from './actions';

export function EditorShell({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'not-found' | 'error'>(
    'loading',
  );
  const [message, setMessage] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  const [narrow, setNarrow] = useState(false);
  const relinkRef = useRef<HTMLInputElement>(null);
  const aiOpen = useStore(editor, (s) => s.aiOpen);
  const toastState = useStore(editor, (s) => s.toast);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const project = await loadProject(projectId);
        if (cancelled) return;
        if (!project) return setStatus('not-found');
        const m = await missingMedia(project);
        if (m.length) {
          setMissing(m);
          return setStatus('missing');
        }
        const p = new Playback();
        await p.load(project);
        void p.analyzeVoice(project);
        if (project.edit.audio.music) await p.setMusic(project.edit.audio.music.assetId);
        if (cancelled) return p.dispose();
        playback.set(p);
        setStatus('ready');
        restoreClaudeBridge();
      } catch (e) {
        setMessage((e as Error).message);
        setStatus('error');
      }
    })();
    const onUnload = () => void flushSave();
    window.addEventListener('beforeunload', onUnload);
    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', onUnload);
      void flushSave();
      playback.set(null);
    };
  }, [projectId]);

  useEffect(() => {
    relinkRef.current?.setAttribute('webkitdirectory', '');
    const check = () => setNarrow(window.innerWidth < 1024);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, [status]);

  // Keyboard shortcuts
  useEffect(() => {
    if (status !== 'ready') return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      const s = editor.getState();
      const frame = 1000 / (s.edit?.output.fps ?? 30);
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if (e.key === ' ') {
        e.preventDefault();
        playback.get()?.toggle();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        playback.get()?.pause();
        editor.setState({ playhead: Math.max(0, s.playhead - (e.shiftKey ? 1000 : frame)) });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        playback.get()?.pause();
        editor.setState({
          playhead: Math.min(
            s.model?.outputDurationMs ?? 0,
            s.playhead + (e.shiftKey ? 1000 : frame),
          ),
        });
      } else if (e.key.toLowerCase() === 's' && !mod) {
        splitAtPlayhead();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        deleteSelection();
      } else if (e.key === '=' || e.key === '+') {
        editor.setState({ pxPerSec: Math.min(800, s.pxPerSec * 1.25) });
      } else if (e.key === '-') {
        editor.setState({ pxPerSec: Math.max(10, s.pxPerSec / 1.25) });
      } else if (e.key === '?') {
        editor.setState({ helpOpen: !s.helpOpen });
      } else if (e.key === 'Escape') {
        editor.setState({ selection: [], drawMode: null });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [status]);

  useEffect(() => {
    if (!toastState) return;
    const t = setTimeout(
      () => editor.setState({ toast: null }),
      toastState.kind === 'error' ? 6000 : 2500,
    );
    return () => clearTimeout(t);
  }, [toastState]);

  if (status === 'loading')
    return (
      <div className="flex h-screen items-center justify-center text-sm text-fg-muted">
        Loading project…
      </div>
    );
  if (status === 'not-found' || status === 'error') {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 text-sm">
        <AlertTriangle className="h-6 w-6 text-warn" />
        <div>
          {status === 'not-found'
            ? 'Project not found in this browser.'
            : `Could not open project: ${message}`}
        </div>
        <Link href="/" className="text-accent">
          Back to projects
        </Link>
      </div>
    );
  }
  if (status === 'missing') {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 text-sm">
        <AlertTriangle className="h-6 w-6 text-warn" />
        <div>
          Local media is missing ({missing.join(', ')}). The browser may have cleared its storage.
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-accent px-4 py-2 text-accent-fg">
          <FolderOpen className="h-4 w-4" /> Re-select recording folder
          <input
            ref={relinkRef}
            type="file"
            multiple
            className="sr-only"
            onChange={async (e) => {
              const p = editor.getState().project;
              if (!p || !e.target.files) return;
              const restored = await relinkMedia(p, indexFolderFiles(Array.from(e.target.files)));
              if (restored.length) window.location.reload();
              else toast('error', 'No matching media files found in that folder.');
            }}
          />
        </label>
        <Link href="/" className="text-fg-muted">
          Back to projects
        </Link>
      </div>
    );
  }

  if (narrow) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 p-6 text-center text-sm text-fg-muted">
        <AlertTriangle className="h-6 w-6 text-warn" />
        The editor needs a desktop-sized window (at least 1024 px wide). Your project is saved —
        open it on a larger screen.
        <Link href="/" className="text-accent">
          Back to projects
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden" data-testid="editor">
      <Toolbar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col">
          <Preview />
        </main>
        <aside className="flex w-[340px] shrink-0 flex-col border-l border-border bg-surface">
          {aiOpen ? <AiPanel /> : <PropertiesPanel />}
        </aside>
      </div>
      <Timeline />
      <ShortcutsDialog />
      {toastState && (
        <div
          role="status"
          data-testid="toast"
          className={`fixed bottom-6 left-1/2 z-50 max-w-lg -translate-x-1/2 rounded-lg border px-4 py-2 text-sm shadow-xl ${toastState.kind === 'error' ? 'border-rec/40 bg-[#2a1216] text-rec' : 'border-border bg-surface-2 text-fg'}`}
        >
          {toastState.text}
          {toastState.kind === 'error' && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-2"
              onClick={() => editor.setState({ toast: null })}
            >
              Dismiss
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export { apply };
