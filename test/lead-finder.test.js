/**
 * Lead finder, stage 1 (plan: docs/plan-lead-finder.md). Runs twice: JSON files, then Postgres
 * (pg-mem). No outside service is called: the map, Google and web search are fakes.
 *   - which map tags a search means; joining the same business found twice
 *   - a search: progress, up to 25 leads, phone numbers first, backup map servers, cache
 *   - "Already have": your own list and Customer Inbox contacts
 *   - wrong or too big places; the daily limit; settings for admins only (whitelisted fields)
 *   - who sees which leads: own, a manager's direct team, everyone for admins; blocked page
 *   - Google Places only with a key; directories and "top 10" pages skipped
 *   - only search words leave the app, with the app's name as User-Agent
 *
 *   node test/lead-finder.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.LF_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_PLACES_KEY;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-finder-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- fakes for the outside world ---------- */
const calls = [];
const el = (id, name, tags = {}) => ({ type: 'node', id, lat: 11.0, lon: 76.9, tags: { name, shop: 'clothes', ...tags } });
const MAP = [
  el(1, 'Sri Lakshmi Textiles', { phone: '+91 98430 11111', 'addr:street': 'Oppanakara Street', 'addr:city': 'Coimbatore' }),
  el(2, 'Loom World', { website: 'loomworld.in' }),
  el(3, 'Mahaveers'),
  el(4, 'Kovai Silks', { 'contact:phone': '0422 2390000' }),
  ...Array.from({ length: 30 }, (_, i) => el(100 + i, `Small Shop ${i + 1}`)),
  { type: 'way', id: 9, center: { lat: 11.01, lon: 76.95 }, tags: { shop: 'fabric' } }, // no name: skipped
];
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  calls.push({ url: u, body: String(opts.body || ''), ua: opts.headers && opts.headers['User-Agent'], key: opts.headers && opts.headers['X-Goog-Api-Key'] });
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.startsWith('https://nominatim.openstreetmap.org/')) {
    const q = decodeURIComponent(new URL(u).searchParams.get('q'));
    if (/nowhere/i.test(q)) return json(200, []);
    if (/tamil nadu/i.test(q)) return json(200, [{ display_name: 'Tamil Nadu, India', boundingbox: ['8.0', '13.5', '76.2', '80.3'] }]);
    return json(200, [{ display_name: `${q}, Tamil Nadu, India`, boundingbox: ['10.9', '11.1', '76.8', '77.1'] }]);
  }
  if (u === 'https://overpass-api.de/api/interpreter') return { ok: false, status: 502, text: async () => 'busy', json: async () => ({}) };
  if (u.includes('/api/interpreter')) return json(200, { elements: MAP });
  if (u === 'https://places.googleapis.com/v1/places:searchText') {
    return json(200, { places: [
      { id: 'g1', displayName: { text: 'Sri Lakshmi Textiles Pvt Ltd' }, formattedAddress: '12 Oppanakara St, Coimbatore', nationalPhoneNumber: '098430 11111', websiteUri: 'https://srilakshmitex.com/', rating: 4.4, userRatingCount: 210, primaryTypeDisplayName: { text: 'Clothing store' } },
      { id: 'g2', displayName: { text: 'RS Puram Fabrics' }, formattedAddress: 'RS Puram, Coimbatore', nationalPhoneNumber: '0422 255 5555', rating: 4.1, userRatingCount: 54 },
    ] });
  }
  throw new Error(`test called an outside address: ${u}`);
};
const searchProvider = {
  async search() {
    return [
      { title: 'Ganga Textiles | Wholesale fabrics, Coimbatore', url: 'https://www.gangatextiles.co.in/about' },
      { title: 'Top 10 Textile Shops in Coimbatore', url: 'https://someblog.in/top-10' },
      { title: 'Textile shops in Coimbatore - Justdial', url: 'https://www.justdial.com/Coimbatore/Textile' },
      { title: 'Loom World - Home', url: 'https://loomworld.in/' },
    ];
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

  const sources = require('../src/leadFinder/sources');
  const service = require('../src/leadFinder/service');
  const authStore = require('../src/auth/store');
  const crm = require('../src/customerInbox/crm');
  const { createLeadFinderRouter } = require('../src/leadFinder/routes');

  await test('a search means map tags by kind, plus the name words', () => {
    const f = sources.filtersFor('Textile shops');
    assert.ok(f.some((x) => x.includes('"shop"~"^(fabric|clothes|textiles') && x.endsWith('["name"]')));
    assert.ok(f.includes('["name"~"textile",i]["shop"]'));
    assert.ok(!f.some((x) => x.includes('"shops"')), 'common words like "shops" are not name words');
    assert.ok(sources.filtersFor('schools').some((x) => x.includes('amenity') && x.includes('school')));
    assert.deepStrictEqual(sources.filtersFor('a b'), []);
  });

  await test('the same business found twice is joined, and gaps are filled', () => {
    const m = service.merge([
      [{ name: 'Sri Lakshmi Textiles Pvt. Ltd.', phone: '098430 11111', source: 'google', rating: 4.4, ratingCount: 9 }],
      [{ name: 'sri lakshmi textiles', address: 'Oppanakara Street', phone: '', source: 'osm' }, { name: 'Other', website: 'https://x.in', source: 'osm' }],
      [{ name: 'X Fabrics', website: 'https://www.x.in/about', source: 'web' }],
    ]);
    assert.strictEqual(m.length, 2);
    assert.deepStrictEqual([m[0].address, m[0].rating, m[0].sources], ['Oppanakara Street', 4.4, ['google', 'osm']]);
    assert.deepStrictEqual(m[1].sources, ['osm', 'web'], 'same website = same business');
  });

  await test('web results about something else, and plain page titles, are not leads', () => {
    const q = { what: 'textile shops', where: 'Coimbatore', area: '' };
    assert.strictEqual(sources.relevant({ title: 'UP CM Kamal Yojana Online Form 2026', url: 'https://cmkamalyojana.in/' }, q), false);
    assert.strictEqual(sources.relevant({ title: 'Ganga Textiles | Wholesale fabrics', url: 'https://gangatextiles.co.in/' }, q), true);
    assert.strictEqual(sources.relevant({ title: 'Loom World - Home', url: 'https://loomworld.in/', snippet: 'Fabric store in Coimbatore' }, q), true);
    assert.strictEqual(sources.webLead({ title: 'Home', url: 'https://x.in/' }, 'C'), null);
  });

  await test('directories, social sites and "top 10" pages are not leads', () => {
    assert.strictEqual(sources.webLead({ title: 'Textile shops - Justdial', url: 'https://www.justdial.com/x' }, 'C'), null);
    assert.strictEqual(sources.webLead({ title: 'Kovai Silks', url: 'https://facebook.com/kovai' }, 'C'), null);
    assert.strictEqual(sources.webLead({ title: 'Top 10 shops', url: 'https://blog.in/x' }, 'C'), null);
    assert.deepStrictEqual(sources.webLead({ title: 'Ganga Textiles | Home', url: 'https://www.gangatextiles.co.in/a' }, 'C'), {
      name: 'Ganga Textiles', category: '', address: '', city: 'C', phone: '', email: '', website: 'https://gangatextiles.co.in',
      rating: null, ratingCount: null, lat: null, lon: null, source: 'web', sourceRef: 'https://www.gangatextiles.co.in/a',
    });
  });

  // ---------- people and the app ----------
  const mk = (name, role, extra = {}) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role, ...extra });
  const admin = await mk('Ada', 'admin');
  const boss = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');
  const ravi = await mk('Ravi', 'employee');
  const blocked = await mk('Blake', 'employee');
  await authStore.updateUser(dataDir, asha.id, { managerId: boss.id });
  await authStore.updateUser(dataDir, blocked.id, { permissions: { leads: false } });

  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const u = (await authStore.listUsers(dataDir)).find((x) => x.id === req.get('X-Test-User'));
    if (u) { req.user = u; req.authUid = u.id; }
    next();
  });
  // Websites (stage 2a's browsing agent): none answer here; test/lead-finder-agent.test.js reads real-looking ones.
  const browserOptions = { transport: async () => ({ status: 404, headers: {}, body: '' }), wait: async () => {} };
  app.use('/api/leads', createLeadFinderRouter({ dataDir, searchProvider, fetchImpl: fakeFetch, env: {}, browserOptions }));
  app.use('/api/leads-g', createLeadFinderRouter({ dataDir, searchProvider, fetchImpl: fakeFetch, env: { GOOGLE_PLACES_KEY: 'test-key' }, browserOptions }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, as, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  /** A search over the event stream: { status, events: [{ event, data }] }. */
  const search = async (as, body, prefix = '/api/leads') => {
    const r = await fetch(`${base}${prefix}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-User': as.id }, body: JSON.stringify(body) });
    if (r.status !== 200) return { status: r.status, body: await r.json().catch(() => ({})), events: [] };
    const events = (await r.text()).split('\n\n').filter((b) => b.startsWith('event:')).map((b) => {
      const [e, d] = b.split('\n');
      return { event: e.slice(7), data: JSON.parse(d.slice(6)) };
    });
    return { status: 200, events, result: (events.find((e) => e.event === 'result') || {}).data, error: (events.find((e) => e.event === 'error') || {}).data };
  };

  let first;
  await test('a search: progress, up to 25 new leads, phone numbers first, a backup map server', async () => {
    calls.length = 0;
    const s = await search(asha, { what: 'textile shops', where: 'Coimbatore' });
    assert.strictEqual(s.status, 200);
    const steps = s.events.filter((e) => e.event === 'progress').map((e) => e.data.step);
    assert.deepStrictEqual(steps.filter((x) => x !== 'read'), ['map', 'web', 'compare']);
    assert.strictEqual(s.events.filter((e) => e.event === 'lead').length, 25, 'every new lead is read after the result');
    assert.strictEqual(s.events[s.events.length - 1].event, 'done');
    first = s.result;
    assert.ok(first, JSON.stringify(s.events.slice(-1)));
    assert.strictEqual(first.leads.length, 25);
    assert.deepStrictEqual(first.leads.slice(0, 2).map((l) => l.name).sort(), ['Kovai Silks', 'Sri Lakshmi Textiles']);
    const loom = first.leads.find((l) => l.name === 'Loom World');
    assert.deepStrictEqual([loom.website, loom.source], ['https://loomworld.in', 'osm'], 'the map and the web found it; joined');
    assert.ok(first.leads.some((l) => l.name === 'Ganga Textiles' && l.source === 'web'));
    assert.ok(!first.leads.some((l) => /justdial|top 10/i.test(l.name)));
    assert.strictEqual(first.search.found, 35, '34 named map businesses + 1 found only on the web');
    assert.strictEqual(first.search.added, 25);
    assert.ok(first.leads.every((l) => l.status === 'new' && l.ownerId === asha.id && l.searchId === first.search.id));
    assert.ok(calls.some((c) => c.url === 'https://overpass-api.de/api/interpreter') && calls.some((c) => c.url.includes('maps.mail.ru')), 'the busy server was skipped');
  });

  await test('only search words leave the app, with the app name as User-Agent', () => {
    for (const c of calls) {
      assert.ok(!/asha|@x\.test/i.test(c.url + c.body), c.url);
      assert.ok(/AculyzeStudio-LeadFinder/.test(c.ua || ''));
    }
  });

  await test('the same search again: the 25 you have are "Already have", not added twice; the map answer is cached', async () => {
    calls.length = 0;
    const s = await search(asha, { what: 'textile shops', where: 'Coimbatore' });
    const r = s.result;
    assert.strictEqual(r.already.length, 25);
    assert.ok(r.already.every((l) => l.already === 'list'));
    // Stage 3b-2: a person keeps at most 25 new leads a day — the 10 left over wait in the pool.
    assert.strictEqual(r.leads.length, 0, 'the daily cap of 25 is reached: nothing new is added');
    assert.strictEqual(r.pooled.length, 10, 'the 10 not kept last time wait in the team pool now');
    assert.ok(!calls.length, 'no map or Nominatim call the second time');
    const all = (await call('GET', '/api/leads', asha)).body.leads;
    assert.strictEqual(new Set(all.map((l) => l.name)).size, all.length, 'no business twice in the list');
    const pool = (await call('GET', '/api/leads/pool', asha)).body;
    assert.strictEqual(pool.leads.length, 10, 'they are in the pool, waiting for the team');
  });

  // Stage 3a: one owner at a time. A shop someone has must be let go before another person gets it.
  const letGo = async (who, name) => {
    for (const l of (await call('GET', '/api/leads', who)).body.leads.filter((x) => x.name === name)) await call('DELETE', `/api/leads/${l.id}`, who);
  };

  await test('a Customer Inbox contact with the same phone is "Already have" too', async () => {
    await letGo(asha, 'Kovai Silks');
    await letGo(asha, 'Mahaveers');
    await crm.createContact(dataDir, 'ws-test', { name: 'Someone at Kovai', phone: '04222390000' });
    const s = await search(ravi, { what: 'textile shops', where: 'Coimbatore' });
    const kovai = s.result.already.find((l) => l.name === 'Kovai Silks');
    assert.strictEqual(kovai && kovai.already, 'contacts');
    assert.ok(!s.result.leads.some((l) => l.name === 'Kovai Silks'));
    assert.ok(s.result.leads.some((l) => l.name === 'Mahaveers'), 'let go by Asha: Ravi gets it');
    assert.ok(s.result.already.some((l) => l.already === 'other' && l.ownerName === 'Asha'), 'Asha\'s other shops show as hers');
  });

  await test('wrong or too big places get a plain message, and do not count', async () => {
    const used = (await call('GET', '/api/leads/settings', ravi)).body.usedToday;
    const a = await search(ravi, { what: 'textile shops', where: 'Nowhere town' });
    assert.match(a.error.error, /not found on the map/);
    const b = await search(ravi, { what: 'textile shops', where: 'Tamil Nadu' });
    assert.match(b.error.error, /too big an area/);
    assert.strictEqual((await call('GET', '/api/leads/settings', ravi)).body.usedToday, used);
    assert.strictEqual((await search(ravi, { what: 'x', where: 'Coimbatore' })).status, 400);
    assert.strictEqual((await search(ravi, { what: 'shops', where: '' })).status, 400);
  });

  await test('settings: admins only, known fields only; the daily limit is kept on the server', async () => {
    assert.strictEqual((await call('PUT', '/api/leads/settings', asha, { dailyLimit: 99 })).status, 403);
    assert.strictEqual((await call('PUT', '/api/leads/settings', boss, { dailyLimit: 99 })).status, 403);
    assert.strictEqual((await call('PUT', '/api/leads/settings', admin, { dailyLimit: 0 })).status, 400);
    const ok = await call('PUT', '/api/leads/settings', admin, { dailyLimit: 3, about: '  We sell billing software to shops.  ', role: 'founder', evil: 1 });
    assert.deepStrictEqual(ok.body, { dailyLimit: 3, about: 'We sell billing software to shops.', linkedinFromSearch: false, apifyActors: { googleMaps: true } });
    const s = (await call('GET', '/api/leads/settings', asha)).body;
    assert.deepStrictEqual([s.dailyLimit, s.usedToday, s.canEdit, s.sources], [3, 2, false, { google: false, govt: false, apify: false, map: true, web: true, websites: true, ai: false }]);
    assert.strictEqual((await call('GET', '/api/leads/settings', admin)).body.canEdit, true);
    assert.strictEqual((await search(asha, { what: 'schools', where: 'Coimbatore' })).status, 200);
    const over = await search(asha, { what: 'clinics', where: 'Coimbatore' });
    assert.strictEqual(over.status, 429);
    assert.match(over.body.error, /today's 3 searches/);
    await call('PUT', '/api/leads/settings', admin, { dailyLimit: 20 });
  });

  await test('who sees which leads: own; a manager adds the direct team; admins everyone', async () => {
    const mine = (await call('GET', '/api/leads', asha)).body;
    assert.ok(mine.leads.length && mine.leads.every((l) => l.ownerId === asha.id));
    assert.strictEqual(mine.canSeeTeam, false);
    assert.strictEqual((await call('GET', '/api/leads?scope=team', asha)).status, 403);
    const team = (await call('GET', '/api/leads?scope=team', boss)).body.leads;
    assert.ok(team.some((l) => l.ownerName === 'Asha') && !team.some((l) => l.ownerId === ravi.id), 'Ravi is not in Maya\'s team');
    const all = (await call('GET', '/api/leads?scope=team', admin)).body.leads;
    assert.ok(all.some((l) => l.ownerId === ravi.id) && all.some((l) => l.ownerId === asha.id));
    const one = (await call('GET', `/api/leads?searchId=${first.search.id}`, asha)).body.leads;
    assert.ok(one.length >= 23 && one.length <= 25 && one.every((l) => l.searchId === first.search.id), 'the first search, less the shops Asha let go');
    const searches = (await call('GET', '/api/leads/searches', asha)).body.searches;
    assert.ok(searches.length >= 2 && searches[0].createdAt >= searches[searches.length - 1].createdAt);
  });

  await test('a person with the Lead finder page blocked is refused', async () => {
    assert.strictEqual((await call('GET', '/api/leads', blocked)).status, 403);
    assert.strictEqual((await search(blocked, { what: 'textile shops', where: 'Coimbatore' })).status, 403);
    assert.strictEqual((await call('GET', '/api/leads')).status, 401);
  });

  await test('with a Google Places key: phones, websites and ratings, joined with the map', async () => {
    calls.length = 0;
    await letGo(asha, 'Sri Lakshmi Textiles');
    const s = await search(admin, { what: 'textile shops', where: 'Coimbatore', area: 'RS Puram' }, '/api/leads-g');
    assert.deepStrictEqual(s.events.filter((e) => e.event === 'progress' && !['read', 'ours', 'ai'].includes(e.data.step)).map((e) => e.data.step), ['google', 'map', 'web', 'compare']);
    // Our own list already knew Sri Lakshmi Textiles (from the map); Google's facts join into it.
    const g = s.result.leads.find((l) => l.rating === 4.4);
    assert.deepStrictEqual([g.ratingCount, g.website], [210, 'https://srilakshmitex.com']);
    assert.ok(['index', 'google', 'osm'].every((x) => g.sources.includes(x)), JSON.stringify(g.sources));
    assert.strictEqual(s.result.leads.filter((l) => /sri lakshmi/i.test(l.name)).length, 1, 'one record, not three');
    const gc = calls.find((c) => c.url.includes('places.googleapis.com'));
    assert.strictEqual(gc.key, 'test-key');
    assert.match(JSON.parse(gc.body).textQuery, /^textile shops in RS Puram, Coimbatore$/);
    assert.strictEqual((await call('GET', '/api/leads-g/settings', admin)).body.sources.google, true);
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LF_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
