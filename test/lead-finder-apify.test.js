/**
 * Lead finder stage 1 of docs/plan-lead-sources.md: Apify (Google Maps) as one more source in
 * the same search, on the free plan. Runs twice: JSON files, then Postgres (pg-mem). No outside
 * service is called: Apify, the map and web search are fakes.
 *   - only with APIFY_TOKEN; without it Apify is never asked
 *   - Google Maps places join the map's businesses into one lead (phone + rating together)
 *   - the month's place count; past the cap the source sleeps and the other sources still run
 *   - a refused token, a failed run or a stuck run is a note, never a failed search (a stuck
 *     run is aborted so it cannot keep spending the free allowance)
 *   - GET /settings: sources.apify for everyone; the month's numbers for admins only
 *
 *   node test/lead-finder-apify.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.LFA_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_PLACES_KEY;
delete process.env.DATA_GOV_IN_KEY;
delete process.env.APIFY_TOKEN;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-apify-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- fakes ---------- */
const ITEM = (over) => ({
  title: '', address: '', phone: '', website: '', totalScore: null, reviewsCount: 0,
  categories: [], location: { lat: 11.0, lng: 76.9 }, placeId: '', ...over,
});
const ITEMS = [
  ITEM({
    title: 'Murugan Textiles', address: '12 Oppanakara Street, Coimbatore, Tamil Nadu 641001',
    phone: '+91 98430 11111', website: 'https://murugantextiles.in/', totalScore: 4.4,
    reviewsCount: 128, categories: ['Clothing store'], placeId: 'ChIJmurugan',
  }),
  ITEM({
    title: 'Sri Fabrics', address: 'Gandhipuram, Coimbatore', categories: ['Fabric store'],
    location: { lat: 11.1, lng: 77.0 }, placeId: 'ChIJsrifab',
  }),
  ITEM({ title: 'Closed Shop', permanentlyClosed: true, placeId: 'ChIJclosed' }),
];

let apifyMode = 'ok'; // ok | refused | down | stuck
const apifyStarts = [];
const apifyAborts = [];
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.startsWith('https://api.apify.com/v2/acts/')) {
    apifyStarts.push({ url: u, body: JSON.parse(opts.body || '{}') });
    if (apifyMode === 'refused') return json(401, { error: { message: 'Invalid token' } });
    if (apifyMode === 'down') return json(500, { error: { message: 'boom' } });
    return json(200, { data: { id: 'run1', status: 'RUNNING' } });
  }
  if (u.includes('/actor-runs/run1/abort')) { apifyAborts.push(u); return json(200, { data: { id: 'run1', status: 'ABORTED' } }); }
  if (u.includes('/actor-runs/run1')) {
    if (apifyMode === 'stuck') return json(200, { data: { id: 'run1', status: 'RUNNING' } });
    return json(200, { data: { id: 'run1', status: 'SUCCEEDED', defaultDatasetId: 'ds1' } });
  }
  if (u.includes('/datasets/ds1/items')) return json(200, ITEMS);
  if (u.startsWith('https://nominatim.openstreetmap.org/')) {
    const q = decodeURIComponent(new URL(u).searchParams.get('q'));
    return json(200, [{ display_name: `${q}, Coimbatore North, Coimbatore, Tamil Nadu, 641001, India`, boundingbox: ['10.9', '11.1', '76.8', '77.1'] }]);
  }
  if (u.includes('/api/interpreter')) {
    return json(200, { elements: [{ type: 'node', id: 1, lat: 11, lon: 76.9, tags: { name: 'Murugan Textiles', shop: 'clothes', phone: '+91 98430 11111' } }] });
  }
  throw new Error(`test called an outside address: ${u}`);
};
const searchProvider = { async search() { return []; } };
const TOKEN_ENV = { APIFY_TOKEN: 'test-apify-key' };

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

  const apify = require('../src/leadFinder/apify');
  const service = require('../src/leadFinder/service');
  const businesses = require('../src/leadFinder/businesses');
  const store = require('../src/leadFinder/store');
  const authStore = require('../src/auth/store');
  const { createLeadFinderRouter } = require('../src/leadFinder/routes');
  await businesses.ensureSchema();

  await test('a Google Maps place becomes a lead; closed places are left out', () => {
    const l = apify.apifyLead(ITEMS[0], 'Coimbatore');
    assert.deepStrictEqual(
      [l.name, l.category, l.phone, l.website, l.rating, l.ratingCount, l.lat, l.lon, l.source, l.sourceRef, l.city],
      ['Murugan Textiles', 'Clothing store', '+91 98430 11111', 'https://murugantextiles.in/', 4.4, 128, 11.0, 76.9, 'apify', 'ChIJmurugan', 'Coimbatore'],
    );
    assert.strictEqual(apify.apifyLead(ITEMS[2], 'Coimbatore'), null, 'a permanently closed place is not a lead');
    assert.strictEqual(apify.monthKey(Date.UTC(2026, 11, 23, 18, 30)).length, 7, 'month in Asia/Kolkata is YYYY-MM');
  });

  const user = { id: 'user-asha', role: 'employee' };
  await test('without APIFY_TOKEN Apify is not asked', async () => {
    await service.runSearch({ dataDir, user: { id: 'user-nia' }, what: 'textile shops', where: 'Erode', searchProvider, fetchImpl: fakeFetch, env: {} });
    assert.strictEqual(apifyStarts.length, 0);
  });

  let first;
  await test('a search adds Google Maps places, joined with the map, with rating and reviews', async () => {
    const steps = [];
    first = await service.runSearch({ dataDir, user, what: 'textile shops', where: 'Coimbatore', searchProvider, fetchImpl: fakeFetch, env: TOKEN_ENV, onProgress: (p) => steps.push(p.step) });
    assert.deepStrictEqual(steps, ['map', 'apify', 'web', 'compare']);
    assert.strictEqual(apifyStarts.length, 1);
    const start = apifyStarts[0];
    assert.ok(start.url.includes('token=test-apify-key'), 'the token authenticates the run');
    assert.deepStrictEqual(start.body.searchStringsArray, ['textile shops in Coimbatore']);
    assert.deepStrictEqual(
      [start.body.maxCrawledPlacesPerSearch, start.body.language, start.body.maxImagesPerPlace, start.body.maxReviewsPerPlace],
      [25, 'en', 0, 0],
      '25 places, no image or review add-ons (those cost extra)',
    );
    assert.strictEqual(first.search.sources.apify, 2, 'the closed place does not count');
    const m = first.leads.find((l) => l.name === 'Murugan Textiles');
    assert.deepStrictEqual(m.sources, ['osm', 'apify'], 'one business from two sources is one lead');
    assert.strictEqual(m.phone, '+91 98430 11111', 'the map gives the phone');
    assert.deepStrictEqual([m.website, m.rating, m.ratingCount], ['https://murugantextiles.in/', 4.4, 128], 'Apify fills website and rating');
    const s = first.leads.find((l) => l.name === 'Sri Fabrics');
    assert.deepStrictEqual([s.source, s.sourceRef, s.rating, s.ratingCount, s.category], ['apify', 'ChIJsrifab', null, 0, 'Fabric store']);
    assert.ok(!first.leads.some((l) => l.name === 'Closed Shop'));
    // Saved with the lead and in our own list.
    const saved = store.leadsOf(dataDir, user.id).find((l) => l.name === 'Sri Fabrics');
    assert.strictEqual(saved.sourceRef, 'ChIJsrifab');
    const biz = await businesses.getOne(dataDir, saved.businessId);
    assert.ok(biz.sources.includes('apify'));
  });

  await test('a refused token or a failed run is a note, and the search still works', async () => {
    apifyMode = 'refused';
    const a = await service.runSearch({ dataDir, user: { id: 'user-tiru' }, what: 'garment makers', where: 'Tiruppur', searchProvider, fetchImpl: fakeFetch, env: TOKEN_ENV });
    assert.ok(a.notes.some((n) => /refused the token/.test(n)), JSON.stringify(a.notes));
    assert.ok(a.leads.length >= 1, 'the map still returned its business');
    apifyMode = 'down';
    const b = await service.runSearch({ dataDir, user: { id: 'user-tiru' }, what: 'garment makers', where: 'Erode', searchProvider, fetchImpl: fakeFetch, env: TOKEN_ENV });
    assert.ok(b.notes.some((n) => /did not answer/.test(n)), JSON.stringify(b.notes));
    apifyMode = 'ok';
  });

  await test('a run that never finishes is aborted, with a note', async () => {
    apifyMode = 'stuck';
    const before = apifyAborts.length;
    const r = await apify.fromApify({ dataDir, what: 'schools', where: 'Chennai', token: 'test-apify-key', fetchImpl: fakeFetch, timeoutMs: 60, pollMs: 10 });
    apifyMode = 'ok';
    assert.deepStrictEqual([r.leads.length, /could not finish/.test(r.note)], [0, true]);
    assert.strictEqual(apifyAborts.length, before + 1, 'the run is stopped so it cannot keep spending');
  });

  await test('usage counts the month; past the free cap Apify sleeps and the others still run', async () => {
    assert.strictEqual(apify.usage(dataDir).results, 2, 'two places counted this month');
    apify.addUsage(dataDir, 998);
    const full = apify.usage(dataDir);
    assert.deepStrictEqual([full.results, full.cap, full.capReached], [1000, 1000, true]);
    const starts = apifyStarts.length;
    const r = await service.runSearch({ dataDir, user: { id: 'user-ravi' }, what: 'textile shops', where: 'Coimbatore', searchProvider, fetchImpl: fakeFetch, env: TOKEN_ENV });
    assert.strictEqual(apifyStarts.length, starts, 'no Apify run is started past the cap');
    assert.ok(!r.notes.some((n) => /Apify/.test(n)), 'the cap is silent, not a warning: ' + JSON.stringify(r.notes));
    assert.ok(r.leads.some((l) => l.name === 'Murugan Textiles'), 'the other sources still return');
    // A new month starts at 0 (Asia/Kolkata).
    const lastMonth = apify.usage(dataDir, Date.now() - 45 * 86400000);
    assert.deepStrictEqual([lastMonth.results, lastMonth.capReached], [0, false]);
  });

  /* ---------- the page's settings ---------- */
  const mk = (name, role) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@apify.test`, password: 'Password123!', role });
  const admin = await mk('Ada', 'admin');
  const asha = await mk('Asha', 'employee');
  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const u = (await authStore.listUsers(dataDir)).find((x) => x.id === req.get('X-Test-User'));
    if (u) { req.user = u; req.authUid = u.id; }
    next();
  });
  const browserOptions = { transport: async () => ({ status: 404, headers: {}, body: '' }), wait: async () => {} };
  app.use('/api/leads', createLeadFinderRouter({ dataDir, searchProvider, fetchImpl: fakeFetch, env: {}, browserOptions }));
  app.use('/api/leads-a', createLeadFinderRouter({ dataDir, searchProvider, fetchImpl: fakeFetch, env: TOKEN_ENV, browserOptions }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, as, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  await test('settings: sources.apify for everyone, the month numbers for admins only', async () => {
    const off = (await call('GET', '/api/leads/settings', asha)).body;
    assert.strictEqual(off.sources.apify, false);
    assert.strictEqual(off.apifyUsage, undefined, 'no token: no usage block at all');
    const on = (await call('GET', '/api/leads-a/settings', asha)).body;
    assert.strictEqual(on.sources.apify, true, 'everyone sees the source is on');
    assert.strictEqual(on.apifyUsage, undefined, 'an employee only sees on/off, not the numbers');
    const mine = (await call('GET', '/api/leads-a/settings', admin)).body;
    assert.deepStrictEqual(
      [mine.sources.apify, mine.apifyUsage.results, mine.apifyUsage.cap, mine.apifyUsage.capReached],
      [true, 1000, 1000, true],
      'an admin sees how much of the free allowance is used',
    );
    assert.match(mine.apifyUsage.month, /^\d{4}-\d{2}$/);
  });

  await test('option C: each Apify actor is its own switch; off means Apify is never asked', async () => {
    // The last test left usage at the cap; reset it so this test proves the switch, not the cap.
    const docstore = require('../src/db/docstore');
    docstore.writeJson(dataDir, path.join(dataDir, 'lead-finder', 'apify-usage.json'), { month: apify.monthKey(), results: 0 });
    assert.strictEqual(apify.usage(dataDir).capReached, false);
    // Everyone sees the switches; only admins can change them.
    const seen = (await call('GET', '/api/leads-a/settings', asha)).body;
    assert.deepStrictEqual(seen.apifyActors, { googleMaps: true }, 'the default is on (owner, 24 Dec)');
    assert.strictEqual((await call('PUT', '/api/leads-a/settings', asha, { apifyActors: { googleMaps: false } })).status, 403, 'an employee cannot change switches');
    // Bad values are refused; unknown actors are ignored, never stored.
    assert.strictEqual((await call('PUT', '/api/leads-a/settings', admin, { apifyActors: 'yes' })).status, 400);
    assert.strictEqual((await call('PUT', '/api/leads-a/settings', admin, { apifyActors: { googleMaps: 'on' } })).status, 400);
    const unknown = (await call('PUT', '/api/leads-a/settings', admin, { apifyActors: { evilActor: true } })).body;
    assert.deepStrictEqual(unknown.apifyActors, { googleMaps: true }, 'an unknown actor key is ignored');
    // Turn the actor off: the search runs and never calls Apify, with no warning.
    const off = (await call('PUT', '/api/leads-a/settings', admin, { apifyActors: { googleMaps: false } })).body;
    assert.deepStrictEqual(off.apifyActors, { googleMaps: false });
    const starts = apifyStarts.length;
    const r = await service.runSearch({ dataDir, user: { id: 'user-kavi' }, what: 'textile shops', where: 'Coimbatore', searchProvider, fetchImpl: fakeFetch, env: TOKEN_ENV });
    assert.strictEqual(apifyStarts.length, starts, 'switch off: no Apify run');
    assert.ok(!r.notes.some((n) => /Apify/.test(n)), 'switch off is silent: ' + JSON.stringify(r.notes));
    assert.ok(r.leads.length >= 1, 'the other sources still return');
    // Turn it back on: Apify is asked again.
    const on = (await call('PUT', '/api/leads-a/settings', admin, { apifyActors: { googleMaps: true } })).body;
    assert.deepStrictEqual(on.apifyActors, { googleMaps: true });
    await service.runSearch({ dataDir, user: { id: 'user-kavi' }, what: 'clinics', where: 'Kochi', searchProvider, fetchImpl: fakeFetch, env: TOKEN_ENV });
    assert.strictEqual(apifyStarts.length, starts + 1, 'switch on: Apify is asked again');
    server.close();
  });

  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFA_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
