import { NextRequest, NextResponse } from 'next/server';
import { runScan, type ScanResponse } from '@/lib/scan';
import { ghlConfigured, upsertLead } from '@/lib/ghl';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Lead capture: re-scans the site server-side (so numbers can't be faked),
 * upserts the contact in GoHighLevel with the results in custom fields,
 * tags it by score and re-adds the "ai-report-requested" tag. A free
 * "Contact Tag Added" workflow then emails the report from sales@aileadfinders.com.
 *
 * Env: GHL_API_KEY (Private Integration token), optional GHL_LOCATION_ID.
 */

const PILLAR_LABELS = {
  en: { crawlers: 'AI Crawler Access', schema: 'Structured Data', clarity: 'Answer-Ready Content', authority: 'Trust & Entity Signals', local: 'Local Presence', mentions: 'Live AI Mentions' },
  es: { crawlers: 'Acceso de Rastreadores IA', schema: 'Datos Estructurados', clarity: 'Contenido Listo para Respuestas', authority: 'Señales de Confianza y Entidad', local: 'Presencia Local', mentions: 'Menciones en IA en Vivo' },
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
    ? d.recommendations.slice(0, 8).map((r, i) => `${i + 1}. [${r.priority.toUpperCase()} · +${r.pointsAvailable} pts] ${r.title} (${r.detail})`).join('\n')
    : lang === 'es' ? 'Sin mejoras críticas. ¡Buen trabajo!' : 'No critical fixes. Nice work!';
  const fixesHtml = d.recommendations.length
    ? '<ol style="padding-left:18px;margin:0">' +
      d.recommendations
        .map((r) => `<li style="margin:0 0 10px"><b>${esc(r.title)}</b><br><span style="color:#475569">${esc(r.detail)}</span></li>`)
        .join('') +
      '</ol>'
    : `<p>${esc(fixesText)}</p>`;
  const shown = (p: ScanResponse['pillars'][number]) => (p.skipped ? 'N/A' : `${p.score}/100`);
  const pillarsText = d.pillars.map((p) => `${P[p.id]}: ${shown(p)}`).join('\n');
  const pillarsHtml =
    '<table role="presentation" style="width:100%;border-collapse:collapse">' +
    d.pillars
      .map(
        (p) =>
          `<tr><td style="padding:6px 0;font-size:14px">${esc(P[p.id])}</td><td style="padding:6px 0;text-align:right;font-weight:700;color:${p.skipped ? '#64748b' : color(p.score)}">${shown(p)}</td></tr>`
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
    local_score: pillar('local'),
    mentions_score: pillar('mentions'),
    mentions_skipped: Boolean(d.pillars.find((p) => p.id === 'mentions')?.skipped),
    pillars_text: pillarsText,
    pillars_html: pillarsHtml,
    top_fixes_text: fixesText,
    top_fixes_html: fixesHtml,
    fix_count: d.recommendations.length,
    scanned_at: d.scannedAt,
  };
}

export async function POST(req: NextRequest) {
  if (!ghlConfigured()) {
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

  const scan = await runScan(clean(body?.url, 300), lang);
  if (!scan.ok) return NextResponse.json({ error: scan.error }, { status: scan.status });

  const f = buildFields(scan.data, lang);
  const tags = [f.grade_tag, 'ai-visibility-lead', lang === 'es' ? 'lang-es' : 'lang-en'];
  if (body?.smsTransactional === true) tags.push('sms-consent-transactional');
  if (body?.smsMarketing === true) tags.push('sms-consent-marketing');

  try {
    await upsertLead({
      firstName,
      lastName,
      email,
      phone,
      website: f.website,
      tags,
      fields: {
        ai_score: String(f.score),
        ai_grade: f.grade_label,
        ai_scanned_website: f.website,
        ai_crawlers_score: String(f.crawlers_score),
        ai_schema_score: String(f.schema_score),
        ai_authority_score: String(f.authority_score),
        ai_clarity_score: String(f.clarity_score),
        ai_local_score: String(f.local_score),
        ai_mentions_score: f.mentions_skipped ? 'N/A' : String(f.mentions_score),
        ai_top_fixes: f.top_fixes_text,
        ai_score_color: color(f.score),
        ai_crawlers_color: color(f.crawlers_score),
        ai_schema_color: color(f.schema_score),
        ai_authority_color: color(f.authority_score),
        ai_clarity_color: color(f.clarity_score),
        ai_local_color: color(f.local_score),
        ai_mentions_color: f.mentions_skipped ? '#64748b' : color(f.mentions_score),
        ai_report_date: new Date(f.scanned_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/New_York' }),
      },
    });
  } catch (err) {
    console.error('[report] GHL error', err);
    return NextResponse.json(
      { error: lang === 'es' ? 'No pudimos enviar el reporte. Intenta de nuevo.' : 'We could not send your report. Please try again.' },
      { status: 502 }
    );
  }

  return NextResponse.json({ ok: true, score: scan.data.overallScore });
}
