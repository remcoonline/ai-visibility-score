/**
 * Local Presence pillar: can AI engines confirm WHO you are and WHERE you operate?
 * Pure HTML checks, no API cost.
 */

type Node = Record<string, unknown>;

const LOCAL_TYPES = [
  'LocalBusiness', 'ProfessionalService', 'HomeAndConstructionBusiness', 'RealEstateAgent', 'Plumber',
  'Electrician', 'HVACBusiness', 'RoofingContractor', 'GeneralContractor', 'HousePainter', 'Locksmith',
  'MovingCompany', 'Dentist', 'Physician', 'MedicalBusiness', 'LegalService', 'Attorney', 'Notary',
  'AccountingService', 'FinancialService', 'InsuranceAgency', 'AutoRepair', 'Restaurant', 'Store',
  'CleaningService', 'HealthAndBeautyBusiness', 'EmergencyService', 'FoodEstablishment', 'LodgingBusiness',
];

const typesOf = (n: Node): string[] => {
  const t = n['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string').map((x) => x.replace(/^https?:\/\/schema\.org\//i, ''));
};

// "Service" alone is a schema.org offering (what you sell), not a business type, so it needs a prefix (e.g. CleaningService).
const isLocalType = (t: string) =>
  LOCAL_TYPES.includes(t) || /^[A-Z][A-Za-z]+(Business|Contractor|Service|Agent|Agency|Store|Shop|Office|Clinic)$/.test(t);

export interface LocalInfo {
  businessName: string;
  city: string;
  region: string;
}

export interface LocalCheck {
  id: 'local_schema' | 'local_address' | 'local_phone' | 'local_nap' | 'local_gbp' | 'local_reviews';
  status: 'pass' | 'partial' | 'fail';
  points: number;
  max: number;
  evidence: string;
}

export interface LocalResult {
  checks: LocalCheck[];
  info: LocalInfo;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function pickAddress(nodes: Node[]): Node | null {
  for (const n of nodes) {
    const a = n['address'];
    const addr = Array.isArray(a) ? a[0] : a;
    if (addr && typeof addr === 'object') return addr as Node;
  }
  return null;
}

function areaServedName(nodes: Node[]): string {
  for (const n of nodes) {
    const a = n['areaServed'];
    const first = Array.isArray(a) ? a[0] : a;
    if (typeof first === 'string') return first;
    if (first && typeof first === 'object' && typeof (first as Node).name === 'string') return (first as Node).name as string;
  }
  return '';
}

export function businessNameFrom(html: string, nodes: Node[]): string {
  const org = nodes.find((n) => typesOf(n).some((t) => t === 'Organization' || isLocalType(t)) && str(n.name));
  if (org) return str(org.name);
  const site = html.match(/<meta[^>]*property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i);
  if (site) return site[1].trim();
  const title = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (title) {
    const parts = title[1].split(/\s[|\-–—:]\s/).map((s) => s.trim()).filter(Boolean);
    return parts[parts.length - 1] || parts[0] || '';
  }
  return '';
}

export function scoreLocal(lang: 'en' | 'es', html: string, visibleText: string, nodes: Node[]): LocalResult {
  const L = (en: string, es: string) => (lang === 'es' ? es : en);
  const checks: LocalCheck[] = [];
  const add = (id: LocalCheck['id'], max: number, points: number, evidence: string) =>
    checks.push({ id, max, points, evidence, status: points >= max ? 'pass' : points > 0 ? 'partial' : 'fail' });

  const localTypes = [...new Set(nodes.flatMap(typesOf).filter(isLocalType))];
  const addr = pickAddress(nodes);
  const city = str(addr?.addressLocality) || areaServedName(nodes);
  const region = str(addr?.addressRegion);
  const street = str(addr?.streetAddress);

  // 1. LocalBusiness-type schema (25)
  if (localTypes.length) add('local_schema', 25, 25, L(`Found: ${localTypes.slice(0, 2).join(', ')}`, `Encontrado: ${localTypes.slice(0, 2).join(', ')}`));
  else if (addr) add('local_schema', 25, 10, L('Schema has an address, but no LocalBusiness type', 'El schema tiene dirección, pero no un tipo LocalBusiness'));
  else add('local_schema', 25, 0, L('No LocalBusiness schema found', 'No se encontró schema LocalBusiness'));

  // 2. Address (15)
  const visibleAddress = /\d{1,6}\s+[A-Za-z0-9 .'-]{2,40}\s(St|Street|Ave|Avenue|Rd|Road|Blvd|Dr|Drive|Ln|Lane|Way|Ct|Pl|Pkwy|Hwy)\b\.?/i.test(visibleText);
  const place = [city, region].filter(Boolean).join(', ') || street;
  if (street || city) add('local_address', 15, 15, L(`Location in schema: ${place}`, `Ubicación en el schema: ${place}`));
  else if (visibleAddress) add('local_address', 15, 8, L('Street address is on the page but missing from schema', 'La dirección está en la página pero falta en el schema'));
  else add('local_address', 15, 0, L('No business address found on this page', 'No se encontró la dirección del negocio en esta página'));

  // 3. Phone (15)
  const schemaPhone = nodes.map((n) => str(n.telephone)).find(Boolean) || '';
  const telLink = html.match(/href=["']tel:([^"']+)["']/i)?.[1] || '';
  const phoneDigits = (schemaPhone || telLink).replace(/\D/g, '').slice(-10);
  const phone = phoneDigits.length === 10;
  if (phone) add('local_phone', 15, 15, schemaPhone ? L('Phone number published in schema', 'Teléfono publicado en el schema') : L('Phone number published as a click-to-call link', 'Teléfono publicado como enlace para llamar'));
  else add('local_phone', 15, 0, L('No phone number in schema or as a tel: link', 'Sin teléfono en el schema ni como enlace tel:'));

  // 4. Consistency (15): schema phone and city also appear in the visible copy
  const phoneMatch = Boolean(schemaPhone) && phone && visibleText.replace(/\D/g, '').includes(phoneDigits);
  const cityMatch = Boolean(city) && visibleText.toLowerCase().includes(city.toLowerCase());
  if (phoneMatch && cityMatch) add('local_nap', 15, 15, L('Phone and city in schema match the visible page', 'El teléfono y la ciudad del schema coinciden con la página visible'));
  else if (phoneMatch || cityMatch) add('local_nap', 15, 8, phoneMatch ? L('Phone matches, city does not', 'El teléfono coincide, la ciudad no') : L('City matches, phone does not', 'La ciudad coincide, el teléfono no'));
  else add('local_nap', 15, 0, L('Phone and city could not be matched between schema and page', 'No se pudo relacionar teléfono y ciudad entre el schema y la página'));

  // 5. Google Business Profile (15)
  const gbp = /(google\.[a-z.]+\/maps|maps\.google\.|g\.page\/|maps\.app\.goo\.gl|goo\.gl\/maps|business\.google\.com|g\.co\/kgs|search\.google\.com\/local)/i.test(html);
  add('local_gbp', 15, gbp ? 15 : 0, gbp ? L('Google Maps / Business Profile link found', 'Enlace a Google Maps / Perfil de Negocio encontrado') : L('No link to a Google Business Profile', 'Sin enlace a un Perfil de Negocio de Google'));

  // 6. Reviews (15)
  const ratingSchema = /"aggregateRating"|"@type"\s*:\s*"Review"/i.test(html);
  const reviewLinks = /(yelp\.com\/biz|trustpilot\.com|bbb\.org|g\.page\/r\/|writereview|angi\.com|homeadvisor\.com|houzz\.com|thumbtack\.com|zillow\.com\/profile)/i.test(html);
  if (ratingSchema) add('local_reviews', 15, 15, L('Review or star-rating schema found', 'Schema de reseñas o calificaciones encontrado'));
  else if (reviewLinks) add('local_reviews', 15, 10, L('Links to review sites found, but no rating schema', 'Enlaces a sitios de reseñas encontrados, pero sin schema de calificación'));
  else if (/testimonial|reviews?\b|reseñas|testimonios/i.test(visibleText)) add('local_reviews', 15, 5, L('Reviews or testimonials mentioned, but no review schema or review-site links', 'Se mencionan reseñas o testimonios, pero sin schema ni enlaces a sitios de reseñas'));
  else add('local_reviews', 15, 0, L('No review signals found', 'No se encontraron señales de reseñas'));

  return { checks, info: { businessName: businessNameFrom(html, nodes), city, region } };
}
