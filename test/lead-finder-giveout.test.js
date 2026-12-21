/**
 * Lead engine stage 3b-1, territories (plan: docs/plan-lead-engine.md, W4 rules 1 to 3).
 * Runs twice: JSON files, then Postgres (pg-mem). No outside service is called.
 *   - managers set areas and kinds for their own team; admins for anyone; employees refused
 *   - a list of words: trimmed, empty entries dropped, no repeats, at most 12, 60 characters each
 *   - only areas and kinds are read from the body (a whitelist)
 *   - open-lead count per person (status new or called), for fair share
 *
 *   node test/lead-finder-giveout.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.LFG_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_PLACES_KEY;
delete process.env.DATA_GOV_IN_KEY;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-give-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- fakes: the map knows three shops in Coimbatore ---------- */
const el = (id, name, tags = {}) => ({ type: 'node', id, lat: 11, lon: 76.9, tags: { name, shop: 'clothes', ...tags } });
const fakeFetch = async (url) => {
  const u = String(url);
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.startsWith('https://nominatim.openstreetmap.org/')) {
    const q = decodeURIComponent(new URL(u).searchParams.get('q'));
    return json(200, [{ display_name: `${q}, Tamil Nadu, India`, boundingbox: ['10.9', '11.1', '76.8', '77.1'] }]);
  }
  if (u.includes('/api/interpreter')) {
    return json(200, { elements: [
      el(1, 'Kovai Silks', { phone: '0422 2390000' }),
      el(2, 'Ganga Fabrics', { phone: '+91 98430 22222' }),
      el(3, 'Marutham Textiles', { phone: '+91 98430 33333' }),
    ] });
  }
  throw new Error(`test called an outside address: ${u}`);
};
const searchProvider = { async search() { return []; } };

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

  const store = require('../src/leadFinder/store');
  const service = require('../src/leadFinder/service');
  const businesses = require('../src/leadFinder/businesses');
  const authStore = require('../src/auth/store');
  const { createLeadFinderRouter } = require('../src/leadFinder/routes');
  await businesses.ensureSchema();

  const mk = (name, role) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role });
  const ada = await mk('Ada', 'admin');
  const maya = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');
  const ravi = await mk('Ravi', 'employee');
  await authStore.updateUser(dataDir, asha.id, { managerId: maya.id });
  const people = (await authStore.listUsers(dataDir)).map((u) => ({ id: u.id, name: u.name }));

  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const u = (await authStore.listUsers(dataDir)).find((x) => x.id === req.get('X-Test-User'));
    if (u) { req.user = u; req.authUid = u.id; }
    next();
  });
  app.use('/api/leads', createLeadFinderRouter({ dataDir, searchProvider, fetchImpl: fakeFetch, env: {} }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, as, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const raw = await r.text();
    let json = {};
    try { json = JSON.parse(raw); } catch { /* not json */ }
    return { status: r.status, body: json, text: raw };
  };
  const find = (as, what, where) => service.runSearch({ dataDir, user: as, what, where, people, searchProvider, fetchImpl: fakeFetch, env: {} });

  await test('employees cannot see or change territories', async () => {
    assert.strictEqual((await call('GET', '/api/leads/territories', asha)).status, 403);
    assert.strictEqual((await call('PUT', '/api/leads/territories', asha, { userId: asha.id, areas: ['Coimbatore'] })).status, 403);
    assert.strictEqual((await call('PUT', '/api/leads/territories', ravi, { userId: ravi.id, areas: ['Chennai'] })).status, 403);
  });

  await test('a manager sets areas and kinds for her own team, not for anyone else', async () => {
    assert.strictEqual((await call('PUT', '/api/leads/territories', maya, { userId: ravi.id, areas: ['Chennai'] })).status, 403, 'Ravi is not in her team');
    assert.strictEqual((await call('PUT', '/api/leads/territories', maya, { userId: 'nobody', areas: ['X'] })).status, 403);
    const ok = await call('PUT', '/api/leads/territories', maya, { userId: asha.id, areas: ['Coimbatore', '  Tiruppur ', 'coimbatore', '   '], kinds: ['Textile shops'] });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.body.territory.areas, ['Coimbatore', 'Tiruppur'], 'trimmed, no repeats, empty dropped');
    assert.deepStrictEqual(ok.body.territory.kinds, ['Textile shops']);
    // The manager can set her own too.
    assert.strictEqual((await call('PUT', '/api/leads/territories', maya, { userId: maya.id, areas: ['Erode'] })).status, 200);
    const list = (await call('GET', '/api/leads/territories', maya)).body.people;
    assert.deepStrictEqual(list.map((p) => p.name).sort(), ['Asha', 'Maya'], 'her own team only');
    const a = list.find((p) => p.id === asha.id);
    assert.deepStrictEqual([a.areas, a.kinds], [['Coimbatore', 'Tiruppur'], ['Textile shops']]);
  });

  await test('a list of words: at most 12, 60 characters each, only areas or kinds read', async () => {
    const notList = await call('PUT', '/api/leads/territories', maya, { userId: asha.id, areas: 'Coimbatore' });
    assert.strictEqual(notList.status, 400);
    const tooMany = await call('PUT', '/api/leads/territories', maya, { userId: asha.id, areas: Array.from({ length: 13 }, (_, i) => `Town ${i}`) });
    assert.strictEqual(tooMany.status, 400);
    assert.strictEqual((await call('PUT', '/api/leads/territories', maya, { userId: asha.id })).status, 400, 'neither areas nor kinds');
    const long = 'A'.repeat(200);
    const capped = await call('PUT', '/api/leads/territories', maya, { userId: asha.id, areas: [long] });
    assert.strictEqual(capped.status, 200);
    assert.strictEqual(capped.body.territory.areas[0].length, 60);
    // A whitelist: extra fields are ignored, not saved.
    const hacked = await call('PUT', '/api/leads/territories', maya, { userId: asha.id, areas: ['Chennai'], ownerId: ravi.id, open: 999, name: 'Hacked' });
    assert.strictEqual(hacked.status, 200);
    // The response adds userId for the client; the saved record holds only areas, kinds and updatedAt.
    assert.deepStrictEqual(Object.keys(hacked.body.territory).sort(), ['areas', 'kinds', 'updatedAt', 'userId']);
    const saved = store.getTerritories(dataDir).byUser[asha.id];
    assert.deepStrictEqual(Object.keys(saved).sort(), ['areas', 'kinds', 'updatedAt']);
    assert.ok(!('ownerId' in saved) && !('name' in saved) && !('open' in saved));
    // An empty list is allowed: it clears the areas.
    assert.strictEqual((await call('PUT', '/api/leads/territories', maya, { userId: asha.id, areas: [] })).status, 200);
    assert.deepStrictEqual(store.getTerritories(dataDir).byUser[asha.id].areas, []);
  });

  await test('admins see everyone and can set for anyone', async () => {
    const list = (await call('GET', '/api/leads/territories', ada)).body.people;
    assert.deepStrictEqual(list.map((p) => p.name).sort(), ['Ada', 'Asha', 'Maya', 'Ravi']);
    const set = await call('PUT', '/api/leads/territories', ada, { userId: ravi.id, areas: ['Chennai'], kinds: ['Printers'] });
    assert.strictEqual(set.status, 200);
    const again = (await call('GET', '/api/leads/territories', ada)).body.people;
    const r = again.find((p) => p.id === ravi.id);
    assert.deepStrictEqual([r.areas, r.kinds], [['Chennai'], ['Printers']]);
    // Areas set by the manager for Asha were cleared above and stay cleared for her team lead.
    const a = again.find((p) => p.id === asha.id);
    assert.deepStrictEqual(a.areas, []);
  });

  await test('open-lead count: new and called count, interested does not (for fair share)', async () => {
    const found = await find(asha, 'textile shops', 'Coimbatore');
    assert.strictEqual(found.leads.length, 3);
    const kovai = found.leads.find((l) => l.name === 'Kovai Silks');
    const ganga = found.leads.find((l) => l.name === 'Ganga Fabrics');
    let list = (await call('GET', '/api/leads/territories', maya)).body.people;
    assert.strictEqual(list.find((p) => p.id === asha.id).open, 3, 'three new leads');
    await call('PATCH', `/api/leads/${kovai.id}`, asha, { status: 'called' });
    list = (await call('GET', '/api/leads/territories', maya)).body.people;
    assert.strictEqual(list.find((p) => p.id === asha.id).open, 3, 'called still counts as open');
    await call('PATCH', `/api/leads/${ganga.id}`, asha, { status: 'interested' });
    list = (await call('GET', '/api/leads/territories', maya)).body.people;
    assert.strictEqual(list.find((p) => p.id === asha.id).open, 2, 'interested is being worked, not open to give');
    await call('PATCH', `/api/leads/${ganga.id}`, asha, { status: 'lost' });
    list = (await call('GET', '/api/leads/territories', maya)).body.people;
    assert.strictEqual(list.find((p) => p.id === asha.id).open, 2);
    assert.strictEqual(list.find((p) => p.id === maya.id).open, 0, 'Maya has no leads of her own');
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFG_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
