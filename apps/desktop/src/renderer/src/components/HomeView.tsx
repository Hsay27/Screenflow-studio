import { Clock, ExternalLink, FolderOpen, HardDrive, LifeBuoy, Trash2, Video } from 'lucide-react';
import { useState } from 'react';
import { useRecorder } from '../lib/store';
import { formatBytes, formatDuration } from '../lib/format';
import { Banner, Button, Label } from './ui';

export function HomeView() {
  const { projects, recoverable, storage, openPicker, refreshHome } = useRecorder();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const recover = async (id: string) => {
    setBusy(id);
    const r = await window.screenflow.recoverSession(id);
    setBusy(null);
    setMessage(r.ok ? `Recovered “${r.value.name}”.` : r.message);
    await refreshHome();
  };
  const discard = async (id: string) => {
    if (!window.confirm('Permanently delete this unfinished recording? This cannot be undone.'))
      return;
    setBusy(id);
    await window.screenflow.discardSession(id);
    setBusy(null);
    await refreshHome();
  };

  return (
    <div className="flex h-full flex-col gap-5 overflow-y-auto px-5 pb-6">
      <button
        type="button"
        data-testid="new-recording"
        onClick={() => void openPicker()}
        className="group relative mt-2 flex h-36 flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border border-border bg-gradient-to-br from-[#2a1f5c] via-[#1a1631] to-[#101018] transition hover:border-accent/50"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-rec shadow-[0_0_0_6px_rgb(242_73_92/0.15)] transition group-hover:scale-105">
          <div className="h-4 w-4 rounded-full bg-white" />
        </div>
        <div className="text-sm font-semibold">New recording</div>
      </button>

      {storage && storage.level !== 'ok' && storage.level !== 'unknown' && (
        <Banner tone={storage.level === 'critical' ? 'error' : 'warn'}>
          <HardDrive className="mr-1 inline h-3.5 w-3.5" />
          Only {formatBytes(storage.freeBytes)} free on the recordings drive.
          {storage.level === 'critical'
            ? ' Recording is disabled until you free up space.'
            : ' Long recordings may fail.'}
        </Banner>
      )}

      {message && <Banner tone="info">{message}</Banner>}

      {recoverable.length > 0 && (
        <section>
          <Label>Unfinished recordings</Label>
          <div className="flex flex-col gap-2">
            {recoverable.map((r) => (
              <div
                key={r.sessionId}
                className="flex items-center gap-3 rounded-xl border border-warn/30 bg-warn/5 p-3"
              >
                <LifeBuoy className="h-4 w-4 shrink-0 text-warn" />
                <div className="min-w-0 flex-1 text-xs">
                  <div className="truncate font-medium text-fg">
                    {r.sourceName ?? 'Interrupted recording'}
                  </div>
                  <div className="text-fg-muted">
                    {r.startedAt ? new Date(r.startedAt).toLocaleString() : 'Unknown start'} · ~
                    {formatDuration(r.lastElapsedMs)} · {formatBytes(r.bytes)}
                  </div>
                </div>
                <Button
                  variant="secondary"
                  className="px-2.5 py-1.5 text-xs"
                  disabled={busy === r.sessionId}
                  onClick={() => void recover(r.sessionId)}
                >
                  Recover
                </Button>
                <Button
                  variant="ghost"
                  className="px-2 py-1.5"
                  aria-label="Discard"
                  disabled={busy === r.sessionId}
                  onClick={() => void discard(r.sessionId)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="min-h-0">
        <Label>Recent recordings</Label>
        {projects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-fg-subtle">
            Your recordings will appear here.
            {storage && (
              <div className="mt-1 truncate font-mono text-[10px]">{storage.recordingsDir}</div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2" data-testid="project-list">
            {projects.map((p) => (
              <div
                key={p.projectId}
                className="flex items-center gap-3 rounded-xl border border-border bg-surface p-2.5"
              >
                <div className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-3">
                  {p.thumbnailUrl ? (
                    <img src={p.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <Video className="h-4 w-4 text-fg-subtle" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{p.name}</div>
                  <div className="flex items-center gap-2 text-[11px] text-fg-muted">
                    <Clock className="h-3 w-3" /> {formatDuration(p.durationMs)} · {p.width}×
                    {p.height} · {formatBytes(p.totalBytes)}
                    {p.status === 'recovered' && <span className="text-warn">· recovered</span>}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  className="px-2 py-1.5"
                  aria-label="Show in folder"
                  onClick={() => void window.screenflow.revealProject(p.projectId)}
                >
                  <FolderOpen className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  className="px-2 py-1.5"
                  aria-label="Open in Web Editor"
                  data-testid="project-open-editor"
                  onClick={() => void window.screenflow.openInEditor(p.projectId)}
                >
                  <ExternalLink className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
