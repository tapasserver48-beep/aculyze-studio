/**
 * Lead finder stage 2b of docs/plan-lead-sources.md: decision-maker contact on our own website
 * reader (owner's top wish: decision-maker email + direct phone). Runs twice: JSON files, then
 * Postgres (pg-mem). No real website is opened: pages come from a fake transport.
 *   - emails are ranked: the owner's own first, then person-like, generic mailboxes (info@,
 *     sales@) last; the best one becomes the lead's email
 *   - the owner's own line also gives their direct phone and email when it is written there
 *   - one decision-maker block: name, role, email and direct mobile tied together, with the
 *     page they came from
 *   - when no owner is found on the usual pages, a page the rules miss (Promoters) is read too
 *   - the decision-maker is saved on the lead's facts
 *
 *   node test/lead-finder-decision.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PG = process.env.LFD_TEST_PG === '1';
delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-decision-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- a small made-up website ---------- */
const HOME = `<!doctype html><html><head><title>Kovai Silks | Sarees, Coimbatore</title>
<meta name="description" content="Kovai Silks sells cotton and silk sarees wholesale to shops in Coimbatore."></head><body>
<nav><a href="/">Home</a><a href="/about-us">About us</a><a href="/contact">Contact</a><a href="/promoters">Promoters</a></nav>
<p>Call us: 0422 2390000</p><a href="mailto:info@kovaisilks.in">info@kovaisilks.in</a>
<footer>© 2024 Kovai Silks</footer></body></html>`;
const CONTACT = `<html><body><h1>Contact</h1><p>Mobile: +91 98430 11111</p>
<a href="mailto:sales@kovaisilks.in">sales@kovaisilks.in</a></body></html>`;
const ABOUT = `<html><body><h2>Our story</h2><p>Kovai Silks was started in 1998.</p>
<p>Ravi Kumar, Proprietor</p><p>Mobile: +91 98430 22222</p>
<a href="mailto:ravi@kovaisilks.in">ravi@kovaisilks.in</a></body></html>`;
const PROMOTERS = `<html><body><h1>Promoters</h1><p>Suresh Nair, Managing Director</p>
<p>Mobile: +91 94430 55555</p></body></html>`;

function siteTransport(pages, log = []) {
  return async (url) => {
    log.push(url);
    const u = new URL(url);
    const key = u.host + u.pathname.replace(/\/$/, '');
    if (key in pages) {
      const p = pages[key];
      if (typeof p === 'object') return p;
      return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: p };
    }
    return { status: 404, headers: {}, body: 'not found' };
  };
}

(async () => {
  if (PG) {
    const { newDb } = require('pg-mem');
    const pgPath = require.resolve('pg');
    require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: newDb().adapters.createPg() };
    await require('../src/db/pg').init('postgres://test@localhost/test');
    await require('../src/db/docstore').init(dataDir);
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);

  const reader = require('../src/leadFinder/agent/reader');
  const agent = require('../src/leadFinder/agent');
  const store = require('../src/leadFinder/store');
  const { createBrowser } = require('../src/leadFinder/agent/browser');

  await test('emails are ranked: the owner’s own first, person-like next, generic mailboxes last', () => {
    assert.strictEqual(reader.emailRank('ravi@kovaisilks.in', 'Ravi Kumar'), 3, 'matches the owner’s name');
    assert.strictEqual(reader.emailRank('ravi.kumar@x.in', 'Ravi Kumar'), 3);
    assert.strictEqual(reader.emailRank('meena.raghavan@x.in', ''), 2, 'person-like without an owner');
    assert.strictEqual(reader.emailRank('info@kovaisilks.in', 'Ravi Kumar'), 1, 'a shared mailbox');
    assert.strictEqual(reader.emailRank('sales@x.in', 'Ravi Kumar'), 1);
    assert.strictEqual(reader.emailRank('support24@x.in', 'Ravi Kumar'), 1, 'numbers mean a system mailbox');
    assert.strictEqual(reader.emailRank('admissions@dgct.ac.in', ''), 1, 'a school desk is not a person');
    assert.strictEqual(reader.emailRank('holycrosssalem@gmail.com', '', 'Holy Cross'), 1, 'built from the business name = shared');
    assert.strictEqual(reader.emailRank('meena.raghavan@gmail.com', '', 'Holy Cross'), 2, 'unrelated person-like still counts');
    const sorted = ['sales@x.in', 'ravi@x.in', 'info@x.in'].map((e) => [e, reader.emailRank(e, 'Ravi Kumar')]);
    assert.deepStrictEqual(sorted.sort((a, b) => b[1] - a[1]).map((x) => x[0]), ['ravi@x.in', 'sales@x.in', 'info@x.in']);
  });

  await test('qualifications and departments are not people', () => {
    assert.deepStrictEqual(reader.ownersIn('Fellowship In Pain Management, MD', 'Sudha Hospitals'), [], 'a qualification is not a name');
    assert.deepStrictEqual(reader.ownersIn('General Medicine, MD', 'Sudha Hospitals'), [], 'a department is not a name');
    assert.deepStrictEqual(reader.ownersIn('Former Vice, Principal', 'St Marys School'), [], 'a former post is not a name');
    assert.deepStrictEqual(reader.ownersIn('Ravi Kumar, General Manager', 'X').map((o) => o.name), ['Ravi Kumar'], 'a real person with a common role still counts');
  });

  await test('the owner’s own line gives their direct phone and email', () => {
    const [o] = reader.ownersIn('Ravi Kumar, Proprietor · ravi@kovaisilks.in · +91 98430 11111', 'Kovai Silks');
    assert.deepStrictEqual([o.name, o.role, o.email, o.phone], ['Ravi Kumar', 'Proprietor', 'ravi@kovaisilks.in', '+91 98430 11111']);
    const [plain] = reader.ownersIn('Meena Raghavan, Founder', 'X');
    assert.deepStrictEqual([plain.email, plain.phone], [undefined, undefined], 'no contact on the line: nothing invented');
  });

  await test('reading a site: emails ranked, one decision-maker with email and direct mobile', async () => {
    const log = [];
    const transport = siteTransport({
      'kovaisilks.in': HOME, 'kovaisilks.in/contact': CONTACT, 'kovaisilks.in/about-us': ABOUT, 'kovaisilks.in/promoters': PROMOTERS,
    }, log);
    const r = await agent.readSite({ browser: createBrowser({ transport, wait: async () => {} }), website: 'https://kovaisilks.in', name: 'Kovai Silks' });
    assert.strictEqual(r.status, 'read');
    const f = r.facts;
    assert.strictEqual(f.emails[0].value, 'ravi@kovaisilks.in', 'the owner’s email leads, not info@');
    assert.deepStrictEqual(f.emails.map((e) => e.value).sort(), ['info@kovaisilks.in', 'ravi@kovaisilks.in', 'sales@kovaisilks.in']);
    assert.deepStrictEqual(
      [f.decision.name, f.decision.role, f.decision.email, f.decision.phone],
      ['Ravi Kumar', 'Proprietor', 'ravi@kovaisilks.in', '+91 98430 22222'],
      'the mobile on the owner’s own page is their direct number',
    );
    assert.match(f.decision.source, /about-us/);
    assert.strictEqual(f.owner.name, 'Ravi Kumar');
  });

  await test('when the usual pages name no owner, a page the rules miss is read too', async () => {
    const log = [];
    const transport = siteTransport({
      'silkin.in': HOME.replace(/kovaisilks/g, 'silkin'), 'silkin.in/contact': CONTACT.replace(/kovaisilks/g, 'silkin'),
      'silkin.in/about-us': '<html><body><h2>Our story</h2><p>Started in 1998.</p></body></html>',
      'silkin.in/promoters': PROMOTERS,
    }, log);
    const r = await agent.readSite({ browser: createBrowser({ transport, wait: async () => {} }), website: 'https://silkin.in', name: 'Silk In' });
    assert.strictEqual(r.status, 'read');
    assert.deepStrictEqual([r.facts.owner.name, r.facts.owner.role], ['Suresh Nair', 'Managing Director']);
    assert.ok(log.some((u) => u.includes('/promoters')), 'the Promoters page was read: ' + JSON.stringify(log));
    assert.strictEqual(r.facts.decision.phone, '+91 94430 55555');
    assert.strictEqual(r.facts.decision.email, '', 'no email on that site: none invented');
  });

  await test('the decision-maker is saved on the lead, and the best email becomes the lead’s email', async () => {
    const saved = store.saveSearch(dataDir, 'u-asha', { what: 'silk shops', where: 'Coimbatore' }, [
      { name: 'Kovai Silks', website: 'https://kovaisilks.in', source: 'osm', city: 'Coimbatore' },
    ]);
    const transport = siteTransport({
      'kovaisilks.in': HOME, 'kovaisilks.in/contact': CONTACT, 'kovaisilks.in/about-us': ABOUT, 'kovaisilks.in/promoters': PROMOTERS,
    });
    await agent.enrichLeads({
      dataDir, leads: store.leadsOf(dataDir, 'u-asha').filter((l) => l.searchId === saved.search.id),
      browser: createBrowser({ transport, wait: async () => {} }), searchProvider: { search: async () => [] },
      save: (id, patch) => store.updateLead(dataDir, 'u-asha', id, patch),
    });
    const lead = store.leadsOf(dataDir, 'u-asha').find((l) => l.name === 'Kovai Silks');
    assert.strictEqual(lead.email, 'ravi@kovaisilks.in', 'the ranked best email goes on the lead');
    assert.deepStrictEqual(
      [lead.facts.decision.name, lead.facts.decision.role, lead.facts.decision.email, lead.facts.decision.phone],
      ['Ravi Kumar', 'Proprietor', 'ravi@kovaisilks.in', '+91 98430 22222'],
    );
    assert.strictEqual(lead.facts.decision.source, 'https://kovaisilks.in/about-us');
  });

  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFD_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
