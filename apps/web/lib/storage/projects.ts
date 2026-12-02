/**
 * Project lifecycle in the browser: import a recorder folder, persist
 * metadata (IndexedDB) and media (OPFS), list/rename/duplicate/delete.
 */
import {
  createDefaultEdit,
  parseEdit,
  parseEvents,
  type ProjectEdit,
  type ProjectEventsV1,
} from '@screenflow/project-format';
import { normalizeClips, regenerateAutoZoom } from '@screenflow/edit-engine';
import { importProjectFiles } from '../import-project';
import { videoThumbnail } from './thumbnail';
import {
  dbAll,
  dbByIndex,
  dbDelete,
  dbGet,
  dbPut,
  type AssetRecord,
  type ExportRecord,
  type ProjectRecord,
} from './db';
import {
  deleteMediaFolder,
  opfsSupported,
  readMediaFile,
  storageEstimate,
  writeMediaFile,
} from './opfs';

export type ImportProgress = {
  phase: 'validating' | 'copying' | 'saving';
  file?: string;
  fraction: number;
};

function newId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
}

export function emptyAiMemory(): ProjectRecord['ai'] {
  return { instructions: [], preferences: {}, approvedPlans: [] };
}

/** Build the initial edit for a project: stored edit.json (migrated) or defaults + auto zoom. */
export function initialEdit(
  rawEdit: string | null,
  events: ProjectEventsV1 | null,
  durationMs: number,
  width: number,
  height: number,
  cursorHidden = false,
): ProjectEdit {
  let edit = createDefaultEdit(new Date(), durationMs);
  if (rawEdit) {
    const parsed = parseEdit(rawEdit);
    if (parsed.ok) edit = parsed.value;
  }
  edit = { ...edit, clips: normalizeClips(edit.clips, durationMs, edit.extras ?? []) };
  if (edit.zoom.segments.length === 0 && events) {
    edit = regenerateAutoZoom(edit, {
      durationMs,
      sourceWidth: width,
      sourceHeight: height,
      clicks: events.clicks,
      pointer: events.pointer,
    });
  }
  // No cursor in the video but pointer data recorded → draw a smooth cursor.
  if (!rawEdit && cursorHidden && events && events.pointer.length > 0)
    edit = {
      ...edit,
      cursor: { ...edit.cursor, render: { enabled: true, size: 1, style: 'arrow' } },
    };
  return edit;
}

export async function importProject(
  files: Map<string, File>,
  onProgress?: (p: ImportProgress) => void,
): Promise<ProjectRecord> {
  if (!opfsSupported()) {
    throw new Error(
      'This browser cannot store projects locally (Origin Private File System with writable files is required). Use a current Chrome or Edge.',
    );
  }
  onProgress?.({ phase: 'validating', fraction: 0 });
  const r = await importProjectFiles(files);
  if (!r.ok) throw new Error(r.error);
  const { manifest } = r.project;

  let events: ProjectEventsV1 | null = null;
  const eventsFile = manifest.files.events ? r.project.files.get(manifest.files.events) : undefined;
  if (eventsFile) {
    const parsed = parseEvents(await eventsFile.text());
    if (parsed.ok) events = parsed.value;
  }
  const editFile = manifest.files.edit ? r.project.files.get(manifest.files.edit) : undefined;
  const rawEdit = editFile ? await editFile.text() : null;

  // Quota check before copying media.
  const mediaFiles = manifest.tracks
    .map((t) => r.project.files.get(t.file))
    .filter((f): f is File => !!f);
  const total = mediaFiles.reduce((n, f) => n + f.size, 0);
  const est = await storageEstimate();
  if (est && est.quota - est.usage < total * 1.1) {
    throw new Error(
      `Not enough browser storage: need ${(total / 1e6).toFixed(0)} MB, ${((est.quota - est.usage) / 1e6).toFixed(0)} MB available.`,
    );
  }

  const id = newId();
  const mediaKey = `m_${id}`;
  let copied = 0;
  try {
    for (const t of manifest.tracks) {
      const f = r.project.files.get(t.file);
      if (!f) continue;
      onProgress?.({ phase: 'copying', file: t.file, fraction: total ? copied / total : 0 });
      await writeMediaFile(mediaKey, t.file, f, (b) =>
        onProgress?.({
          phase: 'copying',
          file: t.file,
          fraction: total ? (copied + b) / total : 0,
        }),
      );
      copied += f.size;
    }
  } catch (e) {
    await deleteMediaFolder(mediaKey);
    throw new Error(`Copying media failed: ${(e as Error).message}`);
  }

  onProgress?.({ phase: 'saving', fraction: 1 });
  const screen = manifest.tracks.find((t) => t.kind === 'screen')!;
  const durationMs = screen.durationMs || manifest.recording.durationMs;
  const thumbFile = manifest.files.thumbnail
    ? r.project.files.get(manifest.files.thumbnail)
    : undefined;
  const now = new Date().toISOString();
  const record: ProjectRecord = {
    id,
    name: manifest.name,
    createdAt: manifest.createdAt,
    updatedAt: now,
    mediaKey,
    manifest,
    events,
    edit: initialEdit(
      rawEdit,
      events,
      durationMs,
      manifest.source.captureSize.width,
      manifest.source.captureSize.height,
      manifest.cursor.capture === 'hidden',
    ),
    history: { past: [], future: [] },
    thumbnail: thumbFile
      ? new Blob([await thumbFile.arrayBuffer()], { type: thumbFile.type || 'image/webp' })
      : await videoThumbnail(r.project.files.get(screen.file)!, durationMs),
    durationMs,
    ai: emptyAiMemory(),
  };
  await dbPut('projects', record);
  return record;
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const all = await dbAll<ProjectRecord>('projects');
  return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const getProject = (id: string) => dbGet<ProjectRecord>('projects', id);

export async function saveProject(record: ProjectRecord): Promise<void> {
  await dbPut('projects', { ...record, updatedAt: new Date().toISOString() });
}

export async function renameProject(id: string, name: string): Promise<void> {
  const p = await getProject(id);
  if (!p) throw new Error('Project not found');
  await saveProject({ ...p, name: name.trim().slice(0, 200) || p.name });
}

/** Duplicate edit state; media is shared (reference-counted by mediaKey). */
export async function duplicateProject(id: string): Promise<ProjectRecord> {
  const p = await getProject(id);
  if (!p) throw new Error('Project not found');
  const copy: ProjectRecord = {
    ...structuredClone(p),
    id: newId(),
    name: `${p.name} (copy)`,
    createdAt: new Date().toISOString(),
    history: { past: [], future: [] },
    ai: emptyAiMemory(),
  };
  await saveProject(copy);
  return copy;
}

/** Delete a project. Media is only deleted when no other project uses it. */
export async function deleteProject(id: string): Promise<{ mediaDeleted: boolean }> {
  const p = await getProject(id);
  if (!p) return { mediaDeleted: false };
  await dbDelete('projects', id);
  const others = (await dbAll<ProjectRecord>('projects')).some((x) => x.mediaKey === p.mediaKey);
  if (!others) await deleteMediaFolder(p.mediaKey);
  for (const a of await dbByIndex<AssetRecord>('assets', 'projectId', id)) {
    await dbDelete('assets', a.id);
    await deleteMediaFolder(a.mediaKey);
  }
  return { mediaDeleted: !others };
}

export async function getMediaFile(project: ProjectRecord, file: string): Promise<File | null> {
  return readMediaFile(project.mediaKey, file);
}

/** Which manifest tracks are missing from local storage (e.g. storage was cleared). */
export async function missingMedia(project: ProjectRecord): Promise<string[]> {
  const missing: string[] = [];
  for (const t of project.manifest.tracks)
    if (!(await readMediaFile(project.mediaKey, t.file))) missing.push(t.file);
  return missing;
}

/** Re-attach media by selecting the original folder again. */
export async function relinkMedia(
  project: ProjectRecord,
  files: Map<string, File>,
): Promise<string[]> {
  const restored: string[] = [];
  for (const t of project.manifest.tracks) {
    const f = files.get(t.file);
    if (f && f.size === t.bytes) {
      await writeMediaFile(project.mediaKey, t.file, f);
      restored.push(t.file);
    }
  }
  return restored;
}

// ------------------------------------------------------------------ assets (music, background images)

export async function addAsset(
  projectId: string,
  file: File,
  kind: AssetRecord['kind'],
): Promise<AssetRecord> {
  const id = newId();
  const ext =
    (file.name.split('.').pop() ?? 'bin').replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'bin';
  const rec: AssetRecord = {
    id,
    projectId,
    name: file.name.slice(0, 200),
    type: file.type,
    kind,
    bytes: file.size,
    mediaKey: `a_${id}`,
    file: `asset.${ext}`,
  };
  await writeMediaFile(rec.mediaKey, rec.file, file);
  await dbPut('assets', rec);
  return rec;
}

export async function getAsset(id: string): Promise<{ record: AssetRecord; file: File } | null> {
  const rec = await dbGet<AssetRecord>('assets', id);
  if (!rec) return null;
  const file = await readMediaFile(rec.mediaKey, rec.file);
  return file ? { record: rec, file } : null;
}

export const listAssets = (projectId: string) =>
  dbByIndex<AssetRecord>('assets', 'projectId', projectId);

// ------------------------------------------------------------------ export history

export const addExportRecord = (r: ExportRecord) => dbPut('exports', r);
export const listExports = (projectId: string) =>
  dbByIndex<ExportRecord>('exports', 'projectId', projectId);
export const listAllExports = () => dbAll<ExportRecord>('exports');
