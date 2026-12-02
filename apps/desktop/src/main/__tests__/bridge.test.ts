import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectManifest } from '@screenflow/project-format';
import { LocalBridge, buildEditorUrl, originOf } from '../bridge';

const EDITOR = 'http://localhost:3000';
const PROJECT = '2026-11-04_10-00-00_abc123';
const OTHER = '2026-11-04_11-00-00_def456';

function manifest(): ProjectManifest {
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
      pauses: [],
      stopReason: 'user',
    },
    source: {
      kind: 'screen',
      captureSourceId: 'screen:1:0',
      name: 'Built-in Display',
      display: null,
      captureSize: { width: 1662, height: 1080 },
    },
    tracks: [
      {
        id: 'screen',
        kind: 'screen',
        file: 'screen.webm',
        mimeType: 'video/webm;codecs=vp9',
        offsetMs: 0,
        durationMs: 60000,
        bytes: 4096,
        video: { width: 1662, height: 1080, frameRate: 30 },
      },
    ],
    sync: { clock: 'performance-now', originMs: 1 },
    cursor: { capture: 'baked-in', coordinateSpace: 'normalized-capture' },
    inputTracking: { enabled: false, reason: 'disabled' },
    capabilities: { autoZoom: 'unavailable', autoZoomReason: 'no input', systemAudio: false },
    files: { thumbnail: 'thumbnail.webp', events: null, edit: null },
  } as ProjectManifest;
}

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function send(
  port: number,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; host?: string | null } = {},
): Promise<Res> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.host !== null) headers.host = opts.host ?? `127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers, setHost: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('LocalBridge', () => {
  let root: string;
  let clock: number;
  let bridge: LocalBridge;
  let screenBytes: Buffer;
  let manifestText: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sf-bridge-'));
    clock = 1_000_000;
    screenBytes = randomBytes(4096);
    manifestText = JSON.stringify(manifest(), null, 2);
    for (const id of [PROJECT, OTHER]) {
      await mkdir(join(root, id));
      await writeFile(join(root, id, 'project.json'), manifestText);
      await writeFile(join(root, id, 'screen.webm'), screenBytes);
      await writeFile(join(root, id, 'thumbnail.webp'), Buffer.from('RIFFxxxxWEBP'));
      await writeFile(join(root, id, 'secret.txt'), 'not referenced');
    }
    await writeFile(join(root, 'outside.txt'), 'outside the project');
    bridge = new LocalBridge({
      recordingsDir: () => root,
      editorUrl: () => EDITOR,
      now: () => clock,
    });
  });

  afterEach(async () => {
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  });

  const auth = (token: string) => ({ authorization: `Bearer ${token}`, origin: EDITOR });

  it('binds to 127.0.0.1 on an OS-assigned port only on demand', async () => {
    expect(bridge.running).toBe(false);
    const g = await bridge.grant(PROJECT);
    expect(bridge.running).toBe(true);
    expect(g.port).toBeGreaterThan(0);
    expect(g.token).toMatch(/^[0-9a-f]{64}$/);
    expect(g.expiresAt).toBe(clock + 10 * 60_000);
    const g2 = await bridge.grant(PROJECT);
    expect(g2.port).toBe(g.port); // same server
    expect(g2.token).not.toBe(g.token);
  });

  it('serves the manifest and referenced file bytes with a valid token', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    const m = await send(port, `/v1/projects/${PROJECT}/manifest`, { headers: auth(token) });
    expect(m.status).toBe(200);
    expect(m.headers['content-type']).toBe('application/json');
    expect(m.body.toString('utf8')).toBe(manifestText);
    expect(m.headers['access-control-allow-origin']).toBe(EDITOR);
    expect(m.headers.vary).toBe('Origin');

    const f = await send(port, `/v1/projects/${PROJECT}/files/screen.webm`, {
      headers: auth(token),
    });
    expect(f.status).toBe(200);
    expect(f.headers['content-type']).toBe('video/webm');
    expect(f.headers['content-length']).toBe(String(screenBytes.length));
    expect(Buffer.compare(f.body, screenBytes)).toBe(0);

    const t = await send(port, `/v1/projects/${PROJECT}/files/thumbnail.webp`, {
      headers: auth(token),
    });
    expect(t.status).toBe(200);
    expect(t.headers['content-type']).toBe('image/webp');

    // Non-browser clients (no Origin) still need the token, and get no CORS headers.
    const noOrigin = await send(port, `/v1/projects/${PROJECT}/manifest`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(noOrigin.status).toBe(200);
    expect(noOrigin.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects missing, malformed, wrong and expired tokens with 401', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    const path = `/v1/projects/${PROJECT}/manifest`;
    expect((await send(port, path, { headers: { origin: EDITOR } })).status).toBe(401);
    expect(
      (await send(port, path, { headers: { origin: EDITOR, authorization: token } })).status,
    ).toBe(401);
    expect(
      (await send(port, path, { headers: { origin: EDITOR, authorization: `Basic ${token}` } }))
        .status,
    ).toBe(401);
    expect((await send(port, path, { headers: auth('a'.repeat(64)) })).status).toBe(401);
    expect((await send(port, path, { headers: auth(token.toUpperCase()) })).status).toBe(401);
    const unauth = await send(port, path, { headers: auth(token.slice(0, 63)) });
    expect(unauth.status).toBe(401);
    expect(unauth.headers['www-authenticate']).toBe('Bearer');
    // CORS headers are present so the editor can read the 401.
    expect(unauth.headers['access-control-allow-origin']).toBe(EDITOR);

    expect((await send(port, path, { headers: auth(token) })).status).toBe(200);
    clock += 10 * 60_000 + 1; // grant expired
    expect((await send(port, path, { headers: auth(token) })).status).toBe(401);
  });

  it('a token only grants access to its own project', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    expect(
      (await send(port, `/v1/projects/${OTHER}/manifest`, { headers: auth(token) })).status,
    ).toBe(401);
    expect(
      (await send(port, `/v1/projects/${OTHER}/files/screen.webm`, { headers: auth(token) }))
        .status,
    ).toBe(401);
    const other = await bridge.grant(OTHER);
    expect(
      (await send(port, `/v1/projects/${OTHER}/manifest`, { headers: auth(other.token) })).status,
    ).toBe(200);
    expect(
      (await send(port, `/v1/projects/${PROJECT}/manifest`, { headers: auth(other.token) })).status,
    ).toBe(401);
  });

  it('keeps only a few active grants', async () => {
    const first = await bridge.grant(PROJECT);
    for (let i = 0; i < 4; i++) await bridge.grant(PROJECT);
    const path = `/v1/projects/${PROJECT}/manifest`;
    expect((await send(first.port, path, { headers: auth(first.token) })).status).toBe(401);
  });

  it('refuses files not referenced by the manifest', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    for (const f of ['secret.txt', 'project.json', 'missing.webm']) {
      const r = await send(port, `/v1/projects/${PROJECT}/files/${f}`, { headers: auth(token) });
      expect(r.status, f).toBe(404);
    }
  });

  it('blocks path traversal (raw, encoded, double-encoded)', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    const paths = [
      `/v1/projects/${PROJECT}/files/../outside.txt`,
      `/v1/projects/${PROJECT}/files/..%2Foutside.txt`,
      `/v1/projects/${PROJECT}/files/..%2F..%2Fetc%2Fpasswd`,
      `/v1/projects/${PROJECT}/files/%2e%2e%2foutside.txt`,
      `/v1/projects/${PROJECT}/files/%252e%252e%252foutside.txt`,
      `/v1/projects/${PROJECT}/files/..%5Coutside.txt`,
      `/v1/projects/${PROJECT}/files/%2Fetc%2Fpasswd`,
      `/v1/projects/${PROJECT}/files/screen.webm%00`,
      `/v1/projects/${PROJECT}/files/%E0%A4%A`, // malformed escape
      `/v1/projects/..%2F${PROJECT}/manifest`,
      `/v1/projects/%2e%2e/manifest`,
      `/v1/projects/${PROJECT}%2F..%2F${OTHER}/manifest`,
      `/v1/projects/${PROJECT}/files/sub/screen.webm`,
      `/v1/projects/${PROJECT}/../${PROJECT}/manifest`,
      `/v1/projects/${PROJECT}/project.json`,
      `/`,
      `/v1/projects`,
    ];
    for (const p of paths) {
      const r = await send(port, p, { headers: auth(token) });
      expect(r.status, p).toBe(404);
      expect(r.body.toString()).not.toContain('outside the project');
    }
  });

  it('rejects unexpected Host headers (DNS rebinding)', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    const path = `/v1/projects/${PROJECT}/manifest`;
    for (const host of [
      'evil.example',
      `evil.example:${port}`,
      `127.0.0.1:${port + 1}`,
      '127.0.0.1',
      `127.0.0.1.nip.io:${port}`,
      `[::1]:${port}`,
    ]) {
      const r = await send(port, path, { headers: auth(token), host });
      expect(r.status, host).toBe(421);
    }
    // No Host at all: Node's parser already answers 400 (requireHostHeader).
    expect([400, 421]).toContain(
      (await send(port, path, { headers: auth(token), host: null })).status,
    );
    expect(
      (await send(port, path, { headers: auth(token), host: `localhost:${port}` })).status,
    ).toBe(200);
  });

  it('rejects foreign Origins with 403 and never sends a wildcard', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    const path = `/v1/projects/${PROJECT}/manifest`;
    for (const origin of [
      'https://evil.example',
      'http://localhost:3001',
      'http://127.0.0.1:3000',
      'null',
    ]) {
      const r = await send(port, path, {
        headers: { authorization: `Bearer ${token}`, origin },
      });
      expect(r.status, origin).toBe(403);
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('answers CORS preflight with exact headers', async () => {
    const { port } = await bridge.grant(PROJECT);
    const r = await send(port, `/v1/projects/${PROJECT}/files/screen.webm`, {
      method: 'OPTIONS',
      headers: {
        origin: EDITOR,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
        'access-control-request-private-network': 'true',
      },
    });
    expect(r.status).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe(EDITOR);
    expect(r.headers['access-control-allow-headers']).toBe('authorization');
    expect(r.headers['access-control-allow-methods']).toBe('GET, OPTIONS');
    expect(r.headers['access-control-allow-private-network']).toBe('true');
    expect(r.headers.vary).toBe('Origin');
    // Preflight from a foreign origin or for an unknown path.
    expect(
      (
        await send(port, `/v1/projects/${PROJECT}/manifest`, {
          method: 'OPTIONS',
          headers: { origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await send(port, '/anything', { method: 'OPTIONS', headers: { origin: EDITOR } })).status,
    ).toBe(404);
  });

  it('rejects other methods with 405', async () => {
    const { port, token } = await bridge.grant(PROJECT);
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
      const r = await send(port, `/v1/projects/${PROJECT}/manifest`, {
        method,
        headers: auth(token),
      });
      expect(r.status, method).toBe(405);
    }
  });

  it('shuts down after the idle timeout and invalidates grants', async () => {
    await bridge.stop();
    bridge = new LocalBridge({
      recordingsDir: () => root,
      editorUrl: () => EDITOR,
      idleMs: 150,
    });
    const { port, token } = await bridge.grant(PROJECT);
    await new Promise((r) => setTimeout(r, 100));
    // A request resets the idle timer.
    expect(
      (await send(port, `/v1/projects/${PROJECT}/manifest`, { headers: auth(token) })).status,
    ).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    expect(bridge.running).toBe(true);
    await new Promise((r) => setTimeout(r, 250));
    expect(bridge.running).toBe(false);
    await expect(send(port, `/v1/projects/${PROJECT}/manifest`)).rejects.toThrow();
    // Restarting mints a new server; the old token is gone.
    const again = await bridge.grant(PROJECT);
    expect(
      (await send(again.port, `/v1/projects/${PROJECT}/manifest`, { headers: auth(token) })).status,
    ).toBe(401);
  });

  it('rejects unsafe project ids when granting', async () => {
    await expect(bridge.grant('../etc')).rejects.toThrow();
    expect(bridge.running).toBe(false);
  });
});

describe('editor URL', () => {
  it('puts the bridge details only in the fragment', () => {
    const token = 'ab'.repeat(32);
    expect(buildEditorUrl(EDITOR, PROJECT, { port: 51234, token })).toBe(
      `${EDITOR}/?import=${PROJECT}#bridge=51234&token=${token}&project=${PROJECT}`,
    );
    expect(buildEditorUrl(EDITOR, PROJECT)).toBe(`${EDITOR}/?import=${PROJECT}`);
  });
  it('derives the CORS origin from the editor URL', () => {
    expect(originOf('http://localhost:3000/editor?x=1')).toBe('http://localhost:3000');
    expect(originOf('https://edit.example.com')).toBe('https://edit.example.com');
    expect(originOf('file:///x')).toBeNull();
    expect(originOf('not a url')).toBeNull();
  });
});
