import { NextResponse, type NextRequest } from 'next/server';
import { isLoopback, sameOrigin, saveExport } from '@/lib/server/save-export';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The editor hands over its finished export; it is saved with its real name. */
export async function POST(req: NextRequest) {
  if (!isLoopback(req) || !sameOrigin(req))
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
