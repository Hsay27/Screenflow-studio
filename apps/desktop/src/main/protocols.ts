/**
 * Custom protocols:
 * - `app://bundle/…`  serves the built renderer (production) instead of file://
 * - `sfmedia://project/<projectId>/<file>` serves ONLY files referenced by a
 *   finalized project's manifest inside the recordings directory, with HTTP
 *   Range support so <video> can seek. No arbitrary paths are reachable.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import { referencedFiles } from '@screenflow/project-format';
import { safeJoin } from './paths';
import { readProject } from './projects';

export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    {
      scheme: 'sfmedia',
      privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
    },
  ]);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webm': 'video/webm',
};

async function serveFile(path: string, request: Request): Promise<Response> {
  let size: number;
  try {
    const s = await stat(path);
    if (!s.isFile()) return new Response('Not found', { status: 404 });
    size = s.size;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const type = MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
  const range = request.headers.get('range');
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    start = Math.max(0, start);
    const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream;
    return new Response(body, {
      status: 206,
      headers: {
        'Content-Type': type,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
      },
    });
  }
  const body = Readable.toWeb(createReadStream(path)) as ReadableStream;
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
  });
}

export function registerProtocolHandlers(opts: {
  rendererDir: string;
  recordingsDir: () => string;
}): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'bundle') return new Response('Not found', { status: 404 });
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const path = safeJoin(opts.rendererDir, ...rel.split('/'));
    if (!path) return new Response('Forbidden', { status: 403 });
    return serveFile(path, request);
  });

  protocol.handle('sfmedia', async (request) => {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (url.host !== 'project' || parts.length !== 2)
      return new Response('Not found', { status: 404 });
    const [projectId, file] = parts as [string, string];
    const manifest = await readProject(opts.recordingsDir(), projectId);
    if (!manifest || !referencedFiles(manifest).includes(file))
      return new Response('Not found', { status: 404 });
    const dir = safeJoin(opts.recordingsDir(), projectId);
    const path = dir ? safeJoin(dir, file) : null;
    if (!path) return new Response('Forbidden', { status: 403 });
    return serveFile(join(path), request);
  });
}
