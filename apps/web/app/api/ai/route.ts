/**
 * Claude proxy for the AI editor. The API key stays on the server (env /
 * `ant auth login` profile) and is never sent to the browser. The browser
 * drives the tool loop because the tools act on LOCAL media and project state;
 * this route performs one model step per request and streams text deltas
 * (Server-Sent Events) followed by the final message.
 */
import Anthropic from '@anthropic-ai/sdk';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { SYSTEM_PROMPT, apiTools } from '@/lib/ai/tool-defs';
import { findClaudeBinary } from '@/lib/agent-bridge/claude-cli';

export const runtime = 'nodejs';
export const maxDuration = 300;

const MODEL = process.env.SCREENFLOW_AI_MODEL || 'claude-opus-5-5';
const MAX_BODY_BYTES = 24 * 1024 * 1024;

const BodySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.union([z.string(), z.array(z.record(z.string(), z.unknown()))]),
      }),
    )
    .min(1)
    .max(400),
});

let client: Anthropic | null = null;
function getClient(): Anthropic {
  client ??= new Anthropic();
  return client;
}

const TOOLS = apiTools();

function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.get('host');
  } catch {
    return false;
  }
}

const NO_CREDENTIALS =
  'No Claude API credentials configured. Set ANTHROPIC_API_KEY in apps/web/.env.local (or run `ant auth login`) and restart the dev server.';

export async function GET() {
  // Which AI backend the editor should use. Preference: the user's local
  // Claude Code login (no API key) → Claude API key → offline rules only.
  const apiConfigured = !!(
    process.env.ANTHROPIC_API_KEY ||
    process.env.ANTHROPIC_AUTH_TOKEN ||
    process.env.ANTHROPIC_PROFILE
  );
  const forced = process.env.SCREENFLOW_AI_BACKEND;
  if (forced === 'none')
    return NextResponse.json({ configured: false, backend: null, model: MODEL });
  const claudeBin = forced === 'api' ? null : await findClaudeBinary();
  if (claudeBin && forced !== 'api') {
    return NextResponse.json({
      configured: true,
      backend: 'claude-code',
      model: 'Claude Code (your login)',
    });
  }
  return NextResponse.json({
    configured: apiConfigured,
    backend: apiConfigured ? 'api' : null,
    model: MODEL,
  });
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) {
    return NextResponse.json(
      { error: 'forbidden', message: 'Cross-origin requests are not allowed.' },
      { status: 403 },
    );
  }
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: 'too-large', message: 'Conversation is too large; start a new AI session.' },
      { status: 413 },
    );
  }

  let body: z.infer<typeof BodySchema>;
  try {
    body = BodySchema.parse(await req.json());
  } catch (e) {
    return NextResponse.json(
      { error: 'invalid', message: `Invalid request: ${(e as Error).message.slice(0, 300)}` },
      { status: 400 },
    );
  }

  try {
    const stream = getClient().beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
      system: SYSTEM_PROMPT,
      tools: TOOLS as unknown as Anthropic.Beta.BetaTool[],
      messages: body.messages as unknown as Anthropic.Beta.BetaMessageParam[],
    });
    // Fail fast with a proper HTTP status (auth, bad request…) before streaming starts.
    await stream.withResponse();
    const encoder = new TextEncoder();
    const sse = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: string, data: unknown) =>
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        stream.on('text', (delta) => send('delta', { text: delta }));
        stream
          .finalMessage()
          .then((msg) => {
            send('message', {
              content: msg.content,
              stop_reason: msg.stop_reason,
              stop_details: msg.stop_details ?? null,
              model: msg.model,
              usage: msg.usage,
            });
            controller.close();
          })
          .catch((err: unknown) => {
            send('error', {
              message: err instanceof Error ? err.message.slice(0, 300) : String(err),
            });
            controller.close();
          });
      },
      cancel() {
        stream.abort();
      },
    });
    return new Response(sse, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      },
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) {
      return NextResponse.json({ error: 'auth', message: NO_CREDENTIALS }, { status: 401 });
    }
    if (e instanceof Anthropic.RateLimitError) {
      return NextResponse.json(
        { error: 'rate-limit', message: 'Rate limited by the Claude API — try again shortly.' },
        { status: 429 },
      );
    }
    if (e instanceof Anthropic.BadRequestError) {
      return NextResponse.json(
        { error: 'bad-request', message: e.message.slice(0, 500) },
        { status: 400 },
      );
    }
    if (e instanceof Anthropic.APIError) {
      return NextResponse.json(
        { error: 'api', message: `Claude API error ${e.status ?? ''}: ${e.message.slice(0, 300)}` },
        { status: 502 },
      );
    }
    // The SDK throws a plain error when no credential source exists at all.
    const message = (e as Error).message ?? String(e);
    if (/api key|apiKey|authentication|credentials/i.test(message)) {
      return NextResponse.json({ error: 'auth', message: NO_CREDENTIALS }, { status: 401 });
    }
    return NextResponse.json(
      { error: 'internal', message: message.slice(0, 300) },
      { status: 500 },
    );
  }
}
