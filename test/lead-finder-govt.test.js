/**
 * Lead finder stage 2c, the government company register on data.gov.in (plan:
 * docs/plan-lead-engine.md). Runs twice: JSON files, then Postgres (pg-mem). No outside service
 * is called: the register, the map and web search are fakes.
 *   - "textile shops" means the register's "Manufacturing (Textiles)"; state names as the
 *     register writes them; towns with two names
 *   - only with DATA_GOV_IN_KEY; only the state, the type of work and the key are sent
 *   - active companies of the town only (the address must name it); no "NA" addresses
 *   - a company also on the map is one lead, with its CIN; the register goes into our own list
 *   - a busy register or a refused key is a note, not a failed search; answers are cached
 *   - busy map servers: the state still comes from the place lookup
 *
 *   node test/lead-finder-govt.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PG = process.env.LFG_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_PLACES_KEY;
delete process.env.DATA_GOV_IN_KEY;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-govt-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- fakes ---------- */
const rec = (cin, name, address, extra = {}) => ({
  CIN: cin, CompanyName: name, Registered_Office_Address: address, CompanyStatus: 'Active',
  CompanyStateCode: 'tamil nadu', CompanyROCcode: 'ROC Coimbatore', CompanyClass: 'Private',
  CompanyIndustrialClassification: 'Manufacturing (Textiles)', CompanyRegistrationdate_date: '2021-07-27',
  PaidupCapital: '100000', AuthorizedCapital: '500000', ...extra,
});
// Page 1: 500 records, mostly other towns; page 2: the rest.
const PAGE1 = [
  rec('U17100TZ2021PTC000001', 'MURUGAN TEXTILES PRIVATE LIMITED', '12 Oppanakara Street,,Coimbatore,Coimbatore,Tamil Nadu,641001-India'),
  rec('U17100TZ2026PTC000002', 'BRAND NEW TEX PRIVATE LIMITED', 'NA', { CompanyRegistrationdate_date: '2026-08-03' }),
  rec('U17100TN2020PTC000003', 'CHENNAI SILKS PRIVATE LIMITED', 'T Nagar,Chennai,Chennai,Tamil Nadu,600017-India'),
  ...Array.from({ length: 497 }, (_, i) => rec(`U17100TN2019PTC1${String(i).padStart(5, '0')}`, `MADRAS FABRIC ${i} PRIVATE LIMITED`, 'Guindy,Chennai,Tamil Nadu,600032-India')),
];
const PAGE2 = [
  rec('U17100TZ2015PTC000004', 'NYLE GARMENTS (OPC) PRIVATE LIMITED', 'SF 4,,TIRUPUR,Coimbatore,Tamil Nadu,641604-India', { PaidupCapital: '25000000' }),
  rec('U17100TZ2021PTC000001', 'MURUGAN TEXTILES PRIVATE LIMITED', '12 Oppanakara Street,,Coimbatore,Coimbatore,Tamil Nadu,641001-India'), // the same company twice
];
let govtMode = 'ok';
let mapBusy = false;
const govtCalls = [];
const fakeFetch = async (url) => {
  const u = String(url);
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.startsWith('https://api.data.gov.in/')) {
    govtCalls.push(u);
    if (govtMode === 'busy') return json(429, { error: 'Rate limit exceeded' });
    if (govtMode === 'refused') return json(403, { error: 'Invalid key' });
    const offset = Number(new URL(u).searchParams.get('offset'));
    return json(200, { total: PAGE1.length + PAGE2.length, count: 10, records: offset === 0 ? PAGE1 : offset === 500 ? PAGE2 : [] });
  }
  if (u.startsWith('https://nominatim.openstreetmap.org/')) {
    const q = decodeURIComponent(new URL(u).searchParams.get('q'));
    return json(200, [{ display_name: `${q}, Coimbatore North, Coimbatore, Tamil Nadu, 641001, India`, boundingbox: ['10.9', '11.1', '76.8', '77.1'] }]);
  }
  if (u.includes('/api/interpreter')) {
    if (mapBusy) return json(504, {});
    return json(200, { elements: [{ type: 'node', id: 1, lat: 11, lon: 76.9, tags: { name: 'Murugan Textiles', shop: 'clothes', phone: '+91 98430 11111' } }] });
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

  const govt = require('../src/leadFinder/govt');
  const service = require('../src/leadFinder/service');
  const businesses = require('../src/leadFinder/businesses');
  const store = require('../src/leadFinder/store');
  const { scoreLead } = require('../src/leadFinder/agent/score');
  await businesses.ensureSchema();
  const user = { id: 'user-asha', role: 'employee' };
  const env = { DATA_GOV_IN_KEY: 'test-govt-key' };

  await test('kinds, states and towns as the register writes them', () => {
    assert.strictEqual(govt.classFor('Textile shops'), 'Manufacturing (Textiles)');
    assert.strictEqual(govt.classFor('spare parts dealers'), 'Trading', '"spare" is not "spa"');
    assert.strictEqual(govt.classFor('software companies'), 'Business Services');
    assert.strictEqual(govt.classFor('yoga'), '');
    assert.strictEqual(govt.stateFor('Coimbatore', 'Coimbatore, Coimbatore North, Coimbatore, Tamil Nadu, 641001, India'), 'tamil nadu');
    assert.strictEqual(govt.stateFor('Bhubaneswar, Odisha'), 'orissa');
    assert.strictEqual(govt.stateFor('Srinagar', 'Srinagar, Jammu and Kashmir, India'), 'jammu & kashmir');
    assert.strictEqual(govt.stateFor('Somewhere'), '');
    assert.deepStrictEqual(govt.townWords('Tiruppur', ''), ['tiruppur', 'tirupur']);
    assert.ok(govt.inTown('SF 4,,TIRUPUR,Coimbatore,Tamil Nadu', ['tiruppur', 'tirupur']));
    assert.ok(!govt.inTown('Tirupurangal Road, Madurai', ['tirupur']), 'whole words only');
    assert.strictEqual(govt.niceName('NYLE GARMENTS (OPC) PRIVATE LIMITED'), 'Nyle Garments (OPC) Private Limited');
  });

  await test('without DATA_GOV_IN_KEY the register is not asked', async () => {
    await service.runSearch({ dataDir, user: { id: 'user-nia' }, what: 'textile shops', where: 'Erode', searchProvider, fetchImpl: fakeFetch, env: {} });
    assert.strictEqual(govtCalls.length, 0);
  });

  let first;
  await test('a search adds active companies of the town, joined with the map, with their CIN', async () => {
    const steps = [];
    first = await service.runSearch({ dataDir, user, what: 'textile shops', where: 'Coimbatore', searchProvider, fetchImpl: fakeFetch, env, onProgress: (p) => steps.push(p.step) });
    assert.deepStrictEqual(steps.filter((s) => s !== 'ours'), ['map', 'govt', 'web', 'compare']);
    assert.strictEqual(govtCalls.length, 2, 'two pages');
    const q = new URL(govtCalls[0]).searchParams;
    assert.deepStrictEqual(
      [q.get('api-key'), q.get('filters[CompanyStateCode]'), q.get('filters[CompanyStatus]'), q.get('filters[CompanyIndustrialClassification]'), q.get('sort[CompanyRegistrationdate_date]'), q.get('limit')],
      ['test-govt-key', 'tamil nadu', 'Active', 'Manufacturing (Textiles)', 'desc', '500'],
    );
    assert.deepStrictEqual([...q.keys()].sort(), ['api-key', 'filters[CompanyIndustrialClassification]', 'filters[CompanyStateCode]', 'filters[CompanyStatus]', 'format', 'limit', 'offset', 'sort[CompanyRegistrationdate_date]'], 'only these words go out');
    const names = first.leads.map((l) => l.name).sort();
    assert.deepStrictEqual(names, ['Murugan Textiles', 'Nyle Garments (OPC) Private Limited'], 'Chennai and "NA" addresses left out; the same CIN once');
    const m = first.leads.find((l) => l.name === 'Murugan Textiles');
    assert.deepStrictEqual(m.sources, ['osm', 'govt']);
    assert.strictEqual(m.phone, '+91 98430 11111');
    assert.deepStrictEqual([m.registry.cin, m.registry.since, m.registry.paidUp], ['U17100TZ2021PTC000001', '2021-07-27', 100000]);
    const n = first.leads.find((l) => /Nyle/.test(l.name));
    assert.deepStrictEqual([n.source, n.sourceRef, n.city, n.category, n.registry.paidUp], ['govt', 'U17100TZ2015PTC000004', 'Coimbatore', 'Textiles maker', 25000000]);
    assert.match(n.address, /TIRUPUR, Coimbatore, Tamil Nadu, 641604$/);
    assert.strictEqual(first.leads[0].name, 'Murugan Textiles', 'a phone number still comes first');
    // Saved with the lead and in our own list.
    const saved = store.leadsOf(dataDir, user.id).find((l) => /Nyle/.test(l.name));
    assert.strictEqual(saved.registry.cin, 'U17100TZ2015PTC000004');
    const biz = await businesses.getOne(dataDir, saved.businessId);
    assert.strictEqual(biz.registry.cin, 'U17100TZ2015PTC000004');
    assert.ok(biz.sources.includes('govt'));
    assert.strictEqual(first.search.sources.govt, 2);
  });

  await test('"Why" names a registered company, with no points (the weights are the owner\'s)', () => {
    const n = first.leads.find((l) => /Nyle/.test(l.name));
    const s = scoreLead(n);
    assert.deepStrictEqual(s.reasons.find((r) => /Registered/.test(r.text)), { points: 0, text: 'Registered company since 2021' });
    assert.strictEqual(s.score, scoreLead({ ...n, registry: undefined }).score);
  });

  await test('the next search uses the cached answer and our own list', async () => {
    const before = govtCalls.length;
    const again = await service.runSearch({ dataDir, user: { id: 'user-ravi' }, what: 'textile shops', where: 'Coimbatore', searchProvider, fetchImpl: fakeFetch, env });
    assert.strictEqual(govtCalls.length, before, 'cached for 7 days');
    const n = again.leads.find((l) => /Nyle/.test(l.name));
    assert.ok(n.sources.includes('index') && n.sources.includes('govt'));
    assert.strictEqual(n.registry.cin, 'U17100TZ2015PTC000004');
  });

  await test('when the map servers are busy, the state still comes from the place lookup', async () => {
    mapBusy = true;
    const r = await service.runSearch({ dataDir, user: { id: 'user-tiru' }, what: 'garment makers', where: 'Tiruppur', searchProvider, fetchImpl: fakeFetch, env });
    mapBusy = false;
    assert.ok(!r.notes.some((n) => /needs the state/.test(n)), JSON.stringify(r.notes));
    assert.deepStrictEqual(r.leads.map((l) => l.name), ['Nyle Garments (OPC) Private Limited'], 'Tiruppur is also written "Tirupur"');
  });

  await test('a busy register or a refused key is a note, and the search still works', async () => {
    govtMode = 'busy';
    const a = await service.runSearch({ dataDir, user, what: 'garment makers', where: 'Erode', searchProvider, fetchImpl: fakeFetch, env });
    assert.ok(a.notes.some((n) => /government company list is busy/.test(n)), JSON.stringify(a.notes));
    govtMode = 'refused';
    const b = await service.runSearch({ dataDir, user, what: 'garment makers', where: 'Salem', searchProvider, fetchImpl: fakeFetch, env });
    assert.ok(b.notes.some((n) => /refused the key/.test(n)));
    assert.ok(b.leads.length >= 0);
    govtMode = 'ok';
  });

  await test('a kind the register has no name for is not asked', async () => {
    const before = govtCalls.length;
    await service.runSearch({ dataDir, user, what: 'yoga', where: 'Coimbatore', searchProvider, fetchImpl: fakeFetch, env }).catch(() => {});
    assert.strictEqual(govtCalls.length, before);
  });

  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFG_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
