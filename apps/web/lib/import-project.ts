/**
 * Local project import: the user explicitly selects a recording folder; we
 * validate project.json with the shared schema and resolve the media files it
 * references. Nothing is uploaded — media stays as local File objects.
 */
import {
  MANIFEST_FILE,
  parseManifest,
  referencedFiles,
  type ProjectManifest,
} from '@screenflow/project-format';

export interface ImportedProject {
  manifest: ProjectManifest;
  /** Referenced files that were found, keyed by file name. */
  files: Map<string, File>;
  missing: string[];
  migratedFrom: number | null;
}

export type ImportResult = { ok: true; project: ImportedProject } | { ok: false; error: string };

/** Index selected files by their name within the selected folder (top level only). */
export function indexFolderFiles(files: Iterable<File>): Map<string, File> {
  const map = new Map<string, File>();
  for (const f of files) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const parts = rel.split('/');
    // webkitRelativePath = "<folder>/<file>"; ignore nested sub-folders.
    if (parts.length > 2) continue;
    map.set(parts.at(-1)!, f);
  }
  return map;
}

export async function importProjectFiles(files: Map<string, File>): Promise<ImportResult> {
  const manifestFile = files.get(MANIFEST_FILE);
  if (!manifestFile) {
    return {
      ok: false,
      error: `No ${MANIFEST_FILE} found. Select the recording folder created by the ScreenFlow Studio recorder.`,
    };
  }
  if (manifestFile.size > 2 * 1024 * 1024)
    return { ok: false, error: `${MANIFEST_FILE} is unexpectedly large.` };
  const parsed = parseManifest(await manifestFile.text());
  if (!parsed.ok) return { ok: false, error: `Invalid project: ${parsed.message}` };

  const found = new Map<string, File>();
  const missing: string[] = [];
  for (const name of referencedFiles(parsed.value)) {
    const f = files.get(name);
    if (f) found.set(name, f);
    else missing.push(name);
  }
  const screen = parsed.value.tracks.find((t) => t.kind === 'screen');
  if (!screen || !found.has(screen.file)) {
    return {
      ok: false,
      error: `The screen recording (${screen?.file ?? 'screen track'}) is missing from the selected folder.`,
    };
  }
  return {
    ok: true,
    project: { manifest: parsed.value, files: found, missing, migratedFrom: parsed.migratedFrom },
  };
}

// ---------------------------------------------------------------- plain videos

const VIDEO_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
};

/**
 * Turn any phone/camera/screen video (MP4, MOV, WebM…) into a project folder
 * in memory — a synthesized project.json plus the video — so it goes through
 * the same import path as recorder projects. No cursor/click data exists, so
 * click-based auto zoom is marked unavailable.
 */
export async function videoFileAsProject(file: File): Promise<Map<string, File>> {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  const mime = file.type || VIDEO_EXT[ext];
  if (!mime || !mime.startsWith('video/'))
    throw new Error('Choose a video file (MP4, MOV, WebM or MKV).');
  const { Input, BlobSource, ALL_FORMATS } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let width = 0;
  let height = 0;
  let durationMs = 0;
  let frameRate: number | undefined;
  let audio: { sampleRate?: number; channelCount?: number } | undefined;
  let codecs: string[] = [];
  try {
    const v = await input.getPrimaryVideoTrack();
    if (!v) throw new Error('This file has no video track.');
    width = v.displayWidth;
    height = v.displayHeight;
    durationMs = (await input.computeDuration()) * 1000;
    frameRate = (await v.computePacketStats(120).catch(() => null))?.averagePacketRate || undefined;
    const a = await input.getPrimaryAudioTrack();
    if (a) audio = { sampleRate: a.sampleRate, channelCount: a.numberOfChannels };
    codecs = [v.codec, a?.codec].filter((c): c is NonNullable<typeof c> => !!c);
  } catch (e) {
    throw new Error(`Could not read this video: ${(e as Error).message}`);
  } finally {
    input.dispose();
  }
  if (!(durationMs > 0)) throw new Error('Could not read the video duration.');
  const safeExt = VIDEO_EXT[ext] ? ext : 'mp4';
  const mediaName = `video.${safeExt}`;
  const now = new Date();
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Video';
  const manifest = {
    format: 'screenflow-project',
    schemaVersion: 1,
    id: crypto.randomUUID(),
    name,
    createdAt: now.toISOString(),
    app: { name: 'ScreenFlow Studio (video import)', version: '1', platform: 'web' },
    recording: {
      status: 'complete',
      startedAt: now.toISOString(),
      endedAt: new Date(now.getTime() + durationMs).toISOString(),
      durationMs,
      pauses: [],
    },
    source: {
      kind: 'window',
      captureSourceId: 'imported-video',
      name: file.name.slice(0, 200),
      display: null,
      captureSize: { width, height },
    },
    tracks: [
      {
        id: 'video',
        kind: 'screen',
        file: mediaName,
        mimeType: codecs.length ? `${mime};codecs=${codecs.join(',')}` : mime,
        offsetMs: 0,
        durationMs,
        bytes: file.size,
        video: { width, height, ...(frameRate ? { frameRate } : {}) },
        ...(audio ? { audio } : {}),
      },
    ],
    sync: { clock: 'performance-now', originMs: 0 },
    cursor: { capture: 'unknown', coordinateSpace: 'normalized-capture' },
    inputTracking: { enabled: false, reason: 'Imported video: no cursor or click data.' },
    capabilities: {
      autoZoom: 'unavailable',
      autoZoomReason:
        'Imported video has no click data — use manual zooms or a creator style’s punch-ins.',
      systemAudio: false,
    },
    files: { thumbnail: null, events: null, edit: null },
  };
  return new Map([
    [
      MANIFEST_FILE,
      new File([JSON.stringify(manifest)], MANIFEST_FILE, { type: 'application/json' }),
    ],
    [mediaName, file],
  ]);
}
