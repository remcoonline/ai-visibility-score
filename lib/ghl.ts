/**
 * Minimal GoHighLevel (LeadConnector API v2) client using a Private Integration token.
 * Env:
 *   GHL_API_KEY      Private Integration token (Settings > Private Integrations)
 *                    scopes: contacts.write, contacts.readonly, locations/customFields.write, locations/customFields.readonly
 *   GHL_LOCATION_ID  sub-account id (defaults to AI Lead Finders)
 */

const BASE = process.env.GHL_API_BASE || 'https://services.leadconnectorhq.com';
const VERSION = '2021-07-28';

export const TRIGGER_TAG = 'ai-report-requested';
export const SCORE_TAGS = ['ai-score-ready', 'ai-score-moderate', 'ai-score-needs-work'];

/** Custom fields the email template reads. fieldKey becomes contact.<key>. */
export const FIELDS = [
  { key: 'ai_score', name: 'AI Score', dataType: 'TEXT' },
  { key: 'ai_grade', name: 'AI Grade', dataType: 'TEXT' },
  { key: 'ai_scanned_website', name: 'AI Scanned Website', dataType: 'TEXT' },
  { key: 'ai_crawlers_score', name: 'AI Crawlers Score', dataType: 'TEXT' },
  { key: 'ai_schema_score', name: 'AI Schema Score', dataType: 'TEXT' },
  { key: 'ai_authority_score', name: 'AI Authority Score', dataType: 'TEXT' },
  { key: 'ai_clarity_score', name: 'AI Clarity Score', dataType: 'TEXT' },
  { key: 'ai_local_score', name: 'AI Local Score', dataType: 'TEXT' },
  { key: 'ai_mentions_score', name: 'AI Mentions Score', dataType: 'TEXT' },
  { key: 'ai_top_fixes', name: 'AI Top Fixes', dataType: 'LARGE_TEXT' },
  { key: 'ai_report_date', name: 'AI Report Date', dataType: 'TEXT' },
  { key: 'ai_score_color', name: 'AI Score Color', dataType: 'TEXT' },
  { key: 'ai_crawlers_color', name: 'AI Crawlers Color', dataType: 'TEXT' },
  { key: 'ai_schema_color', name: 'AI Schema Color', dataType: 'TEXT' },
  { key: 'ai_authority_color', name: 'AI Authority Color', dataType: 'TEXT' },
  { key: 'ai_clarity_color', name: 'AI Clarity Color', dataType: 'TEXT' },
  { key: 'ai_local_color', name: 'AI Local Color', dataType: 'TEXT' },
  { key: 'ai_mentions_color', name: 'AI Mentions Color', dataType: 'TEXT' },
] as const;
export type FieldKey = (typeof FIELDS)[number]['key'];

function cfg() {
  const token = process.env.GHL_API_KEY;
  const locationId = process.env.GHL_LOCATION_ID || 'tWp3vWZJMincYC1pCD3y';
  return { token, locationId };
}

export const ghlConfigured = () => Boolean(cfg().token);

async function api(path: string, init: RequestInit = {}) {
  const { token } = cfg();
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Version: VERSION,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
    cache: 'no-store',
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`GHL ${init.method || 'GET'} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return data;
}

let fieldIdCache: Record<string, string> | null = null;

/** Finds our custom fields by key and creates any that are missing. */
export async function ensureFields(): Promise<Record<FieldKey, string>> {
  if (fieldIdCache && FIELDS.every((f) => fieldIdCache![f.key])) return fieldIdCache as Record<FieldKey, string>;
  const { locationId } = cfg();
  const list = await api(`/locations/${locationId}/customFields?model=contact`);
  const ids: Record<string, string> = {};
  for (const f of list?.customFields ?? []) {
    const k = String(f.fieldKey || '').replace(/^contact\./, '');
    if (k) ids[k] = f.id;
  }
  for (const f of FIELDS) {
    if (ids[f.key]) continue;
    const created = await api(`/locations/${locationId}/customFields`, {
      method: 'POST',
      // No fieldKey: GHL derives it from the name ("AI Score" -> contact.ai_score).
      // Passing "contact.ai_score" made GHL store "contact.contactai_score".
      body: JSON.stringify({ name: f.name, dataType: f.dataType, model: 'contact' }),
    });
    const cf = created?.customField ?? created;
    if (cf?.id) ids[f.key] = cf.id;
  }
  fieldIdCache = ids;
  return ids as Record<FieldKey, string>;
}

export async function upsertLead(input: {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  website: string;
  fields: Record<FieldKey, string>;
  tags: string[];
}) {
  const { locationId } = cfg();
  const ids = await ensureFields();
  const customFields = (Object.keys(input.fields) as FieldKey[])
    .filter((k) => ids[k])
    .map((k) => ({ id: ids[k], field_value: input.fields[k] }));

  const up = await api('/contacts/upsert', {
    method: 'POST',
    body: JSON.stringify({
      locationId,
      firstName: input.firstName,
      lastName: input.lastName || undefined,
      email: input.email,
      phone: input.phone,
      website: input.website,
      source: 'AI Visibility Score',
      tags: input.tags,
      customFields,
    }),
  });
  const contactId: string | undefined = up?.contact?.id;
  if (!contactId) throw new Error('GHL upsert returned no contact id');

  // Swap score tags, then re-add the trigger tag so the "Tag Added" workflow fires on every request.
  const stale = [...SCORE_TAGS.filter((t) => !input.tags.includes(t)), TRIGGER_TAG];
  await api(`/contacts/${contactId}/tags`, { method: 'DELETE', body: JSON.stringify({ tags: stale }) }).catch(() => null);
  await api(`/contacts/${contactId}/tags`, { method: 'POST', body: JSON.stringify({ tags: [TRIGGER_TAG] }) });
  return contactId;
}
