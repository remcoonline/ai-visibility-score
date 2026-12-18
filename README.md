# AI Visibility Score: Next.js app (AI Lead Finders)

Free lead-magnet scanner: scores a website 0-100 on how well AI engines
(ChatGPT, Gemini, Perplexity, Claude, Google AI Overviews) can crawl, understand and cite it.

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

## Scoring weights
Crawlers & llms.txt 25% · Schema 30% · Authority 20% · Content clarity 25%
75+ = AI Ready · 50-74 = Moderate · under 50 = Needs Work
