// Standalone web search + page reader for Zara Pex research.
// DuckDuckGo-first (Bing's scrape endpoint serves bots junk), Bing then
// Wikipedia as fallbacks, with a hard adult/malware/piracy blocklist and
// authority-aware ranking. Plain HTTP, no browser — runs anywhere Node runs.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const TIMEOUT = Number(process.env.SEARCH_TIMEOUT_MS || 12000);

const BLOCKED = /(porn|xvideos|xnxx|xhamster|redtube|youporn|hentai|chaturbate|camsoda|onlyfans|escort|sexcam|brazzers|\bxxx\b|\.xxx$|123movies|movierulz|torrent|warez|keygen|crackz|freemp3)/i;
const TRUSTED = /(\.gov(\.[a-z]{2})?|\.edu|\.ac\.[a-z]{2}|wikipedia\.org|reuters\.com|apnews\.com|bbc\.(com|co\.uk)|g2\.com|capterra\.com|getapp\.com|softwareadvice\.com|trustradius\.com|gartner\.com|forrester\.com|forbes\.com|techradar\.com|pcmag\.com|zdnet\.com|cnet\.com|techcrunch\.com|investopedia\.com|nytimes\.com|theguardian\.com)$/i;
const LOW = /(pinterest\.|quora\.com|facebook\.com|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|dictionary|merriam-webster)/i;
const JUNK = /(coupon|cashback|promo|dealsshutter|deals?\.|\bdeals\b|discount|offers?\.|shopping|bestbuy|snapdeal|grabon|bazaar|loot)/i;

const hostOf = (u) => { try { return new URL(String(u)).hostname.replace(/^www\./, ''); } catch { return ''; } };
export const isBlocked = (u) => BLOCKED.test(hostOf(u));

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decode(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ''; } })
    .replace(/&([a-z#0-9]+);/gi, (m, n) => (ENT[n.toLowerCase()] !== undefined ? ENT[n.toLowerCase()] : m));
}
const strip = (html) => decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

async function get(url, signal) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/json', 'Accept-Language': 'en-US,en;q=0.9' }, signal: ctl.signal });
    return { status: res.status, body: await res.text() };
  } finally { clearTimeout(timer); }
}

function unwrapDdg(href) {
  try { const u = new URL(href, 'https://duckduckgo.com'); const t = u.searchParams.get('uddg'); return t ? decodeURIComponent(t) : href.replace(/^\/\//, 'https://'); } catch { return href; }
}
function parseDdg(html) {
  const out = [];
  const src = String(html);
  const links = [...src.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  links.forEach((m, i) => {
    const url = unwrapDdg(m[1]);
    if (!/^https?:\/\//i.test(url)) return;
    const between = src.slice(m.index + m[0].length, i + 1 < links.length ? links[i + 1].index : undefined);
    const snip = between.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    out.push({ title: strip(m[2]).slice(0, 200), url, snippet: snip ? strip(snip[1]).slice(0, 400) : '' });
  });
  return out;
}
function unwrapBing(href) {
  try { const u = new URL(href); if (!/bing\.com$/i.test(u.hostname)) return href; const a = u.searchParams.get('u'); if (a && /^a1/.test(a)) { const b = a.slice(2).replace(/-/g, '+').replace(/_/g, '/'); return Buffer.from(b, 'base64').toString('utf8'); } return href; } catch { return href; }
}
function parseBing(html) {
  const out = [];
  const blocks = String(html).split(/<li class="b_algo"/i).slice(1);
  for (const b of blocks) {
    const a = b.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const url = unwrapBing(a[1]);
    if (!/^https?:\/\//i.test(url) || /bing\.com/i.test(hostOf(url))) continue;
    const snip = b.match(/<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    out.push({ title: strip(a[2]).slice(0, 200), url, snippet: snip ? strip(snip[1]).slice(0, 400) : '' });
  }
  return out;
}

export async function search(query, { count = 6, signal } = {}) {
  const q = String(query || '').trim().slice(0, 400);
  if (!q) return [];
  const engines = [
    ['duckduckgo', `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, parseDdg],
    ['bing', `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`, parseBing],
  ];
  for (const [, url, parse] of engines) {
    try {
      const r = await get(url, signal);
      if (r.status !== 200) continue;
      const seen = new Set();
      const results = parse(r.body).filter((x) => x.url && !isBlocked(x.url) && !seen.has(x.url) && seen.add(x.url)).slice(0, count);
      if (results.length) return results;
    } catch (e) { if (signal && signal.aborted) throw e; }
  }
  // Wikipedia fallback
  try {
    const r = await get(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${count}&srsearch=${encodeURIComponent(q)}`, signal);
    const data = JSON.parse(r.body);
    return ((data.query && data.query.search) || []).map((s) => ({ title: s.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(s.title).replace(/ /g, '_'))}`, snippet: strip(s.snippet) }));
  } catch { return []; }
}

const tok = (s) => (String(s || '').toLowerCase().match(/[a-z0-9]{2,}/g) || []);
export function rankResults(perQuery, question) {
  const qt = new Set(tok(question));
  const byUrl = new Map();
  perQuery.forEach((list) => (list || []).forEach((r, pos) => {
    const key = r.url.replace(/[#?].*$/, '').replace(/\/$/, '');
    const cur = byUrl.get(key) || { ...r, hits: 0, best: 99 };
    cur.hits++; cur.best = Math.min(cur.best, pos);
    if (!cur.snippet && r.snippet) cur.snippet = r.snippet;
    byUrl.set(key, cur);
  }));
  const perSite = new Map();
  return [...byUrl.values()].map((r) => {
    const h = hostOf(r.url);
    const overlap = tok(`${r.title} ${r.snippet}`).filter((t) => qt.has(t)).length;
    let score = r.hits * 3 + (6 - Math.min(r.best, 6)) + overlap;
    if (TRUSTED.test(h)) score += 5;
    if (LOW.test(r.url)) score -= 6;
    if (JUNK.test(h)) score -= 9;
    return { ...r, score };
  }).sort((a, b) => b.score - a.score).filter((r) => {
    const h = hostOf(r.url); const n = perSite.get(h) || 0;
    if (n >= 2) return false; perSite.set(h, n + 1); return true;
  });
}

export async function fetchPage(url, { maxChars = 6000, signal } = {}) {
  if (isBlocked(url)) throw new Error('Blocked domain.');
  const r = await get(url, signal);
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  let html = r.body;
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  html = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<nav[\s\S]*?<\/nav>/gi, ' ').replace(/<footer[\s\S]*?<\/footer>/gi, ' ');
  // Prefer the main/article content when present.
  const main = (html.match(/<(?:main|article)[^>]*>([\s\S]*?)<\/(?:main|article)>/i) || [])[1] || html;
  const text = strip(main).slice(0, maxChars);
  return { url, title: title ? strip(title).slice(0, 160) : hostOf(url), text };
}
