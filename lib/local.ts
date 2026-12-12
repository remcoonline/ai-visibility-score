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
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string');
};

// "Service" alone is a schema.org offering (what you sell), not a business type, so it needs a prefix (e.g. CleaningService).
const isLocalType = (t: string) =>
  LOCAL_TYPES.includes(t) || /^[A-Z][A-Za-z]+(Business|Contractor|Service|Agent|Agency|Store|Shop|Office|Clinic)$/.test(t);

export interface LocalInfo {
  businessName: string;
  city: string;
  region: string;
  phone10: string;
}

export interface LocalResult {
  score: number;
  findings: string[];
  info: LocalInfo;
  flags: { localSchema: boolean; address: boolean; phone: boolean; gbp: boolean; reviews: boolean; napConsistent: boolean };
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

export function scoreLocal(html: string, visibleText: string, nodes: Node[]): LocalResult {
  const findings: string[] = [];
  let score = 0;

  const allTypes = nodes.flatMap(typesOf);
  const localSchema = allTypes.some(isLocalType);
  const addr = pickAddress(nodes);
  const city = str(addr?.addressLocality) || areaServedName(nodes);
  const region = str(addr?.addressRegion);
  const street = str(addr?.streetAddress);

  // 1. LocalBusiness-type schema (25)
  if (localSchema) {
    score += 25;
    findings.push(`Local business schema detected (${[...new Set(allTypes.filter(isLocalType))].slice(0, 2).join(', ')}).`);
  } else if (addr) {
    score += 10;
    findings.push('Organization schema has an address, but no LocalBusiness type.');
  } else {
    findings.push('No LocalBusiness schema; AI can\'t confirm your business type and service area.');
  }

  // 2. Address (15)
  const visibleAddress = /\d{1,6}\s+[A-Za-z0-9 .'-]{2,40}\s(St|Street|Ave|Avenue|Rd|Road|Blvd|Dr|Drive|Ln|Lane|Way|Ct|Pl|Pkwy|Hwy)\b\.?/i.test(visibleText);
  if (street || city) {
    score += 15;
    findings.push(`Business address in schema${city ? ` (${city}${region ? ', ' + region : ''})` : ''}.`);
  } else if (visibleAddress) {
    score += 8;
    findings.push('Street address shown on page but missing from structured data.');
  } else {
    findings.push('No business address found on the page.');
  }

  // 3. Phone (15)
  const schemaPhone = nodes.map((n) => str(n.telephone)).find(Boolean) || '';
  const telLink = html.match(/href=["']tel:([^"']+)["']/i)?.[1] || '';
  const phoneDigits = (schemaPhone || telLink).replace(/\D/g, '').slice(-10);
  const phone = phoneDigits.length === 10;
  if (phone) {
    score += 15;
    findings.push(`Phone number published${schemaPhone ? ' in schema' : ' as a click-to-call link'}.`);
  } else {
    findings.push('No machine-readable phone number (schema telephone or tel: link).');
  }

  // 4. NAP consistency (15): schema phone/city also appear in visible copy
  const textDigits = visibleText.replace(/\D/g, '');
  const phoneMatch = Boolean(schemaPhone) && phone && textDigits.includes(phoneDigits);
  const cityMatch = Boolean(city) && visibleText.toLowerCase().includes(city.toLowerCase());
  const napConsistent = phoneMatch && cityMatch;
  if (napConsistent) {
    score += 15;
    findings.push('Name, address & phone match between schema and visible page (NAP consistent).');
  } else if (phoneMatch || cityMatch) {
    score += 8;
    findings.push('Partial NAP match: schema and visible page only partly agree.');
  } else {
    findings.push('NAP (name, address, phone) not consistent between schema and visible page.');
  }

  // 5. Google Business Profile (15)
  const gbp = /(google\.[a-z.]+\/maps|maps\.google\.|g\.page\/|maps\.app\.goo\.gl|goo\.gl\/maps|business\.google\.com|g\.co\/kgs|search\.google\.com\/local)/i.test(html);
  if (gbp) {
    score += 15;
    findings.push('Linked to a Google Business Profile / Google Maps listing.');
  } else {
    findings.push('No link to a Google Business Profile, a key source for AI local answers.');
  }

  // 6. Reviews (15)
  const ratingSchema = /"aggregateRating"|"@type"\s*:\s*"Review"/i.test(html);
  const reviewLinks = /(yelp\.com\/biz|trustpilot\.com|bbb\.org|g\.page\/r\/|writereview|angi\.com|homeadvisor\.com|houzz\.com|thumbtack\.com|zillow\.com\/profile)/i.test(html);
  const reviews = ratingSchema || reviewLinks;
  if (ratingSchema) {
    score += 15;
    findings.push('Review / star-rating schema detected.');
  } else if (reviewLinks) {
    score += 10;
    findings.push('Links to third-party review profiles found (no rating schema).');
  } else if (/testimonial|reviews?\b/i.test(visibleText)) {
    score += 5;
    findings.push('Testimonials on page, but no review schema or review-site links.');
  } else {
    findings.push('No review signals; AI engines favor businesses with visible ratings.');
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    findings,
    info: { businessName: businessNameFrom(html, nodes), city, region, phone10: phoneDigits },
    flags: { localSchema, address: Boolean(street || city), phone, gbp, reviews, napConsistent },
  };
}
