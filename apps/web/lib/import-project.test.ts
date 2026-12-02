import { describe, expect, it } from 'vitest';
import { importProjectFiles, indexFolderFiles } from './import-project';

const manifest = {
  format: 'screenflow-project',
  schemaVersion: 1,
  id: '0b6f3f3e-6a4b-4c43-9a43-3f2a1c9d2e10',
  name: 'Demo',
  createdAt: '2026-11-04T10:00:00.000Z',
  app: { name: 'rec', version: '0.1.0', platform: 'darwin' },
  recording: {
    status: 'complete',
    startedAt: '2026-11-04T10:00:00.000Z',
    endedAt: '2026-11-04T10:01:00.000Z',
    durationMs: 60000,
    pauses: [],
  },
  source: {
    kind: 'screen',
    captureSourceId: 'screen:1:0',
    name: 'Display',
    display: null,
    captureSize: { width: 1920, height: 1080 },
  },
  tracks: [
    {
      id: 'screen',
      kind: 'screen',
      file: 'screen.webm',
      mimeType: 'video/webm',
      offsetMs: 0,
      durationMs: 60000,
      bytes: 3,
    },
    {
      id: 'microphone',
      kind: 'microphone',
      file: 'microphone.webm',
      mimeType: 'audio/webm',
      offsetMs: 0,
      durationMs: 60000,
      bytes: 3,
    },
  ],
  sync: { clock: 'performance-now', originMs: 0 },
  cursor: { capture: 'baked-in', coordinateSpace: 'normalized-capture' },
  inputTracking: { enabled: false },
  capabilities: { autoZoom: 'unavailable', systemAudio: false },
  files: { thumbnail: null, events: null, edit: null },
};

const file = (name: string, content: string) => new File([content], name);

describe('importProjectFiles', () => {
  it('imports a valid folder and reports missing optional media', async () => {
    const files = new Map([
      ['project.json', file('project.json', JSON.stringify(manifest))],
      ['screen.webm', file('screen.webm', 'abc')],
    ]);
    const r = await importProjectFiles(files);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.project.missing).toEqual(['microphone.webm']);
      expect([...r.project.files.keys()]).toEqual(['screen.webm']);
    }
  });

  it('fails without project.json, with corrupt JSON, or without the screen file', async () => {
    expect((await importProjectFiles(new Map())).ok).toBe(false);
    expect(
      (await importProjectFiles(new Map([['project.json', file('project.json', '{oops')]]))).ok,
    ).toBe(false);
    expect(
      (
        await importProjectFiles(
          new Map([['project.json', file('project.json', JSON.stringify(manifest))]]),
        )
      ).ok,
    ).toBe(false);
  });

  it('indexes only top-level files of the selected folder', () => {
    const a = file('screen.webm', 'x');
    Object.defineProperty(a, 'webkitRelativePath', { value: 'rec/screen.webm' });
    const b = file('screen.webm', 'y');
    Object.defineProperty(b, 'webkitRelativePath', { value: 'rec/nested/screen.webm' });
    const idx = indexFolderFiles([a, b]);
    expect(idx.size).toBe(1);
    expect(idx.get('screen.webm')).toBe(a);
  });
});
