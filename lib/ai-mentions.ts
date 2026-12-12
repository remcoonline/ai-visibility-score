/**
 * Live AI Mentions pillar: actually asks AI answer engines who they recommend
 * for this business's service in its area, and whether they can find the brand.
 *
 * Env (set at least one; nothing runs without a key):
 *   OPENAI_API_KEY      ChatGPT test (Responses API + web search)
 *   OPENAI_MODEL        optional, default gpt-4.1-mini
 *   PERPLEXITY_API_KEY  Perplexity test (sonar)
 *   PERPLEXITY_MODEL    optional, default sonar
 */

export interface MentionsInput {
  domain: string;
  businessName: string;
  city: string;
  region: string;
  description: string; // title + meta description + h1, trimmed
}

export interface MentionsResult {
  configured: boolean;
  score: number;
  findings: string[];
  recommendedBy: string[];
  testedEngines: string[];
  recognized: boolean;
  category: string;
  competitors: string[];
}

type Engine = { name: 'ChatGPT' | 'Perplexity'; ask: (prompt: string, webSearch: boolean) => Promise<string> };

const TIMEOUT_MS = Number(process.env.AIVS_AI_TIMEOUT_MS || 18000);

async function post(url: string, key: string, body: unknown): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`${url} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function engines(): Engine[] {
  const list: Engine[] = [];
  const openai = process.env.OPENAI_API_KEY;
  if (openai) {
    list.push({
      name: 'ChatGPT',
      ask: async (prompt, webSearch) => {
        const data = await post('https://api.openai.com/v1/responses', openai, {
          model: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
          input: prompt,
          ...(webSearch ? { tools: [{ type: 'web_search' }] } : {}),
        });
        if (typeof data?.output_text === 'string') return data.output_text;
        return (data?.output ?? [])
          .flatMap((o: any) => o?.content ?? [])
          .filter((c: any) => c?.type === 'output_text')
          .map((c: any) => c.text)
          .join('\n');
      },
    });
  }
  const pplx = process.env.PERPLEXITY_API_KEY;
  if (pplx) {
    list.push({
      name: 'Perplexity',
      ask: async (prompt) => {
        const data = await post('https://api.perplexity.ai/chat/completions', pplx, {
          model: process.env.PERPLEXITY_MODEL || 'sonar',
          messages: [{ role: 'user', content: prompt }],
        });
        return String(data?.choices?.[0]?.message?.content ?? '');
      },
    });
  }
  return list;
}

export function parseJson(text: string): any {
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

const norm = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const rootDomain = (d: string) => d.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];

/** True if the business shows up in an engine's answer (by domain or by name). */
export function mentionsBusiness(answer: string, recs: { name?: string; website?: string }[], input: MentionsInput): boolean {
  const domain = rootDomain(input.domain);
  const name = norm(input.businessName);
  const hay = answer.toLowerCase();
  if (hay.includes(domain)) return true;
  for (const r of recs) {
    if (r.website && rootDomain(String(r.website)) === domain) return true;
    if (name.length >= 4 && r.name && (norm(String(r.name)).includes(name) || name.includes(norm(String(r.name))) && norm(String(r.name)).length >= 6)) return true;
  }
  return name.length >= 6 && norm(answer).includes(name);
}

const location = (i: MentionsInput) => [i.city, i.region].filter(Boolean).join(', ');

function recommendPrompt(i: MentionsInput) {
  return [
    'A local customer is looking to hire a business. Here is how one business in this market describes its services:',
    `"${i.description}"`,
    `Location: ${location(i) || 'unknown: infer the city or region from the description, otherwise use the United States'}.`,
    'Step 1: name the service category in 2 to 5 words.',
    'Step 2: answer the customer exactly as you normally would: recommend the top 5 businesses for that service in that area.',
    'Reply with ONLY this JSON: {"category":"...","location":"...","recommendations":[{"name":"...","website":"domain.com"}]}',
  ].join('\n');
}

function recognizePrompt(i: MentionsInput) {
  return [
    `What is the business "${i.businessName || i.domain}" (website: ${i.domain})? What does it do and where is it located?`,
    'If you cannot find reliable information about this exact business, say so: do not guess.',
    'Reply with ONLY this JSON: {"known":true|false,"service":"...","location":"..."}',
  ].join('\n');
}

const cache = new Map<string, { at: number; result: MentionsResult }>();
const CACHE_MS = 30 * 60_000;

export async function runAiMentions(input: MentionsInput): Promise<MentionsResult> {
  const list = engines();
  if (list.length === 0) {
    return {
      configured: false, score: 0, recommendedBy: [], testedEngines: [], recognized: false, category: '', competitors: [],
      findings: ['Live AI test is not connected yet (no AI engine key configured).'],
    };
  }

  const key = rootDomain(input.domain);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;

  const recPrompt = recommendPrompt(input);
  const [recAnswers, recog] = await Promise.all([
    Promise.all(
      list.map(async (e) => {
        try {
          const text = await e.ask(recPrompt, true);
          return { engine: e.name, text, json: parseJson(text) };
        } catch (err) {
          console.error('[ai-mentions]', e.name, err);
          return { engine: e.name, text: '', json: null };
        }
      })
    ),
    list[0].ask(recognizePrompt(input), true).then(parseJson).catch(() => null),
  ]);

  const answered = recAnswers.filter((a) => a.text);
  if (answered.length === 0) {
    return {
      configured: true, score: 0, recommendedBy: [], testedEngines: [], recognized: false, category: '', competitors: [],
      findings: ['AI engines did not respond in time. Please scan again.'],
    };
  }

  const recommendedBy: string[] = [];
  let category = '';
  let where = location(input);
  const competitors: string[] = [];
  for (const a of answered) {
    const recs: { name?: string; website?: string }[] = Array.isArray(a.json?.recommendations) ? a.json.recommendations : [];
    category ||= String(a.json?.category ?? '').slice(0, 60);
    where ||= String(a.json?.location ?? '').slice(0, 60);
    if (mentionsBusiness(a.text, recs, input)) recommendedBy.push(a.engine);
    for (const r of recs) {
      const n = String(r?.name ?? '').trim();
      if (n && !competitors.includes(n) && !mentionsBusiness(n, [r], input) && competitors.length < 5) competitors.push(n);
    }
  }
  const recognized = recog?.known === true && String(recog?.service ?? '').trim().length > 2;

  const testedEngines = answered.map((a) => a.engine);
  const score = Math.round((recognized ? 40 : 0) + 60 * (recommendedBy.length / testedEngines.length));

  const findings: string[] = [];
  const q = `"best ${category || 'providers'}${where ? ` in ${where}` : ''}"`;
  if (recommendedBy.length) {
    findings.push(`Recommended by ${recommendedBy.join(' & ')} for ${q}.`);
  } else {
    findings.push(`Not recommended by ${testedEngines.join(' or ')} for ${q}.`);
  }
  const missed = testedEngines.filter((e) => !recommendedBy.includes(e));
  if (recommendedBy.length && missed.length) findings.push(`Not yet recommended by ${missed.join(' & ')}.`);
  if (competitors.length) findings.push(`AI recommended instead: ${competitors.slice(0, 3).join(', ')}.`);
  findings.push(recognized ? `AI can find and describe your brand (${String(recog.service).slice(0, 60)}).` : 'AI could not confidently identify your brand by name.');

  const result: MentionsResult = { configured: true, score, findings, recommendedBy, testedEngines, recognized, category, competitors };
  cache.set(key, { at: Date.now(), result });
  return result;
}
