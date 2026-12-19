/**
 * Lead finder stage 2a, the browsing agent (plan: docs/plan-lead-engine.md). Runs twice: JSON
 * files, then Postgres (pg-mem). No real website is opened: pages come from a fake transport.
 *   - safety: only public web addresses; local, private and cloud-metadata ones refused, also
 *     after a redirect and at connect time; odd ports, passwords and other schemes refused
 *   - politeness: robots.txt followed; one page a second per site; robot-check pages = blocked
 *   - the reader: Indian phones, WhatsApp, emails (hidden ones too), social links, schema.org,
 *     the owner next to a role, GST, website quality, which pages to read
 *   - the AI helper: kept only with proof from the page
 *   - the score with reasons; finding a business's own website; reading a lead and saving it
 *
 *   node test/lead-finder-agent.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PG = process.env.LFA_TEST_PG === '1';
delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-agent-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

/* ---------- a small made-up website ---------- */
const HOME = `<!doctype html><html><head><title>Loom World | Fabrics, Coimbatore</title>
<meta name="description" content="Loom World sells cotton and silk fabrics wholesale to tailors and boutiques in Coimbatore.">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"ClothingStore","name":"Loom World","telephone":"+91-422-2496349",
 "address":{"streetAddress":"12 Big Bazaar Street","addressLocality":"Coimbatore","postalCode":"641001"},"geo":{"latitude":11.0,"longitude":76.96},
 "founder":{"@type":"Person","name":"Meena Raghavan"},"aggregateRating":{"ratingValue":"4.5","reviewCount":"64"},
 "sameAs":["https://www.instagram.com/loomworld"]}</script>
<script>var phone = "9999999999";</script></head><body>
<nav><a href="/">Home</a><a href="/about-us">About us</a><a href="/contact">Contact</a><a href="/catalogue.pdf">Catalogue</a>
<a href="https://www.justdial.com/x">Justdial</a><a href="/products/cotton">Cotton</a><a href="/careers">Careers</a></nav>
<p>Pincode 641001 · Since 1998 · Order 6410012345 was shipped</p>
<p>Call us: 98430 12345</p>
<a href="https://wa.me/919843012345">Chat on WhatsApp</a>
<a href="https://www.linkedin.com/company/loom-world/">LinkedIn</a> <a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>
<a href="https://www.facebook.com/loomworldcbe">Facebook</a>
<footer>© 2019 Loom World. GSTIN: 33ABCDE1234F1Z5</footer></body></html>`;
const CONTACT = `<html><body><h1>Contact</h1><p>Phone: 0422-2496349</p><p>Mobile: +91 94431 55555</p>
<p>Email: sales [at] loomworld [dot] in</p><a href="mailto:info@loomworld.in">info@loomworld.in</a>
<p>logo@2x.png</p></body></html>`;
const ABOUT = `<html><body><h2>Our story</h2><p>Loom World was started by our founder in 1998.</p>
<div class="card"><h3>Arun Raghavan</h3><p>Managing Director</p></div>
<p>Meena Raghavan, Proprietor</p><p>Our Team, Founder of quality</p></body></html>`;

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

  const browserMod = require('../src/leadFinder/agent/browser');
  const reader = require('../src/leadFinder/agent/reader');
  const { askAi } = require('../src/leadFinder/agent/ai');
  const { scoreLead } = require('../src/leadFinder/agent/score');
  const agent = require('../src/leadFinder/agent');
  const store = require('../src/leadFinder/store');
  const { createBrowser, isPublicIp, checkUrl, guardedLookup, parseRobots, robotsAllows } = browserMod;

  await test('only public web addresses are opened', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5', '169.254.169.254', '100.100.1.1', '0.0.0.0', '::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
      assert.strictEqual(isPublicIp(ip), false, ip);
    }
    for (const ip of ['8.8.8.8', '142.250.1.1', '2606:4700::1111', '64:ff9b::17e3:2642']) assert.strictEqual(isPublicIp(ip), true, ip);
    for (const ip of ['64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b::10.0.0.1']) assert.strictEqual(isPublicIp(ip), false, `${ip} (NAT64 of an inside address)`);
    for (const bad of ['http://127.0.0.1/', 'http://localhost/', 'http://router.local/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'https://example.com:8443/', 'ftp://example.com/', 'file:///etc/passwd', 'https://user:pw@example.com/', 'http://intranet/']) {
      assert.throws(() => checkUrl(bad), /./, bad);
    }
    assert.strictEqual(checkUrl('https://loomworld.in/contact').hostname, 'loomworld.in');
  });

  await test('a name that points inside is refused when connecting', async () => {
    const err = await new Promise((resolve) => guardedLookup('localhost', {}, (e) => resolve(e)));
    assert.ok(err && err.code === 'EBLOCKED');
    const srv = http.createServer((q, r) => r.end('secret'));
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const b = createBrowser({ wait: async () => {} }); // the real transport
    const r = await b.get(`http://127.0.0.1:${srv.address().port}/`);
    assert.deepStrictEqual([r.ok, r.reason], [false, 'unsafe']);
    srv.close();
  });

  await test('robots.txt is followed (our name first, then *)', async () => {
    const rules = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\n\nUser-agent: BadBot\nDisallow: /');
    assert.strictEqual(robotsAllows(rules, '/private/x'), false);
    assert.strictEqual(robotsAllows(rules, '/private/open/a'), true);
    assert.strictEqual(robotsAllows(rules, '/contact'), true);
    assert.deepStrictEqual(parseRobots('User-agent: AculyzeStudio-LeadFinder\nDisallow: /\n\nUser-agent: *\nAllow: /'), [{ allow: false, path: '/' }]);
    const b = createBrowser({ transport: siteTransport({ 'a.in/robots.txt': 'User-agent: *\nDisallow: /contact', 'a.in': '<p>hi</p>' }), wait: async () => {} });
    assert.strictEqual((await b.get('https://a.in/contact')).reason, 'robots');
    assert.strictEqual((await b.get('https://a.in/')).ok, true);
  });

  await test('a redirect to an inside address is refused; a normal one is followed', async () => {
    const b = createBrowser({ transport: siteTransport({
      'a.in/old': { status: 301, headers: { location: 'https://a.in/new' }, body: '' },
      'a.in/new': '<p>new</p>',
      'a.in/sneaky': { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' }, body: '' },
    }), wait: async () => {} });
    const r = await b.get('https://a.in/old');
    assert.deepStrictEqual([r.ok, r.url], [true, 'https://a.in/new']);
    assert.strictEqual((await b.get('https://a.in/sneaky')).reason, 'unsafe');
  });

  await test('"are you a robot?" pages are reported as blocked; one page a second per site', async () => {
    const waits = [];
    let t = 0;
    const b = createBrowser({
      transport: siteTransport({ 'cf.in': { status: 503, headers: { 'content-type': 'text/html' }, body: '<title>Just a moment...</title>' }, 'b.in': '<p>ok</p>', 'b.in/x': '<p>x</p>' }),
      wait: async (ms) => { waits.push(ms); t += ms; }, now: () => t,
    });
    assert.strictEqual((await b.get('https://cf.in/')).reason, 'blocked');
    await b.get('https://b.in/');
    await b.get('https://b.in/x');
    assert.ok(waits.length >= 2 && waits.every((w) => w <= 1000), JSON.stringify(waits));
  });

  await test('the reader finds phones, WhatsApp, emails, social links, schema.org data, GST and quality', () => {
    const home = reader.extract(HOME, 'http://loomworld.in/', 'Loom World');
    assert.deepStrictEqual(home.phones.map((p) => [p.value, p.kind]).sort(), [['+91 42224 96349', 'landline'], ['+91 98430 12345', 'mobile']]);
    assert.ok(!home.phones.some((p) => /99999|64100/.test(p.digits)), 'script text, pincodes and order numbers are not phones');
    assert.deepStrictEqual(home.whatsapp.map((p) => p.value), ['+91 98430 12345']);
    assert.deepStrictEqual(home.socials, { linkedin: 'https://www.linkedin.com/company/loom-world', facebook: 'https://www.facebook.com/loomworldcbe', instagram: 'https://www.instagram.com/loomworld' });
    assert.strictEqual(home.gst, '33ABCDE1234F1Z5');
    assert.strictEqual(home.address, '12 Big Bazaar Street, Coimbatore, 641001');
    assert.deepStrictEqual(home.rating, { value: 4.5, count: 64 });
    assert.deepStrictEqual(home.owners.map((o) => [o.name, o.role]), [['Meena Raghavan', 'Founder']], 'schema.org founder');
    assert.match(home.about, /cotton and silk fabrics/);
    const q = reader.qualityOf(HOME, 'http://loomworld.in/', 2026);
    assert.deepStrictEqual([q.https, q.mobile, q.year, q.weak], [false, false, 2019, true]);
    const contact = reader.extract(CONTACT, 'https://loomworld.in/contact', 'Loom World');
    assert.deepStrictEqual(contact.phones.map((p) => p.value).sort(), ['+91 42224 96349', '+91 94431 55555']);
    assert.deepStrictEqual(contact.emails.sort(), ['info@loomworld.in', 'sales@loomworld.in']);
    assert.ok(contact.emails.includes('sales@loomworld.in'), 'name [at] site [dot] in');
    assert.ok(contact.emails.includes('info@loomworld.in'));
    assert.ok(!contact.emails.some((e) => /2x\.png/.test(e)));
  });

  await test('hidden Cloudflare emails are decoded', () => {
    const hex = (email, key = 0x2a) => key.toString(16).padStart(2, '0') + [...email].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');
    const html = `<a href="/cdn-cgi/l/email-protection" data-cfemail="${hex('owner@loomworld.in')}">[email protected]</a>`;
    assert.deepStrictEqual(reader.extract(html, 'https://loomworld.in/', 'Loom World').emails, ['owner@loomworld.in']);
  });

  await test('the owner is found next to a role; headings and the business name are not people', () => {
    const owners = reader.ownersIn(reader.htmlToText(ABOUT), 'Loom World');
    assert.deepStrictEqual(owners.map((o) => [o.name, o.role]), [['Meena Raghavan', 'Proprietor'], ['Arun Raghavan', 'Managing Director']]);
    assert.ok(owners[0].proof.includes('Meena Raghavan'));
    assert.deepStrictEqual(reader.ownersIn('Founded by Mr. K. Senthil Kumar in 1985', 'X').map((o) => o.name), ['K. Senthil Kumar']);
    assert.deepStrictEqual(reader.ownersIn('Loom World, Partner\nOur Team - Director\nMessage From Chairman\nSaudamini Handlooms, Director\nKumaran Mills - Managing Director\nOwned by Beamer Food since 2019', 'Loom World'), [], 'business names are not people');
  });

  await test('the reader picks contact, about, team, branches and careers pages of the same site only', () => {
    const picked = reader.pickPages(reader.links(HOME, 'https://loomworld.in/'), 'https://loomworld.in/');
    assert.deepStrictEqual(picked, ['https://loomworld.in/contact', 'https://loomworld.in/about-us', 'https://loomworld.in/careers']);
  });

  await test('the AI helper is kept only with proof from the page', async () => {
    const pages = [{ url: 'https://x.in/about', text: 'We are a family business. The shop is run by Lakshmi Narayanan, our proprietor, since 1985. We sell school uniforms to schools across Tiruppur.' }];
    const llm = (answer) => ({ sendMessage: async () => ({ content: JSON.stringify(answer) }) });
    const good = await askAi({ llm: llm({ about: 'Sells school uniforms to schools in Tiruppur.', about_proof: 'We sell school uniforms to schools across Tiruppur.', owner_name: 'Lakshmi Narayanan', owner_role: 'Proprietor', owner_proof: 'The shop is run by Lakshmi Narayanan, our proprietor' }), business: 'X', pages });
    assert.deepStrictEqual([good.owner.name, good.owner.source, good.owner.ai, good.about.text], ['Lakshmi Narayanan', 'https://x.in/about', true, 'Sells school uniforms to schools in Tiruppur.']);
    const made = await askAi({ llm: llm({ about: 'A big textile exporter.', about_proof: 'We export textiles to 40 countries.', owner_name: 'Ravi Kumar', owner_role: 'CEO', owner_proof: 'Ravi Kumar is our CEO and founder' }), business: 'X', pages });
    assert.deepStrictEqual([made.owner, made.about], [null, null], 'made-up answers are thrown away');
  });

  await test('score: phone 35, owner 25, no or weak website 20, busy and well reviewed 20, with reasons', () => {
    const full = scoreLead({ phone: '+91 98430 12345', rating: 4.4, ratingCount: 210, facts: { owner: { name: 'Meena Raghavan', role: 'Proprietor' }, quality: { weak: true, https: false, mobile: true, year: 2019 } } }, 2026);
    assert.strictEqual(full.score, 100);
    assert.deepStrictEqual(full.reasons.map((r) => r.points), [35, 25, 20, 20]);
    assert.match(full.reasons[2].text, /not secure, last updated 2019/);
    assert.deepStrictEqual(scoreLead({ readStatus: 'no_site' }).score, 20);
    const none = scoreLead({ readStatus: 'blocked' });
    assert.deepStrictEqual([none.score, none.reasons.map((r) => r.text)], [0, ['No phone number yet', "Couldn't read the website"]]);
    assert.strictEqual(scoreLead({ phone: '1', facts: { quality: { weak: false } } }).score, 35);
  });

  await test("a business's own website is found by its name; directories and other names are skipped", async () => {
    const sp = { search: async () => [
      { title: 'Kovai Silks - Justdial', url: 'https://www.justdial.com/Coimbatore/Kovai-Silks' },
      { title: 'Silk sarees online', url: 'https://silkworld.com/' },
      { title: 'Kovai Silks | Sarees, Coimbatore', url: 'https://www.kovaisilks.com/about' },
    ] };
    assert.strictEqual(await agent.findWebsite({ searchProvider: sp, name: 'Kovai Silks', city: 'Coimbatore' }), 'https://www.kovaisilks.com');
    assert.strictEqual(await agent.findWebsite({ searchProvider: sp, name: 'Sri Textiles', city: 'Coimbatore' }), '', 'only generic words: no guess');
    assert.strictEqual(agent.belongsTo({ title: 'Mahaveer Garments', url: 'https://mahaveergarments.in/' }, 'Mahaveer Garments'), true);
  });

  await test('reading leads: facts, the missing phone and email filled in, a score, saved; one site read once a month', async () => {
    const saved = store.saveSearch(dataDir, 'u-asha', { what: 'textile shops', where: 'Coimbatore', found: 3 }, [
      { name: 'Loom World', website: 'http://loomworld.in', source: 'osm', city: 'Coimbatore' },
      { name: 'Kovai Silks', phone: '0422 2390000', source: 'osm', city: 'Coimbatore' },
      { name: 'Blocked Fabrics', website: 'https://blockedfabrics.in', source: 'web' },
    ]);
    const log = [];
    const transport = siteTransport({
      'loomworld.in': HOME, 'loomworld.in/contact': CONTACT, 'loomworld.in/about-us': ABOUT,
      'blockedfabrics.in': { status: 403, headers: { 'content-type': 'text/html' }, body: '<title>Attention Required! | Cloudflare</title>' },
    }, log);
    const sp = { search: async () => [] };
    const events = [];
    const run = () => agent.enrichLeads({
      dataDir, leads: store.leadsOf(dataDir, 'u-asha').filter((l) => l.searchId === saved.search.id),
      browser: createBrowser({ transport, wait: async () => {} }), searchProvider: sp,
      save: (id, patch) => store.updateLead(dataDir, 'u-asha', id, { ...patch, ownerId: 'evil', status: 'won' }),
      onLead: (l, done, total) => events.push([l.name, done, total]),
    });
    await run();
    assert.deepStrictEqual(events.map((e) => e[2]), [3, 3, 3]);
    const leads = store.leadsOf(dataDir, 'u-asha');
    const loom = leads.find((l) => l.name === 'Loom World');
    assert.deepStrictEqual([loom.readStatus, loom.phone, loom.email, loom.website], ['read', '+91 98430 12345', 'info@loomworld.in', 'http://loomworld.in']);
    assert.deepStrictEqual([loom.facts.owner.name, loom.facts.owner.role], ['Meena Raghavan', 'Founder']);
    assert.ok(loom.facts.people.some((p) => p.name === 'Arun Raghavan'));
    assert.strictEqual(loom.facts.whatsapp[0].value, '+91 98430 12345');
    assert.ok(loom.facts.phones.every((p) => p.source.startsWith('http://loomworld.in')), 'each fact keeps its page');
    assert.deepStrictEqual(loom.facts.pages, ['http://loomworld.in/', 'http://loomworld.in/contact', 'http://loomworld.in/about-us'], 'careers is missing (404), so not kept');
    assert.strictEqual(loom.score, 100, JSON.stringify(loom.reasons));
    assert.deepStrictEqual([loom.ownerId, loom.status], ['u-asha', 'new'], 'the agent cannot change the owner or the status');
    const kovai = leads.find((l) => l.name === 'Kovai Silks');
    assert.deepStrictEqual([kovai.readStatus, kovai.score], ['no_site', 55], 'phone 35 + no website 20');
    const blocked = leads.find((l) => l.name === 'Blocked Fabrics');
    assert.deepStrictEqual([blocked.readStatus, blocked.score], ['blocked', 0]);

    const before = log.length;
    for (const l of store.leadsOf(dataDir, 'u-asha')) store.updateLead(dataDir, 'u-asha', l.id, { readStatus: '' });
    await run();
    assert.ok(!log.slice(before).some((u) => u.includes('loomworld.in')), 'Loom World came from the 30-day site cache');
    assert.strictEqual(store.leadsOf(dataDir, 'u-asha').find((l) => l.name === 'Loom World').readStatus, 'read');
  });

  await test('reading stops when the person goes away', async () => {
    const saved = store.saveSearch(dataDir, 'u-ravi', { what: 'x', where: 'y' }, Array.from({ length: 6 }, (_, i) => ({ name: `Shop ${i}`, website: `https://shop${i}.in`, source: 'web' })));
    let n = 0;
    await agent.enrichLeads({
      dataDir, leads: saved.leads, browser: createBrowser({ transport: siteTransport({}), wait: async () => {} }),
      save: (id, patch) => store.updateLead(dataDir, 'u-ravi', id, patch), onLead: () => { n++; }, isStopped: () => n >= 2, concurrency: 1,
    });
    assert.strictEqual(n, 2);
  });

  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, LFA_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
})();
