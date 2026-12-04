/**
 * Phase 05.1 — Deck Designer: employee registration, themes, spec
 * normalisation + quality checks, the pptx renderer, the AI composer, and the
 * /api/deck routes.
 * Run with: node test/deck.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-test-'));
process.env.ACULYZE_DATA_DIR = dataDir;

const { EMPLOYEE_TEMPLATES } = require('../src/employees/store');
const themes = require('../src/deck/themes');
const { normalizeDeck } = require('../src/deck/spec');
const { renderDeck } = require('../src/deck/renderDeck');
const { composeDeck } = require('../src/deck/compose');
const { createDeckRouter } = require('../src/deck/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}
const isPptx = (b) => Buffer.isBuffer(b) && b.length > 1000 && b.slice(0, 2).toString() === 'PK';

const DECK_JSON = JSON.stringify({
  title: 'Launch Plan',
  slides: [
    { layout: 'title', title: 'Launch Plan', subtitle: 'Go-to-market' },
    { layout: 'agenda', title: 'Agenda', items: ['Why', 'How', 'When'] },
    { layout: 'content', title: 'Why now', bullets: ['Market is ready', 'We are faster'] },
    { layout: 'cards', title: 'Pillars', cards: [{ title: 'Speed', body: 'Weekly' }, { title: 'Trust', body: 'Cited' }] },
    { layout: 'closing', title: 'Thanks', contact: 'team@aculyze.com' },
  ],
});
function deckLlm(reply) {
  return { sendMessage: async () => ({ content: reply }) };
}

(async () => {
  console.log('employee + themes');
  await test('Deck Designer is registered with the deck page + capability', () => {
    const t = EMPLOYEE_TEMPLATES['AI-DECK-001'];
    assert.ok(t && t.name === 'Deck Designer');
    assert.ok(t.capabilities.includes('deck_design'));
    assert.strictEqual(t.permissions.deck, true);
  });
  await test('themes: fallback, heuristic pick, palette, UI list', () => {
    assert.strictEqual(themes.getTheme('nope').slug, themes.DEFAULT_THEME);
    assert.strictEqual(themes.pickTheme('our sustainability and carbon plan'), 'sustain-green');
    assert.strictEqual(themes.pickTheme('new product launch platform'), 'modern-slate');
    assert.strictEqual(themes.pickTheme('quarterly board briefing'), 'executive-blue');
    assert.ok(themes.chartPalette(themes.getTheme('executive-blue')).length >= 4);
    const list = themes.listThemes();
    assert.strictEqual(list.length, 5);
    assert.ok(list[0].primary.startsWith('#') && typeof list[0].isDark === 'boolean');
  });

  console.log('spec normalisation');
  await test('adds a title slide, trims bullets/cards/agenda with warnings', () => {
    const { deck, warnings } = normalizeDeck({
      title: 'X',
      slides: [
        { layout: 'content', title: 'Many', bullets: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
        { layout: 'cards', title: 'C', cards: Array.from({ length: 9 }, (_, i) => ({ title: `c${i}`, body: 'x' })) },
        { layout: 'agenda', items: Array.from({ length: 12 }, (_, i) => `i${i}`) },
      ],
    });
    assert.strictEqual(deck.slides[0].layout, 'title', 'title slide prepended');
    assert.strictEqual(deck.slides[1].bullets.length, 7);
    assert.strictEqual(deck.slides[2].cards.length, 6);
    assert.strictEqual(deck.slides[3].items.length, 8);
    assert.ok(warnings.some((w) => /bullets/.test(w)) && warnings.some((w) => /cards/.test(w)) && warnings.some((w) => /agenda/.test(w)));
  });
  await test('layout aliases + chart normalisation (pad values, single-series pie)', () => {
    const { deck, warnings } = normalizeDeck({ title: 'T', theme: 'executive-blue', slides: [
      { layout: 'two_column', title: 'cmp', columns: [{ title: 'A', bullets: ['x'] }, { title: 'B', body: 'y' }] },
      { layout: 'chart', title: 'c', chart: { type: 'column', categories: ['a', 'b', 'c'], series: [{ name: 'S', values: [1, 2] }] } },
      { layout: 'chart', title: 'p', chart: { type: 'pie', categories: ['a', 'b'], series: [{ name: 'S1', values: [1, 2] }, { name: 'S2', values: [3, 4] }] } },
      { bogus: true, title: 'orphan' },
    ] });
    assert.strictEqual(deck.slides[1].layout, 'two-column');
    assert.deepStrictEqual(deck.slides[2].chart.series[0].values, [1, 2, 0], 'short series padded to categories');
    assert.strictEqual(deck.slides[3].chart.series.length, 1, 'pie keeps one series');
    assert.strictEqual(deck.slides[4].layout, 'content', 'unknown layout → content');
    assert.ok(warnings.length >= 1);
  });

  console.log('renderer');
  await test('renders a valid .pptx for every layout and chart type', async () => {
    const spec = { title: 'All', slides: [
      { layout: 'title', title: 'All', subtitle: 's' },
      { layout: 'section', title: 'Part 1' },
      { layout: 'content', title: 'Points', bullets: ['one', 'two'] },
      { layout: 'content', title: 'Para', body: 'A paragraph of body text.' },
      { layout: 'two-column', title: 'Cmp', columns: [{ title: 'L', bullets: ['x'] }, { title: 'R', bullets: ['y'] }] },
      { layout: 'cards', title: 'Cards', cards: [{ title: 'a', body: '1' }, { title: 'b', body: '2' }, { title: 'c', body: '3' }] },
      { layout: 'agenda', title: 'Agenda', items: ['a', 'b'] },
      { layout: 'quote', quote: 'Build it.', attribution: 'Kay' },
      { layout: 'chart', title: 'Col', chart: { type: 'column', categories: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] } },
      { layout: 'chart', title: 'Bar', chart: { type: 'bar', categories: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] } },
      { layout: 'chart', title: 'Line', chart: { type: 'line', categories: ['a', 'b', 'c'], series: [{ name: 's', values: [1, 2, 3] }] } },
      { layout: 'chart', title: 'Pie', chart: { type: 'pie', categories: ['a', 'b'], series: [{ name: 's', values: [3, 1] }] } },
      { layout: 'chart', title: 'Donut', chart: { type: 'donut', categories: ['a', 'b'], series: [{ name: 's', values: [3, 1] }] } },
      { layout: 'closing', title: 'Thanks', contact: 'x@y.com' },
    ] };
    for (const slug of themes.THEME_SLUGS) {
      const r = await renderDeck(spec, { theme: slug });
      assert.ok(isPptx(r.buffer), `${slug} produced a pptx`);
      assert.strictEqual(r.theme, slug);
      assert.strictEqual(r.slideCount, spec.slides.length);
    }
  });

  console.log('composer');
  await test('composes a deck from a brief and reports an outline', async () => {
    const stages = [];
    const out = await composeDeck({ topic: 'Q4 review', audience: 'execs', slideCount: 6, llm: deckLlm(DECK_JSON), onProgress: (p) => stages.push(p.stage) });
    assert.strictEqual(out.deck.slides[0].layout, 'title');
    assert.ok(out.outline.length === out.deck.slides.length);
    assert.ok(stages.includes('plan') && stages.includes('draft') && stages.includes('done'));
    assert.ok(themes.THEME_SLUGS.includes(out.theme));
  });
  await test('injects spreadsheet chart slides before the closing slide', async () => {
    const charts = [{ title: 'Revenue', chart: { type: 'column', categories: ['Q1', 'Q2'], series: [{ name: 'Rev', values: [10, 20] }] } }];
    const out = await composeDeck({ topic: 'numbers', llm: deckLlm(DECK_JSON), extraChartSlides: charts.map((c) => ({ layout: 'chart', title: c.title, chart: c.chart })) });
    const chartIdx = out.deck.slides.findIndex((s) => s.layout === 'chart');
    const closeIdx = out.deck.slides.findIndex((s) => s.layout === 'closing');
    assert.ok(chartIdx !== -1 && chartIdx < closeIdx, 'chart sits before closing');
  });
  await test('retries once then falls back to a safe deck on bad output', async () => {
    let n = 0;
    const llm = { sendMessage: async () => ({ content: n++ === 0 ? 'no json here' : DECK_JSON }) };
    const out = await composeDeck({ topic: 'x', llm });
    assert.strictEqual(out.deck.title, 'Launch Plan');
    assert.strictEqual(n, 2, 'retried once');
    const bad = { sendMessage: async () => ({ content: 'never json' }) };
    const safe = await composeDeck({ topic: 'fallback topic', llm: bad });
    assert.strictEqual(safe.deck.slides[0].layout, 'title', 'fallback still valid');
  });
  await test('requires a topic', async () => {
    await assert.rejects(composeDeck({ topic: '', llm: deckLlm(DECK_JSON) }), /topic or brief is required/);
  });

  console.log('routes');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.headers['x-user']) { req.user = { id: req.headers['x-user'], name: 'Sam' }; req.authUid = req.headers['x-user']; } next(); });
  app.use('/api/deck', createDeckRouter({ llm: deckLlm(DECK_JSON), dataDir }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/deck`;
  const call = async (method, p, body, user = 'u1') => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': user } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, ct, json: ct.includes('json') ? await res.json().catch(() => null) : null, buf: ct.includes('json') ? null : Buffer.from(await res.arrayBuffer()) };
  };

  await test('GET /themes lists the five themes', async () => {
    const r = await call('GET', '/themes');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.themes.length, 5);
  });

  let id;
  await test('POST /draft streams and saves a deck record', async () => {
    const res = await fetch(`${base}/draft`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user': 'u1' }, body: JSON.stringify({ topic: 'Q4 review', audience: 'execs', slideCount: 6 }) });
    const text = await res.text();
    assert.match(text, /event: progress/);
    const result = JSON.parse(text.split('event: result\ndata: ')[1].split('\n')[0]);
    assert.ok(result.record && result.record.id);
    assert.ok(Array.isArray(result.outline) && result.outline.length >= 2);
    id = result.record.id;
  });
  await test('GET /decks + /decks/:id (per-user)', async () => {
    assert.strictEqual((await call('GET', '/decks')).json.decks.length, 1);
    assert.strictEqual((await call('GET', '/decks', null, 'u2')).json.decks.length, 0, 'per-user isolation');
    assert.strictEqual((await call('GET', `/decks/${id}`)).json.record.id, id);
  });
  await test('PATCH /decks/:id re-validates an edited theme', async () => {
    const r = await call('PATCH', `/decks/${id}`, { theme: 'modern-slate' });
    assert.strictEqual(r.json.record.theme, 'modern-slate');
    assert.strictEqual(r.json.record.deck.theme, 'modern-slate');
  });
  await test('POST /render returns a downloadable .pptx', async () => {
    const r = await call('POST', '/render', { id });
    assert.strictEqual(r.status, 200);
    assert.match(r.ct, /presentationml\.presentation/);
    assert.ok(isPptx(r.buf), 'real pptx bytes');
  });
  await test('render from an inline spec also works', async () => {
    const r = await call('POST', '/render', { deck: JSON.parse(DECK_JSON), theme: 'vibrant-pitch' });
    assert.ok(isPptx(r.buf));
  });
  await test('DELETE /decks/:id, and anonymous is rejected', async () => {
    assert.strictEqual((await call('DELETE', `/decks/${id}`)).json.removed, true);
    assert.strictEqual((await call('GET', '/decks', null, null)).status, 401);
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
