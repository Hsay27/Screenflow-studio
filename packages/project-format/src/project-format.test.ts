import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ProjectFileNameSchema,
  createDefaultEdit,
  parseEdit,
  parseEvents,
  parseManifest,
  parseVersioned,
  referencedFiles,
  type ProjectManifest,
} from './index';

function sampleManifest(overrides: Partial<ProjectManifest> = {}): ProjectManifest {
  return {
    format: 'screenflow-project',
    schemaVersion: 1,
    id: '0b6f3f3e-6a4b-4c43-9a43-3f2a1c9d2e10',
    name: 'Demo',
    createdAt: '2026-11-04T10:00:00.000Z',
    app: { name: 'ScreenFlow Studio', version: '0.1.0', platform: 'darwin', arch: 'arm64' },
    recording: {
      status: 'complete',
      startedAt: '2026-11-04T10:00:00.000Z',
      endedAt: '2026-11-04T10:01:02.000Z',
      durationMs: 60000,
      pauses: [{ atMs: 30000, wallDurationMs: 2000 }],
      stopReason: 'user',
    },
    source: {
      kind: 'screen',
      captureSourceId: 'screen:1:0',
      name: 'Built-in Display',
      display: {
        id: '1',
        bounds: { x: 0, y: 0, width: 1512, height: 982 },
        scaleFactor: 2,
        rotation: 0,
        physicalSize: { width: 3024, height: 1964 },
        isPrimary: true,
      },
      captureSize: { width: 1662, height: 1080 },
    },
    tracks: [
      {
        id: 'screen',
        kind: 'screen',
        file: 'screen.webm',
        mimeType: 'video/webm;codecs=vp9,opus',
        offsetMs: 0,
        durationMs: 60000,
        bytes: 1234,
        video: { width: 1662, height: 1080, frameRate: 30 },
      },
    ],
    sync: { clock: 'performance-now', originMs: 12345.6 },
    cursor: { capture: 'baked-in', coordinateSpace: 'normalized-capture' },
    inputTracking: { enabled: false, reason: 'not-implemented' },
    capabilities: {
      autoZoom: 'unavailable',
      autoZoomReason: 'no input metadata',
      systemAudio: false,
    },
    files: { thumbnail: 'thumbnail.webp', events: null, edit: 'edit.json' },
    ...overrides,
  };
}

describe('manifest', () => {
  it('accepts a valid manifest (object and JSON string)', () => {
    const m = sampleManifest();
    expect(parseManifest(m)).toMatchObject({ ok: true, migratedFrom: null });
    expect(parseManifest(JSON.stringify(m)).ok).toBe(true);
  });

  it('rejects corrupted JSON', () => {
    expect(parseManifest('{"schemaVersion": 1,')).toMatchObject({
      ok: false,
      error: 'invalid-json',
    });
  });

  it('rejects non-objects and missing versions', () => {
    expect(parseManifest('[]')).toMatchObject({ ok: false, error: 'not-an-object' });
    expect(parseManifest({ format: 'screenflow-project' })).toMatchObject({
      ok: false,
      error: 'invalid',
    });
  });

  it('rejects future schema versions', () => {
    expect(parseManifest({ ...sampleManifest(), schemaVersion: 99 })).toMatchObject({
      ok: false,
      error: 'unsupported-version',
    });
  });

  it('rejects path traversal in media file references', () => {
    const m = sampleManifest();
    m.tracks[0]!.file = '../../etc/passwd';
    expect(parseManifest(m).ok).toBe(false);
    expect(ProjectFileNameSchema.safeParse('sub/dir.webm').success).toBe(false);
    expect(ProjectFileNameSchema.safeParse('screen.webm').success).toBe(true);
  });

  it('requires at least one track', () => {
    expect(parseManifest(sampleManifest({ tracks: [] })).ok).toBe(false);
  });

  it('lists referenced files', () => {
    expect(referencedFiles(sampleManifest())).toEqual([
      'screen.webm',
      'thumbnail.webp',
      'edit.json',
    ]);
  });
});

describe('migrations', () => {
  const schema = z.object({
    schemaVersion: z.literal(3),
    title: z.string(),
    tags: z.array(z.string()),
  });
  const plan = {
    latestVersion: 3,
    schema,
    migrations: {
      1: (d: Record<string, unknown>) => ({ ...d, title: d.name, name: undefined }),
      2: (d: Record<string, unknown>) => ({ ...d, tags: [] }),
    },
  };

  it('runs migrations in order', () => {
    const r = parseVersioned({ schemaVersion: 1, name: 'x' }, plan);
    expect(r).toEqual({
      ok: true,
      value: { schemaVersion: 3, title: 'x', tags: [] },
      migratedFrom: 1,
    });
  });

  it('fails when a migration step is missing', () => {
    expect(parseVersioned({ schemaVersion: 0 }, plan)).toMatchObject({
      ok: false,
      error: 'unsupported-version',
    });
  });
});

describe('events and edit', () => {
  it('validates events', () => {
    const events = {
      schemaVersion: 1,
      pointer: [
        [0, 0.5, 0.5],
        [16, 0.51, 0.5],
      ],
      clicks: [{ t: 10, x: 0.5, y: 0.5, button: 'left', phase: 'down', clickCount: 1 }],
      scroll: [],
      geometry: [],
    };
    expect(parseEvents(events).ok).toBe(true);
    expect(
      parseEvents({
        ...events,
        clicks: [{ t: -1, x: 0, y: 0, button: 'left', phase: 'down', clickCount: 1 }],
      }).ok,
    ).toBe(false);
  });

  it('creates a valid default edit', () => {
    expect(parseEdit(createDefaultEdit()).ok).toBe(true);
    expect(parseEdit(createDefaultEdit(new Date(), 5000))).toMatchObject({
      ok: true,
      value: { clips: [{ start: 0, end: 5000 }] },
    });
    const bad = createDefaultEdit();
    bad.clips = [{ id: 'c', start: 5, end: 1 }];
    expect(parseEdit(bad).ok).toBe(false);
  });

  it('migrates edit v1 → v2', () => {
    const v1 = {
      schemaVersion: 1,
      updatedAt: '2026-11-04T10:00:00.000Z',
      trim: { startMs: 1000, endMs: 5000 },
      autoZoom: { enabled: false },
    };
    const r = parseEdit(v1);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.migratedFrom).toBe(1);
      expect(r.value.clips).toEqual([{ id: 'clip-1', start: 1000, end: 5000 }]);
      expect(r.value.zoom.autoEnabled).toBe(false);
    }
  });
});
