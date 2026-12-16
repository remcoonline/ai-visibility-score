import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { parse, type HTMLElement } from 'node-html-parser';
import { scoreLocal } from './local';
import { runAiMentions, type MentionsResult } from './ai-mentions';

/* ------------------------------------------------------------------------ *
 * AI Visibility Score v2 — evidence-based readiness scan.
 *
 * 6 pillars, 45 checks. Every check returns a status
 * (pass / partial / fail / unknown), the points it earned, and the
 * evidence it measured. "unknown" means we could not measure it; it is
 * left out of the total instead of being guessed.
 *
 *   crawlers   AI crawler access          15%
 *   schema     Structured data            20%
 *   clarity    Answer-ready content       15%
 *   authority  Trust & entity signals     15%
 *   local      Local presence             15%
 *   mentions   Live AI mentions           20%  (needs an AI key)
 *
 * Each pillar is scored 0-100 from its checks, then weighted. A pillar that
 * could not run is "skipped": shown as N/A and the others are re-weighted.
 *
 * Pillar ids are kept from v1 so the GoHighLevel custom fields keep working.
 * ------------------------------------------------------------------------ */

export type Lang = 'en' | 'es';
export type PillarId = 'crawlers' | 'schema' | 'clarity' | 'authority' | 'local' | 'mentions';
export type CheckStatus = 'pass' | 'partial' | 'fail' | 'unknown';

export interface CheckResult {
  id: string;
  label: string;
  status: CheckStatus;
  points: number;
  max: number;
  evidence: string;
  fix?: string;
}

export interface PillarResult {
  id: PillarId;
  /** 0-100 percentage, used for bars, colors and GHL fields */
  score: number;
  status: 'pass' | 'warn' | 'fail';
  checks: CheckResult[];
  /** v1 compatibility: one line per check */
  findings: string[];
  /** true when nothing in the pillar could be measured (e.g. no AI key): excluded from the overall score */
  skipped?: boolean;
}

export interface ScanResponse {
  version: 2;
  url: string;
  finalUrl: string;
  domain: string;
  overallScore: number;
  grade: 'AI Ready' | 'Moderate' | 'Needs Work';
  scannedAt: string;
  durationMs: number;
  filesScanned: string[];
  passed: number;
  totalChecks: number;
  pillars: PillarResult[];
  recommendations: { priority: 'high' | 'medium' | 'low'; title: string; detail: string; checkId: string; /** overall-score points this fix is worth */ pointsAvailable: number }[];
}

export type ScanResult =
  | { ok: true; status: 200; data: ScanResponse }
  | { ok: false; status: number; error: string };

const MAX_HTML_BYTES = 3_000_000;
const UA = 'Mozilla/5.0 (compatible; AIVisibilityScanner/2.0; +https://aileadfinders.com/score)';

/* --------------------------------- i18n ---------------------------------- */

type T = { en: string; es: string };
const tr = (lang: Lang, t: T) => t[lang];

/** Check catalog: label + the fix shown when the check is not a pass. */
const CATALOG: Record<string, { label: T; fix: T }> = {
  // Pillar 1: crawlers
  reachable: {
    label: { en: 'Homepage reachable by AI crawlers', es: 'Página principal accesible para rastreadores IA' },
    fix: { en: 'Make sure the homepage returns HTTP 200 to normal requests (no login wall, bot block or error page).', es: 'Asegúrate de que la página principal responda HTTP 200 a solicitudes normales (sin muro de login, bloqueo de bots ni página de error).' },
  },
  robots_present: {
    label: { en: 'robots.txt present and readable', es: 'robots.txt presente y legible' },
    fix: { en: 'Publish a robots.txt at your domain root that allows AI crawlers and lists your sitemap.', es: 'Publica un robots.txt en la raíz del dominio que permita los rastreadores IA e incluya tu sitemap.' },
  },
  bot_gptbot: { label: { en: 'GPTBot (OpenAI) allowed', es: 'GPTBot (OpenAI) permitido' }, fix: { en: 'Allow GPTBot in robots.txt (User-agent: GPTBot / Allow: /).', es: 'Permite GPTBot en robots.txt (User-agent: GPTBot / Allow: /).' } },
  bot_oai_searchbot: { label: { en: 'OAI-SearchBot (ChatGPT search) allowed', es: 'OAI-SearchBot (búsqueda de ChatGPT) permitido' }, fix: { en: 'Allow OAI-SearchBot in robots.txt; it decides whether ChatGPT search can show and link your site.', es: 'Permite OAI-SearchBot en robots.txt; decide si la búsqueda de ChatGPT puede mostrar y enlazar tu sitio.' } },
  bot_chatgpt_user: { label: { en: 'ChatGPT-User (live browsing) allowed', es: 'ChatGPT-User (navegación en vivo) permitido' }, fix: { en: 'Allow ChatGPT-User in robots.txt so ChatGPT can open your pages when a user asks about you.', es: 'Permite ChatGPT-User en robots.txt para que ChatGPT abra tus páginas cuando un usuario pregunte por ti.' } },
  bot_claudebot: { label: { en: 'ClaudeBot (Anthropic) allowed', es: 'ClaudeBot (Anthropic) permitido' }, fix: { en: 'Allow ClaudeBot in robots.txt.', es: 'Permite ClaudeBot en robots.txt.' } },
  bot_claude_searchbot: { label: { en: 'Claude-SearchBot (Claude search) allowed', es: 'Claude-SearchBot (búsqueda de Claude) permitido' }, fix: { en: 'Allow Claude-SearchBot in robots.txt.', es: 'Permite Claude-SearchBot en robots.txt.' } },
  bot_perplexitybot: { label: { en: 'PerplexityBot allowed', es: 'PerplexityBot permitido' }, fix: { en: 'Allow PerplexityBot in robots.txt.', es: 'Permite PerplexityBot en robots.txt.' } },
  bot_google_extended: { label: { en: 'Google-Extended (Gemini) allowed', es: 'Google-Extended (Gemini) permitido' }, fix: { en: 'Allow Google-Extended in robots.txt so Gemini can use your content.', es: 'Permite Google-Extended en robots.txt para que Gemini pueda usar tu contenido.' } },
  bot_bingbot: { label: { en: 'Bingbot allowed (powers ChatGPT & Copilot search)', es: 'Bingbot permitido (alimenta la búsqueda de ChatGPT y Copilot)' }, fix: { en: 'Allow Bingbot in robots.txt; Bing’s index feeds ChatGPT search and Microsoft Copilot.', es: 'Permite Bingbot en robots.txt; el índice de Bing alimenta la búsqueda de ChatGPT y Microsoft Copilot.' } },
  indexable: {
    label: { en: 'Page is indexable (no noindex)', es: 'La página es indexable (sin noindex)' },
    fix: { en: 'Remove the noindex meta tag / X-Robots-Tag header from the homepage.', es: 'Elimina la etiqueta meta noindex o el encabezado X-Robots-Tag de la página principal.' },
  },
  llms_txt: {
    label: { en: 'llms.txt guide for AI models', es: 'Guía llms.txt para modelos de IA' },
    fix: { en: 'Publish /llms.txt: a Markdown file with a # title, a one-line summary and links to your key pages.', es: 'Publica /llms.txt: un archivo Markdown con un # título, un resumen de una línea y enlaces a tus páginas clave.' },
  },
  // Pillar 2: schema
  jsonld_present: {
    label: { en: 'Structured data (JSON-LD) present', es: 'Datos estructurados (JSON-LD) presentes' },
    fix: { en: 'Add JSON-LD structured data to the homepage <head>.', es: 'Agrega datos estructurados JSON-LD en el <head> de la página principal.' },
  },
  org_schema: {
    label: { en: 'Organization / business schema describes the company', es: 'Schema de Organización / negocio describe la empresa' },
    fix: { en: 'Add Organization (or LocalBusiness) schema with name, url and logo.', es: 'Agrega schema Organization (o LocalBusiness) con name, url y logo.' },
  },
  faq_schema: {
    label: { en: 'FAQ / HowTo / Q&A schema on answerable content', es: 'Schema FAQ / HowTo / Q&A en contenido con respuestas' },
    fix: { en: 'Mark up your visible FAQ with FAQPage schema (questions and answers must match the page).', es: 'Marca tu FAQ visible con schema FAQPage (las preguntas y respuestas deben coincidir con la página).' },
  },
  same_as: {
    label: { en: 'sameAs links tie the brand to its profiles', es: 'Enlaces sameAs conectan la marca con sus perfiles' },
    fix: { en: 'Add a sameAs list to your Organization schema with your official social and directory profiles (2 or more).', es: 'Agrega una lista sameAs a tu schema Organization con tus perfiles oficiales en redes y directorios (2 o más).' },
  },
  website_schema: {
    label: { en: 'WebSite schema names the site', es: 'Schema WebSite nombra el sitio' },
    fix: { en: 'Add WebSite schema with name and url (and publisher pointing to your Organization).', es: 'Agrega schema WebSite con name y url (y publisher apuntando a tu Organization).' },
  },
  contact_schema: {
    label: { en: 'Contact details in schema (phone, email or address)', es: 'Datos de contacto en schema (teléfono, correo o dirección)' },
    fix: { en: 'Add telephone, email and/or address to your Organization schema so engines can verify you.', es: 'Agrega telephone, email y/o address a tu schema Organization para que los motores puedan verificarte.' },
  },
  open_graph: {
    label: { en: 'Open Graph title and description', es: 'Título y descripción Open Graph' },
    fix: { en: 'Add og:title and og:description meta tags.', es: 'Agrega las etiquetas meta og:title y og:description.' },
  },
  // Pillar 3: clarity
  title_tag: {
    label: { en: 'Title tag states what you are', es: 'La etiqueta title dice qué eres' },
    fix: { en: 'Write a 30–70 character title that names your service and brand.', es: 'Escribe un title de 30–70 caracteres que nombre tu servicio y tu marca.' },
  },
  meta_description: {
    label: { en: 'Meta description answers the first question', es: 'La meta descripción responde la primera pregunta' },
    fix: { en: 'Write a 70–160 character meta description that says what you do and for whom.', es: 'Escribe una meta descripción de 70–160 caracteres que diga qué haces y para quién.' },
  },
  single_h1: {
    label: { en: 'One clear H1 headline', es: 'Un solo titular H1 claro' },
    fix: { en: 'Use exactly one H1 that states the page topic.', es: 'Usa exactamente un H1 que indique el tema de la página.' },
  },
  question_headings: {
    label: { en: 'Headings phrased as buyer questions', es: 'Encabezados escritos como preguntas del cliente' },
    fix: { en: 'Rewrite 3+ section headings as the literal questions buyers ask (e.g. “How does it work?”).', es: 'Reescribe 3+ encabezados como las preguntas reales de tus clientes (ej. “¿Cómo funciona?”).' },
  },
  visible_faq: {
    label: { en: 'A visible FAQ or Q&A section', es: 'Una sección visible de preguntas frecuentes' },
    fix: { en: 'Add a visible FAQ section with 3+ real customer questions and direct answers.', es: 'Agrega una sección visible de preguntas frecuentes con 3+ preguntas reales y respuestas directas.' },
  },
  word_count: {
    label: { en: 'Enough substance to quote', es: 'Suficiente contenido para citar' },
    fix: { en: 'Add more server-rendered text (600+ words) explaining services, process and proof.', es: 'Agrega más texto renderizado en el servidor (600+ palabras) sobre servicios, proceso y pruebas.' },
  },
  direct_answer: {
    label: { en: 'A direct answer near the top', es: 'Una respuesta directa cerca del inicio' },
    fix: { en: 'Right under the H1, add 1–2 sentences an engine could quote verbatim: “[Brand] is a [what] that helps [who] [result].”', es: 'Justo debajo del H1, agrega 1–2 oraciones que un motor pueda citar textualmente: “[Marca] es un [qué] que ayuda a [quién] a [resultado].”' },
  },
  subheadings: {
    label: { en: 'Content broken into sections (H2s)', es: 'Contenido dividido en secciones (H2)' },
    fix: { en: 'Break the page into 3+ H2 sections so engines can lift self-contained answers.', es: 'Divide la página en 3+ secciones H2 para que los motores extraigan respuestas independientes.' },
  },
  // Pillar 4: authority / trust
  https: {
    label: { en: 'Served over HTTPS', es: 'Servido por HTTPS' },
    fix: { en: 'Serve the site over HTTPS and redirect HTTP to HTTPS.', es: 'Sirve el sitio por HTTPS y redirige HTTP a HTTPS.' },
  },
  sitemap: {
    label: { en: 'XML sitemap discoverable', es: 'Sitemap XML localizable' },
    fix: { en: 'Publish /sitemap.xml listing your pages and add a “Sitemap:” line to robots.txt.', es: 'Publica /sitemap.xml con tus páginas y agrega una línea “Sitemap:” a robots.txt.' },
  },
  canonical: {
    label: { en: 'Canonical URL declared', es: 'URL canónica declarada' },
    fix: { en: 'Add <link rel="canonical"> pointing to this page on your own domain.', es: 'Agrega <link rel="canonical"> apuntando a esta página en tu propio dominio.' },
  },
  about_contact: {
    label: { en: 'About or contact page discoverable', es: 'Página “Nosotros” o de contacto localizable' },
    fix: { en: 'Link to an About and a Contact page from the homepage (menu or footer).', es: 'Enlaza una página “Nosotros” y una de Contacto desde la página principal (menú o pie).' },
  },
  favicon: {
    label: { en: 'Favicon or app icon', es: 'Favicon o ícono de la app' },
    fix: { en: 'Add a favicon (<link rel="icon">); engines show it next to citations.', es: 'Agrega un favicon (<link rel="icon">); los motores lo muestran junto a las citas.' },
  },
  og_image: {
    label: { en: 'Social preview image', es: 'Imagen de vista previa social' },
    fix: { en: 'Add an og:image (1200×630) so links to you show a preview.', es: 'Agrega og:image (1200×630) para que los enlaces muestren una vista previa.' },
  },
  domain_consistent: {
    label: { en: 'Domain resolves consistently', es: 'El dominio resuelve de forma consistente' },
    fix: { en: 'Make the domain you advertise land on the same domain (one www/non-www version, no off-site redirect).', es: 'Haz que el dominio que anuncias llegue al mismo dominio (una sola versión www/sin www, sin redirección externa).' },
  },
  html_lang: {
    label: { en: 'Page language declared', es: 'Idioma de la página declarado' },
    fix: { en: 'Add a lang attribute to the <html> tag (e.g. lang="en").', es: 'Agrega el atributo lang a la etiqueta <html> (ej. lang="es").' },
  },
  author_signals: {
    label: { en: 'Author / people behind the business (E-E-A-T)', es: 'Autor / personas detrás del negocio (E-E-A-T)' },
    fix: { en: 'Name the people behind the business: author meta tag, Person schema or a founder/team section.', es: 'Nombra a las personas detrás del negocio: meta author, schema Person o una sección de fundador/equipo.' },
  },
  image_alt: {
    label: { en: 'Images described with alt text', es: 'Imágenes descritas con texto alt' },
    fix: { en: 'Give every image an alt attribute (descriptive, or alt="" if purely decorative).', es: 'Dale a cada imagen un atributo alt (descriptivo, o alt="" si es decorativa).' },
  },
  // Pillar 5: local presence
  local_schema: {
    label: { en: 'Local business schema', es: 'Schema de negocio local' },
    fix: { en: 'Add LocalBusiness (or a subtype) schema with your address, phone and service area.', es: 'Agrega schema LocalBusiness (o un subtipo) con tu dirección, teléfono y zona de servicio.' },
  },
  local_address: {
    label: { en: 'Business address AI can read', es: 'Dirección del negocio legible para la IA' },
    fix: { en: 'Put your address or service area in your business schema, not only in the page text.', es: 'Pon tu dirección o zona de servicio en el schema de tu negocio, no solo en el texto de la página.' },
  },
  local_phone: {
    label: { en: 'Phone number AI can read', es: 'Teléfono legible para la IA' },
    fix: { en: 'Publish your phone in schema (telephone) and as a click-to-call tel: link.', es: 'Publica tu teléfono en el schema (telephone) y como enlace tel: para llamar.' },
  },
  local_nap: {
    label: { en: 'Phone and city match between schema and page', es: 'Teléfono y ciudad coinciden entre schema y página' },
    fix: { en: 'Use identical name, address and phone in your schema, footer and directory listings.', es: 'Usa el mismo nombre, dirección y teléfono en el schema, el pie de página y los directorios.' },
  },
  local_gbp: {
    label: { en: 'Google Business Profile linked', es: 'Perfil de Negocio de Google enlazado' },
    fix: { en: 'Link your Google Maps / Business Profile from the site and from schema sameAs.', es: 'Enlaza tu Perfil de Negocio de Google o Google Maps desde el sitio y desde sameAs en el schema.' },
  },
  local_reviews: {
    label: { en: 'Reviews and star ratings', es: 'Reseñas y calificaciones' },
    fix: { en: 'Link your real Google, Yelp or BBB reviews, and mark up genuine ratings with review schema.', es: 'Enlaza tus reseñas reales de Google, Yelp o BBB, y marca las calificaciones genuinas con schema de reseñas.' },
  },
  // Pillar 6: live AI mentions
  ai_recommended: {
    label: { en: 'Recommended by AI engines in your area', es: 'Recomendado por motores de IA en tu zona' },
    fix: { en: 'Build citations, reviews and local content so AI engines name you when buyers ask.', es: 'Consigue citas, reseñas y contenido local para que los motores de IA te nombren cuando pregunten los clientes.' },
  },
  ai_recognized: {
    label: { en: 'AI can identify your business', es: 'La IA puede identificar tu negocio' },
    fix: { en: 'Describe your business the same way on your site, Google profile and directories so AI can identify it.', es: 'Describe tu negocio igual en tu sitio, perfil de Google y directorios para que la IA pueda identificarlo.' },
  },
};

const PILLAR_ORDER: PillarId[] = ['crawlers', 'schema', 'authority', 'clarity', 'local', 'mentions'];
/** Overall weights (sum 100). Skipped pillars are dropped and the rest re-normalized. */
export const WEIGHTS: Record<PillarId, number> = { crawlers: 15, schema: 20, authority: 15, clarity: 15, local: 15, mentions: 20 };

/* ------------------------------- network --------------------------------- */

function normalizeUrl(raw: string): URL | null {
  try {
    const trimmed = String(raw).trim();
    if (!trimmed || trimmed.length > 300) return null;
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (!parsed.hostname.includes('.')) return null;
    if (parsed.username || parsed.password) return null;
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
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 192 && b === 0 && Number(ip.split('.')[2]) === 0) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase().replace(/^\[|\]$/g, '');
  // IPv4-mapped / NAT64 forms: ::ffff:1.2.3.4, ::ffff:7f00:1, 64:ff9b::7f00:1
  const mapped = v6.match(/^(?:::ffff:|64:ff9b::)(.+)$/);
  if (mapped) {
    const tail = mapped[1];
    if (isIP(tail) === 4) return isPrivateAddress(tail);
    const hex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16);
      return isPrivateAddress([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
    }
    return true;
  }
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

async function hostIsPublic(hostname: string): Promise<boolean> {
  if (process.env.AIVS_ALLOW_PRIVATE === '1') return true; // local testing only
  if (isIP(hostname)) return !isPrivateAddress(hostname);
  try {
    const records = await lookup(hostname, { all: true });
    return records.length > 0 && records.every((r) => !isPrivateAddress(r.address));
  } catch {
    return false;
  }
}

interface Fetched {
  ok: boolean;
  status: number;
  url: string;
  headers: Headers;
  body: string;
  ms: number;
}

/** Fetch that follows redirects manually so every hop is checked against private networks. */
async function safeFetch(url: string, timeoutMs: number, cap = MAX_HTML_BYTES, accept = 'text/html,application/xhtml+xml,text/plain,*/*;q=0.8'): Promise<Fetched | null> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop < 6; hop++) {
      const host = new URL(current).hostname;
      if (!(await hostIsPublic(host))) return null;
      const res = await fetch(current, {
        signal: controller.signal,
        headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en-US,en;q=0.9,es;q=0.8' },
        redirect: 'manual',
        cache: 'no-store',
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        current = new URL(res.headers.get('location') as string, current).toString();
        continue;
      }
      const text = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        url: current,
        headers: res.headers,
        body: text.length > cap ? text.slice(0, cap) : text,
        ms: Date.now() - started,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ robots.txt ------------------------------- */

interface RobotsGroup { agents: string[]; rules: { allow: boolean; path: string }[] }

export function parseRobots(text: string): { groups: RobotsGroup[]; sitemaps: string[] } {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') current.rules.push({ allow: key === 'allow', path: value });
  }
  return { groups, sitemaps };
}

/** Does a robots path pattern match a URL path? Supports * and $. */
function robotsPatternMatches(pattern: string, path: string): boolean {
  const re = '^' + pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$');
  try {
    return new RegExp(re).test(path);
  } catch {
    return path.startsWith(pattern);
  }
}

/** RFC 9309 evaluation: most specific group, longest matching rule, ties go to Allow. */
export function robotsVerdict(groups: RobotsGroup[], bot: string, path = '/'): { allowed: boolean; group: string } {
  const b = bot.toLowerCase();
  const token = (a: string) => a.split('/')[0].trim();
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && token(a) === b));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'));
  if (!chosen.length) return { allowed: true, group: 'none' };
  const rules = chosen.flatMap((g) => g.rules).filter((r) => r.path !== '' || !r.allow);
  let best: { allow: boolean; len: number } | null = null;
  for (const r of rules) {
    if (r.path === '') continue; // "Disallow:" with no value = allow everything
    if (!robotsPatternMatches(r.path, path)) continue;
    const len = r.path.length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
  }
  return { allowed: best ? best.allow : true, group: specific.length ? bot : '*' };
}

/* ------------------------------- JSON-LD --------------------------------- */

type Node = Record<string, unknown>;

function collectNodes(value: unknown, out: Node[]) {
  if (Array.isArray(value)) {
    value.forEach((v) => collectNodes(v, out));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const obj = value as Node;
  if (obj['@type']) out.push(obj);
  for (const [k, v] of Object.entries(obj)) {
    if (k === '@context') continue;
    if (v && typeof v === 'object') collectNodes(v, out);
  }
}

function typesOf(node: Node): string[] {
  const t = node['@type'];
  const list = Array.isArray(t) ? t : [t];
  return list.filter((x): x is string => typeof x === 'string').map((x) => x.replace(/^https?:\/\/schema\.org\//i, ''));
}

const ORG_TYPES = new Set([
  'Organization', 'Corporation', 'LocalBusiness', 'ProfessionalService', 'NGO', 'EducationalOrganization', 'MedicalOrganization',
  'RealEstateAgent', 'HomeAndConstructionBusiness', 'Store', 'Restaurant', 'LegalService', 'FinancialService', 'AutomotiveBusiness',
  'HealthAndBeautyBusiness', 'FoodEstablishment', 'LodgingBusiness', 'MedicalBusiness', 'EntertainmentBusiness', 'Dentist', 'Physician',
  'Attorney', 'Plumber', 'Electrician', 'RoofingContractor', 'GeneralContractor', 'HVACBusiness', 'InsuranceAgency', 'AccountingService',
  'TravelAgency', 'EmploymentAgency', 'MovingCompany', 'HousePainter', 'Locksmith', 'OnlineBusiness', 'OnlineStore', 'SportsOrganization',
]);
const isOrgType = (t: string) => ORG_TYPES.has(t) || /(Business|Store|Organization|Agency|Contractor)$/.test(t);

/* -------------------------------- helpers -------------------------------- */

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '');
// Explicit "?" / "¿" always counts. Without punctuation, only unambiguous interrogative openers count
// ("How does…", "Why choose…", "Qué incluye…") — not statements like "Who we are" or "What we do".
const QUESTION_START = /^(how|why|when|where|which|cómo|por qué|cuándo|dónde|cuál|cuáles|qué|quién|quiénes)(?=\s|$)/i;
const STATEMENT = /^(who|what)\s+(we|i|you|they|our|us)\b/i;
const isQuestion = (s: string) => /\?\s*$/.test(s) || /^¿/.test(s) || (QUESTION_START.test(s) && !STATEMENT.test(s));
/** Joins every text node with a space, so minified HTML (<p>a</p><p>b</p>) is not glued together. */
function textOf(el: HTMLElement | null | undefined): string {
  if (!el) return '';
  const parts: string[] = [];
  const walk = (n: { nodeType: number; rawText?: string; childNodes?: unknown[]; tagName?: string }) => {
    if (n.nodeType === 3) parts.push(String((n as { text?: string }).text ?? n.rawText ?? ''));
    else (n.childNodes as typeof n[] | undefined)?.forEach(walk);
  };
  walk(el as unknown as Parameters<typeof walk>[0]);
  return norm(parts.join(' '));
}

function mk(lang: Lang, id: string, status: CheckStatus, max: number, evidence: string, partialPoints?: number): CheckResult {
  const c = CATALOG[id];
  const points = status === 'pass' ? max : status === 'partial' ? (partialPoints ?? Math.round(max / 2)) : 0;
  return {
    id,
    label: tr(lang, c.label),
    status,
    points,
    max,
    evidence,
    fix: status === 'pass' || status === 'unknown' ? undefined : tr(lang, c.fix),
  };
}

/* --------------------------------- scan ---------------------------------- */

/** Turns the live AI answers into two scored checks (60 = recommended, 40 = recognized). */
function mentionChecks(lang: Lang, m: MentionsResult | null): CheckResult[] {
  const L = (en: string, es: string) => (lang === 'es' ? es : en);
  if (!m || m.testedEngines.length === 0) {
    const why = !m
      ? L('Live AI test limit reached for now. Scan again in a few minutes.', 'Límite de pruebas de IA alcanzado por ahora. Analiza de nuevo en unos minutos.')
      : !m.configured
        ? L('The live AI test is not connected yet, so this is not scored.', 'La prueba de IA en vivo aún no está conectada, así que no se califica.')
        : L('AI engines did not respond in time, so this is not scored.', 'Los motores de IA no respondieron a tiempo, así que no se califica.');
    return [mk(lang, 'ai_recommended', 'unknown', 60, why), mk(lang, 'ai_recognized', 'unknown', 40, why)];
  }
  const and = L(' and ', ' y ');
  const query = L(
    `"best ${m.category || 'providers'}${m.where ? ` in ${m.where}` : ''}"`,
    `"mejores ${m.category || 'proveedores'}${m.where ? ` en ${m.where}` : ''}"`
  );
  const missed = m.testedEngines.filter((e) => !m.recommendedBy.includes(e));
  const instead = m.competitors.length ? L(` Named instead: ${m.competitors.slice(0, 3).join(', ')}.`, ` Nombró en su lugar: ${m.competitors.slice(0, 3).join(', ')}.`) : '';
  const recommended = !m.recommendedBy.length
    ? mk(lang, 'ai_recommended', 'fail', 60, L(`${missed.join(and)} did not recommend you for ${query}.`, `${missed.join(and)} no te recomendó para ${query}.`) + instead)
    : missed.length
      ? mk(lang, 'ai_recommended', 'partial', 60, L(`${m.recommendedBy.join(and)} recommended you for ${query}; ${missed.join(and)} did not.`, `${m.recommendedBy.join(and)} te recomendó para ${query}; ${missed.join(and)} no.`) + instead, Math.round((60 * m.recommendedBy.length) / m.testedEngines.length))
      : mk(lang, 'ai_recommended', 'pass', 60, L(`${m.recommendedBy.join(and)} recommended you for ${query}.`, `${m.recommendedBy.join(and)} te recomendó para ${query}.`));
  const recognized = m.recognized === null
    ? mk(lang, 'ai_recognized', 'unknown', 40, L('The AI engine did not answer this question in time.', 'El motor de IA no respondió esta pregunta a tiempo.'))
    : m.recognized
      ? mk(lang, 'ai_recognized', 'pass', 40, L(`AI described you as: ${m.service}`, `La IA te describió como: ${m.service}`))
      : mk(lang, 'ai_recognized', 'fail', 40, L('AI could not confidently identify your business by name.', 'La IA no pudo identificar tu negocio por su nombre con certeza.'));
  return [recommended, recognized];
}

export async function runScan(rawUrl: string, langIn: string = 'en', opts: { aiAllowed?: boolean } = {}): Promise<ScanResult> {
  const lang: Lang = langIn === 'es' ? 'es' : 'en';
  const L = (en: string, es: string) => (lang === 'es' ? es : en);
  const started = Date.now();
  try {
    const targetUrl = normalizeUrl(rawUrl ?? '');
    if (!targetUrl) {
      return { ok: false, status: 400, error: L('Please enter a valid website URL (e.g., yoursite.com).', 'Ingresa una URL válida (ej. tusitio.com).') };
    }
    if (!(await hostIsPublic(targetUrl.hostname))) {
      return { ok: false, status: 400, error: L(`Could not resolve ${targetUrl.hostname} to a public website.`, `No se pudo encontrar ${targetUrl.hostname} como sitio web público.`) };
    }

    const origin = targetUrl.origin;
    const [page, robotsRes, llmsRes] = await Promise.all([
      safeFetch(targetUrl.toString(), 10000),
      safeFetch(`${origin}/robots.txt`, 6000, 300_000, 'text/plain,*/*'),
      safeFetch(`${origin}/llms.txt`, 6000, 100_000, 'text/markdown,text/plain,*/*'),
    ]);

    if (!page || !page.ok) {
      return {
        ok: false,
        status: 502,
        error: L(
          `${targetUrl.hostname} did not respond with a page (HTTP ${page?.status ?? 'timeout'}). Check the address and try again.`,
          `${targetUrl.hostname} no respondió con una página (HTTP ${page?.status ?? 'sin respuesta'}). Verifica la dirección e intenta de nuevo.`
        ),
      };
    }

    const finalUrl = new URL(page.url);
    const files = ['homepage'];
    const html = page.body;
    const root = parse(html, { comment: false, blockTextElements: { script: true, style: true, noscript: false, pre: true } });

    // robots.txt (served by the final host if it moved)
    const robotsText = robotsRes && robotsRes.ok && !/^\s*</.test(robotsRes.body) ? robotsRes.body : '';
    // RFC 9309: 4xx = no rules (allowed); 5xx / unreachable = we cannot tell, so report "unknown" instead of guessing.
    const robotsUnknown = !robotsRes || robotsRes.status >= 500;
    if (robotsText) files.push('robots.txt');
    const robots = parseRobots(robotsText);

    // llms.txt
    let llms: { found: boolean; hasTitle: boolean; links: number; chars: number } = { found: false, hasTitle: false, links: 0, chars: 0 };
    if (llmsRes && llmsRes.ok) {
      const ct = (llmsRes.headers.get('content-type') || '').toLowerCase();
      const body = llmsRes.body.trim();
      if (!ct.includes('html') && body.length > 20 && !body.startsWith('<') && !/<(html|body)\b/i.test(body)) {
        llms = { found: true, hasTitle: /^#\s+\S/m.test(body), links: (body.match(/\]\(https?:\/\/[^)]+\)|https?:\/\/\S+/g) || []).length, chars: body.length };
        files.push('llms.txt');
      }
    }

    // sitemap: robots "Sitemap:" lines first, then common locations
    const sitemapCandidates = Array.from(new Set([
      ...robots.sitemaps.slice(0, 2).map((s) => { try { return new URL(s, origin).toString(); } catch { return ''; } }).filter(Boolean),
      `${finalUrl.origin}/sitemap.xml`,
      `${finalUrl.origin}/sitemap_index.xml`,
    ]));
    let sitemap = null as { url: string; urls: number; viaRobots: boolean } | null;
    let sitemapEmpty = null as string | null;
    const sitemapResults = await Promise.all(sitemapCandidates.map((sm) => safeFetch(sm, 6000, 2_000_000, 'application/xml,text/xml,*/*')));
    sitemapCandidates.forEach((sm, i) => {
      const r = sitemapResults[i];
      if (sitemap || !r || !r.ok || !/<(urlset|sitemapindex)\b/i.test(r.body)) return;
      const count = (r.body.match(/<loc>/gi) || []).length;
      if (count > 0) sitemap = { url: sm, urls: count, viaRobots: robots.sitemaps.some((s) => s.includes(new URL(sm).pathname)) };
      else sitemapEmpty = sitemapEmpty || sm;
    });
    if (sitemap || sitemapEmpty) files.push('sitemap');

    /* ---------- parse page ---------- */
    const head = root.querySelector('head');
    const metas = root.querySelectorAll('meta');
    const meta = (sel: string) => {
      const m = sel.match(/^meta\[(name|property)="([^"]+)"\]$/);
      if (!m) return '';
      const [, attr, val] = m;
      const el = metas.find((e) => (e.getAttribute(attr) || '').toLowerCase() === val.toLowerCase());
      return norm(el?.getAttribute('content') || '');
    };
    const titleText = norm(root.querySelector('title')?.text || '');
    const metaDesc = meta('meta[name="description"]');
    const ogTitle = meta('meta[property="og:title"]');
    const ogDesc = meta('meta[property="og:description"]');
    const ogImage = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]');
    const robotsMeta = [meta('meta[name="robots"]'), meta('meta[name="googlebot"]')].join(' ').toLowerCase();
    const xRobots = (page.headers.get('x-robots-tag') || '').toLowerCase();
    const robotsMetaLc = robotsMeta.toLowerCase();
    const canonicalHref = root.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
    const iconLink = root.querySelectorAll('link').some((l) => /(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/i.test(l.getAttribute('rel') || ''));
    const htmlLang = root.querySelector('html')?.getAttribute('lang') || '';
    const authorMeta = meta('meta[name="author"]');
    void head;

    // JSON-LD
    const nodes: Node[] = [];
    let jsonBlocks = 0;
    let jsonErrors = 0;
    for (const s of root.querySelectorAll('script')) {
      if (!/application\/ld\+json/i.test(s.getAttribute('type') || '')) continue;
      jsonBlocks++;
      try {
        collectNodes(JSON.parse(s.rawText.trim()), nodes);
      } catch {
        jsonErrors++;
      }
    }
    const allTypes = Array.from(new Set(nodes.flatMap(typesOf)));

    // visible body text
    const body = root.querySelector('body') || root;
    for (const el of body.querySelectorAll('script, style, noscript, template, svg, iframe')) el.remove();
    const text = textOf(body);
    const words = text ? text.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0;

    const h1s = body.querySelectorAll('h1').map((h) => textOf(h)).filter(Boolean);
    const h2s = body.querySelectorAll('h2').map((h) => textOf(h)).filter(Boolean);
    const subHeads = body.querySelectorAll('h2, h3, h4').map((h) => textOf(h)).filter(Boolean);
    const questionHeads = subHeads.filter(isQuestion);

    /* ================= Pillar 1: crawlers (25) ================= */
    const crawlers: CheckResult[] = [];
    crawlers.push(
      mk(lang, 'reachable', 'pass', 4, L(`Homepage answered HTTP ${page.status} in ${(page.ms / 1000).toFixed(1)}s`, `La página respondió HTTP ${page.status} en ${(page.ms / 1000).toFixed(1)}s`))
    );
    crawlers.push(
      robotsUnknown
        ? mk(lang, 'robots_present', 'unknown', 2, L(`robots.txt could not be read (${robotsRes ? `HTTP ${robotsRes.status}` : 'no response'}) — not scored`, `No se pudo leer robots.txt (${robotsRes ? `HTTP ${robotsRes.status}` : 'sin respuesta'}) — no se califica`))
        : robotsText
        ? mk(lang, 'robots_present', 'pass', 2, L(`Fetched robots.txt, ${robots.groups.length} user-agent group(s)`, `robots.txt leído, ${robots.groups.length} grupo(s) user-agent`))
        : mk(lang, 'robots_present', 'partial', 2, L('No robots.txt found — crawlers default to allowed, but nothing points them to your sitemap', 'No hay robots.txt — los rastreadores entran por defecto, pero nada les indica tu sitemap'), 1)
    );
    const BOTS: [string, string, number][] = [
      ['bot_gptbot', 'GPTBot', 2],
      ['bot_oai_searchbot', 'OAI-SearchBot', 2],
      ['bot_chatgpt_user', 'ChatGPT-User', 1],
      ['bot_claudebot', 'ClaudeBot', 2],
      ['bot_claude_searchbot', 'Claude-SearchBot', 1],
      ['bot_perplexitybot', 'PerplexityBot', 2],
      ['bot_google_extended', 'Google-Extended', 2],
      ['bot_bingbot', 'Bingbot', 2],
    ];
    for (const [id, bot, pts] of BOTS) {
      if (robotsUnknown) {
        crawlers.push(mk(lang, id, 'unknown', pts, L('robots.txt unreadable, so this bot could not be verified', 'robots.txt ilegible, no se pudo verificar este bot')));
        continue;
      }
      if (!robotsText) {
        crawlers.push(mk(lang, id, 'pass', pts, L('No robots.txt, so allowed by default', 'Sin robots.txt, permitido por defecto')));
        continue;
      }
      const v = robotsVerdict(robots.groups, bot, '/');
      const where = v.group === 'none' ? L('no matching group', 'ningún grupo aplica') : `"User-agent: ${v.group}"`;
      crawlers.push(
        v.allowed
          ? mk(lang, id, 'pass', pts, L(`robots.txt ${where} permits crawling`, `robots.txt ${where} permite rastrear`))
          : mk(lang, id, 'fail', pts, L(`robots.txt ${where} blocks the homepage`, `robots.txt ${where} bloquea la página principal`))
      );
    }
    const noindex = /\bnoindex\b|\bnone\b/.test(robotsMetaLc) || /\bnoindex\b|\bnone\b/.test(xRobots);
    crawlers.push(
      noindex
        ? mk(lang, 'indexable', 'fail', 2, L(`noindex found (${xRobots.includes('noindex') ? 'X-Robots-Tag header' : 'meta robots'}) — engines are told not to use this page`, `noindex encontrado (${xRobots.includes('noindex') ? 'encabezado X-Robots-Tag' : 'meta robots'}) — se pide a los motores no usar esta página`))
        : mk(lang, 'indexable', 'pass', 2, L('No noindex directive in meta tags or headers', 'Sin directiva noindex en metas ni encabezados'))
    );
    crawlers.push(
      !llms.found
        ? mk(lang, 'llms_txt', 'fail', 3, L('No llms.txt at the site root', 'No hay llms.txt en la raíz del sitio'))
        : llms.hasTitle && llms.links >= 3
          ? mk(lang, 'llms_txt', 'pass', 3, L(`Found llms.txt (${llms.links} links, ${llms.chars.toLocaleString()} characters)`, `llms.txt encontrado (${llms.links} enlaces, ${llms.chars.toLocaleString()} caracteres)`))
          : mk(lang, 'llms_txt', 'partial', 3, L(`Found llms.txt but it is thin (${llms.hasTitle ? 'has' : 'no'} # title, ${llms.links} links)`, `llms.txt encontrado pero escaso (${llms.hasTitle ? 'con' : 'sin'} # título, ${llms.links} enlaces)`), 2)
    );

    /* ================= Pillar 2: structured data (25) ================= */
    const schema: CheckResult[] = [];
    if (!jsonBlocks) schema.push(mk(lang, 'jsonld_present', 'fail', 5, L('No JSON-LD found on the homepage', 'No se encontró JSON-LD en la página principal')));
    else if (jsonErrors && !nodes.length) schema.push(mk(lang, 'jsonld_present', 'fail', 5, L(`${jsonErrors} JSON-LD block(s) could not be parsed (invalid JSON)`, `${jsonErrors} bloque(s) JSON-LD no se pudieron leer (JSON inválido)`)));
    else if (jsonErrors) schema.push(mk(lang, 'jsonld_present', 'partial', 5, L(`${nodes.length} node(s) parsed, but ${jsonErrors} block(s) are invalid JSON`, `${nodes.length} nodo(s) leídos, pero ${jsonErrors} bloque(s) tienen JSON inválido`), 3));
    else schema.push(mk(lang, 'jsonld_present', 'pass', 5, L(`${nodes.length} JSON-LD node(s) parsed: ${allTypes.slice(0, 6).join(', ')}`, `${nodes.length} nodo(s) JSON-LD leídos: ${allTypes.slice(0, 6).join(', ')}`)));

    const orgScore = (n: Node) => ['name', 'url', 'logo'].filter((k) => n[k]).length;
    const org = nodes.filter((n) => typesOf(n).some(isOrgType)).sort((a, b) => orgScore(b) - orgScore(a))[0];
    if (!org) schema.push(mk(lang, 'org_schema', 'fail', 5, L('No Organization or business schema found', 'No se encontró schema de Organización o negocio')));
    else {
      const has = (k: string) => Boolean(org[k]);
      const missing = ['name', 'url', 'logo'].filter((k) => !has(k));
      const typeName = typesOf(org).find(isOrgType);
      schema.push(
        missing.length === 0
          ? mk(lang, 'org_schema', 'pass', 5, L(`${typeName} with name, url and logo`, `${typeName} con name, url y logo`))
          : mk(lang, 'org_schema', 'partial', 5, L(`${typeName} found, missing: ${missing.join(', ')}`, `${typeName} encontrado, falta: ${missing.join(', ')}`), has('name') ? 3 : 2)
      );
    }

    const faqType = allTypes.find((t) => ['FAQPage', 'HowTo', 'QAPage'].includes(t));
    const faqQuestions = nodes.filter((n) => typesOf(n).includes('Question')).length;
    schema.push(
      faqType
        ? mk(lang, 'faq_schema', 'pass', 4, L(`${faqType} found${faqQuestions ? ` with ${faqQuestions} question(s)` : ''}`, `${faqType} encontrado${faqQuestions ? ` con ${faqQuestions} pregunta(s)` : ''}`))
        : mk(lang, 'faq_schema', 'fail', 4, L('No FAQPage, HowTo or QAPage schema', 'Sin schema FAQPage, HowTo o QAPage'))
    );

    const sameAs = new Set<string>();
    for (const n of nodes.filter((x) => typesOf(x).some((t) => isOrgType(t) || t === 'WebSite'))) {
      const v = n['sameAs'];
      (Array.isArray(v) ? v : [v]).forEach((x) => typeof x === 'string' && /^https?:\/\//i.test(x) && sameAs.add(x.trim().toLowerCase().replace(/\/+$/, '')));
    }
    const sameAsHosts = Array.from(sameAs).map((u) => { try { return bareHost(new URL(u).hostname); } catch { return u; } });
    schema.push(
      sameAs.size >= 2
        ? mk(lang, 'same_as', 'pass', 4, L(`${sameAs.size} profile links: ${sameAsHosts.slice(0, 4).join(', ')}`, `${sameAs.size} enlaces a perfiles: ${sameAsHosts.slice(0, 4).join(', ')}`))
        : sameAs.size === 1
          ? mk(lang, 'same_as', 'partial', 4, L(`Only 1 profile link (${sameAsHosts[0]})`, `Solo 1 enlace a perfil (${sameAsHosts[0]})`), 2)
          : mk(lang, 'same_as', 'fail', 4, L('No sameAs profile links', 'Sin enlaces sameAs a perfiles'))
    );

    schema.push(
      allTypes.includes('WebSite')
        ? mk(lang, 'website_schema', 'pass', 2, L('WebSite schema present', 'Schema WebSite presente'))
        : mk(lang, 'website_schema', 'fail', 2, L('No WebSite schema', 'Sin schema WebSite'))
    );

    const contactKeys = ['telephone', 'email', 'address', 'contactPoint'].filter((k) => nodes.some((n) => n[k]));
    schema.push(
      contactKeys.length
        ? mk(lang, 'contact_schema', 'pass', 2, L(`Schema includes ${contactKeys.join(', ')}`, `El schema incluye ${contactKeys.join(', ')}`))
        : mk(lang, 'contact_schema', 'fail', 2, L('No telephone, email or address in schema', 'Sin telephone, email ni address en el schema'))
    );

    schema.push(
      ogTitle && ogDesc
        ? mk(lang, 'open_graph', 'pass', 3, L('og:title and og:description present', 'og:title y og:description presentes'))
        : ogTitle || ogDesc
          ? mk(lang, 'open_graph', 'partial', 3, L(`Only ${ogTitle ? 'og:title' : 'og:description'} present`, `Solo ${ogTitle ? 'og:title' : 'og:description'} presente`), 1)
          : mk(lang, 'open_graph', 'fail', 3, L('No Open Graph title or description', 'Sin título ni descripción Open Graph'))
    );

    /* ================= Pillar 3: answer-ready content (30) ================= */
    const clarity: CheckResult[] = [];
    const tl = titleText.length;
    clarity.push(
      !titleText
        ? mk(lang, 'title_tag', 'fail', 4, L('No <title> tag', 'Sin etiqueta <title>'))
        : tl >= 30 && tl <= 70
          ? mk(lang, 'title_tag', 'pass', 4, `"${titleText}" (${tl} ${L('characters', 'caracteres')})`)
          : mk(lang, 'title_tag', 'partial', 4, `"${titleText.slice(0, 90)}" (${tl} ${L('characters', 'caracteres')}; ${L('aim for 30–70', 'ideal 30–70')})`, 2)
    );
    const dl = metaDesc.length;
    clarity.push(
      !metaDesc
        ? mk(lang, 'meta_description', 'fail', 4, L('No meta description', 'Sin meta descripción'))
        : dl >= 70 && dl <= 160
          ? mk(lang, 'meta_description', 'pass', 4, `${dl} ${L('characters', 'caracteres')}: "${metaDesc.slice(0, 120)}${dl > 120 ? '…' : ''}"`)
          : mk(lang, 'meta_description', 'partial', 4, `${dl} ${L('characters (aim for 70–160)', 'caracteres (ideal 70–160)')}`, 2)
    );
    clarity.push(
      h1s.length === 1
        ? mk(lang, 'single_h1', 'pass', 4, `"${h1s[0].slice(0, 90)}"`)
        : h1s.length === 0
          ? mk(lang, 'single_h1', 'fail', 4, L('No H1 headline in the page HTML', 'No hay titular H1 en el HTML'))
          : mk(lang, 'single_h1', 'partial', 4, L(`${h1s.length} H1 tags dilute the topic: "${h1s.slice(0, 3).join('", "')}"`, `${h1s.length} etiquetas H1 diluyen el tema: "${h1s.slice(0, 3).join('", "')}"`), 2)
    );
    clarity.push(
      questionHeads.length >= 3
        ? mk(lang, 'question_headings', 'pass', 5, L(`${questionHeads.length} question headings, e.g. "${questionHeads[0].slice(0, 70)}"`, `${questionHeads.length} encabezados en forma de pregunta, ej. "${questionHeads[0].slice(0, 70)}"`))
        : questionHeads.length > 0
          ? mk(lang, 'question_headings', 'partial', 5, L(`${questionHeads.length} question heading(s): "${questionHeads[0].slice(0, 70)}"`, `${questionHeads.length} encabezado(s) en forma de pregunta: "${questionHeads[0].slice(0, 70)}"`), 2)
          : mk(lang, 'question_headings', 'fail', 5, L('No headings phrased as questions', 'Ningún encabezado escrito como pregunta'))
    );
    const faqHeading = body.querySelectorAll('h1, h2, h3, h4').some((h) => /\b(faq|faqs|frequently asked|questions|q&a|preguntas)\b/i.test(textOf(h)));
    const detailsCount = body.querySelectorAll('details').length;
    const faqContainer = body.querySelectorAll('[id], [class]').some((e) => /(^|[-_\s])faqs?([-_\s]|$)/i.test(`${e.getAttribute('id') || ''} ${e.getAttribute('class') || ''}`));
    const visibleFaq = faqHeading || detailsCount >= 3 || faqContainer;
    clarity.push(
      visibleFaq
        ? mk(lang, 'visible_faq', 'pass', 4, L(`FAQ section found${detailsCount >= 3 ? ` (${detailsCount} expandable answers)` : ''}`, `Sección FAQ encontrada${detailsCount >= 3 ? ` (${detailsCount} respuestas desplegables)` : ''}`))
        : faqType
          ? mk(lang, 'visible_faq', 'partial', 4, L('FAQ schema exists but no visible FAQ section was found', 'Existe schema FAQ pero no se encontró una sección FAQ visible'), 2)
          : mk(lang, 'visible_faq', 'fail', 4, L('No visible FAQ or Q&A section', 'Sin sección visible de preguntas frecuentes'))
    );
    clarity.push(
      words >= 600
        ? mk(lang, 'word_count', 'pass', 3, L(`About ${words.toLocaleString()} words of readable text in the HTML`, `Unas ${words.toLocaleString()} palabras de texto legible en el HTML`))
        : words >= 300
          ? mk(lang, 'word_count', 'partial', 3, L(`About ${words} words (600+ recommended)`, `Unas ${words} palabras (se recomiendan 600+)`), 2)
          : mk(lang, 'word_count', 'fail', 3, L(`Only ~${words} words in the HTML — content may load with JavaScript that AI crawlers do not run`, `Solo ~${words} palabras en el HTML — el contenido puede cargarse con JavaScript que los rastreadores IA no ejecutan`))
    );

    // Direct answer: first real paragraph after the H1, in reading (DOM) order — not byte position.
    const flow = body.querySelectorAll('h1, p');
    const h1Index = flow.findIndex((e) => e.tagName === 'H1');
    const parasAfter = flow.slice(h1Index >= 0 ? h1Index + 1 : 0).filter((e) => e.tagName === 'P').map((e) => textOf(e)).filter((t) => t.length >= 40).slice(0, 3);
    const lead = parasAfter[0] || '';
    const sentences = lead ? lead.split(/(?<=[.!?])\s+/).filter((s) => s.length > 2).length : 0;
    clarity.push(
      !lead
        ? mk(lang, 'direct_answer', 'fail', 4, L('No paragraph found right after the main headline', 'No hay párrafo justo después del titular principal'))
        : lead.length >= 50 && lead.length <= 320 && sentences <= 3
          ? mk(lang, 'direct_answer', 'pass', 4, `"${lead.slice(0, 160)}${lead.length > 160 ? '…' : ''}" (${lead.length} ${L('characters', 'caracteres')})`)
          : mk(lang, 'direct_answer', 'partial', 4, L(`Opening paragraph is ${lead.length} characters / ${sentences} sentence(s) — too ${lead.length < 50 ? 'short' : 'long'} to quote cleanly`, `El párrafo inicial tiene ${lead.length} caracteres / ${sentences} oración(es) — demasiado ${lead.length < 50 ? 'corto' : 'largo'} para citarlo`), 2)
    );
    clarity.push(
      h2s.length >= 3
        ? mk(lang, 'subheadings', 'pass', 2, L(`${h2s.length} H2 sections`, `${h2s.length} secciones H2`))
        : h2s.length > 0
          ? mk(lang, 'subheadings', 'partial', 2, L(`${h2s.length} H2 section(s)`, `${h2s.length} sección(es) H2`), 1)
          : mk(lang, 'subheadings', 'fail', 2, L('No H2 sections', 'Sin secciones H2'))
    );

    /* ================= Pillar 4: trust & entity (20) ================= */
    const authority: CheckResult[] = [];
    authority.push(
      finalUrl.protocol === 'https:'
        ? mk(lang, 'https', 'pass', 3, L(`Final URL: ${finalUrl.origin}${finalUrl.pathname}`, `URL final: ${finalUrl.origin}${finalUrl.pathname}`))
        : mk(lang, 'https', 'fail', 3, L(`Site served over plain HTTP (${finalUrl.origin})`, `Sitio servido por HTTP sin cifrar (${finalUrl.origin})`))
    );
    authority.push(
      sitemap
        ? mk(lang, 'sitemap', 'pass', 3, L(`${new URL(sitemap.url).pathname} lists ${sitemap.urls} URL(s)${sitemap.viaRobots ? ', referenced in robots.txt' : ''}`, `${new URL(sitemap.url).pathname} lista ${sitemap.urls} URL(s)${sitemap.viaRobots ? ', referenciado en robots.txt' : ''}`))
        : sitemapEmpty
          ? mk(lang, 'sitemap', 'partial', 3, L(`${new URL(sitemapEmpty).pathname} exists but lists 0 pages`, `${new URL(sitemapEmpty).pathname} existe pero lista 0 páginas`), 1)
          : mk(lang, 'sitemap', 'fail', 3, L('No sitemap at /sitemap.xml, /sitemap_index.xml or in robots.txt', 'Sin sitemap en /sitemap.xml, /sitemap_index.xml ni en robots.txt'))
    );
    if (!canonicalHref) authority.push(mk(lang, 'canonical', 'fail', 2, L('No canonical link tag', 'Sin etiqueta canonical')));
    else {
      let cHost = '';
      try { cHost = new URL(canonicalHref, finalUrl).hostname; } catch { /* ignore */ }
      authority.push(
        cHost && bareHost(cHost) === bareHost(finalUrl.hostname)
          ? mk(lang, 'canonical', 'pass', 2, L(`Canonical: ${canonicalHref.slice(0, 80)}`, `Canónica: ${canonicalHref.slice(0, 80)}`))
          : mk(lang, 'canonical', 'partial', 2, L(`Canonical points to another domain (${cHost || canonicalHref})`, `La canónica apunta a otro dominio (${cHost || canonicalHref})`), 1)
      );
    }
    const links = body.querySelectorAll('a').map((a) => ({ href: (a.getAttribute('href') || '').toLowerCase(), text: textOf(a).toLowerCase() }));
    const aboutLink = links.find((l) => /about|nosotros|quienes|company|team|who-we-are/.test(l.href + ' ' + l.text));
    const contactLink = links.find((l) => /contact|contacto|mailto:|tel:/.test(l.href + ' ' + l.text));
    authority.push(
      aboutLink && contactLink
        ? mk(lang, 'about_contact', 'pass', 3, L('About and contact links found', 'Enlaces a “Nosotros” y contacto encontrados'))
        : aboutLink || contactLink
          ? mk(lang, 'about_contact', 'partial', 3, L(`Found a ${aboutLink ? 'company/about' : 'contact'} link, but no ${aboutLink ? 'contact' : 'about'} link`, `Se encontró enlace de ${aboutLink ? 'empresa/nosotros' : 'contacto'}, pero no de ${aboutLink ? 'contacto' : 'nosotros'}`), 2)
          : mk(lang, 'about_contact', 'fail', 3, L('No about or contact link on the homepage', 'Sin enlace a “Nosotros” ni contacto en la página principal'))
    );
    authority.push(
      iconLink
        ? mk(lang, 'favicon', 'pass', 1, L('Icon link tag present', 'Etiqueta de ícono presente'))
        : mk(lang, 'favicon', 'fail', 1, L('No icon link tag', 'Sin etiqueta de ícono'))
    );
    authority.push(
      ogImage
        ? mk(lang, 'og_image', 'pass', 2, L('og:image present', 'og:image presente'))
        : mk(lang, 'og_image', 'fail', 2, L('No og:image', 'Sin og:image'))
    );
    authority.push(
      bareHost(finalUrl.hostname) === bareHost(targetUrl.hostname)
        ? mk(lang, 'domain_consistent', 'pass', 1, L(`Landed on ${finalUrl.hostname}`, `Llegó a ${finalUrl.hostname}`))
        : mk(lang, 'domain_consistent', 'fail', 1, L(`${targetUrl.hostname} redirects to ${finalUrl.hostname}`, `${targetUrl.hostname} redirige a ${finalUrl.hostname}`))
    );
    authority.push(
      htmlLang
        ? mk(lang, 'html_lang', 'pass', 1, `lang="${htmlLang}"`)
        : mk(lang, 'html_lang', 'fail', 1, L('No lang attribute on <html>', 'Sin atributo lang en <html>'))
    );
    const person = nodes.some((n) => typesOf(n).includes('Person') || n['founder'] || n['author']);
    const relAuthor = root.querySelectorAll('a, link').some((e) => /\bauthor\b/i.test(e.getAttribute('rel') || ''));
    const teamText = /\b(founder|co-founder|ceo|owner|our team|meet the team|fundador|nuestro equipo)\b/i.test(text);
    const authorSignals = [authorMeta && L('author meta', 'meta author'), person && L('Person/founder schema', 'schema Person/founder'), relAuthor && 'rel=author', teamText && L('team/founder mention', 'mención de equipo/fundador')].filter(Boolean) as string[];
    authority.push(
      authorSignals.length >= 2
        ? mk(lang, 'author_signals', 'pass', 2, authorSignals.join(', '))
        : authorSignals.length === 1
          ? mk(lang, 'author_signals', 'partial', 2, L(`Only: ${authorSignals[0]}`, `Solo: ${authorSignals[0]}`), 1)
          : mk(lang, 'author_signals', 'fail', 2, L('No author, founder or team signals', 'Sin señales de autor, fundador ni equipo'))
    );
    const imgs = body.querySelectorAll('img');
    const withAlt = imgs.filter((i) => i.getAttribute('alt') !== undefined).length;
    const altPct = imgs.length ? Math.round((withAlt / imgs.length) * 100) : 100;
    authority.push(
      !imgs.length
        ? mk(lang, 'image_alt', 'pass', 2, L('No images in the HTML', 'Sin imágenes en el HTML'))
        : altPct >= 90
          ? mk(lang, 'image_alt', 'pass', 2, L(`${withAlt}/${imgs.length} images have alt text`, `${withAlt}/${imgs.length} imágenes con texto alt`))
          : altPct >= 50
            ? mk(lang, 'image_alt', 'partial', 2, L(`${withAlt}/${imgs.length} images have alt text (${altPct}%)`, `${withAlt}/${imgs.length} imágenes con texto alt (${altPct}%)`), 1)
            : mk(lang, 'image_alt', 'fail', 2, L(`Only ${withAlt}/${imgs.length} images have alt text`, `Solo ${withAlt}/${imgs.length} imágenes con texto alt`))
    );

    /* ================= Pillar 5: local presence ================= */
    const localResult = scoreLocal(lang, html, text, nodes);
    const local = localResult.checks.map((c) => mk(lang, c.id, c.status, c.max, c.evidence, c.points));

    /* ================= Pillar 6: live AI mentions ================= */
    const description = [titleText, metaDesc, h1s[0] || ''].filter(Boolean).join(' | ').slice(0, 600) || text.slice(0, 600);
    const mentions = mentionChecks(
      lang,
      opts.aiAllowed === false ? null : await runAiMentions({ domain: finalUrl.hostname, ...localResult.info, description })
    );

    /* ---------- totals ---------- */
    const byPillar: Record<PillarId, CheckResult[]> = { crawlers, schema, clarity, authority, local, mentions };
    const measuredMax = (checks: CheckResult[]) => checks.reduce((sum, c) => sum + (c.status === 'unknown' ? 0 : c.max), 0);
    const pillars: PillarResult[] = PILLAR_ORDER.map((id) => {
      const checks = byPillar[id];
      const max = measuredMax(checks);
      const score = max ? Math.round((checks.reduce((sum, c) => sum + c.points, 0) / max) * 100) : 0;
      return {
        id,
        score,
        status: !max ? 'warn' : score >= 75 ? 'pass' : score >= 50 ? 'warn' : 'fail',
        checks,
        findings: checks.map((c) => `${c.label}: ${c.evidence}`),
        ...(max ? {} : { skipped: true }),
      };
    });
    const counted = pillars.filter((p) => !p.skipped);
    const weightSum = counted.reduce((sum, p) => sum + WEIGHTS[p.id], 0);
    const overallScore = Math.round(counted.reduce((sum, p) => sum + p.score * WEIGHTS[p.id], 0) / weightSum);
    const grade: ScanResponse['grade'] = overallScore >= 75 ? 'AI Ready' : overallScore >= 50 ? 'Moderate' : 'Needs Work';
    const countedChecks = counted.flatMap((p) => p.checks);

    const recommendations = counted
      .flatMap((p) => {
        const max = measuredMax(p.checks);
        return p.checks
          .filter((c) => c.status === 'fail' || c.status === 'partial')
          .map((c) => {
            const weighted = Number((((c.max - c.points) / max) * WEIGHTS[p.id]).toFixed(2));
            return {
              priority: (weighted >= 2 ? 'high' : weighted >= 1 ? 'medium' : 'low') as 'high' | 'medium' | 'low',
              title: c.fix as string,
              detail: `${c.label} — ${c.evidence}`,
              checkId: c.id,
              pointsAvailable: Number(((weighted / weightSum) * 100).toFixed(1)),
            };
          });
      })
      .sort((a, b) => b.pointsAvailable - a.pointsAvailable);

    const data: ScanResponse = {
      version: 2,
      url: targetUrl.toString(),
      finalUrl: finalUrl.toString(),
      domain: targetUrl.hostname,
      overallScore,
      grade,
      scannedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      filesScanned: files,
      passed: countedChecks.filter((c) => c.status === 'pass').length,
      totalChecks: countedChecks.length,
      pillars,
      recommendations,
    };
    return { ok: true, status: 200, data };
  } catch (err) {
    console.error('[scan] error', err);
    return { ok: false, status: 500, error: L('Unexpected error while scanning this website.', 'Error inesperado al analizar este sitio web.') };
  }
}
