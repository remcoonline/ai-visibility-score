# AI Visibility Score: Next.js app (AI Lead Finders)

Free lead-magnet scanner: scores a website 0-100 on how well AI engines
(ChatGPT, Claude, Perplexity, Google AI) can crawl, understand and cite it.

## Deploy to Vercel (2 minutes)
1. Unzip, open a terminal in this folder.
2. `npm install`
3. `npx vercel --prod`  (log in when asked, accept the defaults)
4. Copy the Production URL it prints, e.g. https://ai-visibility-score.vercel.app

Optional: in Vercel → Project → Domains, add `score.aileadfinders.com`.

## Put it on your GoHighLevel page
Live app: https://ai-visibility-score-lemon.vercel.app

`ghl-embed.html` already points at the live app. Paste the whole
block into a GHL **Custom JS/HTML** element, save, publish.

## Files
- app/api/scan/route.ts: the scanner (robots.txt, llms.txt, JSON-LD, meta, content)
- app/page.tsx: the UI (EN/ES toggle, ?lang=es, GHL auto-resize + scroll)
- next.config.ts: allows GHL to show it in an iframe

## Scoring
45 checks in 6 pillars. Each check stores its status and evidence (EN/ES).
Crawler access 15% · Structured data 20% · Trust 15% · Answer-ready content 15% · Local presence 15% · Live AI mentions 20%
Each pillar is 0-100, then weighted. If the live AI test can't run it shows N/A, isn't scored, and the other five are re-weighted.
"+X pts" on a fix = overall-score points that fix is worth.

## Live AI Mentions (needs a key)
Set in Vercel > Project > Settings > Environment Variables, then redeploy:
- `OPENAI_API_KEY` (ChatGPT test, Responses API + web search; optional `OPENAI_MODEL`, default gpt-4.1-mini)
- `PERPLEXITY_API_KEY` (Perplexity test; optional `PERPLEXITY_MODEL`, default sonar)
Either one works; both = 2 engines tested. Results are cached per domain for 30 min,
and each IP gets 8 live AI tests per 10 min (the free checks always run).
75+ = AI Ready · 50-74 = Moderate · under 50 = Needs Work
