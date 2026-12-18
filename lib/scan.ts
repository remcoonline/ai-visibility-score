import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';


export interface PillarResult {
  id: 'crawlers' | 'schema' | 'authority' | 'clarity';
  score: number;
  status: 'pass' | 'warn' | 'fail';
  findings: string[];
}

export interface ScanResponse {
  url: string;
  domain: string;
  overallScore: number;
  grade: 'AI Ready' | 'Moderate' | 'Needs Work';
  scannedAt: string;
  pillars: PillarResult[];
  recommendations: { priority: 'high' | 'medium' | 'low'; title: string; detail: string }[];
  /** Ready-to-publish llms.txt draft, only when the site has none. */
  llmsDraft?: string;
}

const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'PerplexityBot', 'Google-Extended'];
const MAX_HTML_BYTES = 2_000_000;

function normalizeUrl(raw: string): URL | null {
  try {
    const trimmed = String(raw).trim();
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (!parsed.hostname.includes('.')) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Blocks scans of localhost / private networks (SSRF protection). */
function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('::ffff:127.') || v6.startsWith('::ffff:10.') || v6.startsWith('::ffff:192.168.');
}

async function hostIsPublic(hostname: string): Promise<boolean> {
  if (process.env.AIVS_ALLOW_PRIVATE === '1') return true; // local testing only
  try {
    const records = await lookup(hostname, { all: true });
    return records.length > 0 && records.every((r) => !isPrivateAddress(r.address));
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AIVisibilityScanner/1.0; +https://aileadfinders.com)',
        Accept: 'text/html,text/plain,application/xhtml+xml',
      },
      redirect: 'follow',
      cache: 'no-store',
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res: Response, cap = MAX_HTML_BYTES): Promise<string> {
  const text = await res.text();
  return text.length > cap ? text.slice(0, cap) : text;
}

/**
 * robots.txt check. Handles grouped User-agent lines (several agents sharing one rule set)
 * and lets a bot-specific group override the wildcard group, as crawlers actually do.
 */
function checkRobotsForBots(robotsText: string) {
  type Group = { agents: string[]; disallowRoot: boolean; allowRoot: boolean };
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const rawLine of robotsText.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], disallowRoot: false, allowRoot: false };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'disallow' && value === '/') current.disallowRoot = true;
    if (key === 'allow' && value === '/') current.allowRoot = true;
  }

  const groupFor = (agent: string) =>
    groups.find((g) => g.agents.includes(agent)) ?? groups.find((g) => g.agents.includes('*'));
  const blocked = (g?: Group) => Boolean(g && g.disallowRoot && !g.allowRoot);

  const wildcardBlocked = blocked(groups.find((g) => g.agents.includes('*')));
  const blockedBots = AI_BOTS.filter((bot) => blocked(groupFor(bot.toLowerCase())));
  return { blockedBots, wildcardBlocked };
}

function extractJsonLd(html: string): Record<string, unknown>[] {
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const schemas: Record<string, unknown>[] = [];
  let match: RegExpExecArray | null;
  const push = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj['@graph'])) (obj['@graph'] as unknown[]).forEach(push);
    else schemas.push(obj);
  };
  while ((match = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (Array.isArray(parsed)) parsed.forEach(push);
      else push(parsed);
    } catch {
      /* ignore malformed JSON-LD */
    }
  }
  return schemas;
}

const clamp = (n: number) => Math.max(0, Math.min(100, n));

const decodeEntities = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function metaContent(html: string, attr: 'name' | 'property', key: string): string {
  const re = new RegExp(`<meta[^>]*${attr}=["']${key}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
  return content ? decodeEntities(content).trim() : '';
}

const firstString = (v: unknown): string => {
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return firstString(v[0]);
  return '';
};

/**
 * Builds a starter llms.txt (https://llmstxt.org format) from what the page already says:
 * business name, summary, contact facts from JSON-LD, main sections and internal links.
 */
function buildLlmsDraft(html: string, pageUrl: URL, schemas: Record<string, unknown>[]): string {
  const biz =
    schemas.find((s) => /Organization|LocalBusiness|Service|Agent|Business|Store/i.test(String(s['@type'] ?? ''))) ?? {};
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  const name =
    firstString(biz['name']) ||
    metaContent(html, 'property', 'og:site_name') ||
    title.split(/\s[|\-–—:]\s/)[0] ||
    pageUrl.hostname.replace(/^www\./, '');
  const summary =
    firstString(biz['description']) || metaContent(html, 'name', 'description') || metaContent(html, 'property', 'og:description');

  const facts: string[] = [];
  const phone = firstString(biz['telephone']);
  if (phone) facts.push(`- Phone: ${phone}`);
  const email = firstString(biz['email']);
  if (email) facts.push(`- Email: ${email}`);
  const addr = biz['address'] as Record<string, unknown> | undefined;
  if (addr && typeof addr === 'object') {
    const parts = ['streetAddress', 'addressLocality', 'addressRegion', 'postalCode'].map((k) => firstString(addr[k])).filter(Boolean);
    if (parts.length) facts.push(`- Address: ${parts.join(', ')}`);
  }
  const area = biz['areaServed'];
  const areaText = Array.isArray(area)
    ? area.map((a) => (typeof a === 'string' ? a : firstString((a as Record<string, unknown>)?.['name']))).filter(Boolean).join(', ')
    : typeof area === 'string'
      ? area
      : firstString((area as Record<string, unknown> | undefined)?.['name']);
  if (areaText) facts.push(`- Service area: ${areaText}`);
  facts.push(`- Website: ${pageUrl.origin}/`);

  const h2s = Array.from(html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi))
    .map((m) => stripTags(m[1]))
    .filter((t) => t.length > 2 && t.length < 120);
  const topics = Array.from(new Set(h2s)).slice(0, 12);

  const links = new Map<string, string>();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = stripTags(m[2]);
    if (!text || text.length > 60) continue;
    try {
      const u = new URL(decodeEntities(m[1]), pageUrl);
      if (u.hostname.replace(/^www\./, '') !== pageUrl.hostname.replace(/^www\./, '')) continue;
      if (!/^https?:$/.test(u.protocol) || /\.(png|jpe?g|gif|svg|webp|pdf|css|js)$/i.test(u.pathname)) continue;
      u.hash = '';
      const key = u.toString();
      if (key !== `${pageUrl.origin}/` && !links.has(key)) links.set(key, text);
    } catch {
      /* skip bad hrefs */
    }
    if (links.size >= 15) break;
  }

  const profiles = schemas
    .flatMap((s) => (Array.isArray(s['sameAs']) ? s['sameAs'] : s['sameAs'] ? [s['sameAs']] : []))
    .filter((v): v is string => typeof v === 'string' && /^https?:\/\//.test(v));

  const out: string[] = [`# ${name}`, ''];
  if (summary) out.push(`> ${summary}`, '');
  out.push('## Key facts', ...facts, '');
  if (topics.length) out.push('## What this site covers', ...topics.map((t) => `- ${t}`), '');
  out.push('## Main pages', `- [Home](${pageUrl.origin}/)`, ...Array.from(links, ([u, t]) => `- [${t}](${u})`), '');
  if (profiles.length) out.push('## Official profiles', ...Array.from(new Set(profiles)).slice(0, 8).map((p) => `- ${p}`), '');
  return out.join('\n').trim() + '\n';
}

export type ScanResult =
  | { ok: true; status: 200; data: ScanResponse }
  | { ok: false; status: number; error: string };

export async function runScan(rawUrl: string): Promise<ScanResult> {
  try {
    const targetUrl = normalizeUrl(rawUrl ?? '');
    if (!targetUrl) {
      return { ok: false, status: 400, error: 'Please enter a valid website URL (e.g., https://example.com).' };
    }
    if (!(await hostIsPublic(targetUrl.hostname))) {
      return { ok: false, status: 400, error: `Could not resolve ${targetUrl.hostname} to a public website.` };
    }

    const origin = targetUrl.origin;
    const [pageRes, robotsRes, llmsRes] = await Promise.all([
      fetchWithTimeout(targetUrl.toString(), 9000),
      fetchWithTimeout(`${origin}/robots.txt`, 5000),
      fetchWithTimeout(`${origin}/llms.txt`, 5000),
    ]);

    if (!pageRes || !pageRes.ok) {
      return { ok: false, status: 502, error: `Unable to reach ${targetUrl.hostname} (HTTP ${pageRes?.status ?? 'timeout'}).` };
    }

    const html = await readCapped(pageRes);
    const robotsText = robotsRes && robotsRes.ok ? await readCapped(robotsRes, 200_000) : '';
    let hasLlmsTxt = false;
    if (llmsRes && llmsRes.ok) {
      const ct = (llmsRes.headers.get('content-type') || '').toLowerCase();
      const body = (await readCapped(llmsRes, 50_000)).trim();
      // Many sites return their HTML 404 page with status 200 — don't count that.
      hasLlmsTxt = !ct.includes('html') && body.length > 20 && !/^<!doctype|^<html/i.test(body);
    }

    // PILLAR 1: AI crawlers & llms.txt (25%)
    let crawlerScore = 70;
    const crawlerFindings: string[] = [];
    if (robotsText) {
      const { blockedBots, wildcardBlocked } = checkRobotsForBots(robotsText);
      if (wildcardBlocked && blockedBots.length === AI_BOTS.length) {
        crawlerScore -= 45;
        crawlerFindings.push('robots.txt blocks all crawlers (User-agent: * Disallow: /).');
      } else if (blockedBots.length > 0) {
        crawlerScore -= Math.min(45, blockedBots.length * 10);
        crawlerFindings.push(`Blocked AI bots in robots.txt: ${blockedBots.join(', ')}.`);
      } else {
        crawlerScore += 15;
        crawlerFindings.push('All major AI search bots (GPTBot, ClaudeBot, PerplexityBot) are permitted.');
      }
    } else {
      crawlerFindings.push('No robots.txt found; AI crawlers default to allowed.');
    }
    if (hasLlmsTxt) {
      crawlerScore += 15;
      crawlerFindings.push('/llms.txt file detected for LLM-friendly site indexing.');
    } else {
      crawlerFindings.push('Missing /llms.txt manifest for direct LLM context ingestion.');
    }
    crawlerScore = clamp(crawlerScore);

    // PILLAR 2: Structured schema & entities (30%)
    const schemas = extractJsonLd(html);
    const schemaTypes = new Set<string>();
    let hasSameAs = false;
    for (const item of schemas) {
      const rawType = item['@type'];
      if (typeof rawType === 'string') schemaTypes.add(rawType);
      if (Array.isArray(rawType)) rawType.forEach((t) => typeof t === 'string' && schemaTypes.add(t));
      if (item['sameAs']) hasSameAs = true;
    }
    let schemaScore = 20;
    const schemaFindings: string[] = [];
    if (schemas.length > 0) {
      schemaScore += 35;
      schemaFindings.push(`Detected ${schemas.length} JSON-LD item(s): ${Array.from(schemaTypes).slice(0, 5).join(', ') || 'untyped'}.`);
    } else {
      schemaFindings.push('No JSON-LD structured data found on the page.');
    }
    const highValueTypes = ['Organization', 'LocalBusiness', 'FAQPage', 'Article', 'Product', 'WebSite', 'Person', 'RealEstateAgent', 'HomeAndConstructionBusiness'];
    const matchedHighValue = highValueTypes.filter((t) => schemaTypes.has(t));
    if (matchedHighValue.length > 0) schemaScore += Math.min(25, matchedHighValue.length * 10);
    if (hasSameAs) {
      schemaScore += 20;
      schemaFindings.push('Entity disambiguation found via schema sameAs social/knowledge links.');
    } else if (schemas.length > 0) {
      schemaFindings.push('Add sameAs links in JSON-LD to connect your brand entity across platforms.');
    }
    schemaScore = clamp(schemaScore);

    // PILLAR 3: Citation & authority signals (20%)
    let authorityScore = 30;
    const authorityFindings: string[] = [];
    const finalUrl = pageRes.url ? new URL(pageRes.url) : targetUrl;
    const hasCanonical = /<link[^>]*rel=["']canonical["'][^>]*>/i.test(html);
    const hasOgTitle = /<meta[^>]*property=["']og:title["'][^>]*>/i.test(html);
    const hasMetaDesc = /<meta[^>]*name=["']description["'][^>]*>/i.test(html);
    const hasAuthor = /rel=["']author["']/i.test(html) || /name=["']author["']/i.test(html) || schemaTypes.has('Person');

    if (finalUrl.protocol === 'https:') {
      authorityScore += 15;
      authorityFindings.push('Served securely over HTTPS.');
    } else {
      authorityFindings.push('Site is not served over HTTPS.');
    }
    if (hasCanonical) {
      authorityScore += 15;
      authorityFindings.push('Canonical URL tag properly configured.');
    } else {
      authorityFindings.push('Missing <link rel="canonical"> tag.');
    }
    if (hasOgTitle && hasMetaDesc) {
      authorityScore += 20;
      authorityFindings.push('OpenGraph and meta description summaries are present.');
    } else {
      authorityFindings.push('Incomplete meta description or OpenGraph metadata.');
    }
    if (hasAuthor) {
      authorityScore += 20;
      authorityFindings.push('Authorship / E-E-A-T attribution signals detected.');
    } else {
      authorityFindings.push('No explicit author metadata detected for E-E-A-T attribution.');
    }
    authorityScore = clamp(authorityScore);

    // PILLAR 4: Semantic content clarity (25%)
    let clarityScore = 25;
    const clarityFindings: string[] = [];
    const h1Count = (html.match(/<h1\b[^>]*>/gi) || []).length;
    const h2Count = (html.match(/<h2\b[^>]*>/gi) || []).length;
    const hasSemanticMain = /<(main|article|section)\b/i.test(html);
    const textOnly = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&[a-z#0-9]+;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const wordCount = textOnly ? textOnly.split(' ').length : 0;

    if (h1Count === 1) {
      clarityScore += 20;
      clarityFindings.push('Single, clear <h1> primary topic heading detected.');
    } else {
      clarityFindings.push(h1Count === 0 ? 'Missing <h1> heading.' : `Multiple <h1> tags (${h1Count}) dilute topic focus.`);
    }
    if (h2Count >= 2) {
      clarityScore += 20;
      clarityFindings.push(`Well-structured content hierarchy with ${h2Count} <h2> subheadings.`);
    } else {
      clarityFindings.push('Add descriptive <h2> question/topic subheadings for RAG chunking.');
    }
    if (hasSemanticMain) {
      clarityScore += 15;
      clarityFindings.push('Uses semantic HTML5 containers (<main>, <article>, or <section>).');
    }
    if (wordCount >= 300) {
      clarityScore += 20;
      clarityFindings.push(`Substantive extractable copy (~${wordCount} words) for LLM summarization.`);
    } else {
      clarityFindings.push(`Low extractable text (~${wordCount} words); page may rely heavily on client-side JS.`);
    }
    clarityScore = clamp(clarityScore);

    const overallScore = Math.round(crawlerScore * 0.25 + schemaScore * 0.3 + authorityScore * 0.2 + clarityScore * 0.25);
    const grade: ScanResponse['grade'] = overallScore >= 75 ? 'AI Ready' : overallScore >= 50 ? 'Moderate' : 'Needs Work';
    const getStatus = (s: number): PillarResult['status'] => (s >= 75 ? 'pass' : s >= 50 ? 'warn' : 'fail');

    const pillars: PillarResult[] = [
      { id: 'crawlers', score: crawlerScore, status: getStatus(crawlerScore), findings: crawlerFindings },
      { id: 'schema', score: schemaScore, status: getStatus(schemaScore), findings: schemaFindings },
      { id: 'authority', score: authorityScore, status: getStatus(authorityScore), findings: authorityFindings },
      { id: 'clarity', score: clarityScore, status: getStatus(clarityScore), findings: clarityFindings },
    ];

    const recommendations: ScanResponse['recommendations'] = [];
    if (schemas.length === 0) {
      recommendations.push({ priority: 'high', title: 'Add Organization & FAQPage JSON-LD schema', detail: 'Embed structured JSON-LD in your <head> so LLMs can verify your brand entity, offerings, and Q&A pairs.' });
    }
    if (wordCount < 300) {
      recommendations.push({ priority: 'high', title: 'Ensure core copy is server-rendered (SSR/SSG)', detail: 'AI crawlers often skip heavy client-side JavaScript; render key answers directly in the initial HTML.' });
    }
    if (robotsText && checkRobotsForBots(robotsText).blockedBots.length > 0) {
      recommendations.push({ priority: 'high', title: 'Unblock AI crawlers in robots.txt', detail: 'Allow GPTBot, ClaudeBot, PerplexityBot and OAI-SearchBot so answer engines can read and cite your pages.' });
    }
    if (!hasLlmsTxt) {
      recommendations.push({ priority: 'medium', title: 'Publish an /llms.txt file at your domain root', detail: 'Provide a clean Markdown index of your core services, pricing, and docs for AI answer engines.' });
    }
    if (!hasAuthor) {
      recommendations.push({ priority: 'medium', title: 'Add author / business-owner attribution', detail: 'Name the people behind the business (author meta or Person schema) to strengthen E-E-A-T trust signals.' });
    }
    if (!hasCanonical || !hasMetaDesc) {
      recommendations.push({ priority: 'low', title: 'Complete canonical and meta summary tags', detail: 'Add a <link rel="canonical"> and a concise meta description to prevent duplicate-source ambiguity.' });
    }
    const order = { high: 0, medium: 1, low: 2 } as const;
    recommendations.sort((a, b) => order[a.priority] - order[b.priority]);

    const payload: ScanResponse = {
      url: targetUrl.toString(),
      domain: targetUrl.hostname,
      overallScore,
      grade,
      scannedAt: new Date().toISOString(),
      pillars,
      recommendations,
      ...(hasLlmsTxt ? {} : { llmsDraft: buildLlmsDraft(html, finalUrl, schemas) }),
    };
    return { ok: true, status: 200, data: payload };
  } catch {
    return { ok: false, status: 500, error: 'Unexpected server error while scanning website.' };
  }
}
