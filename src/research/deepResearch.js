/**
 * Zara web research (Phase 04.4 Stage C): plan → search in parallel → read in
 * parallel → write with citations.
 *
 *   1. Plan     the AI writes 2–4 search queries (falls back to the question)
 *   2. Search   all queries at once; results merged, de-duplicated, ranked
 *   3. Read     the top pages at once; only the passages relevant to the
 *               question are kept (BM25 over passages, as in the Customer
 *               Executive)
 *   4. Write    the AI answers ONLY from those passages, cites [n], gives the
 *               date of time-sensitive facts, and says so when sources don't
 *               cover the question
 *
 * Replaces the version-lookup-oriented pipeline for Zara's general questions
 * (it marked plain facts like "the repo rate is 5.50%" as unverified).
 * Pattern from ai_deep_research_agent / multi_agent_researcher in
 * Shubhamsaboo/awesome-llm-apps (Apache-2.0); no code copied.
 */

const { buildIndex, search: searchPassages, tokenize } = require('../customerExecutive/retrieval');
const { extractJson } = require('../services/ai/structured');

const MAX_QUERIES = 4;
const RESULTS_PER_QUERY = 6;
const PAGES_TO_READ = 6;
const PAGE_CHARS = 12000;
const PASSAGES = 10;
const CONTEXT_CHARS = 9000;
const NO_ANSWER = 'NO_ANSWER';

// Sources that are usually authoritative get a small ranking boost.
const TRUSTED = /(\.gov(\.[a-z]{2})?|\.gov\.in|\.nic\.in|\.edu|\.ac\.in|rbi\.org\.in|who\.int|un\.org|europa\.eu|wikipedia\.org|reuters\.com|apnews\.com|bbc\.(com|co\.uk)|thehindu\.com|livemint\.com|economictimes\.indiatimes\.com|apple\.com|microsoft\.com|google\.com\/(?!maps)|developer\.mozilla\.org|github\.com|g2\.com|capterra\.com|getapp\.com|softwareadvice\.com|trustradius\.com|gartner\.com|forrester\.com|forbes\.com|techradar\.com|pcmag\.com|zdnet\.com|cnet\.com|cio\.com|techcrunch\.com|investopedia\.com)$/i;
const LOW = /(pinterest\.|quora\.com|facebook\.com|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|linkedin\.com\/posts|dictionary|merriam-webster|maps\.google)/i;
// Coupon / deals / affiliate / shopping spam that keyword-stuffs "best/top X"
// listicles but carries no real information — heavily penalised in ranking.
const JUNK = /(coupon|cashback|promo|dealsshutter|deals?\.|\bdeals\b|discount|offers?\.|shopping|bestbuy|snapdeal|grabon|bazaar|loot|sale\b)/i;

function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }

/** Parse JSON from a model reply (shared repair), returning null on failure. */
function parseJson(raw) {
  try { return extractJson(raw); } catch { return null; }
}

async function planQueries(question, history, llm, signal) {
  const today = new Date().toISOString().slice(0, 10);
  const fallback = [question.slice(0, 200)];
  if (!llm) return fallback;
  try {
    const res = await llm.sendMessage({
      messages: [
        { role: 'system', content: `You plan web searches. Today is ${today}. Given the user's question (and recent chat for context), write 2 to ${MAX_QUERIES} short, different search-engine queries that together find the answer.
- Do NOT put your own guesses into the queries (model names, version numbers, winners, years of past events): your knowledge may be out of date. For "latest/current/most recent" questions use words like "latest" plus the current year ${today.slice(0, 4)}.
- Keep queries close to the user's wording and natural (how a person types into a search box). Do NOT add filler like "official", "website" or "list".
- For "best / top / compare X" questions, phrases like "best X 2026 comparison" or "X reviews" find good roundups.
- Split a question that covers two things (two regions, two products) into one query each.
Reply with JSON only: {"queries":["...","..."]}` },
        ...history.slice(-4),
        { role: 'user', content: question },
      ],
      temperature: 0.2,
      max_tokens: 200,
      thinking: false,
      timeoutMs: 25000,
      signal,
    });
    const q = parseJson(res && res.content);
    const list = (q && Array.isArray(q.queries) ? q.queries : [])
      .map((x) => String(x || '').trim().slice(0, 200))
      .filter((x) => x.length > 2);
    const uniq = [...new Set(list.map((x) => x.toLowerCase()))].map((l) => list.find((x) => x.toLowerCase() === l));
    return uniq.length ? uniq.slice(0, MAX_QUERIES) : fallback;
  } catch (err) {
    if (signal && signal.aborted) throw err;
    return fallback;
  }
}

/** Merge results from all queries; rank by agreement, rank position, trust and snippet overlap. */
function rankResults(perQuery, question) {
  const qTerms = new Set(tokenize(question));
  const byUrl = new Map();
  perQuery.forEach((results) => {
    results.forEach((r, pos) => {
      const key = r.url.replace(/[#?].*$/, '').replace(/\/$/, '');
      const cur = byUrl.get(key) || { ...r, hits: 0, best: 99 };
      cur.hits += 1;
      cur.best = Math.min(cur.best, pos);
      if (!cur.snippet && r.snippet) cur.snippet = r.snippet;
      byUrl.set(key, cur);
    });
  });
  const scored = [...byUrl.values()].map((r) => {
    const h = host(r.url);
    const overlap = tokenize(`${r.title} ${r.snippet}`).filter((t) => qTerms.has(t)).length;
    let score = r.hits * 3 + (6 - Math.min(r.best, 6)) + overlap;
    if (TRUSTED.test(h)) score += 5;
    if (LOW.test(r.url)) score -= 6;
    if (JUNK.test(h)) score -= 9; // coupon/deals/shopping farms sink below real sources
    return { ...r, score };
  }).sort((a, b) => b.score - a.score);
  // At most 2 pages per site, so one site can't fill the reading list.
  const perSite = new Map();
  return scored.filter((r) => {
    const h = host(r.url);
    const n = perSite.get(h) || 0;
    if (n >= 2) return false;
    perSite.set(h, n + 1);
    return true;
  });
}

function writerPrompt(today, style = 'answer') {
  const common = `- Cite every fact with its passage number like [1] or [2][4], right after the fact.
- For time-sensitive facts (prices, rates, versions, office holders, scores), say how recent the source is when it states a date, and prefer the most recent passage.
- If passages disagree, say so briefly and cite both.
- Never use outside knowledge for facts, never invent sources or numbers.
- Answer with whatever the passages DO support, even when they cover only part of the question (e.g. one of two regions, or 3 of 5 items) — give that part and note briefly what the sources did not cover. A multi-part question can be answered part by part.
- Reply with exactly ${NO_ANSWER} (alone, nothing else) ONLY when the passages are unrelated to the question and support no part of an answer.`;
  if (style === 'report') {
    return `You are the Aculyze Research Analyst. Today is ${today}.
Write a structured research report answering the brief using ONLY the numbered web passages below.
- Start with a title line "# <short title>", then a one or two sentence summary.
- Organise the body under "## " section headings (e.g. Overview, Key findings, Details, Caveats). Use bullets where they help.
- End with a short "## Bottom line".
${common}
- Aim for 300 to 600 words. Be specific and concrete.`;
  }
  return `You are Zara, a careful research assistant. Today is ${today}.
Answer the user's question using ONLY the numbered web passages below.
${common}
- Lead with the direct answer, then short supporting detail. Use short paragraphs or bullets. No more than about 250 words unless the user asked for detail.`;
}

/** Keep only valid citations, renumber in order of first use. */
function mapCitations(text, sources) {
  const used = [];
  const out = String(text || '').replace(/\[(\d{1,2})\]/g, (m, n) => {
    const s = sources[Number(n) - 1];
    if (!s) return '';
    let i = used.findIndex((u) => u.url === s.url);
    if (i === -1) { used.push(s); i = used.length - 1; }
    return `[${i + 1}]`;
  })
    // "[1][2][1][2][1][2]" → "[1][2]": keep each citation once per run.
    .replace(/(?:\[\d+\]\s*){2,}/g, (run) => {
      const nums = [...new Set(run.match(/\d+/g))];
      return `${nums.map((n) => `[${n}]`).join('')}${/\s$/.test(run) ? ' ' : ''}`;
    })
    .trim();
  return { text: out, sources: used.map((s, i) => ({ n: i + 1, title: s.title, url: s.url, site: host(s.url) })) };
}

/**
 * @param {string} question
 * @param {{ searchProvider, llm, history?, signal?, onProgress?(evt), onToken?(t) }} deps
 *   onProgress events: { stage: 'plan'|'search'|'read'|'write'|'done', text, ... }
 * @returns {Promise<{ answer, sources, queries, pagesRead, grounded, tookMs }>}
 */
async function deepResearch(question, { searchProvider, llm, history = [], signal = null, onProgress = () => {}, onToken = null, style = 'answer', maxPages = null } = {}) {
  const started = Date.now();
  const q = String(question || '').trim().slice(0, 1000);
  if (!q) throw new Error('A question is required.');
  if (!searchProvider) throw new Error('Web search is not configured.');
  const hist = (history || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').map((m) => ({ role: m.role, content: m.content.slice(0, 1500) }));
  const check = () => { if (signal && signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' }); };

  // 1. Plan
  onProgress({ stage: 'plan', text: 'Planning the search…' });
  const queries = await planQueries(q, hist, llm, signal);
  check();

  // 2. Search (parallel)
  queries.forEach((query) => onProgress({ stage: 'search', text: `Searching: ${query}`, query }));
  const settled = await Promise.allSettled(queries.map((query) => searchProvider.search(query, { count: RESULTS_PER_QUERY, signal })));
  check();
  const perQuery = settled.map((s) => (s.status === 'fulfilled' ? s.value : []));
  const searchErrors = settled.filter((s) => s.status === 'rejected').map((s) => String(s.reason && s.reason.message || s.reason));
  const ranked = rankResults(perQuery, q);
  if (!ranked.length) {
    const why = searchErrors.length ? ` (${searchErrors[0]})` : '';
    return { answer: `I couldn't search the web just now${why}. Please try again in a minute.`, sources: [], queries, pagesRead: 0, grounded: false, tookMs: Date.now() - started };
  }

  // 3. Read (parallel)
  const pagesToRead = Math.max(1, Math.min(Number(maxPages) || PAGES_TO_READ, ranked.length));
  const toRead = ranked.slice(0, pagesToRead);
  toRead.forEach((r) => onProgress({ stage: 'read', text: `Reading ${host(r.url)}`, url: r.url }));
  const pages = await Promise.allSettled(toRead.map((r) => (typeof searchProvider.fetchPage === 'function'
    ? searchProvider.fetchPage(r.url, { maxChars: PAGE_CHARS, signal })
    : Promise.reject(new Error('no page reader')))));
  check();
  const docs = [];
  toRead.forEach((r, i) => {
    const p = pages[i];
    const body = p.status === 'fulfilled' && p.value && p.value.text ? p.value.text : '';
    // Fall back to the search snippet when the page can't be read.
    const textBody = body.length > 200 ? body : `${r.title}. ${r.snippet || ''}`;
    docs.push({ id: `d${i}`, source_url: r.url, content_headings: [(p.status === 'fulfilled' && p.value.title) || r.title], content_content: textBody, extracted_at: 1, version: 1, title: (p.status === 'fulfilled' && p.value.title) || r.title });
  });
  const pagesRead = pages.filter((p) => p.status === 'fulfilled').length;

  // Passages relevant to the question (and to the planned queries).
  const index = buildIndex(docs);
  const found = searchPassages(index, `${q} ${queries.join(' ')}`, { limit: PASSAGES, perPage: 3 });
  let context = '';
  const sources = [];
  for (const r of found.results) {
    const block = `[${sources.length + 1}] ${r.title} — ${r.url}\n${r.text}\n\n`;
    if (context.length + block.length > CONTEXT_CHARS) break;
    context += block;
    sources.push({ title: r.title, url: r.url });
  }
  // Snippets of results we didn't read still help for simple facts.
  for (const r of ranked.slice(PAGES_TO_READ, PAGES_TO_READ + 4)) {
    if (!r.snippet) continue;
    const block = `[${sources.length + 1}] ${r.title} — ${r.url}\n${r.snippet}\n\n`;
    if (context.length + block.length > CONTEXT_CHARS) break;
    context += block;
    sources.push({ title: r.title, url: r.url });
  }
  check();

  // 4. Write
  onProgress({ stage: 'write', text: `Writing the answer from ${sources.length} passages…` });
  if (!llm) {
    return { answer: `Here's what I found:\n\n${ranked.slice(0, 5).map((r, i) => `${i + 1}. ${r.title}: ${r.snippet}`).join('\n')}`, sources: ranked.slice(0, 5).map((r, i) => ({ n: i + 1, title: r.title, url: r.url, site: host(r.url) })), queries, pagesRead, grounded: false, tookMs: Date.now() - started };
  }
  const today = new Date().toISOString().slice(0, 10);
  const request = {
    messages: [
      { role: 'system', content: `${writerPrompt(today)}\n\nWeb passages:\n${context.trim()}` },
      ...hist.slice(-4),
      { role: 'user', content: q },
    ],
    temperature: 0.2,
    max_tokens: style === 'report' ? 1600 : 1200,
    thinking: false,
    timeoutMs: 90000,
    signal,
  };
  // Stream only once we know it isn't a NO_ANSWER (hold back the first few tokens).
  let streamed = '';
  let released = false;
  const relay = (tok) => {
    streamed += tok;
    if (!onToken) return;
    if (!released) {
      if (streamed.length < NO_ANSWER.length + 2 && NO_ANSWER.startsWith(streamed.trim())) return;
      released = true;
      onToken(streamed);
      return;
    }
    onToken(tok);
  };
  let raw;
  try {
    const res = typeof llm.streamMessage === 'function' && onToken
      ? await llm.streamMessage({ ...request, onToken: relay })
      : await llm.sendMessage(request);
    raw = String((res && res.content) || streamed || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  } catch (err) {
    if (signal && signal.aborted) throw err;
    throw new Error(`The AI model could not write the answer: ${err.message}`);
  }
  check();
  if (!raw || raw.includes(NO_ANSWER)) {
    return {
      answer: `I searched the web (${queries.map((x) => `"${x}"`).join(', ')}) but the pages I read don't answer this clearly. Try rephrasing, or ask me something more specific.`,
      sources: ranked.slice(0, 4).map((r, i) => ({ n: i + 1, title: r.title, url: r.url, site: host(r.url) })),
      queries, pagesRead, grounded: false, tookMs: Date.now() - started,
    };
  }
  const mapped = mapCitations(raw, sources);
  const titleMatch = mapped.text.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim().slice(0, 200) : null;
  onProgress({ stage: 'done', text: `Done in ${Math.round((Date.now() - started) / 1000)}s` });
  return { answer: mapped.text, title, sources: mapped.sources, queries, pagesRead, grounded: mapped.sources.length > 0, tookMs: Date.now() - started };
}

/** Does this message need fresh information from the web? (used when the Web toggle is off) */
// Questions the model can't answer reliably from training — fetch the web.
// Kept in sync with NEEDS_WEB_RE in public/js/aculyze-studio.js.
const NEEDS_WEB = new RegExp([
  '\\b(search|look ?up|google|browse|find online|on the (web|internet)|web search)\\b',
  '\\b(latest|current(ly)?|today|tonight|yesterday|this (week|month|year)|right now|recent(ly)?|up ?to ?date|news|breaking|trend(ing|s)?)\\b',
  '\\b(weather|forecast|score|fixture|result|stock price|share price|market cap|exchange rate)\\b',
  '\\b(price|pricing|cost|cheapest|how much (is|are|does|do)|release date|released?|launch(ed|ing)?|availab)\\b',
  '\\b(who (is|was|are|were|won|owns|runs|founded)|where (is|are|was|can)|when (is|was|did|does|will)|how (many|much|old|tall|far|big))\\b',
  '\\b(ceo|founder|co-?founder|headquarter|revenue|valuation|net worth|funding|population|capital of|located|address|phone number|contact details|website of|reviews?|rating|ratings)\\b',
  '\\b(compare|comparison|versus|\\bvs\\b|alternatives? to|competitors?|best .* (for|in|under|to)|top \\d+)\\b',
  '\\b20(2[5-9]|3\\d)\\b',
].join('|'), 'i');

function needsWeb(text) {
  const t = String(text || '').trim();
  return t.length >= 8 && NEEDS_WEB.test(t);
}

module.exports = { deepResearch, planQueries, rankResults, mapCitations, needsWeb, NO_ANSWER };
