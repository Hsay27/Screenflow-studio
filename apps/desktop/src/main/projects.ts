import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MANIFEST_FILE, parseManifest, type ProjectManifest } from '@screenflow/project-format';
import type { ProjectSummary } from '@shared/ipc';
import { INPROGRESS_DIR, isSafeId, safeJoin } from './paths';

/** URL for a file inside a project, served by the restricted `sfmedia:` protocol. */
export function mediaUrl(projectId: string, file: string): string {
  return `sfmedia://project/${encodeURIComponent(projectId)}/${encodeURIComponent(file)}`;
}

export function summarize(projectId: string, m: ProjectManifest): ProjectSummary {
  const screen = m.tracks.find((t) => t.kind === 'screen');
  return {
    projectId,
    name: m.name,
    createdAt: m.createdAt,
    durationMs: m.recording.durationMs,
    width: m.source.captureSize.width,
    height: m.source.captureSize.height,
    status: m.recording.status,
    totalBytes: m.tracks.reduce((n, t) => n + t.bytes, 0),
    tracks: m.tracks.map((t) => t.kind),
    thumbnailUrl: m.files.thumbnail ? mediaUrl(projectId, m.files.thumbnail) : null,
    screenUrl: screen ? mediaUrl(projectId, screen.file) : null,
  };
}

export async function readProject(
  recordingsDir: string,
  projectId: string,
): Promise<ProjectManifest | null> {
  if (!isSafeId(projectId)) return null;
  const dir = safeJoin(recordingsDir, projectId);
  if (!dir) return null;
  try {
    const parsed = parseManifest(await readFile(join(dir, MANIFEST_FILE), 'utf8'));
    return parsed.ok ? parsed.value : null;
  } catch {
    return null;
  }
}

export async function listProjects(recordingsDir: string): Promise<ProjectSummary[]> {
  let entries: string[];
  try {
    entries = await readdir(recordingsDir);
  } catch {
    return [];
  }
  const out: ProjectSummary[] = [];
  for (const id of entries) {
    if (id === INPROGRESS_DIR || !isSafeId(id)) continue;
    try {
      if (!(await stat(join(recordingsDir, id))).isDirectory()) continue;
    } catch {
      continue;
    }
    const m = await readProject(recordingsDir, id);
    if (m) out.push(summarize(id, m));
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
