import { NextRequest, NextResponse } from 'next/server';
import { runScan, type ScanResponse } from '@/lib/scan';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * Lead capture: re-scans the site server-side (so numbers can't be faked),
 * then posts contact + results to the GoHighLevel Inbound Webhook workflow,
 * which creates/updates the contact, tags it and emails the report from
 * sales@aileadfinders.com.
 *
 * Env: GHL_WEBHOOK_URL = the workflow's Inbound Webhook URL.
 */

const PILLAR_LABELS = {
  en: { crawlers: 'AI Crawlers & llms.txt', schema: 'Structured Schema & Entities', authority: 'Citation & Authority Signals', clarity: 'Semantic Content Clarity' },
  es: { crawlers: 'Rastreadores IA y llms.txt', schema: 'Schema Estructurado y Entidades', authority: 'Señales de Autoridad y Citación', clarity: 'Claridad Semántica del Contenido' },
} as const;

const GRADE_LABELS = {
  en: { 'AI Ready': 'AI Ready', Moderate: 'Moderate Visibility', 'Needs Work': 'Needs Optimization' },
  es: { 'AI Ready': 'Listo para IA', Moderate: 'Visibilidad Moderada', 'Needs Work': 'Necesita Optimización' },
} as const;

const hits = new Map<string, number[]>();
function rateLimited(ip: string, max = 5, windowMs = 10 * 60_000) {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  return list.length > max;
}

/** US numbers only: 10 digits (or 11 starting with 1), valid area code & exchange. Returns +1XXXXXXXXXX or ''. */
function toUsE164(raw: string): string {
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  if (d.length !== 10 || !/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return '';
  return `+1${d}`;
}

const clean = (v: unknown, max = 120) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const color = (n: number) => (n >= 75 ? '#10b981' : n >= 50 ? '#f59e0b' : '#ef4444');

function buildFields(d: ScanResponse, lang: 'en' | 'es') {
  const P = PILLAR_LABELS[lang];
  const pillar = (id: keyof typeof P) => d.pillars.find((p) => p.id === id)?.score ?? 0;
  const fixesText = d.recommendations.length
    ? d.recommendations.map((r, i) => `${i + 1}. [${r.priority.toUpperCase()}] ${r.title}: ${r.detail}`).join('\n')
    : lang === 'es' ? 'Sin mejoras críticas. ¡Buen trabajo!' : 'No critical fixes. Nice work!';
  const fixesHtml = d.recommendations.length
    ? '<ol style="padding-left:18px;margin:0">' +
      d.recommendations
        .map((r) => `<li style="margin:0 0 10px"><b>${esc(r.title)}</b><br><span style="color:#475569">${esc(r.detail)}</span></li>`)
        .join('') +
      '</ol>'
    : `<p>${esc(fixesText)}</p>`;
  const pillarsText = d.pillars.map((p) => `${P[p.id]}: ${p.score}/100`).join('\n');
  const pillarsHtml =
    '<table role="presentation" style="width:100%;border-collapse:collapse">' +
    d.pillars
      .map(
        (p) =>
          `<tr><td style="padding:6px 0;font-size:14px">${esc(P[p.id])}</td><td style="padding:6px 0;text-align:right;font-weight:700;color:${color(p.score)}">${p.score}/100</td></tr>`
      )
      .join('') +
    '</table>';
  return {
    website: d.domain,
    scanned_url: d.url,
    score: d.overallScore,
    grade: d.grade,
    grade_label: GRADE_LABELS[lang][d.grade],
    grade_tag: d.grade === 'AI Ready' ? 'ai-score-ready' : d.grade === 'Moderate' ? 'ai-score-moderate' : 'ai-score-needs-work',
    crawlers_score: pillar('crawlers'),
    schema_score: pillar('schema'),
    authority_score: pillar('authority'),
    clarity_score: pillar('clarity'),
    pillars_text: pillarsText,
    pillars_html: pillarsHtml,
    top_fixes_text: fixesText,
    top_fixes_html: fixesHtml,
    fix_count: d.recommendations.length,
    scanned_at: d.scannedAt,
  };
}

export async function POST(req: NextRequest) {
  const webhook = process.env.GHL_WEBHOOK_URL;
  if (!webhook) {
    return NextResponse.json({ error: 'Email delivery is not configured yet.' }, { status: 503 });
  }

  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) {
    return NextResponse.json({ error: 'Too many requests. Please try again in a few minutes.' }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  if (body?.company_site) return NextResponse.json({ ok: true }); // honeypot: silently drop bots

  const email = clean(body?.email, 160).toLowerCase();
  const firstName = clean(body?.firstName, 60);
  const lastName = clean(body?.lastName, 60);
  const phone = toUsE164(clean(body?.phone, 30));
  const lang: 'en' | 'es' = body?.lang === 'es' ? 'es' : 'en';

  if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email)) {
    return NextResponse.json({ error: lang === 'es' ? 'Ingresa un correo válido.' : 'Please enter a valid email.' }, { status: 400 });
  }
  if (!phone) {
    return NextResponse.json(
      { error: lang === 'es' ? 'Ingresa un teléfono de EE.UU. válido, ej. (908) 555-1234.' : 'Please enter a valid US phone number, e.g. (908) 555-1234.' },
      { status: 400 }
    );
  }
  if (!firstName) {
    return NextResponse.json({ error: lang === 'es' ? 'Ingresa tu nombre.' : 'Please enter your first name.' }, { status: 400 });
  }

  const scan = await runScan(clean(body?.url, 300));
  if (!scan.ok) return NextResponse.json({ error: scan.error }, { status: scan.status });

  const payload = {
    first_name: firstName,
    last_name: lastName,
    email,
    phone,
    language: lang,
    sms_consent_transactional: body?.smsTransactional === true ? 'yes' : 'no',
    sms_consent_marketing: body?.smsMarketing === true ? 'yes' : 'no',
    source: 'AI Visibility Score',
    ...buildFields(scan.data, lang),
  };

  try {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`GHL ${res.status}`);
  } catch {
    return NextResponse.json(
      { error: lang === 'es' ? 'No pudimos enviar el reporte. Intenta de nuevo.' : 'We could not send your report. Please try again.' },
      { status: 502 }
    );
  }

  return NextResponse.json({ ok: true, score: scan.data.overallScore });
}
