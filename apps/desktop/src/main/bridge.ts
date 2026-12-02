/**
 * LocalBridge: a short-lived, token-protected HTTP server on 127.0.0.1 that
 * lets the web editor pull ONE finished project straight from the recorder
 * (instead of the user picking the folder). Protocol: docs/DESKTOP_BRIDGE.md.
 *
 * - Started on demand by "Open in Web Editor"; stopped after `idleMs`
 *   without requests, when disabled in Settings, and on app quit.
 * - Every request needs `Authorization: Bearer <token>` for an unexpired grant
 *   bound to the requested project (constant-time comparison).
 * - `Host` must be exactly `127.0.0.1:<port>` / `localhost:<port>`
 *   (DNS-rebinding defense); a browser `Origin` must equal the editor origin.
 * - Only `GET /v1/projects/<id>/manifest` and
 *   `GET /v1/projects/<id>/files/<file>` (file listed by the manifest) exist.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';
import { MANIFEST_FILE, parseManifest, referencedFiles } from '@screenflow/project-format';
import { isSafeId, safeJoin } from './paths';

export const BRIDGE_IDLE_MS = 10 * 60_000;
export const BRIDGE_GRANT_TTL_MS = 10 * 60_000;
export const BRIDGE_MAX_GRANTS = 4;

export interface BridgeGrant {
  token: string;
  projectId: string;
  expiresAt: number;
}

export interface BridgeOptions {
  /** Recordings root (resolved on every request). */
  recordingsDir: () => string;
  /** The web editor URL from settings; its origin is the only CORS origin allowed. */
  editorUrl: () => string;
  now?: () => number;
  idleMs?: number;
  grantTtlMs?: number;
  maxGrants?: number;
  /** Diagnostics sink. Never receives tokens or filesystem paths. */
  log?: (message: string) => void;
}

const MIME: Record<string, string> = {
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json',
};

const MANIFEST_ROUTE = /^\/v1\/projects\/([^/]+)\/manifest$/;
const FILE_ROUTE = /^\/v1\/projects\/([^/]+)\/files\/([^/]+)$/;
const BEARER = /^Bearer ([0-9a-f]{64})$/;

/** Origin (`scheme://host[:port]`) of an http(s) URL, or null. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * Editor URL for "Open in Web Editor". With a bridge grant the connection
 * details go in the URL FRAGMENT, which browsers never send to servers:
 * `${editorUrl}/?import=<id>#bridge=<port>&token=<token>&project=<id>`.
 */
export function buildEditorUrl(
  editorUrl: string,
  projectId: string,
  bridge?: { port: number; token: string },
): string {
  const url = new URL(editorUrl);
  url.searchParams.set('import', projectId);
  if (bridge) {
    url.hash = `bridge=${bridge.port}&token=${bridge.token}&project=${encodeURIComponent(projectId)}`;
  }
  return url.toString();
}

function decodeSegment(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

export class LocalBridge {
  private server: Server | null = null;
  private starting: Promise<number> | null = null;
  private grants: BridgeGrant[] = [];
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Responses still streaming (a long download must not be cut by the idle timer). */
  private active = 0;
  private readonly now: () => number;
  private readonly idleMs: number;
  private readonly ttlMs: number;
  private readonly maxGrants: number;

  constructor(private readonly opts: BridgeOptions) {
    this.now = opts.now ?? Date.now;
    this.idleMs = opts.idleMs ?? BRIDGE_IDLE_MS;
    this.ttlMs = opts.grantTtlMs ?? BRIDGE_GRANT_TTL_MS;
    this.maxGrants = opts.maxGrants ?? BRIDGE_MAX_GRANTS;
  }

  get running(): boolean {
    return this.server !== null && this.server.listening;
  }

  get port(): number | null {
    const addr = this.server?.address();
    return addr && typeof addr === 'object' ? (addr as AddressInfo).port : null;
  }

  /** Start the server if needed and mint a token valid for `projectId` only. */
  async grant(projectId: string): Promise<BridgeGrant & { port: number }> {
    if (!isSafeId(projectId)) throw new Error('invalid project id');
    const port = await this.start();
    const now = this.now();
    this.grants = this.grants.filter((g) => g.expiresAt > now);
    const grant: BridgeGrant = {
      token: randomBytes(32).toString('hex'),
      projectId,
      expiresAt: now + this.ttlMs,
    };
    this.grants.push(grant);
    // Keep only the newest few grants.
    if (this.grants.length > this.maxGrants)
      this.grants.splice(0, this.grants.length - this.maxGrants);
    this.touch();
    this.opts.log?.(`bridge grant created (port ${port}, ${this.grants.length} active)`);
    return { ...grant, port };
  }

  async stop(reason = 'stopped'): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.grants = [];
    const server = this.server;
    this.server = null;
    this.starting = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    this.opts.log?.(`bridge ${reason}`);
  }

  /** Synchronous best-effort shutdown for `will-quit`. */
  stopSync(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.grants = [];
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    this.starting = null;
  }

  private start(): Promise<number> {
    if (this.running && this.port !== null) return Promise.resolve(this.port);
    if (this.starting) return this.starting;
    this.starting = new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.handle(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
      });
      server.headersTimeout = 10_000;
      server.requestTimeout = 60_000;
      server.on('error', (e) => {
        this.starting = null;
        reject(e);
      });
      server.listen(0, '127.0.0.1', () => {
        this.server = server;
        this.starting = null;
        const port = (server.address() as AddressInfo).port;
        this.opts.log?.(`bridge listening on 127.0.0.1:${port}`);
        resolve(port);
      });
    });
    return this.starting;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.server) return;
    this.idleTimer = setTimeout(() => {
      if (this.active > 0) this.touch();
      else void this.stop('stopped after idle timeout');
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  private validToken(header: string | undefined, projectId: string): boolean {
    const m = header ? BEARER.exec(header) : null;
    const presented = Buffer.from(m ? m[1]! : '0'.repeat(64), 'hex');
    const now = this.now();
    let ok = false;
    // Compare against every grant (no early exit) so timing does not reveal
    // which grant matched or how many exist.
    for (const g of this.grants) {
      const match = timingSafeEqual(presented, Buffer.from(g.token, 'hex'));
      if (match && m && g.projectId === projectId && g.expiresAt > now) ok = true;
    }
    return ok;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.touch();
    this.active++;
    res.on('close', () => {
      this.active--;
      this.touch();
    });
    const port = this.port;
    const send = (status: number, headers: Record<string, string> = {}, body = '') => {
      res.writeHead(status, {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      });
      res.end(body);
    };

    // 1. DNS-rebinding defense: only literal loopback Host values.
    const host = req.headers.host;
    if (!port || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) {
      return send(421, { 'Content-Type': 'text/plain' }, 'Misdirected request');
    }

    // 2. CORS: a browser Origin must be exactly the editor origin.
    const allowed = originOf(this.opts.editorUrl());
    const origin = req.headers.origin;
    if (origin !== undefined && (!allowed || origin !== allowed)) {
      return send(403, { 'Content-Type': 'text/plain', Vary: 'Origin' }, 'Origin not allowed');
    }
    const cors: Record<string, string> = { Vary: 'Origin' };
    if (origin !== undefined && allowed) {
      Object.assign(cors, {
        'Access-Control-Allow-Origin': allowed,
        'Access-Control-Allow-Headers': 'authorization',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '600',
      });
    }

    // 3. Methods.
    if (req.method !== 'GET' && req.method !== 'OPTIONS') {
      return send(
        405,
        { ...cors, Allow: 'GET, OPTIONS', 'Content-Type': 'text/plain' },
        'Method not allowed',
      );
    }

    // 4. Routes (matched on the raw path; segments decoded afterwards).
    const rawPath = (req.url ?? '').split('?')[0]!;
    const fileMatch = FILE_ROUTE.exec(rawPath);
    const manifestMatch = fileMatch ? null : MANIFEST_ROUTE.exec(rawPath);
    const route = fileMatch ?? manifestMatch;
    const projectId = route ? decodeSegment(route[1]!) : null;
    const file = fileMatch ? decodeSegment(fileMatch[2]!) : null;
    if (!route || !projectId || !isSafeId(projectId) || (fileMatch && !file)) {
      return send(404, { ...cors, 'Content-Type': 'text/plain' }, 'Not found');
    }
    if (req.method === 'OPTIONS') return send(204, cors);

    // 5. Authorization (before touching the disk, so nothing leaks unauthenticated).
    if (!this.validToken(req.headers.authorization, projectId)) {
      return send(
        401,
        { ...cors, 'WWW-Authenticate': 'Bearer', 'Content-Type': 'text/plain' },
        'Unauthorized',
      );
    }

    // 6. Resolve inside the recordings directory only.
    const dir = safeJoin(this.opts.recordingsDir(), projectId);
    if (!dir) return send(404, { ...cors, 'Content-Type': 'text/plain' }, 'Not found');
    let manifestText: string;
    try {
      manifestText = await readFile(safeJoin(dir, MANIFEST_FILE) ?? '', 'utf8');
    } catch {
      return send(404, { ...cors, 'Content-Type': 'text/plain' }, 'Not found');
    }
    const parsed = parseManifest(manifestText);
    if (!parsed.ok) return send(404, { ...cors, 'Content-Type': 'text/plain' }, 'Not found');

    if (manifestMatch) {
      return send(200, { ...cors, 'Content-Type': 'application/json' }, manifestText);
    }

    if (!file || !referencedFiles(parsed.value).includes(file)) {
      return send(404, { ...cors, 'Content-Type': 'text/plain' }, 'Not found');
    }
    const path = safeJoin(dir, file);
    if (!path) return send(404, { ...cors, 'Content-Type': 'text/plain' }, 'Not found');
    let size: number;
    try {
      const s = await stat(path);
      if (!s.isFile()) throw new Error('not a file');
      size = s.size;
    } catch {
      return send(404, { ...cors, 'Content-Type': 'text/plain' }, 'Not found');
    }
    res.writeHead(200, {
      ...cors,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(size),
    });
    const stream = createReadStream(path);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }
}
