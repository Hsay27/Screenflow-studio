/**
 * In-app AI chat backed by the user's local Claude Code CLI (their own login,
 * no API key). Streams progress to the editor as SSE. Tool calls made by the
 * CLI go through the ScreenFlow MCP server → agent bridge → editor tab.
 */
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import {
  CLAUDE_CODE_APPEND_PROMPT,
  findClaudeBinary,
  prepareRun,
} from '@/lib/agent-bridge/claude-cli';
import { relay, writeBridgeInfo } from '@/lib/agent-bridge/relay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 900;

const BodySchema = z.object({
  message: z.string().min(1).max(8000),
  sessionId: z.uuid().nullable().optional(),
});

function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.get('host');
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const host = (req.headers.get('host') ?? '').split(':')[0];
  if (host !== 'localhost' && host !== '127.0.0.1')
    return NextResponse.json({ error: 'loopback only' }, { status: 403 });
  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'invalid', message: 'Invalid request' }, { status: 400 });
  const bin = await findClaudeBinary();
  if (!bin) {
    return NextResponse.json(
      {
        error: 'no-claude',
        message: 'Claude Code CLI not found. Install Claude Code or set SCREENFLOW_CLAUDE_BIN.',
      },
      { status: 503 },
    );
  }
  if (!relay().editor) {
    return NextResponse.json(
      {
        error: 'no-editor',
        message: 'The editor is not connected to the bridge yet. Try again in a second.',
      },
      { status: 409 },
    );
  }

  const bridgeUrl = `${req.nextUrl.protocol}//${req.headers.get('host')}`;
  await writeBridgeInfo(bridgeUrl);
  const { cwd, mcpConfig } = await prepareRun(bridgeUrl, relay().token);
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    mcpConfig,
    '--allowedTools',
    'mcp__screenflow',
    '--append-system-prompt',
    CLAUDE_CODE_APPEND_PROMPT,
  ];
  if (parsed.data.sessionId) args.push('--resume', parsed.data.sessionId);

  const child = spawn(bin, args, {
    cwd,
    env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'screenflow-studio' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(parsed.data.message);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      let buf = '';
      let stderr = '';
      let gotResult = false;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.type === 'system' && msg.subtype === 'init')
            send('session', { sessionId: msg.session_id });
          else if (msg.type === 'stream_event') {
            const ev = msg.event as { type?: string; delta?: { type?: string; text?: string } };
            if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta')
              send('delta', { text: ev.delta.text ?? '' });
          } else if (msg.type === 'assistant') {
            const content =
              (msg.message as { content?: { type: string; name?: string; text?: string }[] })
                ?.content ?? [];
            for (const b of content) {
              if (b.type === 'text' && b.text) send('text', { text: b.text });
              if (b.type === 'tool_use')
                send('tool', { name: String(b.name ?? '').replace(/^mcp__screenflow__/, '') });
            }
          } else if (msg.type === 'result') {
            gotResult = true;
            send('done', {
              sessionId: msg.session_id,
              isError: !!msg.is_error,
              subtype: msg.subtype,
              result: typeof msg.result === 'string' ? msg.result : null,
              costUsd: msg.total_cost_usd ?? null,
            });
          }
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d: string) => {
        stderr = (stderr + d).slice(-4000);
      });
      child.on('close', (code) => {
        if (!gotResult)
          send('error', {
            message: `Claude Code exited (${code}). ${stderr.trim().slice(-500)}`.trim(),
          });
        void rm(cwd, { recursive: true, force: true });
        if (!closed) {
          closed = true;
          controller.close();
        }
      });
      child.on('error', (e) =>
        send('error', { message: `Could not start Claude Code: ${e.message}` }),
      );
    },
    cancel() {
      child.kill('SIGTERM');
    },
  });
  req.signal.addEventListener('abort', () => child.kill('SIGTERM'));
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  });
}
