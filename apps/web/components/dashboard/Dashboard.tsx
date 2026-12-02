'use client';

import {
  Check,
  Copy,
  FileVideo,
  Film,
  FolderOpen,
  HardDrive,
  MonitorPlay,
  Pencil,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { MANIFEST_FILE } from '@screenflow/project-format';
import { indexFolderFiles, videoFileAsProject } from '@/lib/import-project';
import {
  clearBridgeGrant,
  fetchFromBridge,
  takeBridgeGrant,
  type BridgeGrant,
} from '@/lib/storage/bridge-client';
import type { ExportRecord, ProjectRecord } from '@/lib/storage/db';
import {
  opfsSupported,
  requestPersistence,
  storageEstimate,
  type StorageEstimate,
} from '@/lib/storage/opfs';
import {
  deleteProject,
  duplicateProject,
  importProject,
  listAllExports,
  listProjects,
  renameProject,
  type ImportProgress,
} from '@/lib/storage/projects';
import { backfillThumbnail } from '@/lib/storage/thumbnail';
import { timeAgo } from '@/lib/time-ago';
import { AgentCard } from '../agent/AgentCard';
import { AgentPill } from '../agent/AgentPill';
import { confirmDialog } from '../Dialog';
import { Button, formatTime } from '../ui';

const VIDEO_NAME = /\.(mp4|m4v|mov|webm|mkv)$/i;

function Thumb({ blob }: { blob: Blob | null }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url ? (
    <img src={url} alt="" className="h-full w-full object-cover" />
  ) : (
    <FileVideo className="h-6 w-6 text-fg-subtle" />
  );
}

/** Files of a drop: plain files, or the top-level files of one dropped folder. */
async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  type Entry = {
    isFile: boolean;
    isDirectory: boolean;
    file(cb: (f: File) => void, err: () => void): void;
    createReader(): { readEntries(cb: (e: Entry[]) => void, err: () => void): void };
  };
  const entries = Array.from(dt.items)
    .map((i) => (i as unknown as { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.())
    .filter((e): e is Entry => !!e);
  const dir = entries.find((e) => e.isDirectory);
  if (!dir) return Array.from(dt.files);
  const children = await new Promise<Entry[]>((resolve) => {
    const reader = dir.createReader();
    const all: Entry[] = [];
    const next = () =>
      reader.readEntries(
        (batch) => {
          if (!batch.length) return resolve(all);
          all.push(...batch);
          next();
        },
        () => resolve(all),
      );
    next();
  });
  const files = await Promise.all(
    children
      .filter((e) => e.isFile)
      .map((e) => new Promise<File | null>((res) => e.file(res, () => res(null)))),
  );
  return files.filter((f): f is File => !!f);
}

export function Dashboard({ suggestedProject }: { suggestedProject: string | null }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const [projects, setProjects] = useState<ProjectRecord[] | null>(null);
  const [exportsList, setExports] = useState<ExportRecord[]>([]);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storage, setStorage] = useState<StorageEstimate | null>(null);
  const [supported, setSupported] = useState(true);
  const [grant, setGrant] = useState<BridgeGrant | null>(null);
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const refresh = useCallback(async () => {
    const list = await listProjects();
    setProjects(list);
    setExports((await listAllExports()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    setStorage(await storageEstimate());
    // Imported videos and tours come without a thumbnail: make one, quietly.
    for (const p of list) {
      if (p.thumbnail) continue;
      const thumbnail = await backfillThumbnail(p).catch(() => null);
      if (thumbnail)
        setProjects((cur) => cur?.map((x) => (x.id === p.id ? { ...x, thumbnail } : x)) ?? cur);
    }
  }, []);

  useEffect(() => {
    inputRef.current?.setAttribute('webkitdirectory', '');
    setSupported(opfsSupported());
    const initial = takeBridgeGrant();
    if (initial) setGrant(initial);
    void refresh();
    // A reused tab receives new grants as same-document fragment navigations.
    const onHash = () => {
      const g = takeBridgeGrant();
      if (g) {
        setError(null);
        setGrant(g);
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [refresh]);

  const importVideo = async (f: File) => {
    setError(null);
    try {
      await requestPersistence();
      setProgress({ phase: 'validating', fraction: 0, file: f.name } as ImportProgress);
      const rec = await importProject(await videoFileAsProject(f), setProgress);
      setProgress(null);
      router.push(`/editor/${rec.id}`);
    } catch (e) {
      setProgress(null);
      setError((e as Error).message);
    }
  };

  const importFolder = async (files: File[]) => {
    setError(null);
    try {
      await requestPersistence();
      const rec = await importProject(indexFolderFiles(files), setProgress);
      setProgress(null);
      router.push(`/editor/${rec.id}`);
    } catch (e) {
      setProgress(null);
      setError((e as Error).message);
    }
  };

  const onVideo = async (list: FileList | null) => {
    const f = list?.[0];
    if (f) await importVideo(f);
    if (videoRef.current) videoRef.current.value = '';
  };

  const onFiles = async (list: FileList | null) => {
    if (list?.length) await importFolder(Array.from(list));
    if (inputRef.current) inputRef.current.value = '';
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (progress) return;
    const files = await filesFromDrop(e.dataTransfer);
    if (files.some((f) => f.name === MANIFEST_FILE)) return importFolder(files);
    const video = files.find((f) => f.type.startsWith('video/') || VIDEO_NAME.test(f.name));
    if (video) return importVideo(video);
    setError('Drop a video file (MP4, MOV, WebM, MKV) or a recording folder.');
  };

  const importFromDesktop = async () => {
    if (!grant) return;
    setError(null);
    try {
      await requestPersistence();
      setProgress({ phase: 'validating', fraction: 0 });
      const files = await fetchFromBridge(grant, (file, fraction) =>
        setProgress({ phase: 'copying', file: `${file} from desktop app`, fraction }),
      );
      const rec = await importProject(files, setProgress);
      setProgress(null);
      clearBridgeGrant();
      setGrant(null);
      router.push(`/editor/${rec.id}`);
    } catch (e) {
      setProgress(null);
      setError((e as Error).message);
    }
  };

  const commitRename = async (p: ProjectRecord, name: string) => {
    setRenaming(null);
    if (name.trim() && name.trim() !== p.name) {
      await renameProject(p.id, name);
      await refresh();
    }
  };

  const onDelete = async (p: ProjectRecord) => {
    const ok = await confirmDialog({
      title: `Delete “${p.name}”?`,
      message:
        'This removes the copy of the media and all edits stored in this browser.\nThe original files on your disk are not touched.',
      confirmLabel: 'Delete project',
      danger: true,
    });
    if (!ok) return;
    await deleteProject(p.id);
    await refresh();
  };

  const shown = (projects ?? []).filter((p) =>
    p.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const busy = !!progress;

  return (
    <div
      className="relative min-h-screen"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => void onDrop(e)}
      data-testid="dashboard"
    >
      {dragging && (
        <div className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent/10 backdrop-blur-sm">
          <div className="flex items-center gap-3 text-lg font-medium">
            <Upload className="h-6 w-6 text-accent" /> Drop to start a new project
          </div>
        </div>
      )}

      <div className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-8">
        <header className="flex flex-wrap items-center gap-3">
          <div className="h-7 w-7 rounded-lg bg-gradient-to-br from-accent to-[#d16bf2]" />
          <h1 className="text-lg font-semibold tracking-tight">ScreenFlow Studio</h1>
          <div className="flex-1" />
          <AgentPill title="Agent connection for this browser — see “Let an agent build it” below" />
          {storage && (
            <span
              className="flex items-center gap-1.5 text-xs text-fg-subtle"
              title={
                storage.persisted
                  ? 'Projects are kept until you delete them'
                  : 'The browser may clear projects if the disk runs low. Your original files on disk are never touched.'
              }
            >
              <HardDrive className="h-3.5 w-3.5" />
              {(storage.usage / 1e6).toFixed(0)} MB of {(storage.quota / 1e9).toFixed(1)} GB
            </span>
          )}
        </header>

        {grant && (
          <section
            className="flex flex-wrap items-center gap-3 rounded-[var(--radius-panel)] border border-accent/40 bg-accent/10 p-4"
            data-testid="bridge-card"
          >
            <div className="min-w-0 flex-1 text-sm">
              <div className="font-semibold">Import from the desktop app</div>
              <div className="text-xs text-fg-muted">
                The recorder offered <code className="text-fg">{grant.projectId}</code> over a
                local, token-protected connection (127.0.0.1). Nothing goes over the internet.
              </div>
            </div>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void importFromDesktop()}
              data-testid="bridge-import"
            >
              Import now
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                clearBridgeGrant();
                setGrant(null);
              }}
            >
              Dismiss
            </Button>
          </section>
        )}

        <section>
          <h2 className="mb-1 text-2xl font-semibold tracking-tight">Make a video</h2>
          <p className="mb-4 text-sm text-fg-muted">
            Start from footage you have, or let an agent do the whole thing. You can also drop a
            video or a recording folder anywhere on this page.
          </p>
          <div className="grid gap-4 md:grid-cols-3">
            <div className="flex flex-col rounded-[var(--radius-panel)] border border-accent/30 bg-gradient-to-br from-[#2a1f5c] via-[#16132a] to-[#0d0d12] p-5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Film className="h-4 w-4 text-accent" /> Start from a video
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-fg-muted">
                Any phone, camera or screen video: talking head, tutorial, vlog, demo. MP4, MOV,
                WebM or MKV.
              </p>
              <div className="mt-4 flex-1" />
              <label
                className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-fg hover:bg-accent-strong ${busy ? 'pointer-events-none opacity-50' : ''}`}
              >
                <Film className="h-4 w-4" /> Choose a video
                <input
                  ref={videoRef}
                  type="file"
                  accept="video/*,.mp4,.mov,.m4v,.webm,.mkv"
                  className="sr-only"
                  data-testid="video-input"
                  onChange={(e) => void onVideo(e.target.files)}
                />
              </label>
            </div>

            <div className="flex flex-col rounded-[var(--radius-panel)] border border-border bg-surface p-5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <MonitorPlay className="h-4 w-4 text-accent" /> Start from a recording
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-fg-muted">
                A folder saved by the desktop recorder or a scripted tour. Its click data gives you
                automatic zooms, click ripples and a smooth cursor.
                {suggestedProject && (
                  <>
                    {' '}
                    The recorder just saved <code className="text-fg">{suggestedProject}</code>.
                  </>
                )}
              </p>
              <div className="mt-4 flex-1" />
              <label
                className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-medium hover:bg-surface-3 ${busy ? 'pointer-events-none opacity-50' : ''}`}
              >
                <FolderOpen className="h-4 w-4" /> Choose folder
                <input
                  ref={inputRef}
                  type="file"
                  multiple
                  className="sr-only"
                  data-testid="folder-input"
                  onChange={(e) => void onFiles(e.target.files)}
                />
              </label>
              <p className="mt-2 text-[11px] text-fg-subtle">
                No recording yet? Run the recorder with{' '}
                <code className="text-fg-muted">pnpm dev:desktop</code>.
              </p>
            </div>

            <AgentCard />
          </div>

          {progress && (
            <div
              className="mt-4 rounded-lg border border-border bg-surface p-3 text-xs text-fg-muted"
              data-testid="import-progress"
            >
              {progress.phase === 'copying'
                ? `Copying ${progress.file} into local storage…`
                : progress.phase === 'validating'
                  ? 'Reading the video…'
                  : 'Saving…'}
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3">
                <div
                  className="h-full bg-accent transition-all"
                  style={{ width: `${Math.round(progress.fraction * 100)}%` }}
                />
              </div>
            </div>
          )}
          {error && (
            <div
              className="mt-4 rounded-lg border border-rec/30 bg-rec/10 p-3 text-sm text-rec"
              role="alert"
              data-testid="import-error"
            >
              {error}
            </div>
          )}
          {!supported && (
            <p className="mt-4 rounded-lg border border-warn/30 bg-warn/10 p-3 text-xs text-warn">
              This browser cannot store projects locally. Use a current Chrome or Edge to edit.
            </p>
          )}
          <p className="mt-3 flex items-center gap-1.5 text-xs text-fg-subtle">
            <ShieldCheck className="h-3.5 w-3.5" /> Your media stays on this computer, in this
            browser&apos;s private storage. Nothing is uploaded.
          </p>
        </section>

        <section>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h2 className="text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">
              Projects{projects?.length ? ` · ${projects.length}` : ''}
            </h2>
            <div className="flex-1" />
            {(projects?.length ?? 0) >= 4 && (
              <label className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-fg-muted focus-within:border-accent">
                <Search className="h-3.5 w-3.5" />
                <input
                  aria-label="Search projects"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search projects"
                  className="w-44 bg-transparent text-fg outline-none placeholder:text-fg-subtle"
                  data-testid="project-search"
                />
              </label>
            )}
          </div>
          {projects === null ? (
            <div className="text-sm text-fg-subtle">Loading…</div>
          ) : projects.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-10 text-center">
              <Upload className="mx-auto h-6 w-6 text-fg-subtle" />
              <div className="mt-2 text-sm font-medium">No projects yet</div>
              <div className="mt-1 text-xs text-fg-subtle">
                Drop a video here, choose one above, or ask your agent to make one.
              </div>
            </div>
          ) : shown.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-fg-subtle">
              No project matches “{query}”.
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="project-grid">
              {shown.map((p) => (
                <div
                  key={p.id}
                  className="group overflow-hidden rounded-xl border border-border bg-surface transition hover:border-accent/50 hover:shadow-[var(--shadow-panel)]"
                  data-testid="project-card"
                >
                  <Link
                    href={`/editor/${p.id}`}
                    className="relative flex aspect-video items-center justify-center overflow-hidden bg-surface-3"
                  >
                    <Thumb blob={p.thumbnail} />
                    <span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-white">
                      {formatTime(p.durationMs)}
                    </span>
                    <span className="absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
                      {p.edit.output.aspect === 'original' || p.edit.output.aspect === 'custom'
                        ? `${p.edit.output.width}×${p.edit.output.height}`
                        : p.edit.output.aspect}
                    </span>
                  </Link>
                  <div className="flex items-center gap-1 p-3">
                    <div className="min-w-0 flex-1">
                      {renaming === p.id ? (
                        <input
                          autoFocus
                          aria-label="Project name"
                          defaultValue={p.name}
                          onBlur={(e) => void commitRename(p, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                            if (e.key === 'Escape') setRenaming(null);
                          }}
                          className="w-full rounded-md border border-accent bg-surface-2 px-1.5 py-0.5 text-sm outline-none"
                        />
                      ) : (
                        <Link
                          href={`/editor/${p.id}`}
                          className="block truncate text-sm font-medium hover:text-accent"
                        >
                          {p.name}
                        </Link>
                      )}
                      <div className="truncate text-[11px] text-fg-subtle">
                        Edited {timeAgo(p.updatedAt)}
                        {p.events
                          ? ` · ${p.events.clicks.filter((c) => c.phase === 'down').length} clicks`
                          : ''}
                        {p.history.past.length ? ` · ${p.history.past.length} edits` : ''}
                      </div>
                    </div>
                    <div className="flex opacity-60 transition group-hover:opacity-100">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Rename"
                        title="Rename"
                        onClick={() => setRenaming(p.id)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Duplicate"
                        title="Duplicate"
                        onClick={async () => {
                          await duplicateProject(p.id);
                          await refresh();
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Delete"
                        title="Delete"
                        onClick={() => void onDelete(p)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {exportsList.length > 0 && (
          <section>
            <h2 className="mb-3 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">
              Exported videos · {exportsList.length}
            </h2>
            <div className="overflow-hidden rounded-xl border border-border bg-surface">
              {exportsList.slice(0, 20).map((e) => (
                <div
                  key={e.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2 text-xs last:border-b-0"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{e.fileName}</span>
                  <span className="text-fg-subtle">
                    {e.format.toUpperCase()} · {e.width}×{e.height} · {e.fps} fps ·{' '}
                    {formatTime(e.durationMs)} · {(e.bytes / 1e6).toFixed(1)} MB
                  </span>
                  <span
                    className={`flex items-center gap-1 ${e.validation.startsWith('passed') ? 'text-ok' : 'text-warn'}`}
                  >
                    {e.validation.startsWith('passed') && <Check className="h-3 w-3" />}
                    {e.validation}
                  </span>
                  <span className="text-fg-subtle">{timeAgo(e.createdAt)}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
