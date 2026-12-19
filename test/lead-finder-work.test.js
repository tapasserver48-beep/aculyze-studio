/**
 * Lead engine stage 3a, working on leads (plan: docs/plan-lead-engine.md, W1, W4 rule 6, W9).
 * Runs twice: JSON files, then Postgres (pg-mem). No outside service is called.
 *   - one status for every lead; only status, note and next call can be changed (a whitelist)
 *   - whoever can see a lead can work on it: owner, the owner's manager, admins; nobody else
 *   - only managers (their own team) and admins move leads; one owner at a time
 *   - delete; the company do-not-contact list; such a business is never found again
 *   - someone else's lead shows as theirs in a search
 *   - every change is in the activity log; CSV export with the same rules as the list
 *
 *   node test/lead-finder-work.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.LFW_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_PLACES_KEY;
delete process.env.DATA_GOV_IN_KEY;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-work-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- fakes: the map knows three shops in every town ---------- */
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
      el(3, '=HYPERLINK("http://x.test") Mart', { phone: '+91 98430 33333' }),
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
    try { json = JSON.parse(raw); } catch { /* CSV */ }
    return { status: r.status, body: json, text: raw, type: r.headers.get('content-type') || '' };
  };
  const find = (as, what, where) => service.runSearch({ dataDir, user: as, what, where, people, searchProvider, fetchImpl: fakeFetch, env: {} });

  // Asha finds three shops in Coimbatore.
  const first = await find(asha, 'textile shops', 'Coimbatore');
  const kovai = first.leads.find((l) => l.name === 'Kovai Silks');
  const ganga = first.leads.find((l) => l.name === 'Ganga Fabrics');
  const mart = first.leads.find((l) => /Mart/.test(l.name));

  await test('one status for every lead; only status, note and next call can change', async () => {
    assert.deepStrictEqual(store.STATUSES, ['new', 'called', 'interested', 'demo', 'won', 'lost', 'not_interested']);
    const next = Date.UTC(2026, 11, 22, 4, 30);
    const r = await call('PATCH', `/api/leads/${kovai.id}`, asha, { status: 'called', note: '  Call after 4 pm ', nextAt: next, ownerId: ravi.id, phone: '000', name: 'Hacked' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([r.body.lead.status, r.body.lead.note, r.body.lead.nextAt, r.body.lead.ownerId, r.body.lead.phone, r.body.lead.name], ['called', 'Call after 4 pm', next, asha.id, '0422 2390000', 'Kovai Silks']);
    assert.strictEqual((await call('PATCH', `/api/leads/${kovai.id}`, asha, { status: 'maybe' })).status, 400);
    assert.strictEqual((await call('PATCH', `/api/leads/${kovai.id}`, asha, { nextAt: 'soon' })).status, 400);
    // A stage 1 "contacted" lead reads as "called".
    const doc = store.leadsOf(dataDir, asha.id);
    const raw = require('../src/db/docstore');
    const file = path.join(dataDir, 'lead-finder', 'leads', `${asha.id}.json`);
    const saved = raw.readJson(dataDir, file, null);
    saved.leads.find((l) => l.id === ganga.id).status = 'contacted';
    raw.writeJson(dataDir, file, saved);
    assert.strictEqual(store.leadsOf(dataDir, asha.id).find((l) => l.id === ganga.id).status, 'called');
    assert.ok(doc.length >= 3);
  });

  await test('the owner, their manager and admins can work on a lead; nobody else', async () => {
    assert.strictEqual((await call('PATCH', `/api/leads/${kovai.id}`, ravi, { status: 'won' })).status, 404, 'another employee');
    assert.strictEqual((await call('PATCH', `/api/leads/${kovai.id}`, maya, { status: 'interested' })).status, 200, 'her manager');
    assert.strictEqual((await call('PATCH', `/api/leads/${kovai.id}`, ada, { status: 'demo' })).status, 200, 'an admin');
    assert.strictEqual((await call('GET', `/api/leads/${kovai.id}/activity`, ravi)).status, 404);
    const log = (await call('GET', `/api/leads/${kovai.id}/activity`, asha)).body.entries;
    assert.deepStrictEqual(log.filter((e) => e.action === 'status').map((e) => [e.byName, e.from, e.to]), [['Ada', 'interested', 'demo'], ['Maya', 'called', 'interested'], ['Asha', 'new', 'called']]);
  });

  await test('only managers (their own team) and admins move leads', async () => {
    assert.strictEqual((await call('POST', `/api/leads/${ganga.id}/move`, asha, { to: ravi.id })).status, 403, 'an employee');
    assert.strictEqual((await call('POST', `/api/leads/${ganga.id}/move`, ravi, { to: ravi.id })).status, 404, 'not theirs to see');
    assert.strictEqual((await call('POST', `/api/leads/${ganga.id}/move`, maya, { to: ravi.id })).status, 400, 'Ravi is not in her team');
    const m = await call('POST', `/api/leads/${ganga.id}/move`, maya, { to: maya.id });
    assert.strictEqual(m.status, 200);
    assert.deepStrictEqual([m.body.lead.ownerId, m.body.lead.ownerName], [maya.id, 'Maya']);
    assert.ok(!store.leadsOf(dataDir, asha.id).some((l) => l.id === ganga.id), 'one owner at a time');
    const a = await call('POST', `/api/leads/${ganga.id}/move`, ada, { to: ravi.id });
    assert.strictEqual(a.status, 200);
    assert.ok(store.leadsOf(dataDir, ravi.id).some((l) => l.id === ganga.id));
    const list = (await call('GET', '/api/leads', maya)).body;
    assert.deepStrictEqual(list.moveTo.map((p) => p.name).sort(), ['Asha', 'Maya']);
    assert.deepStrictEqual((await call('GET', '/api/leads', asha)).body.moveTo, []);
    const moves = store.listActivity(dataDir).filter((e) => e.action === 'move').map((e) => [e.byName, e.from, e.to]);
    assert.deepStrictEqual(moves, [['Maya', 'Asha', 'Maya'], ['Ada', 'Maya', 'Ravi']]);
  });

  await test('someone else\'s lead shows as theirs in a search, not as a new lead', async () => {
    const r = await find(ravi, 'textile shops', 'Coimbatore');
    assert.ok(!r.leads.some((l) => l.name === 'Kovai Silks'));
    const k = r.already.find((l) => l.name === 'Kovai Silks');
    assert.deepStrictEqual([k.already, k.ownerName], ['other', 'Asha']);
    assert.strictEqual(r.already.find((l) => l.name === 'Ganga Fabrics').already, 'list', 'moved to Ravi: now his');
  });

  await test('CSV: the same leads as the list, safe for spreadsheets', async () => {
    const r = await call('GET', '/api/leads/export.csv', asha);
    assert.strictEqual(r.status, 200);
    assert.match(r.type, /text\/csv/);
    const lines = r.text.replace(/^\ufeff/, '').trim().split('\r\n');
    assert.strictEqual(lines[0], 'Name,Status,Owner,Phone,Email,Website,Address,City,Kind,Score,Sources,CIN,Note,Next call,Found on');
    assert.strictEqual(lines.length, 3, 'Kovai Silks and the mart; Ganga Fabrics was moved away');
    assert.ok(lines.some((l) => l.startsWith('Kovai Silks,demo,Asha,0422 2390000')));
    assert.ok(lines.some((l) => l.startsWith('"\'=HYPERLINK(""http://x.test"") Mart"')), 'a formula is made plain text');
    assert.strictEqual((await call('GET', '/api/leads/export.csv?scope=team', ravi)).status, 403);
    const team = await call('GET', '/api/leads/export.csv?scope=team', maya);
    assert.ok(team.text.includes('Kovai Silks'));
    const only = await call('GET', '/api/leads/export.csv?status=demo', asha);
    assert.strictEqual(only.text.trim().split('\r\n').length, 2);
  });

  await test('do not contact: the lead goes, the business is never found again, admins see the list', async () => {
    assert.strictEqual((await call('POST', `/api/leads/${mart.id}/dnc`, ravi, {})).status, 404);
    const r = await call('POST', `/api/leads/${mart.id}/dnc`, asha, { reason: 'Asked us not to call' });
    assert.strictEqual(r.status, 200);
    assert.ok(!store.leadsOf(dataDir, asha.id).some((l) => l.id === mart.id));
    assert.strictEqual((await call('GET', '/api/leads/dnc', asha)).status, 403);
    const list = (await call('GET', '/api/leads/dnc', ada)).body.entries;
    assert.deepStrictEqual([list.length, list[0].reason, list[0].byName, list[0].phone], [1, 'Asked us not to call', 'Asha', '+91 98430 33333']);
    // Nobody finds it again, in any town spelling of the same business (same phone).
    const again = await find(maya, 'textile shops', 'Coimbatore');
    assert.ok(![...again.leads, ...again.already].some((l) => /Mart/.test(l.name)));
    assert.ok(again.notes.some((n) => /1 on the do-not-contact list was left out/.test(n)), JSON.stringify(again.notes));
    // Only admins and founders take a business off the list.
    assert.strictEqual((await call('DELETE', `/api/leads/dnc/${list[0].id}`, maya)).status, 403);
    assert.strictEqual((await call('DELETE', `/api/leads/dnc/${list[0].id}`, ada)).status, 200);
    assert.strictEqual(store.listDnc(dataDir).length, 0);
  });

  await test('delete: the owner, their manager or an admin; logged', async () => {
    assert.strictEqual((await call('DELETE', `/api/leads/${kovai.id}`, ravi)).status, 404);
    assert.strictEqual((await call('DELETE', `/api/leads/${kovai.id}`, asha)).status, 200);
    assert.ok(!store.leadsOf(dataDir, asha.id).some((l) => l.id === kovai.id));
    assert.strictEqual((await call('DELETE', `/api/leads/${kovai.id}`, asha)).status, 404, 'already gone');
    const e = store.listActivity(dataDir).filter((x) => x.action === 'delete');
    assert.deepStrictEqual(e.map((x) => [x.byName, x.leadName]), [['Asha', 'Kovai Silks']]);
  });

  await test('the list filters by status and lists the statuses', async () => {
    const r = (await call('GET', '/api/leads?status=new', maya)).body;
    assert.ok(r.leads.every((l) => l.status === 'new'));
    assert.deepStrictEqual(r.statuses, store.STATUSES);
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFW_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
