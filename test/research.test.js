/**
 * Phase 04.4 Stage C — web research: search provider parsing + fallback
 * chain, page reading (menus dropped), the research flow (plan → search →
 * read → write with citations, NO_ANSWER, search failure), needsWeb rule,
 * and the streamed /api/research/ask route.
 * Run with: node test/research.test.js
 */
const assert = require('assert');
const express = require('express');
const { WebSearchProvider, parseBing, parseDdg, unwrapBing, dropMenus, isBlocked } = require('../src/services/search/web');
const { deepResearch, rankResults, needsWeb, mapCitations, NO_ANSWER } = require('../src/research/deepResearch');
const { createResearchRouter } = require('../src/research/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const b64url = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const BING = `<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=x&amp;u=a1${b64url('https://rbi.org.in/repo')}&amp;ntb=1">Repo <strong>rate</strong> | RBI</a></h2><div class="b_caption"><p class="b_lineclamp2">Policy repo rate 5.50%</p></div></li>
<li class="b_algo"><h2><a href="https://example.com/a">Example A</a></h2><p class="b_lineclamp3">Snippet A</p></li>`;
const DDG = '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fx&rut=1">Example X</a><a class="result__snippet" href="#">Snippet X</a>';

(async () => {
  console.log('search provider');
  await test('parses Bing (unwraps /ck/a links) and DuckDuckGo HTML', () => {
    const b = parseBing(BING);
    assert.deepStrictEqual(b.map((r) => r.url), ['https://rbi.org.in/repo', 'https://example.com/a']);
    assert.strictEqual(b[0].title, 'Repo rate | RBI');
    assert.strictEqual(b[0].snippet, 'Policy repo rate 5.50%');
    assert.strictEqual(unwrapBing('https://example.com/z'), 'https://example.com/z');
    assert.deepStrictEqual(parseDdg(DDG), [{ title: 'Example X', url: 'https://example.org/x', snippet: 'Snippet X' }]);
  });
  await test('falls back to the next engine, rests a blocked one, caches results', async () => {
    const calls = [];
    // Engine order is duckduckgo → bing → wikipedia. Here DuckDuckGo is blocked
    // so search falls through to Bing.
    const fetchImpl = async (url) => {
      calls.push(new URL(url).hostname);
      if (url.includes('duckduckgo')) return { status: 429, text: async () => 'blocked' };
      if (url.includes('bing.com')) return { status: 200, text: async () => BING };
      return { status: 200, text: async () => '{}' };
    };
    const p = new WebSearchProvider({ fetchImpl });
    const r1 = await p.search('alpha', { count: 3 });
    assert.strictEqual(r1[0].url, 'https://rbi.org.in/repo');
    assert.strictEqual(p.lastEngine, 'bing');
    await p.search('beta', { count: 3 }); // DuckDuckGo fails a 2nd time → rested
    const before = calls.filter((h) => h.includes('duckduckgo')).length;
    await p.search('gamma', { count: 3 });
    assert.strictEqual(calls.filter((h) => h.includes('duckduckgo')).length, before, 'rested engine skipped');
    const n = calls.length;
    await p.search('alpha', { count: 3 });
    assert.strictEqual(calls.length, n, 'cached');
  });
  await test('every engine failing is reported, not hidden', async () => {
    const p = new WebSearchProvider({ fetchImpl: async () => ({ status: 503, text: async () => '' }) });
    await assert.rejects(p.search('x'), /Web search is unavailable/);
  });
  await test('adult / malware / piracy domains are blocked from results and never fetched', async () => {
    assert.ok(isBlocked('https://xhamster19.com/x') && isBlocked('https://foo.movierulz.to') && isBlocked('https://a.xxx/b'));
    assert.ok(!isBlocked('https://g2.com/erp') && !isBlocked('https://en.wikipedia.org/wiki/ERP') && !isBlocked('https://essex.gov.uk'));
    const ddgBlocked = '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fxhamster19.com%2Ferp">spam</a><a class="result__snippet" href="#">junk</a>'
      + '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.capterra.com%2Ferp">Capterra ERP</a><a class="result__snippet" href="#">best ERP</a>';
    const p = new WebSearchProvider({ fetchImpl: async () => ({ status: 200, text: async () => ddgBlocked }) });
    const r = await p.search('best erp software', { count: 5 });
    assert.ok(r.every((x) => !/xhamster/.test(x.url)), 'adult domain filtered out of results');
    assert.ok(r.some((x) => /capterra/.test(x.url)), 'the real source survives');
    await assert.rejects(p.fetchPage('https://xhamster19.com/x'), /Blocked domain/);
  });
  await test('menus (runs of short link lines) are dropped from page text', () => {
    const out = dropMenus(['Intro sentence about repo rates.', '• Home', '• Loans', '• Cards', '• Insurance', 'The current repo rate is 5.50%.', '• One', 'Next point.']);
    assert.deepStrictEqual(out, ['Intro sentence about repo rates.', 'The current repo rate is 5.50%.', '• One', 'Next point.']);
  });

  console.log('research flow');
  const PAGES = {
    'https://rbi.org.in/repo': 'The Reserve Bank of India policy repo rate is 5.50% as of 7 October 2026, after the Monetary Policy Committee raised it by 25 basis points.',
    'https://news.example/old': 'In August 2026 the repo rate stood at 5.25%.',
    'https://spam.example/x': 'Buy cheap loans now.',
  };
  const provider = {
    search: async () => [
      { title: 'RBI repo', url: 'https://rbi.org.in/repo', snippet: 'repo rate 5.50%' },
      { title: 'Old news', url: 'https://news.example/old', snippet: 'repo 5.25%' },
      { title: 'Spam', url: 'https://spam.example/x', snippet: '' },
    ],
    fetchPage: async (url) => ({ url, title: url, text: PAGES[url] || '' }),
  };
  await test('plans queries, reads pages, writes a cited answer; citations map to URLs', async () => {
    const progress = [];
    const tokens = [];
    const llm = {
      sendMessage: async () => ({ content: '{"queries":["RBI repo rate 2026","repo rate latest"]}' }),
      streamMessage: async (req) => {
        assert.strictEqual(req.thinking, false, 'thinking disabled for the writer');
        const sys = req.messages[0].content;
        const line = sys.split('\n').find((l) => /^\[\d+\].*rbi\.org\.in/.test(l));
        const n = line.match(/^\[(\d+)\]/)[1];
        const text = `The repo rate is 5.50% [${n}].`;
        for (const ch of text.match(/.{1,6}/g)) req.onToken(ch);
        return { content: text };
      },
    };
    const r = await deepResearch('What is the RBI repo rate?', { searchProvider: provider, llm, onProgress: (p) => progress.push(p.stage), onToken: (t) => tokens.push(t) });
    assert.strictEqual(r.answer, 'The repo rate is 5.50% [1].');
    assert.deepStrictEqual(r.sources.map((s) => s.url), ['https://rbi.org.in/repo']);
    assert.deepStrictEqual(r.queries, ['RBI repo rate 2026', 'repo rate latest']);
    assert.strictEqual(r.grounded, true);
    assert.ok(['plan', 'search', 'read', 'write', 'done'].every((s) => progress.includes(s)), progress.join(','));
    assert.ok(tokens.join('').startsWith('The repo'), 'answer streamed');
  });
  await test('NO_ANSWER → honest "pages don\'t answer this", nothing streamed', async () => {
    const tokens = [];
    const llm = { sendMessage: async () => ({ content: 'not json' }), streamMessage: async (req) => { req.onToken(NO_ANSWER); return { content: NO_ANSWER }; } };
    const r = await deepResearch('Who is the CEO?', { searchProvider: provider, llm, onToken: (t) => tokens.push(t) });
    assert.match(r.answer, /don't answer this clearly/);
    assert.strictEqual(r.grounded, false);
    assert.deepStrictEqual(r.queries, ['Who is the CEO?'], 'falls back to the question when planning fails');
    assert.strictEqual(tokens.length, 0);
  });
  await test('search down → says it could not search', async () => {
    const down = { search: async () => { throw new Error('Web search is unavailable right now'); }, fetchPage: async () => ({}) };
    const r = await deepResearch('latest news', { searchProvider: down, llm: null });
    assert.match(r.answer, /couldn't search the web/);
  });
  await test('ranking: agreement and trusted sites up, social / video down, max 2 per site', () => {
    const ranked = rankResults([
      [{ url: 'https://youtube.com/watch?v=1', title: 'video', snippet: '' }, { url: 'https://a.com/1', title: 'repo rate', snippet: 'repo' }],
      [{ url: 'https://a.com/1', title: 'repo rate', snippet: 'repo' }, { url: 'https://rbi.org.in/x', title: 'RBI', snippet: 'repo rate' }],
      [{ url: 'https://a.com/2', title: 'a2', snippet: '' }, { url: 'https://a.com/3', title: 'a3', snippet: '' }],
    ], 'repo rate');
    assert.strictEqual(ranked[ranked.length - 1].url, 'https://youtube.com/watch?v=1');
    assert.strictEqual(ranked.filter((r) => r.url.startsWith('https://a.com')).length, 2);
    assert.ok(ranked.findIndex((r) => r.url.includes('rbi.org.in')) < 3);
  });
  await test('ranking: coupon/deals/shopping spam sinks below software-review authorities', () => {
    // Regression: "top 5 ERP systems" was answered from coupondekho / dealsshutter /
    // bestbuy instead of G2 / Capterra, so the writer found no real ranking.
    const ranked = rankResults([
      [{ url: 'https://coupondekho.co.in/erp', title: 'Best ERP software India', snippet: 'top ERP software India list' },
       { url: 'https://dealsshutter.com/erp', title: 'Top ERP systems deals', snippet: 'best ERP systems' },
       { url: 'https://www.g2.com/categories/erp', title: 'Best ERP Software 2026', snippet: 'top ERP software ranking' }],
      [{ url: 'https://coupondekho.co.in/erp', title: 'Best ERP software India', snippet: 'top ERP software India list' },
       { url: 'https://www.bestbuy.com/erp', title: 'ERP', snippet: 'ERP software' },
       { url: 'https://www.capterra.com/erp-software', title: 'ERP Software ranking', snippet: 'best ERP software' }],
    ], 'best ERP software India');
    const idx = (frag) => ranked.findIndex((r) => r.url.includes(frag));
    assert.ok(idx('g2.com') < idx('coupondekho'), 'G2 ranks above coupon spam');
    assert.ok(idx('capterra') < idx('bestbuy'), 'Capterra ranks above a retailer');
    assert.ok(idx('g2.com') <= 1 && idx('capterra') <= 1, 'authorities lead the list');
  });
  await test('needsWeb: time-sensitive, factual-lookup or "search" questions', () => {
    for (const t of ['What is the latest iPhone?', 'search the web for Zoho pricing', 'Chennai weather today', 'Who won IPL 2026?',
      'Who is the CEO of Globex?', 'how much does Zoho CRM cost', 'compare HubSpot vs Salesforce', 'best CRM for small business',
      'what are the reviews of the iPhone 18', 'where is Acme Robotics headquartered']) assert.strictEqual(needsWeb(t), true, t);
    for (const t of ['Write a polite email to a client', 'Explain what a repo rate is', 'hi there', 'fix this JavaScript function', 'summarise the attached notes']) assert.strictEqual(needsWeb(t), false, t);
  });
  await test('citation mapping drops unknown numbers and renumbers', () => {
    const m = mapCitations('A [3] B [1] C [9] D [3].', [{ url: 'u1', title: 'one' }, { url: 'u2' }, { url: 'u3', title: 'three' }]);
    assert.strictEqual(m.text, 'A [1] B [2] C  D [1].');
    assert.deepStrictEqual(m.sources.map((s) => s.url), ['u3', 'u1']);
    const runs = mapCitations('Zoho and Bigin [1][2][1][2][1][2]. Done [1] [1].', [{ url: 'a' }, { url: 'b' }]);
    assert.strictEqual(runs.text, 'Zoho and Bigin [1][2]. Done [1].');
  });

  console.log('route');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.headers['x-user']) { req.user = { id: 'u1' }; req.authUid = 'u1'; } next(); });
  const llm = { sendMessage: async () => ({ content: '{"queries":["q"]}' }), streamMessage: async (req) => { req.onToken('5.50% [1]'); return { content: '5.50% [1]' }; } };
  app.use('/api/research', createResearchRouter({ searchProvider: provider, llm }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/research`;
  await test('streams progress, tokens and the result; requires sign-in', async () => {
    const res = await fetch(`${base}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user': '1' }, body: JSON.stringify({ question: 'repo rate?' }) });
    const body = await res.text();
    assert.match(body, /event: progress/);
    assert.match(body, /event: token\ndata: \{"t":"5\.50% \[1\]"\}/);
    const result = JSON.parse(body.split('event: result\ndata: ')[1].split('\n')[0]);
    assert.strictEqual(result.answer, '5.50% [1]');
    const anon = await fetch(`${base}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"question":"x"}' });
    assert.strictEqual(anon.status, 401);
    const needs = await (await fetch(`${base}/needs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user': '1' }, body: '{"text":"latest news on GST"}' })).json();
    assert.strictEqual(needs.web, true);
  });
  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
