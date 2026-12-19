/**
 * Lead finder stage 2b, our own business list (plan: docs/plan-lead-engine.md). Runs twice:
 * JSON files, then Postgres (pg-mem). No outside service is called: the map, web search,
 * websites and the AI model are fakes.
 *   - the same business, found again by phone, website or name in the same town, is one record
 *   - every search adds what it found; the next search starts from our own list, also when
 *     the free map servers are busy, and does not read a website again within 30 days
 *   - one AI line per lead, from one model call, using the "what we sell" note
 *   - LinkedIn from search results: off by default; admins only; only matching LinkedIn pages
 *   - leads saved before the list existed are moved into it once
 *
 *   node test/lead-finder-index.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.LFI_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_PLACES_KEY;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-index-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- fakes ---------- */
let mapBusy = false;
const el = (id, name, tags = {}) => ({ type: 'node', id, lat: 11.0, lon: 76.9, tags: { name, shop: 'clothes', ...tags } });
const MAP = [
  el(1, 'Loom World', { website: 'loomworld.in' }),
  el(2, 'Kovai Silks', { phone: '0422 2390000' }),
  el(3, 'Ganga Fabrics', { phone: '+91 98430 22222' }),
];
const fakeFetch = async (url) => {
  const u = String(url);
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.startsWith('https://nominatim.openstreetmap.org/')) {
    const q = decodeURIComponent(new URL(u).searchParams.get('q'));
    const box = /RS Puram/.test(q) ? ['10.99', '11.03', '76.93', '76.96'] : ['10.9', '11.1', '76.8', '77.1'];
    return json(200, [{ display_name: `${q}, Tamil Nadu, India`, boundingbox: box }]);
  }
  if (u.includes('/api/interpreter')) return mapBusy ? json(504, {}) : json(200, { elements: MAP });
  throw new Error(`test called an outside address: ${u}`);
};
const queries = [];
const searchProvider = {
  async search(q) {
    queries.push(q);
    if (/linkedin/i.test(q)) {
      return [
        { title: 'Kovai Silks | LinkedIn', url: 'https://in.linkedin.com/company/kovai-silks' },
        { title: 'Ravi Kumar - Owner - Kovai Silks | LinkedIn', url: 'https://www.linkedin.com/in/ravi-kumar-123?trk=x' },
        { title: 'Some Other Shop | LinkedIn', url: 'https://www.linkedin.com/company/other' },
        { title: 'Kovai Silks - Justdial', url: 'https://www.justdial.com/kovai' },
      ];
    }
    return [];
  },
};
const siteHits = [];
const transport = async (url) => {
  siteHits.push(url);
  const u = new URL(url);
  if (u.hostname === 'loomworld.in' && (u.pathname === '/' || u.pathname === '')) {
    return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><head><meta name="viewport" content="width=device-width"></head><body><p>Call us: 98430 12345</p><p>Meena Raghavan, Proprietor</p><p>© 2026 Loom World</p></body></html>' };
  }
  return { status: 404, headers: {}, body: '' };
};
let llmCalls = 0; // calls that write the AI lines (the reader's own AI helper is not counted)
let lastSystem = '';
const llm = {
  async sendMessage({ messages }) {
    if (!/salesperson/.test(messages[0].content)) return { content: '{}' };
    llmCalls++;
    lastSystem = messages[0].content;
    const ids = [...messages[1].content.matchAll(/id: (\S+);/g)].map((m) => m[1]);
    return { content: JSON.stringify({ lines: [...ids.map((id) => ({ id, line: `Line for ${id}` })), { id: 'lead-not-asked', line: 'stray' }] }) };
  },
};

(async () => {
  if (PG) {
    const { newDb } = require('pg-mem');
    const pgPath = require.resolve('pg');
    require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: newDb().adapters.createPg() };
    await require('../src/db/pg').init('postgres://test@localhost/test');
    await require('../src/employees/store').ensureSchema();
    await require('../src/db/docstore').init(dataDir);
    await require('../src/customerExecutive/schema').ensureAll();
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);

  const businesses = require('../src/leadFinder/businesses');
  const store = require('../src/leadFinder/store');
  const { moveSavedLeads } = require('../src/leadFinder/migrate');
  const authStore = require('../src/auth/store');
  const { createLeadFinderRouter } = require('../src/leadFinder/routes');
  await businesses.ensureSchema();

  await test('the same business found again is one record: by phone, by website, or by name in the same town', async () => {
    const [a] = await businesses.upsertMany(dataDir, [{ name: 'Sri Lakshmi Textiles Pvt Ltd', city: 'Tiruppur', phone: '098430 11111', source: 'osm' }], { what: 'Textile shops' });
    const [b] = await businesses.upsertMany(dataDir, [{ name: 'SRI LAKSHMI TEXTILES', city: 'Tiruppur', website: 'https://www.srilakshmi.in/about', source: 'web' }], { what: 'clothes shops' });
    const [c] = await businesses.upsertMany(dataDir, [{ name: 'Lakshmi Tex', city: 'Erode', phone: '+91 98430 11111', email: 'hi@sl.in', source: 'google', rating: 4.2, ratingCount: 30 }]);
    const [d] = await businesses.upsertMany(dataDir, [{ name: 'Other', city: 'Erode', website: 'http://srilakshmi.in', source: 'web' }]);
    assert.ok(a.id === b.id && b.id === c.id && c.id === d.id, 'one business');
    const one = await businesses.getOne(dataDir, a.id);
    assert.deepStrictEqual([one.name, one.website, one.email, one.rating, one.sources, one.kinds], ['Sri Lakshmi Textiles Pvt Ltd', 'https://www.srilakshmi.in/about', 'hi@sl.in', 4.2, ['osm', 'web', 'google'], ['textile shop', 'clothes shop']]);
    const [e] = await businesses.upsertMany(dataDir, [{ name: 'Sri Lakshmi Textiles', city: 'Salem', source: 'osm' }]);
    assert.notStrictEqual(e.id, a.id, 'same name in another town is another business');
  });

  await test('newer facts replace older ones; older ones never overwrite newer', async () => {
    const [a] = await businesses.upsertMany(dataDir, [{ name: 'Facts Shop', city: 'Madurai', phone: '0452 2111111', source: 'osm' }]);
    await businesses.upsertMany(dataDir, [{ businessId: a.id, name: 'Facts Shop', readAt: 200, readStatus: 'read', score: 80, facts: { owner: { name: 'New Owner' } } }]);
    await businesses.upsertMany(dataDir, [{ businessId: a.id, name: 'Facts Shop', readAt: 100, readStatus: 'read', score: 10, facts: { owner: { name: 'Old Owner' } } }]);
    const one = await businesses.getOne(dataDir, a.id);
    assert.deepStrictEqual([one.score, one.facts.owner.name], [80, 'New Owner']);
  });

  await test('our list answers "textile shops in Tiruppur" by kind, name or category, in that town only', async () => {
    const found = await businesses.findForSearch(dataDir, { what: 'textile shops', where: 'Tiruppur, Tamil Nadu' });
    assert.deepStrictEqual(found.map((b) => b.name), ['Sri Lakshmi Textiles Pvt Ltd']);
    assert.deepStrictEqual(await businesses.findForSearch(dataDir, { what: 'dentists', where: 'Tiruppur' }), []);
  });

  /* ---------- through the routes ---------- */
  const mk = async (name, role, managerId = null) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role, managerId });
  const admin = await mk('Ada', 'admin');
  const asha = await mk('Asha', 'employee');
  const ravi = await mk('Ravi', 'employee');
  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const u = (await authStore.listUsers(dataDir)).find((x) => x.id === req.get('X-Test-User'));
    if (u) { req.user = u; req.authUid = u.id; }
    next();
  });
  app.use('/api/leads', createLeadFinderRouter({ dataDir, searchProvider, llm, fetchImpl: fakeFetch, env: {}, browserOptions: { transport, wait: async () => {} } }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, as, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const search = async (as, body) => {
    const r = await fetch(`${base}/api/leads/search`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-User': as.id }, body: JSON.stringify(body) });
    const events = (await r.text()).split('\n\n').filter((b) => b.startsWith('event:')).map((b) => { const [e, d] = b.split('\n'); return { event: e.slice(7), data: JSON.parse(d.slice(6)) }; });
    return { events, result: (events.find((e) => e.event === 'result') || {}).data, error: (events.find((e) => e.event === 'error') || {}).data };
  };

  // Stage 3a: one owner at a time. To find the same shops again, their owner lets them go first.
  const release = async (who) => { for (const l of (await call('GET', '/api/leads', who)).body.leads) await call('DELETE', `/api/leads/${l.id}`, who); };

  await test('a search adds everything it found to our list, reads the websites, and writes one AI line per lead in one call', async () => {
    await call('PUT', '/api/leads/settings', admin, { about: 'We sell billing software to clothes shops.' });
    const before = await businesses.count(dataDir);
    llmCalls = 0;
    const s = await search(asha, { what: 'clothes shops', where: 'Coimbatore' });
    assert.ok(s.result, JSON.stringify(s.error));
    assert.strictEqual(s.result.leads.length, 3);
    assert.strictEqual(await businesses.count(dataDir), before + 3);
    assert.ok(s.result.leads.every((l) => l.businessId));
    assert.ok(s.events.some((e) => e.event === 'progress' && e.data.step === 'ai'));
    assert.strictEqual(llmCalls, 1, 'one model call for all the lines');
    assert.match(lastSystem, /We sell billing software to clothes shops\./);
    const mine = (await call('GET', '/api/leads', asha)).body.leads;
    const loom = mine.find((l) => l.name === 'Loom World');
    assert.deepStrictEqual([loom.phone, loom.facts.owner.name, loom.aiLine], ['+91 98430 12345', 'Meena Raghavan', `Line for ${loom.id}`]);
    assert.ok(!mine.some((l) => /stray/.test(l.aiLine || '')), 'a line for a lead not asked about is dropped');
    const biz = await businesses.getOne(dataDir, loom.businessId);
    assert.deepStrictEqual([biz.facts.owner.name, biz.aiLine, biz.readStatus], ['Meena Raghavan', loom.aiLine, 'read']);
  });

  await test('the next search starts from our list, even with the map busy, and does not read the same websites again', async () => {
    mapBusy = true;
    siteHits.length = 0;
    llmCalls = 0;
    await release(asha);
    const s = await search(ravi, { what: 'clothes shops', where: 'Coimbatore', area: 'RS Puram' });
    mapBusy = false;
    assert.ok(s.result, JSON.stringify(s.error));
    assert.ok(s.events.some((e) => e.event === 'progress' && e.data.step === 'ours'));
    assert.strictEqual(s.result.leads.length, 3);
    assert.ok(s.result.leads.every((l) => (l.sources || []).includes('index')));
    const loom = s.result.leads.find((l) => l.name === 'Loom World');
    assert.deepStrictEqual([loom.phone, loom.facts.owner.name, !!loom.aiLine], ['+91 98430 12345', 'Meena Raghavan', true], 'what we knew comes with it');
    assert.ok(!siteHits.some((u) => u.includes('loomworld.in')), 'read within 30 days: not opened again');
    assert.strictEqual(llmCalls, 0, 'the lines we have are kept');
    assert.ok(s.result.notes.some((n) => /busy/.test(n)), 'the busy map is mentioned');
  });

  await test('LinkedIn from search results: off by default, admins only, and only LinkedIn pages carrying the business name', async () => {
    assert.strictEqual((await call('GET', '/api/leads/settings', asha)).body.linkedinFromSearch, false);
    assert.ok(!queries.some((q) => /linkedin/i.test(q)), 'off: no LinkedIn searches');
    assert.strictEqual((await call('PUT', '/api/leads/settings', asha, { linkedinFromSearch: true })).status, 403);
    assert.strictEqual((await call('PUT', '/api/leads/settings', admin, { linkedinFromSearch: 'yes' })).status, 400);
    assert.strictEqual((await call('PUT', '/api/leads/settings', admin, { linkedinFromSearch: true })).body.linkedinFromSearch, true);
    MAP.push(el(4, 'Kovai Silks Annexe', { phone: '0422 2390001' }));
    await release(ravi);
    await search(admin, { what: 'saree shops', where: 'Coimbatore' });
    const mine = (await call('GET', '/api/leads', admin)).body.leads;
    const kovai = mine.find((l) => l.name === 'Kovai Silks');
    assert.ok(queries.some((q) => /"Kovai Silks" Coimbatore linkedin/.test(q)));
    assert.deepStrictEqual(kovai.facts.linkedinSearch.map((x) => [x.url, x.kind]), [
      ['https://www.linkedin.com/company/kovai-silks', 'company'],
      ['https://www.linkedin.com/in/ravi-kumar-123', 'person'],
    ]);
    assert.ok(kovai.facts.linkedinSearch.every((x) => x.note === 'from search results, not checked'));
    await call('PUT', '/api/leads/settings', admin, { linkedinFromSearch: false });
  });

  await test('leads saved before our list existed are moved into it once, and linked', async () => {
    const old = store.saveSearch(dataDir, 'u-old', { what: 'bakeries', where: 'Salem', found: 2 }, [
      { name: 'Salem Bakes', phone: '0427 2400000', source: 'osm' },
      { name: 'Sri Lakshmi Textiles', source: 'osm' },
    ]);
    assert.ok(old.leads.every((l) => !l.businessId));
    const before = await businesses.count(dataDir);
    const r = await moveSavedLeads(dataDir, ['u-old', 'u-nobody']);
    assert.deepStrictEqual([r.people, r.leads], [1, 2]);
    assert.strictEqual(await businesses.count(dataDir), before + 1, 'Sri Lakshmi Textiles in Salem was already in the list');
    const moved = store.leadsOf(dataDir, 'u-old');
    assert.ok(moved.every((l) => l.businessId));
    assert.deepStrictEqual((await businesses.findForSearch(dataDir, { what: 'bakeries', where: 'Salem' })).map((b) => b.name).sort(), ['Salem Bakes', 'Sri Lakshmi Textiles'], 'both were in that old bakeries search');
    assert.deepStrictEqual(await moveSavedLeads(dataDir, ['u-old']), { skipped: true });
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFI_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
})();
