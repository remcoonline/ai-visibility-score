'use client';

import React, { useEffect, useRef, useState } from 'react';

type Lang = 'en' | 'es';
type ViewState = 'idle' | 'scanning' | 'results';
type PillarId = 'crawlers' | 'schema' | 'authority' | 'clarity' | 'local' | 'mentions';
type Grade = 'AI Ready' | 'Moderate' | 'Needs Work';
type CheckStatus = 'pass' | 'partial' | 'fail' | 'unknown';

interface CheckResult { id: string; label: string; status: CheckStatus; points: number; max: number; evidence: string; fix?: string }
interface PillarResult { id: PillarId; score: number; status: 'pass' | 'warn' | 'fail'; checks: CheckResult[]; skipped?: boolean }
interface ScanResponse {
  url: string;
  domain: string;
  overallScore: number;
  grade: Grade;
  scannedAt: string;
  durationMs: number;
  filesScanned: string[];
  passed: number;
  totalChecks: number;
  pillars: PillarResult[];
  recommendations: { priority: 'high' | 'medium' | 'low'; title: string; detail: string; checkId: string; pointsAvailable: number }[];
}

const BOOKING_URL = 'https://api.leadconnectorhq.com/widget/bookings/ai-lead-finders';

const COPY = {
  en: {
    badge: 'FREE AI SEARCH & GEO AUDIT',
    title: 'AI Visibility Score',
    subtitle: 'See how easily ChatGPT, Perplexity, Claude, and Google AI Overviews can crawl, understand, and cite your website.',
    aeo: 'Stop guessing how AI sees your business. Get an instant Answer Engine Optimization (AEO) readiness score with exact, point-by-point evidence from your live site.',
    subnote: 'Real-time site audit · Takes ~20 seconds',
    placeholder: 'Enter your website URL (e.g. yoursite.com)',
    cta: 'Run Free Scan',
    scanningTitle: 'Auditing AI Search Readiness...',
    scanSteps: [
      'Checking robots.txt for 8 AI crawlers (GPTBot, ClaudeBot, PerplexityBot, Bingbot)...',
      'Reading llms.txt, sitemap and JSON-LD structured data...',
      'Testing headings, direct answers and FAQ content...',
      'Verifying trust signals: HTTPS, canonical, about & contact pages...',
      'Checking local presence: address, phone, Google profile & reviews...',
      'Calculating your score and top fixes...',
    ],
    gradeLabels: { 'AI Ready': 'AI Ready', Moderate: 'Moderate Visibility', 'Needs Work': 'Needs Optimization' } as Record<Grade, string>,
    pillarNames: {
      crawlers: 'AI Crawler Access',
      schema: 'Structured Data',
      clarity: 'Answer-Ready Content',
      authority: 'Trust & Entity Signals',
      local: 'Local Presence',
      mentions: 'Live AI Mentions',
    } as Record<PillarId, string>,
    pillarDesc: {
      crawlers: 'Can ChatGPT, Claude, Perplexity, Gemini and Bing read your site?',
      schema: 'The machine-readable facts about your business that engines can verify.',
      clarity: 'Is your page written the way AI engines quote answers?',
      authority: 'Signals that prove a real, trustworthy company stands behind the site.',
      local: 'Can AI confirm where you work and how to reach you?',
      mentions: 'Do AI engines name you when buyers ask who to hire?',
    } as Record<PillarId, string>,
    status: { pass: 'Pass', partial: 'Partial', fail: 'Fail', unknown: 'Not measured' } as Record<CheckStatus, string>,
    summaryLine: (p: number, t: number, f: number, s: string) => `${p} of ${t} checks passed · ${f} files scanned in ${s}s`,
    na: 'N/A',
    liveBadge: 'LIVE',
    checksPassed: (p: number, n: number) => `${p} of ${n} passed`,
    priority: { high: 'HIGH', medium: 'MEDIUM', low: 'LOW' },
    recsTitle: 'Start with these fixes',
    pts: 'pts',
    allFixes: 'All fixes',
    showChecks: 'Show all checks',
    hideChecks: 'Hide checks',
    fixLabel: 'Fix',
    ctaTitle: 'Want these fixed for you?',
    ctaSub: 'AI Lead Finders implements every fix on this list. Book a free strategy call.',
    ctaBtn: 'Book a Free Call',
    perfect: 'Every check passed. Your site is fully ready for AI answers.',
    copyBtn: 'Copy Summary',
    copiedBtn: 'Copied!',
    resetBtn: 'Scan Another URL',
    errorDefault: 'Could not scan that URL. Please check the domain and try again.',
    lead: {
      title: 'Email me this report',
      sub: 'Get the full report with your score and top fixes sent to your inbox.',
      first: 'First name', last: 'Last name', email: 'Email', phone: 'Phone (US)',
      phonePh: '(908) 555-1234', emailPh: 'you@company.com',
      send: 'Email My Report', sending: 'Sending...',
      done: 'Sent! Check your inbox for your AI Visibility Report. Please check your spam folder.',
      badEmail: 'Enter a valid email, like name@company.com.',
      badPhone: 'Enter a valid 10-digit US phone, like (908) 555-1234.',
      badFirst: 'Enter your first name.',
      consent1: 'By checking this box, I consent to receive non-marketing text messages from LEGACY ASSOCIATES BUILDERS CORP dba AI Lead Finders about my request, including appointment reminders, account notifications and customer care. Message frequency varies. Message and data rates may apply. Text HELP for assistance, reply STOP to opt out.',
      consent2: 'By checking this box, I consent to receive marketing and promotional text messages from LEGACY ASSOCIATES BUILDERS CORP dba AI Lead Finders, including special offers, discounts and service updates, at the phone number provided. Message frequency varies. Message and data rates may apply. Text HELP for assistance, reply STOP to opt out. Consent is not a condition of purchase.',
      privacy: 'Privacy Policy', terms: 'Terms of Service',
    },
  },
  es: {
    badge: 'AUDITORÍA GRATUITA DE VISIBILIDAD IA',
    title: 'Puntaje de Visibilidad IA',
    subtitle: 'Descubre qué tan fácil pueden rastrear, comprender y citar tu sitio web ChatGPT, Perplexity, Claude y Google AI.',
    aeo: 'Deja de adivinar cómo te ve la IA. Obtén al instante tu puntaje de preparación AEO (Answer Engine Optimization) con evidencia exacta, punto por punto, de tu sitio en vivo.',
    subnote: 'Auditoría en tiempo real · Toma ~20 segundos',
    placeholder: 'Ingresa tu sitio web (ej. tusitio.com)',
    cta: 'Analizar Gratis',
    scanningTitle: 'Auditando preparación para motores de IA...',
    scanSteps: [
      'Revisando robots.txt para 8 rastreadores IA (GPTBot, ClaudeBot, PerplexityBot, Bingbot)...',
      'Leyendo llms.txt, sitemap y datos estructurados JSON-LD...',
      'Evaluando encabezados, respuestas directas y preguntas frecuentes...',
      'Verificando señales de confianza: HTTPS, canónica, páginas de nosotros y contacto...',
      'Revisando presencia local: dirección, teléfono, perfil de Google y reseñas...',
      'Calculando tu puntaje y las mejoras principales...',
    ],
    gradeLabels: { 'AI Ready': 'Listo para IA', Moderate: 'Visibilidad Moderada', 'Needs Work': 'Necesita Optimización' } as Record<Grade, string>,
    pillarNames: {
      crawlers: 'Acceso de Rastreadores IA',
      schema: 'Datos Estructurados',
      clarity: 'Contenido Listo para Respuestas',
      authority: 'Señales de Confianza y Entidad',
      local: 'Presencia Local',
      mentions: 'Menciones en IA en Vivo',
    } as Record<PillarId, string>,
    pillarDesc: {
      crawlers: '¿Pueden ChatGPT, Claude, Perplexity, Gemini y Bing leer tu sitio?',
      schema: 'Los datos legibles por máquina sobre tu negocio que los motores pueden verificar.',
      clarity: '¿Tu página está escrita como los motores de IA citan respuestas?',
      authority: 'Señales que prueban que una empresa real y confiable respalda el sitio.',
      local: '¿Puede la IA confirmar dónde trabajas y cómo contactarte?',
      mentions: '¿Te nombran los motores de IA cuando preguntan a quién contratar?',
    } as Record<PillarId, string>,
    status: { pass: 'Aprobado', partial: 'Parcial', fail: 'Falla', unknown: 'No medido' } as Record<CheckStatus, string>,
    summaryLine: (p: number, t: number, f: number, s: string) => `${p} de ${t} pruebas aprobadas · ${f} archivos analizados en ${s}s`,
    na: 'N/D',
    liveBadge: 'EN VIVO',
    checksPassed: (p: number, n: number) => `${p} de ${n} aprobadas`,
    priority: { high: 'ALTA', medium: 'MEDIA', low: 'BAJA' },
    recsTitle: 'Empieza por estas mejoras',
    pts: 'pts',
    allFixes: 'Todas las mejoras',
    showChecks: 'Ver todas las pruebas',
    hideChecks: 'Ocultar pruebas',
    fixLabel: 'Solución',
    ctaTitle: '¿Quieres que lo arreglemos por ti?',
    ctaSub: 'AI Lead Finders implementa cada mejora de esta lista. Agenda una llamada estratégica gratis.',
    ctaBtn: 'Agendar Llamada Gratis',
    perfect: 'Todas las pruebas aprobadas. Tu sitio está listo para las respuestas de IA.',
    copyBtn: 'Copiar Resumen',
    copiedBtn: '¡Copiado!',
    resetBtn: 'Analizar Otro Sitio',
    errorDefault: 'No se pudo analizar esa URL. Verifica el dominio e intenta de nuevo.',
    lead: {
      title: 'Envíame este reporte',
      sub: 'Recibe el reporte completo con tu puntaje y las mejoras prioritarias en tu correo.',
      first: 'Nombre', last: 'Apellido', email: 'Correo', phone: 'Teléfono (EE.UU.)',
      phonePh: '(908) 555-1234', emailPh: 'tu@empresa.com',
      send: 'Enviar Mi Reporte', sending: 'Enviando...',
      done: '¡Enviado! Revisa tu correo para ver tu Reporte de Visibilidad IA. Revisa también tu carpeta de spam.',
      badEmail: 'Ingresa un correo válido, como nombre@empresa.com.',
      badPhone: 'Ingresa un teléfono de EE.UU. de 10 dígitos, como (908) 555-1234.',
      badFirst: 'Ingresa tu nombre.',
      consent1: 'Al marcar esta casilla, acepto recibir mensajes de texto no promocionales de LEGACY ASSOCIATES BUILDERS CORP dba AI Lead Finders sobre mi solicitud, incluyendo recordatorios de citas, notificaciones de cuenta y servicio al cliente. La frecuencia de mensajes varía. Pueden aplicar tarifas de mensajes y datos. Envía HELP para ayuda, responde STOP para cancelar.',
      consent2: 'Al marcar esta casilla, acepto recibir mensajes de texto promocionales y de marketing de LEGACY ASSOCIATES BUILDERS CORP dba AI Lead Finders, incluyendo ofertas especiales, descuentos y novedades del servicio, al número proporcionado. La frecuencia de mensajes varía. Pueden aplicar tarifas de mensajes y datos. Envía HELP para ayuda, responde STOP para cancelar. El consentimiento no es condición de compra.',
      privacy: 'Política de Privacidad', terms: 'Términos del Servicio',
    },
  },
};

/** Live-formats US numbers as (908) 555-1234. */
function formatUsPhone(raw: string) {
  let d = raw.replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('1')) d = d.slice(1);
  d = d.slice(0, 10);
  if (d.length < 4) return d.length ? `(${d}` : '';
  if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}
const isUsPhone = (v: string) => /^[2-9]\d{2}[2-9]\d{6}$/.test(v.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''));
const isEmail = (v: string) => /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(v.trim());
const SITE = 'https://aileadfinders.com';

const BRAND = { navy: '#000723', navy2: '#031126', gold: '#FCBF49', ink: '#003049', body: '#344054', light: '#F0F3F4' };
const FONT = 'Roboto, Inter, system-ui, -apple-system, "Segoe UI", sans-serif';

const scoreColor = (s: number) => (s >= 75 ? '#10b981' : s >= 50 ? '#f59e0b' : '#ef4444');
const priorityColor = { high: '#ef4444', medium: '#f59e0b', low: '#64748b' };
const statusColor: Record<CheckStatus, string> = { pass: '#10b981', partial: '#f59e0b', fail: '#ef4444', unknown: '#94a3b8' };
const statusIcon: Record<CheckStatus, string> = { pass: '✓', partial: '!', fail: '✕', unknown: '?' };
const card: React.CSSProperties = { backgroundColor: '#ffffff', border: '1px solid rgba(252,191,73,0.25)', borderRadius: 16, color: '#003049' };

export default function AIVisibilityScannerPage() {
  const [lang, setLang] = useState<Lang>('en');
  const [urlInput, setUrlInput] = useState('');
  const [view, setView] = useState<ViewState>('idle');
  const [scanStep, setScanStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [openPillars, setOpenPillars] = useState<Record<string, boolean>>({});
  const [showAllFixes, setShowAllFixes] = useState(false);
  const [lead, setLead] = useState({ firstName: '', lastName: '', email: '', phone: '', c1: false, c2: false, hp: '' });
  const [leadErr, setLeadErr] = useState<string | null>(null);
  const [leadState, setLeadState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const containerRef = useRef<HTMLDivElement>(null);

  // Language from ?lang=es|en, else browser locale
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    const pre = qs.get('url');
    if (pre) setUrlInput(pre);
    const p = qs.get('lang')?.toLowerCase();
    if (p === 'es' || p === 'en') setLang(p);
    else if (navigator.language?.toLowerCase().startsWith('es')) setLang('es');
  }, []);

  // Tell the GHL parent page our height (aivs:height)
  useEffect(() => {
    const postHeight = () => {
      if (!containerRef.current || window.parent === window) return;
      const height = Math.ceil(containerRef.current.getBoundingClientRect().height);
      if (height > 200) window.parent.postMessage({ type: 'aivs:height', height }, '*');
    };
    postHeight();
    const ro = new ResizeObserver(postHeight);
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('resize', postHeight);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', postHeight);
    };
  }, [view, result, error, lang, leadState, leadErr]);

  // Tell the parent which view is showing so it can scroll (aivs:view)
  useEffect(() => {
    if (window.parent !== window) window.parent.postMessage({ type: 'aivs:view', view }, '*');
  }, [view]);

  useEffect(() => {
    if (view !== 'scanning') return;
    setScanStep(0);
    const id = setInterval(() => setScanStep((s) => Math.min(s + 1, COPY.en.scanSteps.length - 1)), 1300);
    return () => clearInterval(id);
  }, [view]);

  const t = COPY[lang];

  const runScanRequest = async (url: string, scanLang: Lang) => {
    setError(null);
    setLeadState('idle');
    setLeadErr(null);
    setView('scanning');
    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, lang: scanLang }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || t.errorDefault);
        setView('idle');
        return;
      }
      setResult(data);
      setOpenPillars({});
      setShowAllFixes(false);
      setView('results');
    } catch {
      setError(t.errorDefault);
      setView('idle');
    }
  };

  const handleScan = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    runScanRequest(urlInput.trim(), lang);
  };

  // Switching language on the results screen re-runs the scan so evidence and fixes are translated.
  const switchLang = (code: Lang) => {
    if (code === lang) return;
    setLang(code);
    if (view === 'results' && result) runScanRequest(result.url, code);
  };

  const handleSendReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!result) return;
    const L = t.lead;
    if (!lead.firstName.trim()) return setLeadErr(L.badFirst);
    if (!isEmail(lead.email)) return setLeadErr(L.badEmail);
    if (!isUsPhone(lead.phone)) return setLeadErr(L.badPhone);
    setLeadErr(null);
    setLeadState('sending');
    try {
      const res = await fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: result.url,
          firstName: lead.firstName,
          lastName: lead.lastName,
          email: lead.email.trim(),
          phone: lead.phone,
          smsTransactional: lead.c1,
          smsMarketing: lead.c2,
          company_site: lead.hp,
          lang,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLeadErr(data?.error || t.errorDefault);
        setLeadState('idle');
        return;
      }
      setLeadState('sent');
      if (window.parent !== window) window.parent.postMessage({ type: 'aivs:lead', score: result.overallScore }, '*');
    } catch {
      setLeadErr(t.errorDefault);
      setLeadState('idle');
    }
  };

  const inputStyle: React.CSSProperties = { width: '100%', padding: '12px 16px', fontSize: 14, borderRadius: 10, border: '1px solid #d0d5dd', outline: 'none', color: BRAND.navy2, background: '#fff', fontFamily: FONT };
  const labelStyle: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 500, color: BRAND.ink, marginBottom: 6 };

  const handleCopySummary = async () => {
    if (!result) return;
    const summary = [
      `AI Visibility Score — ${result.domain}: ${result.overallScore}/100 (${t.gradeLabels[result.grade]})`,
      t.summaryLine(result.passed, result.totalChecks, result.filesScanned.length, (result.durationMs / 1000).toFixed(1)),
      ...result.pillars.map((p) => `- ${t.pillarNames[p.id]}: ${p.skipped ? t.na : `${p.score}/100`}`),
      ...result.recommendations.slice(0, 3).map((r, i) => `${i + 1}. ${r.title}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div
      ref={containerRef}
      style={{
        background: `radial-gradient(1200px 400px at 50% -10%, rgba(252,191,73,0.12), transparent 60%), ${BRAND.navy}`,
        color: '#ffffff',
        fontFamily: FONT,
        padding: '28px 24px 36px',
        maxWidth: 740,
        margin: '0 auto',
        borderRadius: 16,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12 }}>
        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: BRAND.gold, backgroundColor: 'rgba(252,191,73,0.12)', border: '1px solid rgba(252,191,73,0.35)', padding: '5px 12px', borderRadius: 75 }}>
          {t.badge}
        </span>
        <div style={{ display: 'inline-flex', backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 75, padding: 3 }}>
          {(['en', 'es'] as Lang[]).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => switchLang(code)}
              style={{
                border: 'none', borderRadius: 75, padding: '4px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                backgroundColor: lang === code ? BRAND.gold : 'transparent',
                color: lang === code ? BRAND.navy2 : '#cbd5e1',
                boxShadow: lang === code ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
              }}
            >
              {code.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {view === 'idle' && (
        <div style={{ padding: '18px 8px 10px', textAlign: 'center' }}>
          <h1 style={{ fontSize: 34, fontWeight: 500, margin: '0 0 10px', color: '#ffffff', letterSpacing: '-0.01em' }}>{t.title}</h1>
          <p style={{ fontSize: 16, lineHeight: 1.6, color: '#cbd5e1', maxWidth: 580, margin: '0 auto 26px' }}>{t.subtitle}</p>
          <form onSubmit={handleScan} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, maxWidth: 580, margin: '0 auto' }}>
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder={t.placeholder}
              required
              aria-label={t.placeholder}
              style={{ flex: '1 1 280px', padding: '14px 20px', fontSize: 15, borderRadius: 75, border: '1px solid rgba(255,255,255,0.2)', outline: 'none', color: '#ffffff', background: 'rgba(255,255,255,0.06)' }}
            />
            <button type="submit" style={{ flex: '0 0 auto', padding: '14px 28px', fontSize: 15, fontWeight: 700, borderRadius: 75, border: 'none', backgroundColor: BRAND.gold, color: BRAND.navy2, cursor: 'pointer', boxShadow: '0 6px 20px rgba(252,191,73,0.3)' }}>
              {t.cta}
            </button>
          </form>
          <p style={{ fontSize: 15, lineHeight: 1.6, color: '#cbd5e1', maxWidth: 580, margin: '22px auto 6px' }}>{t.aeo}</p>
          <p style={{ fontSize: 13, letterSpacing: '0.02em', color: '#FCBF49', margin: '0 auto' }}>{t.subnote}</p>
          {error && <p role="alert" style={{ marginTop: 14, fontSize: 13, color: '#fca5a5', fontWeight: 500 }}>{error}</p>}
        </div>
      )}

      {view === 'scanning' && (
        <div style={{ padding: '48px 24px', textAlign: 'center' }}>
          <div style={{ width: 42, height: 42, margin: '0 auto 18px', borderRadius: '50%', border: '4px solid rgba(252,191,73,0.2)', borderTopColor: BRAND.gold, animation: 'aivs-spin 0.9s linear infinite' }} />
          <style>{`@keyframes aivs-spin { to { transform: rotate(360deg); } }`}</style>
          <h2 style={{ fontSize: 20, fontWeight: 500, margin: '0 0 8px', color: '#ffffff' }}>{t.scanningTitle}</h2>
          <p style={{ fontSize: 14, color: '#cbd5e1', margin: 0 }}>{t.scanSteps[scanStep]}</p>
        </div>
      )}

      {view === 'results' && result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ ...card, background: BRAND.navy2, color: '#fff', padding: 24, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 20 }}>
            <div>
              <div style={{ fontSize: 13, color: '#cbd5e1', fontWeight: 600 }}>{result.domain}</div>
              <div style={{ fontSize: 36, fontWeight: 800, color: scoreColor(result.overallScore), lineHeight: 1.15, margin: '4px 0' }}>
                {result.overallScore}
                <span style={{ fontSize: 18, color: '#94a3b8', fontWeight: 600 }}>/100</span>
              </div>
              <span style={{ display: 'inline-block', fontSize: 12, fontWeight: 700, padding: '4px 10px', borderRadius: 75, backgroundColor: 'rgba(255,255,255,0.08)', color: scoreColor(result.overallScore) }}>
                {t.gradeLabels[result.grade]}
              </span>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 8 }}>
                {t.summaryLine(result.passed, result.totalChecks, result.filesScanned.length, (result.durationMs / 1000).toFixed(1))}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" onClick={handleCopySummary} style={{ padding: '10px 16px', fontSize: 13, fontWeight: 600, borderRadius: 75, border: '1px solid rgba(255,255,255,0.3)', backgroundColor: 'transparent', color: '#ffffff', cursor: 'pointer' }}>
                {copied ? t.copiedBtn : t.copyBtn}
              </button>
              <button type="button" onClick={() => { setResult(null); setView('idle'); }} style={{ padding: '10px 16px', fontSize: 13, fontWeight: 600, borderRadius: 75, border: 'none', backgroundColor: BRAND.gold, color: BRAND.navy2, cursor: 'pointer' }}>
                {t.resetBtn}
              </button>
            </div>
          </div>

          <div style={{ ...card, borderRadius: 12, padding: 20 }}>
            <h3 style={{ fontSize: 17, fontWeight: 700, margin: '0 0 12px', color: BRAND.ink }}>{t.recsTitle}</h3>
            {result.recommendations.length === 0 ? (
              <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#047857' }}>✓ {t.perfect}</p>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {(showAllFixes ? result.recommendations : result.recommendations.slice(0, 3)).map((r, i) => (
                    <div key={r.checkId} style={{ display: 'flex', gap: 12, padding: '12px 14px', borderRadius: 10, backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderLeft: `4px solid ${priorityColor[r.priority]}` }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: BRAND.ink, minWidth: 22 }}>{String(i + 1).padStart(2, '0')}</div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 700, color: BRAND.ink }}>
                          <span style={{ color: priorityColor[r.priority], fontSize: 11, marginRight: 8 }}>{t.priority[r.priority]}</span>
                          {r.title}
                        </div>
                        <div style={{ fontSize: 12.5, color: BRAND.body, marginTop: 3 }}>{r.detail}</div>
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#047857', whiteSpace: 'nowrap' }}>+{r.pointsAvailable} {t.pts}</div>
                    </div>
                  ))}
                </div>
                {result.recommendations.length > 3 && (
                  <button type="button" onClick={() => setShowAllFixes(!showAllFixes)} style={{ marginTop: 10, background: 'none', border: 'none', color: BRAND.ink, fontWeight: 700, fontSize: 13, cursor: 'pointer', padding: 0 }}>
                    {showAllFixes ? '−' : '+'} {t.allFixes} ({result.recommendations.length})
                  </button>
                )}
                <div style={{ marginTop: 14, padding: 16, borderRadius: 12, background: BRAND.navy2, color: '#fff', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>{t.ctaTitle}</div>
                    <div style={{ fontSize: 13, color: '#cbd5e1' }}>{t.ctaSub}</div>
                  </div>
                  <a href={BOOKING_URL} target="_blank" rel="noopener" style={{ padding: '11px 20px', borderRadius: 75, background: BRAND.gold, color: BRAND.navy2, fontWeight: 700, fontSize: 14, textDecoration: 'none' }}>{t.ctaBtn}</a>
                </div>
              </>
            )}
          </div>

          <div style={{ ...card, padding: 24, border: `2px solid ${BRAND.gold}`, boxShadow: '0 10px 30px rgba(252,191,73,0.18)' }}>
            {leadState === 'sent' ? (
              <p role="status" style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#047857', textAlign: 'center' }}>✓ {t.lead.done}</p>
            ) : (
              <form onSubmit={handleSendReport} noValidate>
                <h3 style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 500, color: BRAND.ink }}>{t.lead.title}</h3>
                <p style={{ margin: '0 0 16px', fontSize: 14, color: BRAND.body }}>{t.lead.sub}</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
                  <label><span style={labelStyle}>{t.lead.first} *</span>
                    <input style={inputStyle} value={lead.firstName} autoComplete="given-name" onChange={(e) => setLead({ ...lead, firstName: e.target.value })} /></label>
                  <label><span style={labelStyle}>{t.lead.last}</span>
                    <input style={inputStyle} value={lead.lastName} autoComplete="family-name" onChange={(e) => setLead({ ...lead, lastName: e.target.value })} /></label>
                  <label><span style={labelStyle}>{t.lead.email} *</span>
                    <input style={inputStyle} type="email" inputMode="email" autoComplete="email" placeholder={t.lead.emailPh} value={lead.email} onChange={(e) => setLead({ ...lead, email: e.target.value })} /></label>
                  <label><span style={labelStyle}>{t.lead.phone} *</span>
                    <input style={inputStyle} type="tel" inputMode="tel" autoComplete="tel-national" placeholder={t.lead.phonePh} value={lead.phone} onChange={(e) => setLead({ ...lead, phone: formatUsPhone(e.target.value) })} /></label>
                </div>
                <input tabIndex={-1} autoComplete="off" aria-hidden="true" value={lead.hp} onChange={(e) => setLead({ ...lead, hp: e.target.value })} style={{ position: 'absolute', left: -9999, width: 1, height: 1, opacity: 0 }} />
                {[['c1', t.lead.consent1], ['c2', t.lead.consent2]].map(([k, txt]) => (
                  <label key={k} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 12, fontSize: 11.5, lineHeight: 1.45, color: BRAND.body, cursor: 'pointer' }}>
                    <input type="checkbox" style={{ marginTop: 2 }} checked={lead[k as 'c1' | 'c2']} onChange={(e) => setLead({ ...lead, [k]: e.target.checked })} />
                    <span>{txt}</span>
                  </label>
                ))}
                {leadErr && <p role="alert" style={{ margin: '12px 0 0', fontSize: 13, color: '#dc2626', fontWeight: 600 }}>{leadErr}</p>}
                <button type="submit" disabled={leadState === 'sending'} style={{ marginTop: 14, width: '100%', padding: '13px 18px', fontSize: 15, fontWeight: 700, borderRadius: 75, border: 'none', backgroundColor: BRAND.gold, color: BRAND.navy2, cursor: leadState === 'sending' ? 'wait' : 'pointer', opacity: leadState === 'sending' ? 0.7 : 1 }}>
                  {leadState === 'sending' ? t.lead.sending : t.lead.send}
                </button>
                <p style={{ margin: '10px 0 0', fontSize: 11.5, textAlign: 'center', color: '#64748b' }}>
                  <a href={`${SITE}/privacy-policy`} target="_blank" rel="noopener" style={{ color: '#475569' }}>{t.lead.privacy}</a> | <a href={`${SITE}/terms-and-conditions`} target="_blank" rel="noopener" style={{ color: '#475569' }}>{t.lead.terms}</a>
                </p>
              </form>
            )}
          </div>

          <style>{`.aivs-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-flow:row dense;gap:12px}.aivs-open{grid-column:1/-1}.aivs-toggle:focus-visible{outline:2px solid #FCBF49;outline-offset:6px;border-radius:6px}@media(max-width:560px){.aivs-grid{grid-template-columns:minmax(0,1fr)}}`}</style>
          <div className="aivs-grid">
            {result.pillars.map((p) => {
              const open = openPillars[p.id] ?? false;
              return (
                <div key={p.id} className={open ? 'aivs-open' : undefined} style={{ ...card, borderRadius: 12, padding: 18 }}>
                  <button
                    type="button"
                    className="aivs-toggle"
                    onClick={() => setOpenPillars({ ...openPillars, [p.id]: !open })}
                    aria-expanded={open}
                    style={{ border: 'none', background: 'none', padding: 0, font: 'inherit', textAlign: 'left', cursor: 'pointer', display: 'block', width: '100%' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 6 }}>
                      <span style={{ fontSize: 15, fontWeight: 700, color: BRAND.ink }}>
                        {t.pillarNames[p.id]}
                        {p.id === 'mentions' && !p.skipped && (
                          <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 800, letterSpacing: '0.06em', color: '#dc2626', border: '1px solid #fecaca', borderRadius: 75, padding: '1px 6px', verticalAlign: 'middle' }}>● {t.liveBadge}</span>
                        )}
                      </span>
                      <span style={{ fontSize: 15, fontWeight: 800, color: p.skipped ? '#64748b' : scoreColor(p.score), whiteSpace: 'nowrap' }}>{p.skipped ? t.na : `${p.score}/100`}</span>
                    </div>
                    <div style={{ fontSize: 12.5, color: '#64748b', marginBottom: 10 }}>{p.skipped ? p.checks[0].evidence : t.pillarDesc[p.id]}</div>
                    <div style={{ height: 6, width: '100%', backgroundColor: '#e2e8f0', borderRadius: 999, overflow: 'hidden' }}>
                      <div style={{ height: '100%', width: p.skipped ? '0%' : `${p.score}%`, backgroundColor: scoreColor(p.score), transition: 'width 0.5s ease' }} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginTop: 10, fontSize: 12.5, color: BRAND.body }}>
                      <span>{p.skipped ? t.status.unknown : t.checksPassed(p.checks.filter((c) => c.status === 'pass').length, p.checks.length)}</span>
                      <span style={{ fontWeight: 700, color: BRAND.ink }}>{open ? `▴ ${t.hideChecks}` : `▾ ${t.showChecks}`}</span>
                    </div>
                  </button>
                  {open && (
                    <ul style={{ listStyle: 'none', margin: '14px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {p.checks.map((c) => (
                        <li key={c.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', paddingTop: 10, borderTop: '1px solid #eef2f6' }}>
                          <span aria-hidden="true" style={{ flex: '0 0 22px', height: 22, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 800, color: '#fff', backgroundColor: statusColor[c.status] }}>{statusIcon[c.status]}</span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 13.5, fontWeight: 700, color: BRAND.ink }}>{c.label}</span>
                              <span style={{ fontSize: 11.5, fontWeight: 700, color: statusColor[c.status], whiteSpace: 'nowrap' }}>{t.status[c.status]}</span>
                            </div>
                            <div style={{ fontSize: 12.5, color: BRAND.body, marginTop: 2, overflowWrap: 'anywhere' }}>{c.evidence}</div>
                            {c.fix && <div style={{ fontSize: 12.5, color: BRAND.ink, marginTop: 4 }}><b>{t.fixLabel}:</b> {c.fix}</div>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
