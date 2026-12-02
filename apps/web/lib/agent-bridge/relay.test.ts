import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACK_TIMEOUT_MS,
  ackCall,
  attachEditor,
  callEditor,
  completeCall,
  detachEditor,
  grantFile,
  relay,
  serverAutopilot,
  takeGrant,
  updateEditorState,
} from './relay';

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sf-relay-'));
  await writeFile(join(dir, 'clip.mp4'), Buffer.alloc(2048));
  await writeFile(join(dir, 'notes.txt'), 'secret');
  await mkdir(join(dir, 'folder.mp4'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  relay().grants.clear();
});

describe('file grants', () => {
  it('grants an existing media file and resolves it by id', async () => {
    const { id, grant } = await grantFile(join(dir, 'clip.mp4'));
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(grant).toMatchObject({ name: 'clip.mp4', bytes: 2048 });
    expect(takeGrant(id)?.path).toBe(join(dir, 'clip.mp4'));
  });

  it('refuses relative paths, other file types, folders and missing files', async () => {
    await expect(grantFile('clip.mp4')).rejects.toThrow('absolute');
    await expect(grantFile(join(dir, 'notes.txt'))).rejects.toThrow('cannot be imported');
    await expect(grantFile('/etc/hosts')).rejects.toThrow('cannot be imported');
    await expect(grantFile(join(dir, 'folder.mp4'))).rejects.toThrow('Not a file');
    await expect(grantFile(join(dir, 'missing.mov'))).rejects.toThrow('Not a file');
  });

  it('rejects unknown or malformed ids and expires grants after 10 minutes', async () => {
    expect(takeGrant(null)).toBeNull();
    expect(takeGrant('../../etc/passwd')).toBeNull();
    expect(takeGrant('0'.repeat(32))).toBeNull();
    vi.useFakeTimers({ now: Date.now() });
    const { id } = await grantFile(join(dir, 'clip.mp4'));
    vi.advanceTimersByTime(9 * 60_000);
    expect(takeGrant(id)).not.toBeNull();
    vi.advanceTimersByTime(2 * 60_000);
    expect(takeGrant(id)).toBeNull();
  });
});

describe('editor page state', () => {
  it('only the connected tab can report its page, project and control mode', () => {
    const conn = {
      id: 'a'.repeat(16),
      project: null,
      projectId: null,
      page: 'dashboard' as const,
      autopilot: false,
      send: () => undefined,
    };
    attachEditor(conn);
    const next = { page: 'editor' as const, projectId: 'p1', project: 'Demo', autopilot: true };
    expect(updateEditorState('b'.repeat(16), next)).toBe(false);
    expect(relay().editor?.projectId).toBeNull();
    expect(updateEditorState(conn.id, next)).toBe(true);
    expect(relay().editor).toMatchObject(next);
    detachEditor(conn.id);
    expect(updateEditorState(conn.id, next)).toBe(false);
  });

  it('server-wide full control is opt-in through SCREENFLOW_AUTOPILOT', () => {
    vi.stubEnv('SCREENFLOW_AUTOPILOT', '');
    expect(serverAutopilot()).toBe(false);
    vi.stubEnv('SCREENFLOW_AUTOPILOT', '0');
    expect(serverAutopilot()).toBe(false);
    vi.stubEnv('SCREENFLOW_AUTOPILOT', '1');
    expect(serverAutopilot()).toBe(true);
  });
});

describe('calls to the tab', () => {
  const connect = () => {
    const sent: { id: string; name: string }[] = [];
    attachEditor({
      id: 'c'.repeat(16),
      project: null,
      projectId: null,
      page: 'dashboard',
      autopilot: false,
      send: (event, data) => {
        if (event === 'call') sent.push(data as { id: string; name: string });
      },
    });
    return sent;
  };

  it('fails fast when the tab never confirms it got the call (frozen or stale tab)', async () => {
    vi.useFakeTimers();
    const sent = connect();
    const result = callEditor('get_project_info', {});
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS + 10);
    const r = await result;
    expect(r.isError).toBe(true);
    expect(String(r.content)).toContain('Reload that tab');
    expect(relay().pending.size).toBe(0);
    detachEditor('c'.repeat(16));
  });

  it('waits as long as needed once the tab confirmed the call', async () => {
    vi.useFakeTimers();
    const sent = connect();
    const result = callEditor('render_video', {});
    const id = sent[0]!.id;
    expect(ackCall(id)).toBe(true);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS * 20); // a long export
    expect(relay().pending.size).toBe(1);
    expect(completeCall(id, 'done', false)).toBe(true);
    expect(await result).toEqual({ content: 'done', isError: false });
    expect(ackCall(id)).toBe(false);
    detachEditor('c'.repeat(16));
  });

  it('says so at once when no tab is connected', async () => {
    const r = await callEditor('get_project_info', {});
    expect(r.isError).toBe(true);
    expect(String(r.content)).toContain('No ScreenFlow tab is connected');
  });
});
