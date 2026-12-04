/**
 * WebSearchProvider (Phase 04.4 Stage C): web search and page reading that
 * work on Render without a browser or an API key.
 *
 * Search tries engines in order and uses the first that returns results:
 *   Google Custom Search (only when GOOGLE_SEARCH_KEY + GOOGLE_SEARCH_CX are set)
 *   → Bing (HTML results page) → DuckDuckGo (HTML page) → Wikipedia (API)
 * An engine that blocks us (captcha, 202/429, no results twice) is rested for
 * 10 minutes. Results are cached for 10 minutes.
 *
 * fetchPage() reads a result page through the Customer Executive crawler's
 * fetcher: SSRF-safe (private addresses refused at connect time), size and
 * time limited, HTML → readable text.
 *
 * Why: duck-duck-scrape is blocked ("anomaly in the request"), and the
 * Playwright provider needs Chrome, which Render's npm-only build doesn't have.
 */

const { SearchProvider } = require('./provider');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
const REST_MS = 10 * 60 * 1000;
const CACHE_MS = 10 * 60 * 1000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
function decode(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ''; } })
    .replace(/&([a-z]+);/gi, (m, n) => (ENTITIES[n.toLowerCase()] !== undefined ? ENTITIES[n.toLowerCase()] : m));
}
const text = (html) => decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// Domains that must never enter the research pipeline — adult content, piracy,
// and malware/SEO junk. Scraped search engines surface these for commercial
// "best X" queries; they are dropped before ranking or reading. Matched against
// the hostname, with specific tokens to avoid false positives.
const BLOCKED = /(porn|xvideos|xnxx|xhamster|redtube|youporn|hentai|chaturbate|camsoda|onlyfans|escort|sexcam|brazzers|\bxxx\b|\.xxx$|123movies|movierulz|torrent|warez|keygen|crackz|freemp3)/i;
const hostOf = (u) => { try { return new URL(String(u)).hostname.replace(/^www\./, ''); } catch { return ''; } };
function isBlocked(url) { return BLOCKED.test(hostOf(url)); }

/** Bing wraps result links as /ck/a?…&u=a1<base64url>. */
function unwrapBing(href) {
  try {
    const u = new URL(decode(href), 'https://www.bing.com');
    if (/bing\.com$/i.test(u.hostname) && u.pathname.startsWith('/ck/')) {
      const enc = u.searchParams.get('u');
      if (enc && enc.startsWith('a1')) {
        const b64 = enc.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        return Buffer.from(b64, 'base64').toString('utf8');
      }
    }
    return u.toString();
  } catch { return ''; }
}

/** DuckDuckGo HTML wraps links as //duckduckgo.com/l/?uddg=<encoded>. */
function unwrapDdg(href) {
  try {
    const u = new URL(decode(href), 'https://duckduckgo.com');
    const target = u.searchParams.get('uddg');
    return target ? decodeURIComponent(target) : u.toString();
  } catch { return ''; }
}

function parseBing(html) {
  const out = [];
  const blocks = String(html).split(/<li class="b_algo"/i).slice(1);
  for (const b of blocks) {
    const a = b.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const url = unwrapBing(a[1]);
    if (!/^https?:\/\//i.test(url) || /bing\.com|microsoft\.com\/en-us\/bing/i.test(new URL(url).hostname)) continue;
    const snip = b.match(/<p[^>]*class="[^"]*(?:b_lineclamp|b_paractl|b_algoSlug)[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || b.match(/<div class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i);
    out.push({ title: text(a[2]).slice(0, 200), url, snippet: snip ? text(snip[1]).replace(/^[A-Z][a-z]{2} \d{1,2}, \d{4}\s*·\s*/, '').slice(0, 500) : '' });
  }
  return out;
}

function parseDdg(html) {
  const out = [];
  const src = String(html);
  const links = [...src.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  links.forEach((m, i) => {
    const url = unwrapDdg(m[1]);
    if (!/^https?:\/\//i.test(url)) return;
    // The snippet sits between this result's link and the next one.
    const between = src.slice(m.index + m[0].length, i + 1 < links.length ? links[i + 1].index : undefined);
    const snip = between.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    out.push({ title: text(m[2]).slice(0, 200), url, snippet: snip ? text(snip[1]).slice(0, 500) : '' });
  });
  return out;
}

/**
 * Menus and link lists read as runs of short lines ("• Compare Credit cards",
 * "• Home Loans", …). Drop runs of 4+ lines of ≤ 5 words without sentence
 * punctuation; keep everything else in order.
 */
function dropMenus(lines) {
  const short = (l) => l.replace(/^•\s*/, '').split(/\s+/).length <= 5 && !/[.:;!?]$/.test(l) && !/\d{2,}/.test(l);
  const out = [];
  let run = [];
  const flush = () => { if (run.length < 4) out.push(...run); run = []; };
  for (const l of lines) {
    if (short(l)) run.push(l);
    else { flush(); out.push(l); }
  }
  flush();
  return out;
}

class WebSearchProvider extends SearchProvider {
  constructor({ googleKey = '', googleCx = '', timeoutMs = 12000, fetchImpl = null } = {}) {
    super('web');
    this.googleKey = googleKey;
    this.googleCx = googleCx;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl || ((...a) => fetch(...a));
    this.restUntil = new Map(); // engine → timestamp
    this.misses = new Map(); // engine → consecutive empty/blocked
    this.cache = new Map(); // query → { at, results }
    this.lastEngine = null;
  }

  engines() {
    const list = [];
    if (this.googleKey && this.googleCx) list.push('google');
    // DuckDuckGo before Bing: Bing's HTML endpoint serves bot traffic largely
    // irrelevant / spam results (dictionary pages, adult, unrelated forums),
    // while DuckDuckGo returns relevant organic results. Bing stays as a
    // fallback only. Google (when keyed) is best and goes first.
    list.push('duckduckgo', 'bing', 'wikipedia');
    return list;
  }

  async _get(url, signal) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    const onAbort = () => ctl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await this.fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/json', 'Accept-Language': 'en-IN,en;q=0.9' }, signal: ctl.signal });
      const body = await res.text();
      return { status: res.status, body };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  async _engine(name, q, count, signal) {
    if (name === 'google') {
      const r = await this._get(`https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(this.googleKey)}&cx=${encodeURIComponent(this.googleCx)}&q=${encodeURIComponent(q)}&num=${Math.min(count, 10)}`, signal);
      if (r.status !== 200) throw new Error(`Google HTTP ${r.status}`);
      const data = JSON.parse(r.body);
      return (data.items || []).map((i) => ({ title: String(i.title || '').slice(0, 200), url: String(i.link || ''), snippet: String(i.snippet || '').slice(0, 500) }));
    }
    if (name === 'bing') {
      const r = await this._get(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`, signal);
      if (r.status !== 200) throw new Error(`Bing HTTP ${r.status}`);
      return parseBing(r.body);
    }
    if (name === 'duckduckgo') {
      const r = await this._get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, signal);
      if (r.status !== 200) throw new Error(`DuckDuckGo HTTP ${r.status}`);
      return parseDdg(r.body);
    }
    // wikipedia
    const r = await this._get(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${Math.min(count, 5)}&srsearch=${encodeURIComponent(q)}`, signal);
    if (r.status !== 200) throw new Error(`Wikipedia HTTP ${r.status}`);
    const data = JSON.parse(r.body);
    return ((data.query && data.query.search) || []).map((s) => ({
      title: s.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(s.title).replace(/ /g, '_'))}`,
      snippet: text(s.snippet),
    }));
  }

  async search(query, { count = 5, signal } = {}) {
    const q = String(query || '').trim().slice(0, 400);
    if (!q) return [];
    const key = `${q.toLowerCase()}|${count}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;

    const errors = [];
    for (const name of this.engines()) {
      if ((this.restUntil.get(name) || 0) > Date.now()) continue;
      try {
        const seen = new Set();
        const results = (await this._engine(name, q, count, signal))
          .filter((r) => r.url && !isBlocked(r.url) && !seen.has(r.url) && seen.add(r.url))
          .slice(0, Math.min(count, 10));
        if (results.length) {
          this.misses.set(name, 0);
          this.lastEngine = name;
          this.cache.set(key, { at: Date.now(), results });
          if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
          return results;
        }
        errors.push(`${name}: no results`);
      } catch (err) {
        if (signal && signal.aborted) throw err;
        errors.push(`${name}: ${err.message}`);
      }
      // Wikipedia legitimately has no results for many queries: don't rest it.
      if (name !== 'wikipedia') {
        const n = (this.misses.get(name) || 0) + 1;
        this.misses.set(name, n);
        if (n >= 2) { this.restUntil.set(name, Date.now() + REST_MS); this.misses.set(name, 0); }
      }
    }
    if (errors.length && errors.every((e) => !/no results/.test(e))) throw new Error(`Web search is unavailable right now (${errors.join('; ')})`);
    return [];
  }

  /** Readable text of a page, for the research pipeline. */
  async fetchPage(url, { maxChars = 6000, signal } = {}) {
    const { fetchPage, extractPage } = require('../../customerExecutive/siteCrawler');
    let parsed;
    try { parsed = new URL(String(url)); } catch { throw new Error('Invalid URL.'); }
    if (isBlocked(parsed.href)) throw new Error('Blocked domain.'); // never read adult/malware/piracy
    if (parsed.protocol === 'http:') parsed.protocol = 'https:'; // the safe fetcher is HTTPS-only
    if (signal && signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const r = await fetchPage(parsed.href, { sameSite: false, timeoutMs: this.timeoutMs, maxBytes: 1500000 });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const type = String((r.headers && r.headers['content-type']) || '');
    if (type && !/html|text\/plain/i.test(type)) throw new Error(`Not a web page (${type.split(';')[0]})`);
    const page = extractPage(r.body, r.url || parsed.href, { mainOnly: true });
    const body = dropMenus(page.lines.map((l) => l.replace(/\[\[[^\]]*\]\]|<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim()).filter((l) => l.length > 2)).join('\n');
    return { url: r.url || parsed.href, title: page.title || parsed.hostname, text: `${page.metaDescription ? `${page.metaDescription}\n\n` : ''}${body}`.slice(0, maxChars) };
  }
}

module.exports = { WebSearchProvider, parseBing, parseDdg, unwrapBing, unwrapDdg, dropMenus, isBlocked };
