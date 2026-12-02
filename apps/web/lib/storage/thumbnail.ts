'use client';
/**
 * Project thumbnails for media that came without one (imported videos and
 * scripted tours): one early frame of the main video, stored with the
 * project record. Recorder projects already ship a thumbnail.
 */
import { extractFrames } from '../analysis/media-analysis';
import { dbPut, type ProjectRecord } from './db';
import { readMediaFile } from './opfs';

/** A small JPEG of an early frame, or null when the file cannot be decoded. */
export async function videoThumbnail(file: Blob, durationMs: number): Promise<Blob | null> {
  try {
    // Skip the very first frame: it is often black or a loading state.
    const at = Math.min(1500, Math.max(0, durationMs * 0.1));
    const [frame] = await extractFrames(file, [at], 480, 0.7);
    if (!frame) return null;
    return await (await fetch(frame.dataUrl)).blob();
  } catch {
    return null;
  }
}

/**
 * Give an existing project a thumbnail if it has none. Saved without touching
 * `updatedAt`, so the project list keeps its order.
 */
export async function backfillThumbnail(project: ProjectRecord): Promise<Blob | null> {
  if (project.thumbnail) return project.thumbnail;
  const screen = project.manifest.tracks.find((t) => t.kind === 'screen');
  const file = screen ? await readMediaFile(project.mediaKey, screen.file) : null;
  if (!file) return null;
  const thumbnail = await videoThumbnail(file, project.durationMs);
  if (thumbnail) await dbPut('projects', { ...project, thumbnail });
  return thumbnail;
}
