import { NextRequest, NextResponse } from 'next/server';
import { runScan } from '@/lib/scan';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const result = await runScan(body?.url ?? '', body?.lang === 'es' ? 'es' : 'en');
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result.data);
}
