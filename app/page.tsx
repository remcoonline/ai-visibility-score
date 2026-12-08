'use client';

import React, { useEffect, useRef, useState } from 'react';

type Lang = 'en' | 'es';
type ViewState = 'idle' | 'scanning' | 'results';
type PillarId = 'crawlers' | 'schema' | 'authority' | 'clarity';
type Grade = 'AI Ready' | 'Moderate' | 'Needs Work';

interface PillarResult { id: PillarId; score: number; status: 'pass' | 'warn' | 'fail'; findings: string[] }
interface ScanResponse {
  url: string;
  domain: string;
  overallScore: number;
  grade: Grade;
  scannedAt: string;
  pillars: PillarResult[];
  recommendations: { priority: 'high' | 'medium' | 'low'; title: string; detail: string }[];
}

const COPY = {
  en: {
    badge: 'FREE AI SEARCH & GEO AUDIT',
    title: 'AI Visibility Score',
    subtitle: 'See how easily ChatGPT, Perplexity, Claude, and Google AI Overviews can crawl, understand, and cite your website.',
    placeholder: 'Enter your website URL (e.g. yoursite.com)',
    cta: 'Run Free Scan',
    scanningTitle: 'Auditing AI Search Readiness...',
    scanSteps: [
      'Checking robots.txt & AI crawler permissions (GPTBot, ClaudeBot)...',
      'Inspecting /llms.txt & JSON-LD structured schema...',
      'Evaluating semantic clarity & LLM citation signals...',
    ],
    gradeLabels: { 'AI Ready': 'AI Ready', Moderate: 'Moderate Visibility', 'Needs Work': 'Needs Optimization' } as Record<Grade, string>,
    pillarNames: {
      crawlers: 'AI Crawlers & llms.txt',
      schema: 'Structured Schema & Entities',
      authority: 'Citation & Authority Signals',
      clarity: 'Semantic Content Clarity',
    } as Record<PillarId, string>,
    priority: { high: 'HIGH', medium: 'MEDIUM', low: 'LOW' },
    recsTitle: 'Top Priority Fixes',
    copyBtn: 'Copy Summary',
    copiedBtn: 'Copied!',
    resetBtn: 'Scan Another URL',
    errorDefault: 'Could not scan that URL. Please check the domain and try again.',
  },
  es: {
    badge: 'AUDITORÍA GRATUITA DE VISIBILIDAD IA',
    title: 'Puntaje de Visibilidad IA',
    subtitle: 'Descubre qué tan fácil pueden rastrear, comprender y citar tu sitio web ChatGPT, Perplexity, Claude y Google AI.',
    placeholder: 'Ingresa tu sitio web (ej. tusitio.com)',
    cta: 'Analizar Gratis',
    scanningTitle: 'Auditando preparación para motores de IA...',
    scanSteps: [
      'Verificando robots.txt y permisos para bots de IA (GPTBot, ClaudeBot)...',
      'Analizando /llms.txt y datos estructurados JSON-LD...',
      'Evaluando claridad semántica y señales de citación...',
    ],
    gradeLabels: { 'AI Ready': 'Listo para IA', Moderate: 'Visibilidad Moderada', 'Needs Work': 'Necesita Optimización' } as Record<Grade, string>,
    pillarNames: {
      crawlers: 'Rastreadores IA y llms.txt',
      schema: 'Schema Estructurado y Entidades',
      authority: 'Señales de Autoridad y Citación',
      clarity: 'Claridad Semántica del Contenido',
    } as Record<PillarId, string>,
    priority: { high: 'ALTA', medium: 'MEDIA', low: 'BAJA' },
    recsTitle: 'Mejoras Prioritarias',
    copyBtn: 'Copiar Resumen',
    copiedBtn: '¡Copiado!',
    resetBtn: 'Analizar Otro Sitio',
    errorDefault: 'No se pudo analizar esa URL. Verifica el dominio e intenta de nuevo.',
  },
};

const scoreColor = (s: number) => (s >= 75 ? '#10b981' : s >= 50 ? '#f59e0b' : '#ef4444');
const priorityColor = { high: '#ef4444', medium: '#f59e0b', low: '#64748b' };
const card: React.CSSProperties = { backgroundColor: '#ffffff', border: '1px solid #e2e8f0', borderRadius: 14 };

export default function AIVisibilityScannerPage() {
  const [lang, setLang] = useState<Lang>('en');
  const [urlInput, setUrlInput] = useState('');
  const [view, setView] = useState<ViewState>('idle');
  const [scanStep, setScanStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Language from ?lang=es|en, else browser locale
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get('lang')?.toLowerCase();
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
  }, [view, result, error, lang]);

  // Tell the parent which view is showing so it can scroll (aivs:view)
  useEffect(() => {
    if (window.parent !== window) window.parent.postMessage({ type: 'aivs:view', view }, '*');
  }, [view]);

  useEffect(() => {
    if (view !== 'scanning') return;
    setScanStep(0);
    const id = setInterval(() => setScanStep((s) => (s < 2 ? s + 1 : s)), 900);
    return () => clearInterval(id);
  }, [view]);

  const t = COPY[lang];

  const handleScan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setError(null);
    setView('scanning');
    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urlInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || t.errorDefault);
        setView('idle');
        return;
      }
      setResult(data);
      setView('results');
    } catch {
      setError(t.errorDefault);
      setView('idle');
    }
  };

  const handleCopySummary = async () => {
    if (!result) return;
    const summary = [
      `AI Visibility Score — ${result.domain}: ${result.overallScore}/100 (${t.gradeLabels[result.grade]})`,
      ...result.pillars.map((p) => `- ${t.pillarNames[p.id]}: ${p.score}/100`),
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
        backgroundColor: '#f8fafc',
        color: '#0f172a',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        padding: '28px 24px 36px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12 }}>
        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: '#2563eb', backgroundColor: '#dbeafe', padding: '5px 10px', borderRadius: 999 }}>
          {t.badge}
        </span>
        <div style={{ display: 'inline-flex', backgroundColor: '#e2e8f0', borderRadius: 8, padding: 2 }}>
          {(['en', 'es'] as Lang[]).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setLang(code)}
              style={{
                border: 'none', borderRadius: 6, padding: '4px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                backgroundColor: lang === code ? '#ffffff' : 'transparent',
                color: lang === code ? '#0f172a' : '#475569',
                boxShadow: lang === code ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
              }}
            >
              {code.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {view === 'idle' && (
        <div style={{ ...card, padding: '32px 24px', textAlign: 'center', boxShadow: '0 4px 20px rgba(15,23,42,0.04)' }}>
          <h1 style={{ fontSize: 28, fontWeight: 800, margin: '0 0 10px' }}>{t.title}</h1>
          <p style={{ fontSize: 15, lineHeight: 1.55, color: '#475569', maxWidth: 560, margin: '0 auto 24px' }}>{t.subtitle}</p>
          <form onSubmit={handleScan} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, maxWidth: 580, margin: '0 auto' }}>
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder={t.placeholder}
              required
              aria-label={t.placeholder}
              style={{ flex: '1 1 280px', padding: '13px 16px', fontSize: 15, borderRadius: 10, border: '1px solid #cbd5e1', outline: 'none', color: '#0f172a' }}
            />
            <button type="submit" style={{ flex: '0 0 auto', padding: '13px 24px', fontSize: 15, fontWeight: 700, borderRadius: 10, border: 'none', backgroundColor: '#2563eb', color: '#ffffff', cursor: 'pointer' }}>
              {t.cta}
            </button>
          </form>
          {error && <p role="alert" style={{ marginTop: 14, fontSize: 13, color: '#dc2626', fontWeight: 500 }}>{error}</p>}
        </div>
      )}

      {view === 'scanning' && (
        <div style={{ ...card, padding: '48px 24px', textAlign: 'center' }}>
          <div style={{ width: 42, height: 42, margin: '0 auto 18px', borderRadius: '50%', border: '4px solid #dbeafe', borderTopColor: '#2563eb', animation: 'aivs-spin 0.9s linear infinite' }} />
          <style>{`@keyframes aivs-spin { to { transform: rotate(360deg); } }`}</style>
          <h2 style={{ fontSize: 20, fontWeight: 700, margin: '0 0 8px' }}>{t.scanningTitle}</h2>
          <p style={{ fontSize: 14, color: '#475569', margin: 0 }}>{t.scanSteps[scanStep]}</p>
        </div>
      )}

      {view === 'results' && result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ ...card, padding: 24, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 20 }}>
            <div>
              <div style={{ fontSize: 13, color: '#64748b', fontWeight: 600 }}>{result.domain}</div>
              <div style={{ fontSize: 36, fontWeight: 800, color: scoreColor(result.overallScore), lineHeight: 1.15, margin: '4px 0' }}>
                {result.overallScore}
                <span style={{ fontSize: 18, color: '#94a3b8', fontWeight: 600 }}>/100</span>
              </div>
              <span style={{ display: 'inline-block', fontSize: 12, fontWeight: 700, padding: '4px 10px', borderRadius: 999, backgroundColor: '#f1f5f9', color: scoreColor(result.overallScore) }}>
                {t.gradeLabels[result.grade]}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" onClick={handleCopySummary} style={{ padding: '10px 16px', fontSize: 13, fontWeight: 600, borderRadius: 9, border: '1px solid #cbd5e1', backgroundColor: '#ffffff', color: '#0f172a', cursor: 'pointer' }}>
                {copied ? t.copiedBtn : t.copyBtn}
              </button>
              <button type="button" onClick={() => { setResult(null); setView('idle'); }} style={{ padding: '10px 16px', fontSize: 13, fontWeight: 600, borderRadius: 9, border: 'none', backgroundColor: '#0f172a', color: '#ffffff', cursor: 'pointer' }}>
                {t.resetBtn}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
            {result.pillars.map((p) => (
              <div key={p.id} style={{ ...card, borderRadius: 12, padding: 18 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 14, fontWeight: 700 }}>{t.pillarNames[p.id]}</span>
                  <span style={{ fontSize: 14, fontWeight: 800, color: scoreColor(p.score) }}>{p.score}/100</span>
                </div>
                <div style={{ height: 6, width: '100%', backgroundColor: '#e2e8f0', borderRadius: 999, overflow: 'hidden', marginBottom: 12 }}>
                  <div style={{ height: '100%', width: `${p.score}%`, backgroundColor: scoreColor(p.score), transition: 'width 0.5s ease' }} />
                </div>
                <ul style={{ margin: 0, paddingLeft: 16, fontSize: 13, color: '#475569', lineHeight: 1.5 }}>
                  {p.findings.map((f, i) => <li key={i} style={{ marginBottom: 4 }}>{f}</li>)}
                </ul>
              </div>
            ))}
          </div>

          {result.recommendations.length > 0 && (
            <div style={{ ...card, borderRadius: 12, padding: 20 }}>
              <h3 style={{ fontSize: 15, fontWeight: 700, margin: '0 0 12px' }}>{t.recsTitle}</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {result.recommendations.map((r, i) => (
                  <div key={i} style={{ padding: '12px 14px', borderRadius: 9, backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderLeft: `4px solid ${priorityColor[r.priority]}` }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>
                      <span style={{ color: priorityColor[r.priority], fontSize: 11, marginRight: 8 }}>{t.priority[r.priority]}</span>
                      {r.title}
                    </div>
                    <div style={{ fontSize: 12.5, color: '#475569', marginTop: 3 }}>{r.detail}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
