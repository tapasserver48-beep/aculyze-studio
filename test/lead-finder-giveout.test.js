/**
 * Lead engine stage 3b, giving out (plan: docs/plan-lead-engine.md, W4 rules 1 to 7).
 * Runs twice: JSON files, then Postgres (pg-mem). No outside service is called.
 *   3b-1 territories:
 *   - managers set areas and kinds for their own team; admins for anyone; employees refused
 *   - a list of words: trimmed, empty entries dropped, no repeats, at most 12, 60 characters each
 *   - only areas and kinds are read from the body (a whitelist)
 *   - open-lead count per person (status new or called), for fair share
 *   3b-2 the pool and giving out:
 *   - the daily cap of 25 new leads a person a day (India time): past it, search results and
 *     hand-outs wait in the pool; tomorrow the count starts again
 *   - the pool: anyone on the team can take (cap checked), managers hand one out to their team
 *   - "Give to team": by territory, ties to the fewest open leads, no match or full cap to the
 *     pool; a business in the Inbox/pipeline (W4.7) or on the do-not-contact list is skipped
 *   - every take, hand-out and give is written to the activity log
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
/** A second map with three other shops — the first three belong to Asha by now (stage 3a). */
const el2 = (id, name, tags = {}) => ({ type: 'node', id, lat: 11, lon: 76.9, tags: { name, shop: 'clothes', ...tags } });
const fakeFetch2 = async (url) => {
  const u = String(url);
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.startsWith('https://nominatim.openstreetmap.org/')) {
    const q = decodeURIComponent(new URL(u).searchParams.get('q'));
    return json(200, [{ display_name: `${q}, Tamil Nadu, India`, boundingbox: ['10.9', '11.1', '76.8', '77.1'] }]);
  }
  if (u.includes('/api/interpreter')) {
    return json(200, { elements: [
      el2(4, 'Anjali Fabrics', { phone: '+91 98430 55555' }),
      el2(5, 'Bala Sarees', { phone: '+91 98430 56666' }),
      el2(6, 'Chitra Mills', { phone: '+91 98430 57777' }),
    ] });
  }
  throw new Error(`test called an outside address: ${u}`);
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
  let neo; // created after the territory tests (they list every user by name)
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
  const findWith = (fetchImpl) => (as, what, where) => service.runSearch({ dataDir, user: as, what, where, people, searchProvider, fetchImpl, env: {} });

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

  await test('the daily cap of 25 a day: past it, new leads wait in the pool', async () => {
    neo = await mk('Neo', 'employee');
    await authStore.updateUser(dataDir, neo.id, { managerId: maya.id });
    const now = Date.now();
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `Cap Shop ${i}`, category: 'clothes', city: 'Coimbatore', phone: `+91 98430 4${String(i).padStart(4, '0')}`, source: 'osm' }));
    const first = store.saveSearch(dataDir, neo.id, { what: 'shops', where: 'Coimbatore' }, many, now);
    assert.strictEqual(first.leads.length, 25, 'the first 25 are his');
    assert.strictEqual(first.pooled.length, 5, 'the rest wait in the pool');
    assert.strictEqual(first.search.added, 25);
    assert.strictEqual(first.search.pooled, 5, 'the search record remembers the pool count');
    assert.strictEqual(store.countGivenToday(dataDir, neo.id, now), 25);
    const pool = store.listPool(dataDir);
    assert.strictEqual(pool.length, 5);
    assert.ok(pool.every((l) => l.ownerId === null && l.poolReason === 'search' && l.givenAt === undefined), 'pooled leads have no owner and no day yet');
    assert.ok(!store.leadsOf(dataDir, neo.id).some((l) => l.poolReason), 'pooled leads are not in his list');

    // At the cap he cannot take from the pool either.
    const take = await call('POST', `/api/leads/pool/${pool[0].id}/take`, neo);
    assert.strictEqual(take.status, 400);
    assert.match(take.body.error, /25/);

    // A hand search at the cap: everything it finds waits in the pool, and it is still read.
    // (Different words, so the free map's 7-day cache from earlier searches does not answer.)
    const found = await findWith(fakeFetch2)(neo, 'garment shops', 'Coimbatore');
    assert.strictEqual(found.leads.length, 0, 'nothing new was added to his list');
    assert.strictEqual(found.pooled.length, 3, 'the map found three, all pooled');
    assert.strictEqual(store.leadsOf(dataDir, neo.id).length, 25);

    // Tomorrow the count starts again.
    const tomorrow = now + 86400000;
    const second = store.saveSearch(dataDir, neo.id, { what: 'shops', where: 'Coimbatore' }, many.slice(0, 3), tomorrow);
    assert.strictEqual(second.leads.length, 3, 'a new day, a new count');
    assert.strictEqual(store.countGivenToday(dataDir, neo.id, tomorrow), 3);
    assert.strictEqual(store.listPool(dataDir).length, 8, 'the pool keeps what it had');
  });

  await test('the pool: anyone on the team can take, the manager hands one out', async () => {
    const pool = store.listPool(dataDir);
    assert.ok(pool.length >= 8, 'the pool has leads from the cap test');
    const asGiven = store.countGivenToday(dataDir, asha.id);

    // The pool is open to everyone; the Give controls only to managers.
    const seen = await call('GET', '/api/leads/pool', asha);
    assert.strictEqual(seen.status, 200);
    assert.strictEqual(seen.body.canAssign, false, 'an employee cannot hand one out');
    assert.deepStrictEqual(seen.body.people, []);
    assert.strictEqual(seen.body.cap, 25);
    assert.strictEqual(seen.body.givenToday, asGiven);
    const mgrSeen = await call('GET', '/api/leads/pool', maya);
    assert.strictEqual(mgrSeen.body.canAssign, true);
    assert.ok(mgrSeen.body.people.some((p) => p.id === asha.id), 'her own team is on the list');

    // Ravi takes one: it becomes his, his day starts, and it is logged.
    const target = pool[0];
    const took = await call('POST', `/api/leads/pool/${target.id}/take`, ravi);
    assert.strictEqual(took.status, 200);
    assert.strictEqual(took.body.lead.ownerId, ravi.id);
    assert.ok(took.body.lead.givenAt, 'the day starts when it is given');
    assert.ok(!('poolReason' in took.body.lead), 'it is not a pool record any more');
    assert.ok(!store.listPool(dataDir).some((l) => l.id === target.id), 'out of the pool');
    assert.ok(store.leadsOf(dataDir, ravi.id).some((l) => l.id === target.id));
    const tookLog = store.activityOf(dataDir, target.id);
    assert.strictEqual(tookLog[0].action, 'take');
    assert.strictEqual(tookLog[0].byName, 'Ravi');

    // Employees cannot hand one out; the manager can, to her own team only.
    const pool2 = store.listPool(dataDir);
    assert.strictEqual((await call('POST', `/api/leads/pool/${pool2[0].id}/assign`, asha, { to: asha.id })).status, 403);
    const hand = await call('POST', `/api/leads/pool/${pool2[0].id}/assign`, maya, { to: asha.id });
    assert.strictEqual(hand.status, 200);
    assert.strictEqual(hand.body.lead.ownerId, asha.id);
    assert.strictEqual(hand.body.lead.ownerName, 'Asha');
    assert.strictEqual(store.activityOf(dataDir, pool2[0].id)[0].action, 'assign');
    assert.strictEqual((await call('POST', `/api/leads/pool/${pool2[1].id}/assign`, maya, { to: ravi.id })).status, 400, 'Ravi is not in her team');
    assert.strictEqual((await call('POST', '/api/leads/pool/nope/take', ravi)).status, 404);
    assert.strictEqual((await call('POST', `/api/leads/pool/${pool2[2].id}/assign`, maya, { to: 'ghost' })).status, 400);
    const removeFromPool = pool2[3];
    assert.strictEqual((await call('DELETE', `/api/leads/${removeFromPool.id}`, ravi)).status, 200, 'a visible team member can delete a pool lead');
    assert.ok(!store.listPool(dataDir).some((l) => l.id === removeFromPool.id), 'the pool lead is permanently removed');

    // The team panel shows today's count next to the open leads.
    const terr = (await call('GET', '/api/leads/territories', maya)).body;
    assert.strictEqual(terr.cap, 25);
    const a = terr.people.find((p) => p.id === asha.id);
    assert.strictEqual(a.given, store.countGivenToday(dataDir, asha.id), '"12 of 25 today" per person');
  });

  await test('businesses in the Inbox or the pipeline are never given out (W4.7)', async () => {
    if (PG) {
      const pg2 = require('../src/db/pg');
      await pg2.query(`INSERT INTO customer_workspaces (id, creator_id, name, created_at, updated_at) VALUES ('ws-t', 'u-t', 'Test ws', 1, 1)`);
      await pg2.query(`INSERT INTO customer_chatbots (id, workspace_id, name, created_at, updated_at) VALUES ('cb-t', 'ws-t', 'Bot', 1, 1)`);
      await pg2.query(`INSERT INTO customer_conversations (id, chatbot_id, contact_phone, started_at, last_activity) VALUES ('cv-t', 'cb-t', '+91 98430 33333', 1, 1)`);
      await pg2.query(`INSERT INTO crm_contacts (id, workspace_id, name, phone, created_at, updated_at) VALUES ('c-t', 'ws-t', 'Ganga Fabrics', '+91 98430 22222', 1, 1)`);
      await pg2.query(`INSERT INTO crm_pipelines (id, workspace_id, name, created_at) VALUES ('p-t', 'ws-t', 'Sales', 1)`);
      await pg2.query(`INSERT INTO crm_pipeline_stages (id, pipeline_id, name, kind, position, created_at) VALUES ('s-t', 'p-t', 'New', 'open', 0, 1)`);
      await pg2.query(`INSERT INTO crm_deals (id, workspace_id, pipeline_id, stage_id, title, contact_id, created_at, updated_at) VALUES ('d-t', 'ws-t', 'p-t', 's-t', 'Deal', 'c-t', 1, 1)`);
    } else {
      const dir = path.join(dataDir, 'data', 'customer');
      fs.mkdirSync(dir, { recursive: true });
      const put = (name, items) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ items }));
      put('crm_contacts', [{ id: 'c-t', workspace_id: 'ws-t', name: 'Ganga Fabrics', phone: '+91 98430 22222' }]);
      put('crm_pipeline_stages', [{ id: 's-t', pipeline_id: 'p-t', kind: 'open' }]);
      put('crm_deals', [{ id: 'd-t', workspace_id: 'ws-t', pipeline_id: 'p-t', stage_id: 's-t', contact_id: 'c-t', title: 'Deal' }]);
      put('customer_conversations', [{ id: 'cv-t', chatbot_id: 'cb-t', contact_phone: '+91 98430 33333' }]);
    }
    const keys = await require('../src/leadFinder/pipeline').pipelineKeys(dataDir);
    assert.ok(keys.has('9843022222'), "the open deal's contact");
    assert.ok(keys.has('9843033333'), 'the Inbox conversation');
    assert.ok(!keys.has('9843055555'), 'nobody else');
  });

  await test('"Give to team": by territory, fewest open, the pool and the skips', async () => {
    // Territories: Asha covers Coimbatore, Maya keeps Erode, Neo covers Madurai.
    assert.strictEqual((await call('PUT', '/api/leads/territories', maya, { userId: asha.id, areas: ['Coimbatore'], kinds: [] })).status, 200);
    assert.strictEqual((await call('PUT', '/api/leads/territories', maya, { userId: neo.id, areas: ['Madurai'], kinds: [] })).status, 200);
    // Maya's own search results to give away, with controlled phones for the skip checks.
    const batch = [
      { name: 'Alpha Traders', category: 'clothes', city: 'Coimbatore', phone: '+91 98765 10001', source: 'osm' },
      { name: 'Beta Textiles', category: 'clothes', city: 'Coimbatore', phone: '+91 98765 10002', source: 'osm' },
      { name: 'Gamma Stores', category: 'grocery', city: 'Erode', phone: '+91 98765 10003', source: 'osm' },
      { name: 'Delta Prints', category: 'printers', city: 'Chennai', phone: '+91 98765 10004', source: 'osm' },
      { name: 'Epsilon Corp', category: 'clothes', city: 'Coimbatore', phone: '+91 98430 22222', source: 'osm' }, // has an open deal
      { name: 'Zeta Chat', category: 'clothes', city: 'Coimbatore', phone: '+91 98430 33333', source: 'osm' }, // an Inbox chat
    ];
    const saved = store.saveSearch(dataDir, maya.id, { what: 'shops', where: 'Coimbatore' }, batch, Date.now());
    const searchId = saved.search.id;

    const dis = await call('POST', '/api/leads/distribute', maya, { searchId });
    assert.strictEqual(dis.status, 200);
    const s = dis.body.summary;
    assert.strictEqual(s.given, 2, 'Alpha and Beta go to Asha');
    assert.deepStrictEqual(s.people.map((p) => [p.name, p.count]), [['Asha', 2]]);
    assert.strictEqual(s.kept, 1, 'Gamma stays with Maya: her own Erode territory');
    assert.strictEqual(s.pool, 1, 'Delta has no territory in reach');
    assert.strictEqual(s.pipeline, 2, 'Epsilon and Zeta are already in the pipeline');
    assert.strictEqual(s.dnc, 0);

    const mine = store.leadsOf(dataDir, maya.id).filter((l) => l.searchId === searchId);
    assert.deepStrictEqual(mine.map((l) => l.name).sort(), ['Epsilon Corp', 'Gamma Stores', 'Zeta Chat'], 'skipped and kept leads stay with her');
    const ashaLeads = store.leadsOf(dataDir, asha.id);
    assert.ok(ashaLeads.some((l) => l.name === 'Alpha Traders') && ashaLeads.some((l) => l.name === 'Beta Textiles'));
    assert.ok(store.listPool(dataDir).some((l) => l.name === 'Delta Prints' && l.poolReason === 'no-territory'));
    const alpha = ashaLeads.find((l) => l.name === 'Alpha Traders');
    const alphaLog = store.activityOf(dataDir, alpha.id);
    assert.strictEqual(alphaLog[0].action, 'give', 'every hand-out is in the activity log');
    assert.strictEqual(alphaLog[0].to, 'Asha');
    assert.ok(alpha.givenAt, "Asha's day started with it");

    // Doing it again only looks at what is left: the kept and the skipped ones.
    const again = await call('POST', '/api/leads/distribute', maya, { searchId });
    assert.strictEqual(again.status, 200);
    assert.deepStrictEqual([again.body.summary.given, again.body.summary.kept, again.body.summary.pipeline], [0, 1, 2]);

    // An employee cannot give leads away; a search must be chosen.
    assert.strictEqual((await call('POST', '/api/leads/distribute', asha, { searchId })).status, 403);
    assert.strictEqual((await call('POST', '/api/leads/distribute', maya, {})).status, 400);
  });

  await test('ties go to the fewest open leads, a full cap waits in the pool, do-not-contact is never given', async () => {
    // Anna and Ben cover the same town with the same number of open leads: the tie goes by name.
    const anna = await mk('Anna', 'employee');
    const ben = await mk('Ben', 'employee');
    store.saveTerritory(dataDir, anna.id, { areas: ['Coimbatore'] });
    store.saveTerritory(dataDir, ben.id, { areas: ['Coimbatore'] });
    const tie = store.saveSearch(dataDir, ada.id, { what: 'shops', where: 'Coimbatore' }, [
      { name: 'Tie Shop', category: 'clothes', city: 'Coimbatore', phone: '+91 98765 20001', source: 'osm' },
    ], Date.now());
    const dis = await call('POST', '/api/leads/distribute', ada, { searchId: tie.search.id });
    assert.strictEqual(dis.status, 200);
    assert.deepStrictEqual(dis.body.summary.people.map((p) => p.name), ['Anna'], 'a tie is broken by name');
    assert.ok(store.leadsOf(dataDir, anna.id).some((l) => l.name === 'Tie Shop'));

    // Neo is at his 25 for the day: a lead matched to him waits in the pool instead.
    const capRun = store.saveSearch(dataDir, maya.id, { what: 'shops', where: 'Madurai' }, [
      { name: 'Madurai Mall', category: 'clothes', city: 'Madurai', phone: '+91 98765 20002', source: 'osm' },
    ], Date.now());
    const dis2 = await call('POST', '/api/leads/distribute', maya, { searchId: capRun.search.id });
    assert.strictEqual(dis2.status, 200);
    assert.strictEqual(dis2.body.summary.pool, 1, "Neo's cap is full");
    const mall = store.listPool(dataDir).find((l) => l.name === 'Madurai Mall');
    assert.ok(mall && mall.poolReason === 'cap');
    // Handing the same one out is refused too.
    const overCap = await call('POST', `/api/leads/pool/${mall.id}/assign`, maya, { to: neo.id });
    assert.strictEqual(overCap.status, 400);
    assert.match(overCap.body.error, /25/);

    // On the do-not-contact list: never given out, stays where it is.
    const dncRun = store.saveSearch(dataDir, maya.id, { what: 'shops', where: 'Coimbatore' }, [
      { name: 'Never Call', category: 'clothes', city: 'Coimbatore', phone: '+91 98765 20003', source: 'osm' },
    ], Date.now());
    store.addDnc(dataDir, { name: 'Never Call', city: 'Coimbatore', phone: '+91 98765 20003' }, { by: ada.id, byName: 'Ada' });
    const dis3 = await call('POST', '/api/leads/distribute', maya, { searchId: dncRun.search.id });
    assert.strictEqual(dis3.status, 200);
    assert.strictEqual(dis3.body.summary.dnc, 1);
    assert.ok(store.leadsOf(dataDir, maya.id).some((l) => l.name === 'Never Call'), 'it stays with her, not given');
  });

  await test('a pool lead already in the pipeline or on the do-not-contact list cannot be taken', async () => {
    const seeded = store.saveSearch(dataDir, ada.id, { what: 'shops', where: 'Coimbatore' }, [
      { name: 'Pipeline Shop', category: 'clothes', city: 'Coimbatore', phone: '+91 98430 22222', source: 'osm' },
      { name: 'Blocked Shop', category: 'clothes', city: 'Coimbatore', phone: '+91 98765 20003', source: 'osm' },
    ], Date.now());
    for (const l of seeded.leads) store.poolLead(dataDir, ada.id, l.id, 'no-territory');
    const pipe = seeded.leads.find((l) => l.name === 'Pipeline Shop');
    const blocked = seeded.leads.find((l) => l.name === 'Blocked Shop');

    const take = await call('POST', `/api/leads/pool/${pipe.id}/take`, ravi);
    assert.strictEqual(take.status, 409);
    assert.match(take.body.error, /Inbox or the pipeline/);
    const hand = await call('POST', `/api/leads/pool/${pipe.id}/assign`, maya, { to: asha.id });
    assert.strictEqual(hand.status, 409, 'the same skip at a hand-out');
    const dncTake = await call('POST', `/api/leads/pool/${blocked.id}/take`, ravi);
    assert.strictEqual(dncTake.status, 409);
    assert.match(dncTake.body.error, /do-not-contact/);
    const ids = store.listPool(dataDir).map((l) => l.id);
    assert.ok(ids.includes(pipe.id) && ids.includes(blocked.id), 'they stay in the pool for the nightly job to clear');
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFG_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
