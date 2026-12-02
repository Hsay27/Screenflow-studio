import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { isLoopback, revealInFileManager, sameOrigin } from '@/lib/server/save-export';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isLoopback(req) || !sameOrigin(req))
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const parsed = z
    .object({ path: z.string().min(1).max(1000) })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400 });
  const ok = await revealInFileManager(parsed.data.path);
  return NextResponse.json({ ok }, { status: ok ? 200 : 404 });
}
