import { NextRequest, NextResponse } from 'next/server';
import { runScan } from '@/lib/scan';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Live AI test costs a few cents per scan: cap it per IP (the free HTML checks always run).
const aiHits = new Map<string, number[]>();
function aiAllowed(ip: string, max = 8, windowMs = 10 * 60_000) {
  const now = Date.now();
  const list = (aiHits.get(ip) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  aiHits.set(ip, list);
  return list.length <= max;
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const result = await runScan(body?.url ?? '', body?.lang === 'es' ? 'es' : 'en', { aiAllowed: aiAllowed(ip) });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result.data);
}
