# Phase 04.4 Stage C: Zara web research

Zara now researches the web for questions that need current facts, and answers with numbered, clickable sources.

## What was wrong before

| Problem | Effect |
|---|---|
| The Zara panel never called research; the **Web** toggle saved a setting nothing read | Zara could never search, while its instructions talked about web research |
| Render used `SEARCH_PROVIDER=duckduckgo`; the duck-duck-scrape API is blocked ("anomaly in the request") and had no page reading | No working web search on Render |
| Locally, Playwright search works but needs Chrome, which Render's npm-only build doesn't install | Same |
| The research pipeline was built for version lookups and marked plain facts ("the repo rate is 5.50%") unverified | Answers like "I couldn't verify this" or a pasted headline list |
| `NVIDIA.streamMessage` dropped the `thinking` option | Streamed answers could come back **empty**: hidden reasoning ate the whole token budget |

## How it works now

```
question ─► Plan (AI writes 2–4 queries) ─► Search all queries at once ─► Read top 6 pages at once
        ─► keep the passages relevant to the question (BM25) ─► Write: answer only from passages, cite [n]
```

- **When:** the Web toggle is on, or the question is clearly time-sensitive or asks to search ("latest", "current", "today", "news", "price of", "weather", "search the web for …", a year from 2025 on). Not when a connected app or an attached file already answers it, and not for images.
- **What you see:** a "Researching the web" trail with each step (planning, each search, each page read, writing), then the answer streamed in, with citation chips that link to the source and a "Searched N queries, read N pages" list of sources. The trail collapses to "Researched the web · Ns" (hover to see the steps).
- **Honesty:** the writer may use only the passages; it says how recent time-sensitive facts are, mentions disagreements, and when the pages don't answer the question it says so instead of guessing. If search fails, Zara answers from general knowledge and says it could not check the web.
- **Speed:** typically 4–10 seconds with the NVIDIA model.

### Web search provider (`src/services/search/web.js`, `SEARCH_PROVIDER=web`, the new default)
- Google Custom Search first when `GOOGLE_SEARCH_KEY` and `GOOGLE_SEARCH_CX` are set, then Bing (HTML results page), DuckDuckGo (HTML page), Wikipedia (API), over plain HTTP. An engine that blocks twice is rested for 10 minutes; results are cached for 10 minutes.
- Page reading reuses the Customer Executive crawler's fetcher (private addresses refused at connect time, size and time limits). It keeps the page's main content (`<main>` / `<article>`), drops headers, footers, sidebars and menu link lists.
- `SEARCH_PROVIDER=duckduckgo` (Render's current setting) now also uses this provider; `render.yaml` says `web`. `playwright` and `google` still work as before.

### Planner rule
The planner must not put its own guesses into queries (model names, versions, winners, years of past events), because its knowledge may be out of date. Before this rule it searched "iPhone 17" and "2023 World Cup".

## Checked with the real model and live search
| Question | Result |
|---|---|
| Current RBI repo rate | 5.50%, changed 7 October 2026, citing rbi.org.in, and noting older sources said 5.25% |
| Latest iPhone | Current model and release date from Wikipedia |
| Most recent Cricket World Cup | Separated the ODI World Cup (Australia, 2023) from the T20 World Cup (India, March 2026) |
| Best CRM tools for small business in India | Zoho, Freshsales, HubSpot … with INR prices, cited |
| "Write a thank-you note to a client" | No research (not time-sensitive) |

## API
`POST /api/research/ask { question, history? }` (sign-in required) streams `progress`, `token`, `result { answer, sources[{n,title,url,site}], queries, pagesRead, grounded, tookMs }` or `error`. `POST /api/research/needs { text }` → `{ web }`.

The older `/api/orchestrator/research` pipeline is unchanged apart from passing `thinking: false` and a longer timeout to its final AI call.

## Tests
`node test/research.test.js` (11): Bing / DuckDuckGo parsing, engine fallback, resting and caching, all-engines-down error, menu removal, the full flow with citations and streaming, NO_ANSWER, search down, ranking, the "needs web" rule, citation clean-up, and the streamed route. Browser check on a temporary app copy with live search: automatic research with citations, no research for a writing request, Web toggle, citations surviving a reopen, light and dark themes.

Pattern from `ai_deep_research_agent` and `multi_agent_researcher` in Shubhamsaboo/awesome-llm-apps (Apache-2.0); no code copied.
