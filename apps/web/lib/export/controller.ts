'use client';
import { hasEmbeddedAudio } from '@screenflow/project-format';
/**
 * Export orchestration shared by the Export panel and the AI `render_video`
 * tool: codec planning, streaming-to-file when available, progress, cancel,
 * automatic validation and export history.
 */
import type { StreamTargetChunk } from 'mediabunny';
import { editor } from '../editor/state';
import { addExportRecord } from '../storage/projects';
import { createStore } from '../store';
import {
  exportVideo,
  planExport,
  type ExportFormat,
  type ExportProgress,
  type ExportQuality,
  type ExportResolution,
  type ExportResult,
} from './exporter';
import { validateExport, type ValidationReport } from './validate';

export interface ExportSettings {
  format: ExportFormat;
  resolution: ExportResolution;
  fps: 24 | 25 | 30 | 60;
  quality: ExportQuality;
  fileName: string;
}

export interface ExportState {
  running: boolean;
  progress: ExportProgress | null;
  result: (Omit<ExportResult, 'blob'> & { url: string | null; fileName: string }) | null;
  /** Where “Save to Movies” wrote the last export. */
  savedPath?: string | null;
  validation: ValidationReport | null;
  validating: boolean;
  error: string | null;
  lastBlob: Blob | null;
}

export const exportStore = createStore<ExportState>({
  running: false,
  progress: null,
  result: null,
  savedPath: null,
  validation: null,
  validating: false,
  error: null,
  lastBlob: null,
});

let abort: AbortController | null = null;

export function cancelExport(): void {
  abort?.abort();
}

function hasAudio(): boolean {
  const { project, edit } = editor.getState();
  if (!project || !edit) return false;
  const t = project.manifest.tracks;
  const mic =
    t.some((x) => x.kind === 'microphone') || hasEmbeddedAudio(t.find((x) => x.kind === 'screen'));
  return (
    (!!mic && !edit.audio.microphone.muted) ||
    (t.some((x) => x.kind === 'system-audio') && !edit.audio.systemAudio.muted) ||
    (!!edit.audio.music && !edit.audio.music.settings.muted) ||
    (!!edit.audio.voiceover && !edit.audio.voiceover.settings.muted) ||
    (edit.extras ?? []).some((x) => x.kind === 'video' && x.hasAudio && x.volume > 0)
  );
}

export async function describePlan(s: Omit<ExportSettings, 'fileName'>) {
  const { edit } = editor.getState();
  if (!edit) throw new Error('No project');
  return planExport(edit, s, hasAudio());
}

type SavePicker = (opts: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

/**
 * Run an export. `pickFile` uses the File System Access save dialog (user
 * gesture required) so large exports stream to disk with constant memory.
 */
export async function runExport(
  settings: ExportSettings,
  pickFile: boolean,
): Promise<ExportState['result']> {
  const { project, edit } = editor.getState();
  if (!project || !edit) throw new Error('No project open');
  if (exportStore.getState().running) throw new Error('An export is already running');
  const prev = exportStore.getState().result;
  if (prev?.url) URL.revokeObjectURL(prev.url);
  exportStore.setState({
    running: true,
    progress: null,
    result: null,
    savedPath: null,
    validation: null,
    error: null,
    lastBlob: null,
  });
  abort = new AbortController();

  const plan = await planExport(edit, settings, hasAudio());
  const ext = plan.container === 'mp4' ? 'mp4' : 'webm';
  const fileName = `${
    settings.fileName
      .replace(/\.(mp4|webm)$/i, '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 120) || 'export'
  }.${ext}`;

  let handle: FileSystemFileHandle | null = null;
  let writable: FileSystemWritableFileStream | null = null;
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (pickFile && picker) {
    try {
      handle = await picker({
        suggestedName: fileName,
        types: [{ description: ext.toUpperCase(), accept: { [plan.mimeType]: [`.${ext}`] } }],
      });
      writable = await handle.createWritable();
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') {
        exportStore.setState({ running: false });
        return null;
      }
      handle = null;
    }
  }

  try {
    const res = await exportVideo(project, edit, {
      ...settings,
      writable: writable ? (writable as unknown as WritableStream<StreamTargetChunk>) : undefined,
      signal: abort.signal,
      onProgress: (p) => exportStore.setState({ progress: p }),
    });
    // Mediabunny's StreamTarget closes the file stream itself when the output finalizes.
    const blob = res.blob ?? (handle ? await handle.getFile() : null);
    const bytes = blob?.size ?? res.bytes;
    // Playable URL for both paths (in-memory blob or the saved file).
    const url = blob ? URL.createObjectURL(blob) : null;
    const result = { ...res, blob: undefined, url, fileName, bytes } as unknown as NonNullable<
      ExportState['result']
    >;
    exportStore.setState({ running: false, result, lastBlob: blob, validating: !!blob });

    let validation: ValidationReport | null = null;
    if (blob) {
      validation = await validateExport(blob, project, edit, {
        width: res.width,
        height: res.height,
        durationMs: res.durationMs,
        fps: res.fps,
        hasAudio: !!res.audioCodec,
      });
      exportStore.setState({ validation, validating: false });
    }
    await addExportRecord({
      id: crypto.randomUUID(),
      projectId: project.id,
      fileName,
      createdAt: new Date().toISOString(),
      format: plan.container,
      width: res.width,
      height: res.height,
      fps: res.fps,
      durationMs: res.durationMs,
      bytes,
      validation: validation
        ? validation.ok
          ? 'passed'
          : `failed: ${validation.checks
              .filter((c) => !c.ok)
              .map((c) => c.name)
              .join(', ')}`
        : 'not validated',
    });
    return result;
  } catch (e) {
    // The stream is locked by Mediabunny's writer (released on cancel); abort only if possible.
    try {
      if (writable && !(writable as unknown as WritableStream).locked) await writable.abort();
    } catch {
      // already closed/aborted
    }
    const cancelled = (e as DOMException).name === 'AbortError';
    exportStore.setState({
      running: false,
      error: cancelled ? 'Export cancelled.' : (e as Error).message,
    });
    if (!cancelled) throw e;
    return null;
  } finally {
    abort = null;
  }
}

export function downloadResult(): void {
  const r = exportStore.getState().result;
  if (!r?.url) return;
  const a = document.createElement('a');
  a.href = r.url;
  a.download = r.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Share the last export with the OS share sheet (Web Share API), when supported. */
export async function shareResult(): Promise<'shared' | 'unsupported' | 'cancelled'> {
  const { result, lastBlob } = exportStore.getState();
  if (!result || !lastBlob) return 'unsupported';
  const file = new File([lastBlob], result.fileName, { type: lastBlob.type || 'video/mp4' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (!nav.share || !nav.canShare?.({ files: [file] })) return 'unsupported';
  try {
    await nav.share({ files: [file], title: result.fileName });
    return 'shared';
  } catch (e) {
    return (e as DOMException).name === 'AbortError' ? 'cancelled' : 'unsupported';
  }
}

/**
 * Save the last export with its real file name to ~/Movies/ScreenFlow Studio
 * (macOS) or %USERPROFILE%\Videos\ScreenFlow Studio (Windows).
 */
export async function saveResultToMovies(): Promise<string> {
  const { result, lastBlob } = exportStore.getState();
  if (!result || !lastBlob) throw new Error('Export a video first.');
  const res = await fetch(`/api/save-export?name=${encodeURIComponent(result.fileName)}`, {
    method: 'POST',
    body: lastBlob,
    headers: { 'content-type': lastBlob.type || 'video/mp4' },
  });
  const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
  if (!res.ok || !body.path) throw new Error(body.error ?? `Save failed (${res.status})`);
  exportStore.setState({ savedPath: body.path });
  return body.path;
}

export async function revealSaved(path: string): Promise<void> {
  await fetch('/api/reveal', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

export function openResultInTab(): void {
  const r = exportStore.getState().result;
  if (r?.url) window.open(r.url, '_blank', 'noopener');
}
