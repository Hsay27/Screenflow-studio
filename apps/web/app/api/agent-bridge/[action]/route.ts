/**
 * Agent bridge endpoints.
 *  Editor tab (same-origin):   GET  stream  (SSE of tool calls) · POST ack · POST result · POST state
 *  External agent (token):     GET  tools · GET status · POST call · POST grant
 *  Editor tab (same-origin):   GET  file (a granted local file) · POST save-export
 */
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { apiTools } from '@/lib/ai/tool-defs';
import { saveExport } from '@/lib/server/save-export';
import {
  ackCall,
  attachEditor,
  callEditor,
  checkToken,
  completeCall,
  detachEditor,
  grantFile,
  relay,
  serverAutopilot,
  takeGrant,
  updateEditorState,
  writeBridgeInfo,
} from '@/lib/agent-bridge/relay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 900;

function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  // EventSource GETs from the same origin may omit Origin; fall back to Sec-Fetch-Site.
  if (!origin) return req.headers.get('sec-fetch-site') === 'same-origin';
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function isLoopback(req: NextRequest): boolean {
  const host = (req.headers.get('host') ?? '').split(':')[0];
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

const ResultSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/),
  content: z.unknown(),
  isError: z.boolean(),
});
const CallSchema = z.object({ name: z.string().min(1).max(64), input: z.unknown() });
const StateSchema = z.object({
  connId: z.string().regex(/^[a-f0-9]{16}$/),
  page: z.enum(['dashboard', 'editor']),
  projectId: z.string().max(64).nullable(),
  project: z.string().max(200).nullable(),
  autopilot: z.boolean(),
});
const GrantSchema = z.object({ paths: z.array(z.string().min(1).max(4096)).min(1).max(40) });

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
};

export async function GET(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!isLoopback(req)) return NextResponse.json({ error: 'loopback only' }, { status: 403 });

  if (action === 'stream') {
    if (!sameOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const project = req.nextUrl.searchParams.get('project') || null;
    await writeBridgeInfo(`${req.nextUrl.protocol}//${req.headers.get('host')}`);
    const encoder = new TextEncoder();
    const connId = randomBytes(8).toString('hex');
    let ping: ReturnType<typeof setInterval> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: string, data: unknown) => {
          try {
            controller.enqueue(
              encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
            );
          } catch {
            // stream closed
          }
        };
        attachEditor({
          id: connId,
          project,
          projectId: null,
          page: 'dashboard',
          autopilot: serverAutopilot(),
          send,
        });
        send('hello', { connId, serverAutopilot: serverAutopilot() });
        ping = setInterval(() => send('ping', {}), 15_000);
      },
      cancel() {
        if (ping) clearInterval(ping);
        detachEditor(connId);
      },
    });
    req.signal.addEventListener('abort', () => {
      if (ping) clearInterval(ping);
      detachEditor(connId);
    });
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      },
    });
  }

  if (action === 'file') {
    // The editor tab pulls a file an agent asked it to import (see POST grant).
    if (!sameOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const grant = takeGrant(req.nextUrl.searchParams.get('grant'));
    if (!grant) return NextResponse.json({ error: 'expired' }, { status: 404 });
    const body = Readable.toWeb(createReadStream(grant.path)) as ReadableStream<Uint8Array>;
    return new Response(body, {
      headers: {
        'content-type': MIME[extname(grant.path).toLowerCase()] ?? 'application/octet-stream',
        'content-length': String(grant.bytes),
        'cache-control': 'no-store',
      },
    });
  }

  if (!checkToken(req.headers.get('authorization')))
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const r = relay();
  if (action === 'tools') return NextResponse.json({ tools: apiTools({ bridge: true }) });
  if (action === 'status')
    return NextResponse.json({
      editorConnected: !!r.editor,
      page: r.editor?.page ?? null,
      projectId: r.editor?.projectId ?? null,
      project: r.editor?.project ?? null,
      autopilot: r.editor?.autopilot ?? false,
      pendingCalls: r.pending.size,
    });
  return NextResponse.json({ error: 'not found' }, { status: 404 });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!isLoopback(req)) return NextResponse.json({ error: 'loopback only' }, { status: 403 });

  if (action === 'result') {
    if (!sameOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const parsed = ResultSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    const ok = completeCall(parsed.data.id, parsed.data.content, parsed.data.isError);
    return NextResponse.json({ ok });
  }

  if (action === 'ack') {
    if (!sameOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const body = (await req.json().catch(() => null)) as { id?: unknown } | null;
    const id = typeof body?.id === 'string' && /^[a-f0-9]{16}$/.test(body.id) ? body.id : null;
    if (!id) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    return NextResponse.json({ ok: ackCall(id) });
  }

  if (action === 'state') {
    if (!sameOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const parsed = StateSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    const { connId, ...state } = parsed.data;
    // The server-wide switch wins: a tab cannot turn it off for itself.
    const ok = updateEditorState(connId, {
      ...state,
      autopilot: state.autopilot || serverAutopilot(),
    });
    return NextResponse.json({ ok });
  }

  if (action === 'grant') {
    if (!checkToken(req.headers.get('authorization')))
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const parsed = GrantSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    try {
      const grants = [];
      for (const path of parsed.data.paths) {
        const { id, grant } = await grantFile(path);
        grants.push({ path, id, name: grant.name, bytes: grant.bytes });
      }
      return NextResponse.json({ grants });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 400 });
    }
  }

  if (action === 'call') {
    if (!checkToken(req.headers.get('authorization')))
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const parsed = CallSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    const result = await callEditor(parsed.data.name, parsed.data.input);
    return NextResponse.json(result);
  }
  if (action === 'save-export') {
    // Claude Code's save tool: same-origin only, while an editor is connected.
    if (!sameOrigin(req) || !relay().editor)
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (!req.body) return NextResponse.json({ error: 'empty body' }, { status: 400 });
    try {
      const r = await saveExport(
        req.body,
        req.nextUrl.searchParams.get('name'),
        req.headers.get('content-type') ?? '',
      );
      return NextResponse.json(r);
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
  }
  return NextResponse.json({ error: 'not found' }, { status: 404 });
}
