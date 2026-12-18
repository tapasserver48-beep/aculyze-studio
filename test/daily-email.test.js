/**
 * Daily sales email (Phase 05.5 stage 2): node test/daily-email.test.js
 * Runs twice: with files, then with Postgres (pg-mem). Google is a local stand-in; no email leaves this computer.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

const PG = process.env.DE_TEST_PG === '1';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-email-'));
for (const k of ['AUTH_REDIRECT_BASE', 'INTEGRATIONS_REDIRECT_BASE', 'RENDER_EXTERNAL_URL', 'LMS_API_KEY', 'DATABASE_URL']) delete process.env[k];
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.GOOGLE_CLIENT_ID = 'cid'; process.env.GOOGLE_CLIENT_SECRET = 'secret-x';

const ist = (date, hm) => Date.parse(`${date}T${hm}:00+05:30`);
let clock = ist('2026-12-16', '12:00'); // a Wednesday
Date.now = () => clock;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`); } catch (e) { console.log(`  FAIL ${name}\n${e.stack}`); process.exitCode = 1; }
}

/* ---------- a stand-in for Google ---------- */
const G = { mode: 'ok', modes: {}, scope: 'https://www.googleapis.com/auth/gmail.send email openid', account: 'Reports.Acme@gmail.com', sent: [], calls: 0, refreshes: 0, code: null, delay: 0 };
function decodeMail(raw) {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const head = text.slice(0, text.indexOf('\r\n\r\n'));
  const parts = [...text.matchAll(/Content-Type: ([^;\r\n]+)[^\r\n]*\r\nContent-Transfer-Encoding: base64\r\n(?:Content-Disposition: ([^\r\n]+)\r\n)?\r\n([A-Za-z0-9+/=\r\n]+)/g)]
    .map((m) => ({ type: m[1], disposition: m[2] || '', body: Buffer.from(m[3], 'base64') }));
  return { text, head, to: /^To: <(.+)>$/m.exec(head)[1], subject: /^Subject: (.*)$/m.exec(head)[1].trim(), plain: parts[0].body.toString(), html: parts[1].body.toString(), file: parts[2] };
}
function startGoogle() {
  const app = express();
  app.use(express.json({ limit: '20mb' })); app.use(express.urlencoded({ extended: false }));
  app.post('/token', (req, res) => {
    if (req.body.grant_type === 'authorization_code') {
      G.code = req.body;
      return res.json({ access_token: 'at-1', refresh_token: 'rt-secret-1', expires_in: 3600, scope: G.scope });
    }
    G.refreshes += 1;
    if (G.mode === 'ended') return res.status(400).json({ error: 'invalid_grant' });
    if (G.mode === 'badclient') return res.status(401).json({ error: 'invalid_client' });
    if (G.mode === 'down') return res.status(503).send('x');
    return res.json({ access_token: `at-${G.refreshes + 1}`, expires_in: 3600 });
  });
  app.get('/oauth2/v3/userinfo', (_req, res) => res.json({ email: G.account }));
  app.post('/gmail/v1/users/me/messages/send', async (req, res) => {
    G.calls += 1;
    const mail = decodeMail(req.body.raw);
    const mode = G.modes[mail.to] || G.mode;
    if (G.delay) await new Promise((r) => setTimeout(r, G.delay));
    if (mode === '401once') { G.modes[mail.to] = 'ok'; return res.status(401).json({}); }
    if (mode === 'limit') return res.status(429).json({ error: {} });
    if (mode === 'refuse') return res.status(400).json({ error: {} });
    if (mode === 'disabled') return res.status(403).json({ error: { message: 'Gmail API has not been used in project 1' } });
    if (mode === '500') return res.status(500).json({});
    G.sent.push(mail);
    if (mode === 'cut') return req.socket.destroy(); // accepted, but the answer never arrives
    return res.json({ id: 'm1' });
  });
  return new Promise((resolve) => { const s = http.createServer(app).listen(0, () => resolve(s)); });
}

(async () => {
  if (PG) {
    const { newDb } = require('pg-mem');
    const pgPath = require.resolve('pg');
    require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: newDb().adapters.createPg() };
    await require('../src/db/pg').init('postgres://test@localhost/test');
    await require('../src/employees/store').ensureSchema();
    await require('../src/db/docstore').init(dataDir);
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);
  const google = await startGoogle();
  const gBase = `http://127.0.0.1:${google.address().port}`;
  Object.assign(process.env, { GOOGLE_AUTH_URL: `${gBase}/auth`, GOOGLE_TOKEN_URL: `${gBase}/token`, GOOGLE_API_BASE: gBase });

  const authStore = require('../src/auth/store');
  const docstore = require('../src/db/docstore');
  const inbox = require('../src/inbox/store');
  const store = require('../src/salesHealth/store');
  const service = require('../src/salesHealth/service');
  const daily = require('../src/salesHealth/dailyEmail');
  const gmail = require('../src/salesHealth/reportMail');
  const { createSalesHealthRouter, reportMailCallback } = require('../src/salesHealth/routes');
  await store.ensureSchema();
  await require('../src/employees/store').initializeEmployee(dataDir, 'AI-EXEC-001');

  const mk = (name, role, extra = {}) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role, ...extra });
  const admin = await mk('Ada', 'founder'); // the first account of a Studio; counts as an admin everywhere
  const boss = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');
  await store.savePeople(dataDir, [
    { id: 1, name: 'Asha LMS', email: 'asha@x.test', role: 'employee', manager_id: 3 },
    { id: 2, name: 'Ravi LMS', email: 'ravi@x.test', role: 'employee' },
    { id: 3, name: 'Maya LMS', email: 'maya@x.test', role: 'manager' },
  ], [{ employee_id: 1, pending: 2, due_today: 0, overdue: 1 }]);
  await store.setLink(dataDir, boss.id, '3', admin.id);
  const day = (id, date, calls) => ({ employee_id: id, date, calls, calls_connected: 1, follow_ups_completed: 0, follow_ups_on_time: 0, appointments: 0, demos: 0, leads: 0, proposals: 0, sales: 0, sales_value: 0 });
  await store.saveDays(dataDir, '2026-12-01', '2026-12-31', ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21'].flatMap((d) => [day(1, d, 12), day(2, d, 25)]));

  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => { const u = (await authStore.listUsers(dataDir)).find((x) => x.id === req.get('X-Test-User')); if (u) { req.user = u; req.authUid = u.id; } next(); });
  app.use('/api/sales-health', createSalesHealthRouter({ dataDir }));
  app.get('/api/integrations/reportmail/callback', reportMailCallback({ dataDir }));
  const server = app.listen(0);
  const B = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, as, body) => {
    const r = await fetch(`${B}/api/sales-health/admin/daily-email${url}`, { method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const back = async (as, q) => (await fetch(`${B}/api/integrations/reportmail/callback?${new URLSearchParams(q)}`, { redirect: 'manual', headers: as ? { 'X-Test-User': as.id } : {} })).headers.get('location');
  const begin = async () => new URL((await call('POST', '/connect', admin)).body.url);
  const connect = async () => back(admin, { code: 'c1', state: (await begin()).searchParams.get('state') });
  const posts = async (user) => {
    const agent = await require('../src/executive/service').executiveAgent(dataDir);
    return (await inbox.listMessages(dataDir, `usr-${user.id}`, agent.id, 0)).messages.map((m) => m.body);
  };
  /** Messages that came after `before`, whatever their time: the test clock also goes back. */
  const newer = async (user, before) => { const old = before.slice(); return (await posts(user)).filter((x) => { const i = old.indexOf(x); if (i < 0) return true; old.splice(i, 1); return false; }); };
  let syncs = 0;
  const syncNow = async () => { syncs += 1; store.patchStatus(dataDir, { lastSuccessAt: clock }); return { ok: true }; };
  const at = (date, hm) => { clock = ist(date, hm); return daily.run(dataDir, clock, { syncNow }); };
  const rows = async (date) => (await store.listMail(dataDir, date)).filter((r) => r.date === date && !/^(#|test:)/.test(r.key));
  const states = async (date) => Object.fromEntries((await rows(date)).map((r) => [r.email, r.status]));
  const clean = async (o = {}) => { // a fresh evening: on since the day before, nothing sent
    await store.pruneMail(dataDir, '2099-01-01');
    Object.assign(G, { mode: 'ok', modes: {}, sent: [], calls: 0, delay: 0 });
    store.saveDailyEmail(dataDir, { on: false, time: '19:30', extra: [] });
    store.saveDailyEmail(dataDir, { on: true, time: '19:30', extra: ['boss@head.test'], ...o }, ist('2026-12-15', '23:00'));
  };
  const settings = { time: '19:30', extra: ['boss@head.test'] };

  console.log('connecting');
  await test('only admins; on needs an account', async () => {
    for (const [m, u] of [['POST', '/connect'], ['DELETE', '/connect'], ['POST', '/test']]) {
      assert.strictEqual((await call(m, u, boss)).status, 403, u);
      assert.strictEqual((await call(m, u, null)).status, 401, u);
    }
    const r = await call('PUT', '', admin, { ...settings, on: true });
    assert.deepStrictEqual([r.status, r.body.error], [409, 'Connect a Gmail account before you turn the email on.']);
    assert.strictEqual((await call('GET', '', admin)).body.on, false);
  });
  await test('asks Google only to send, never to read, and not for older permissions', async () => {
    const u = await begin();
    assert.strictEqual(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.send email');
    assert.strictEqual(u.searchParams.get('include_granted_scopes'), null);
    assert.strictEqual(u.searchParams.get('access_type'), 'offline');
    assert.ok(u.searchParams.get('redirect_uri').endsWith('/api/integrations/reportmail/callback'));
  });
  await test('a wrong, used, old or stolen link back does not connect', async () => {
    const state = (await begin()).searchParams.get('state');
    assert.strictEqual(await back(admin, { code: 'c', state: 'wrong' }), '/?reportmail=failed');
    assert.strictEqual(await back(null, { code: 'c', state }), '/?reportmail=not_admin');
    assert.strictEqual(await back(boss, { code: 'c', state }), '/?reportmail=not_admin');
    const second = await mk('Otto', 'admin');
    assert.strictEqual(await back(second, { code: 'c', state }), '/?reportmail=failed');
    await authStore.deleteUser(dataDir, second.id);
    assert.strictEqual(await back(admin, { error: 'access_denied', state }), '/?reportmail=denied');
    assert.strictEqual(await back(admin, { code: 'c', state }), '/?reportmail=failed', 'used');
    const old = (await begin()).searchParams.get('state');
    clock += 16 * 60000;
    assert.strictEqual(await back(admin, { code: 'c', state: old }), '/?reportmail=failed');
    clock -= 16 * 60000;
    assert.strictEqual(gmail.connection(dataDir).connected, false);
  });
  await test('without the send permission it is refused', async () => {
    const was = G.scope; G.scope = 'email openid';
    assert.strictEqual(await connect(), '/?reportmail=noscope');
    G.scope = was;
    assert.strictEqual(gmail.connection(dataDir).connected, false);
  });
  await test('connected: the key is encrypted and never in an answer', async () => {
    const u = await begin();
    assert.strictEqual(await back(admin, { code: 'c9', state: u.searchParams.get('state') }), '/?reportmail=connected');
    assert.strictEqual(require('crypto').createHash('sha256').update(G.code.code_verifier).digest('base64url'), u.searchParams.get('code_challenge'));
    assert.strictEqual(G.code.redirect_uri, u.searchParams.get('redirect_uri'));
    const { body } = await call('GET', '', admin);
    assert.strictEqual(body.gmail.account, 'reports.acme@gmail.com');
    assert.ok(!/rt-secret|secret-x|at-1|refresh/.test(JSON.stringify(body)));
    const saved = JSON.stringify(docstore.readJson(dataDir, path.join(dataDir, 'sales-health', 'report-gmail.json'), null));
    assert.ok(saved && !saved.includes('rt-secret'));
  });

  console.log('test email');
  await test('the test goes only to the admin who asks, with the Excel file', async () => {
    G.sent = [];
    const r = await call('POST', '/test', admin);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(G.sent.length, 1);
    const m = G.sent[0];
    assert.strictEqual(m.to, 'ada@x.test');
    assert.match(m.subject, /^Test: Sales report, Wed 16 Dec: 37 calls, \d+% of target$/);
    assert.ok(m.head.includes('From: Aculyze Studio <reports.acme@gmail.com>') && !/^(Cc|Bcc):/mi.test(m.head));
    assert.ok(m.plain.includes('Ravi LMS') && m.html.startsWith('<!doctype html>'));
    assert.match(m.file.disposition, /filename="sales-report_2026-12-16\.xlsx"/);
    const zip = await require('jszip').loadAsync(m.file.body);
    assert.ok((await zip.file('xl/worksheets/sheet1.xml').async('string')).includes('Asha LMS'));
    assert.ok(Math.max(...m.text.split('\r\n').map((l) => l.length)) <= 200, 'short lines');
    assert.deepStrictEqual(r.body.log[0].rows.map((x) => [x.kind, x.status]), [['test', 'sent']]);
  });
  await test('a test that fails says why, and the page shows the problem until it works again', async () => {
    G.mode = 'disabled';
    const r = await call('POST', '/test', admin);
    assert.deepStrictEqual([r.status, r.body.error], [502, 'The Gmail API is switched off in the Google Cloud project.']);
    assert.strictEqual((await call('GET', '', admin)).body.gmail.problem.kind, 'setup');
    G.mode = 'ok';
    assert.strictEqual((await call('POST', '/test', admin)).body.gmail.problem, null);
  });

  console.log('the evening');
  await test('off: nothing. On: at 19:30, once, each their own report', async () => {
    await clean({ on: false });
    assert.deepStrictEqual(await at('2026-12-16', '19:31'), []);
    await clean(); syncs = 0;
    assert.deepStrictEqual(await at('2026-12-16', '19:29'), []);
    assert.strictEqual(await daily.nextDate(dataDir, clock), '2026-12-16');
    await at('2026-12-16', '19:30');
    assert.strictEqual(syncs, 1, 'reads the LMS first');
    assert.deepStrictEqual(G.sent.map((m) => m.to).sort(), ['ada@x.test', 'boss@head.test', 'maya@x.test']);
    const of = (to) => G.sent.find((m) => m.to === to);
    for (const part of [of('maya@x.test').plain, of('maya@x.test').html]) assert.ok(part.includes('Asha LMS') && !part.includes('Ravi LMS'));
    const sheet = await (await require('jszip').loadAsync(of('maya@x.test').file.body)).file('xl/worksheets/sheet1.xml').async('string');
    assert.ok(!sheet.includes('Ravi LMS'));
    assert.ok(of('boss@head.test').plain.includes('Ravi LMS'));
    for (const m of G.sent) assert.ok(G.sent.every((o) => o === m || !m.text.includes(o.to) && !m.plain.includes(o.to) && !m.html.includes(o.to)), 'no other address');
    for (const hm of ['19:31', '20:00', '21:29', '21:45', '23:59']) await at('2026-12-16', hm);
    assert.strictEqual(G.sent.length, 3);
    assert.strictEqual(await daily.nextDate(dataDir, clock), '2026-12-17');
    await at('2026-12-17', '00:01');
    assert.deepStrictEqual((await posts(admin)).filter((x) => x.startsWith('📧')), [], 'no complaint after a good day');
  });
  await test('two servers at the same moment send each email once', async () => {
    await clean(); G.delay = 20;
    clock = ist('2026-12-16', '19:30');
    await Promise.all([1, 2, 3].map(() => daily.run(dataDir, clock, { syncNow })));
    assert.strictEqual(G.sent.length, 3);
  });
  await test('days off: none on Sunday or a holiday; the next evening is the right one', async () => {
    await clean();
    assert.deepStrictEqual(await at('2026-12-20', '19:30'), []);
    await store.saveHoliday(dataDir, { date: '2026-12-17', name: 'Founders day' }, admin.id);
    assert.deepStrictEqual(await at('2026-12-17', '19:30'), []);
    clock = ist('2026-12-16', '22:00');
    assert.strictEqual(await daily.nextDate(dataDir, clock), '2026-12-18');
    await at('2026-12-18', '09:00');
    assert.deepStrictEqual((await store.listMail(dataDir, '2026-12-17')).filter((r) => r.date === '2026-12-17'), [], 'a holiday is not "missed"');
    await store.removeHoliday(dataDir, '2026-12-17');
  });
  await test('turned on, or moved to an earlier time, after that time: starts the next workday', async () => {
    await clean({ on: false });
    clock = ist('2026-12-16', '20:00');
    store.saveDailyEmail(dataDir, { ...settings, on: true });
    await at('2026-12-16', '20:01');
    await at('2026-12-16', '22:00');
    assert.strictEqual(G.calls, 0);
    assert.strictEqual(await daily.nextDate(dataDir, clock), '2026-12-17');
    await at('2026-12-17', '09:00');
    assert.deepStrictEqual(await store.listMail(dataDir, '2026-12-16'), [], 'not "missed" either');
    await clean();
    clock = ist('2026-12-16', '18:30');
    store.saveDailyEmail(dataDir, { ...settings, on: true, time: '18:00' });
    await at('2026-12-16', '18:31');
    assert.strictEqual(G.calls, 0);
  });
  await test('server down: up to 2 hours late, then marked as missed and admins told once', async () => {
    await clean();
    await at('2026-12-16', '21:20');
    assert.strictEqual(G.sent.length, 3);
    await clean();
    const before = await posts(admin);
    await at('2026-12-16', '21:31'); await at('2026-12-16', '21:32'); await at('2026-12-17', '08:00');
    assert.strictEqual(G.sent.length, 0);
    assert.deepStrictEqual((await store.listMail(dataDir, '2026-12-16')).map((r) => [r.key, r.status]), [['#day', 'missed'], ['#notice', 'sent']]);
    const told = await newer(admin, before);
    assert.strictEqual(told.length, 1);
    assert.match(told[0], /Wed,? 16 Dec was not sent/);
    await clean();
    await daily.run(dataDir, clock = ist('2026-12-18', '08:00'), { syncNow }); // down all evening and night
    assert.strictEqual((await store.listMail(dataDir, '2026-12-17')).find((r) => r.key === '#day')?.status, 'missed');
  });
  await test('an employee or a manager without a team gets nothing; nobody at all is noted, not "missed"', async () => {
    await clean();
    await at('2026-12-16', '19:30');
    assert.ok(!G.sent.some((m) => m.to === 'asha@x.test'));
    await clean();
    for (const id of ['1', '2']) await store.setIncluded(dataDir, id, false);
    await at('2026-12-16', '19:30');
    assert.strictEqual(G.sent.length, 0);
    assert.deepStrictEqual((await store.listMail(dataDir, '2026-12-16')).map((r) => r.status), ['nobody']);
    for (const id of ['1', '2']) await store.setIncluded(dataDir, id, true);
  });
  await test('someone who became a manager gets one email, not also as an extra address', async () => {
    await clean({ extra: ['boss@head.test', 'maya@x.test'] });
    await at('2026-12-16', '19:30');
    assert.strictEqual(G.sent.filter((m) => m.to === 'maya@x.test').length, 1);
  });

  console.log('when Gmail does not work');
  await test('connection ended: Inbox copies with their own team only, one message to admins', async () => {
    await clean(); G.mode = 'ended'; await connect();
    gmail.connection(dataDir);
    const [a0, b0] = [await posts(admin), await posts(boss)];
    await at('2026-12-16', '19:30'); await at('2026-12-16', '19:31'); await at('2026-12-16', '22:00'); await at('2026-12-17', '00:05');
    assert.strictEqual(G.calls, 0);
    assert.deepStrictEqual(await states('2026-12-16'), { 'ada@x.test': 'failed', 'boss@head.test': 'failed', 'maya@x.test': 'failed' });
    assert.deepStrictEqual((await rows('2026-12-16')).map((r) => r.inbox), [false, true, true]);
    const mine = await newer(boss, b0);
    assert.strictEqual(mine.length, 1);
    assert.ok(mine[0].includes('Asha LMS') && !mine[0].includes('Ravi LMS') && mine[0].length < 4000);
    const theirs = await newer(admin, a0);
    assert.strictEqual(theirs.length, 2, 'a copy and one notice');
    const note = theirs.find((x) => x.includes('To fix it'));
    assert.ok(note.includes('Google ended the connection') && note.includes('boss@head.test'));
    assert.strictEqual((await call('GET', '', admin)).body.gmail.problem.kind, 'reauth');
    G.mode = 'ok';
    assert.strictEqual(await connect(), '/?reportmail=connected');
    assert.strictEqual((await call('GET', '', admin)).body.gmail.problem, null);
  });
  await test('a limit is tried 3 times, 5 minutes apart; the others still get theirs', async () => {
    await clean(); G.modes['maya@x.test'] = 'limit';
    await at('2026-12-16', '19:30');
    assert.deepStrictEqual(await states('2026-12-16'), { 'ada@x.test': 'sent', 'boss@head.test': 'sent', 'maya@x.test': 'waiting' });
    await at('2026-12-16', '19:31');
    assert.strictEqual(G.calls, 3, 'not yet');
    await at('2026-12-16', '19:35'); await at('2026-12-16', '19:40'); await at('2026-12-16', '19:50');
    assert.strictEqual(G.calls, 5);
    assert.strictEqual((await states('2026-12-16'))['maya@x.test'], 'failed');
    await clean(); G.modes['maya@x.test'] = 'limit';
    await at('2026-12-16', '19:30'); G.modes = {}; await at('2026-12-16', '19:36');
    assert.strictEqual((await states('2026-12-16'))['maya@x.test'], 'sent');
  });
  await test('not certain (broken off, or an error from Gmail): never sent again, Inbox copy instead', async () => {
    for (const mode of ['cut', '500']) {
      await clean(); G.modes['maya@x.test'] = mode;
      const b0 = (await posts(boss)).length;
      await at('2026-12-16', '19:30'); await at('2026-12-16', '19:40'); await at('2026-12-16', '20:40');
      assert.strictEqual(G.calls, 3, mode);
      assert.strictEqual((await states('2026-12-16'))['maya@x.test'], 'unclear');
      assert.strictEqual((await posts(boss)).length, b0 + 1);
    }
  });
  await test('stopped in the middle of sending: the one in doubt is not repeated, the rest is sent', async () => {
    await clean();
    clock = ist('2026-12-16', '19:30');
    for (const [key, email] of [[`user:${admin.id}`, 'ada@x.test'], [`user:${boss.id}`, 'maya@x.test']]) await store.addMail(dataDir, { date: '2026-12-16', key, email, status: 'waiting', next_at: clock });
    assert.ok(await store.claimMail(dataDir, '2026-12-16', `user:${boss.id}`, { now: clock, stuckMs: 300000 }));
    await at('2026-12-16', '19:32');
    assert.deepStrictEqual(await states('2026-12-16'), { 'ada@x.test': 'sent', 'maya@x.test': 'sending' }, 'another server may still be busy');
    await at('2026-12-16', '19:36');
    assert.deepStrictEqual([await states('2026-12-16'), G.sent.length], [{ 'ada@x.test': 'sent', 'maya@x.test': 'unclear' }, 1]);
  });
  await test('refused address: not repeated; a short-lived key that just ended is renewed', async () => {
    await clean(); G.modes = { 'boss@head.test': 'refuse', 'ada@x.test': '401once' };
    await at('2026-12-16', '19:30'); await at('2026-12-16', '19:40');
    assert.deepStrictEqual(await states('2026-12-16'), { 'ada@x.test': 'sent', 'boss@head.test': 'failed', 'maya@x.test': 'sent' });
    assert.strictEqual(G.calls, 4);
  });
  await test('Google down: waits, and what is left after 2 hours becomes an Inbox copy', async () => {
    await clean(); await connect(); G.mode = 'down'; // connecting forgets the short-lived key
    await at('2026-12-16', '21:28');
    assert.ok((await rows('2026-12-16')).every((r) => r.status === 'waiting'));
    const b0 = (await posts(boss)).length;
    await at('2026-12-16', '21:31');
    assert.ok((await rows('2026-12-16')).every((r) => r.status === 'failed'));
    assert.strictEqual((await posts(boss)).length, b0 + 1);
  });

  console.log('turning off');
  console.log('morning plan email (morning plan stage 3)');
  const morningMail = require('../src/salesHealth/morningMail');
  const morning = async (date, hm) => { clock = ist(date, hm); store.patchStatus(dataDir, { lastSuccessAt: clock }); const k = await service.runAlerts(dataDir, clock); return { alerts: k, mails: await morningMail.run(dataDir, clock) }; };
  await test('morning plans also go by email, once each; the evening email does not count them', async () => {
    await clean();
    await store.setLink(dataDir, asha.id, '1', admin.id);
    const first = await morning('2026-12-17', '09:31');
    assert.ok(first.alerts.includes(`morning:${asha.id}`), first.alerts.join());
    assert.deepStrictEqual(first.mails, [`am:${asha.id}`]);
    const m = G.sent.find((x) => x.to === 'asha@x.test');
    assert.strictEqual(m.subject, 'Your plan for Thu 17 Dec');
    assert.match(m.plain, /Good morning, Asha\. Your plan for Thu 17 Dec/);
    assert.ok(!m.plain.includes('**'), 'no markdown stars in the text part');
    assert.match(m.html, /<strong>Follow-ups:<\/strong> 1 overdue \(do these first\), 2 open in total/);
    assert.match(m.html, /<li[^>]*>📞 <strong>Calls:<\/strong> target \d+ today<\/li>/);
    assert.ok(m.html.includes('Open the Studio'));
    assert.deepStrictEqual((await morning('2026-12-17', '09:40')).mails, [], 'once a day');
    assert.strictEqual(G.sent.filter((x) => x.to === 'asha@x.test').length, 1);

    const team = await morning('2026-12-17', '09:46');
    assert.deepStrictEqual(team.mails.sort(), [`amt:${admin.id}`, `amt:${boss.id}`].sort());
    const toBoss = G.sent.find((x) => x.to === 'maya@x.test');
    assert.strictEqual(toBoss.subject, 'Team plan for Thu 17 Dec');
    assert.match(toBoss.plain, /your team, 1 person/);
    assert.match(G.sent.find((x) => x.to === 'ada@x.test').plain, /whole company, 2 people/);

    const sentBefore = G.sent.length;
    await at('2026-12-17', '19:31');
    const evening = (await store.listMail(dataDir, '2026-12-17')).filter((r) => !morningMail.isMorning(r.key) && !r.key.startsWith('#'));
    assert.ok(evening.some((r) => r.key === `user:${boss.id}` && r.status === 'sent'), 'the evening email still goes out, though morning rows exist that day');
    assert.ok(G.sent.slice(sentBefore).every((x) => /^Sales report/.test(x.subject)), 'no morning email sent again in the evening');
    assert.ok((await daily.log(dataDir, clock)).every((d) => d.rows.every((r) => !/^am/.test(r.kind))), 'not in the evening log');
  });
  await test('morning email: a Gmail limit is tried 3 times, 5 minutes apart, then admins are told once', async () => {
    await clean();
    G.modes['asha@x.test'] = 'limit';
    const before = await posts(admin);
    await morning('2026-12-18', '09:31');
    const key = `am:${asha.id}`;
    const row = async () => (await store.listMail(dataDir, '2026-12-18')).find((r) => r.key === key);
    assert.deepStrictEqual([(await row()).status, (await row()).tries], ['waiting', 1]);
    assert.deepStrictEqual((await morning('2026-12-18', '09:33')).mails, [], 'not before 5 minutes');
    await morning('2026-12-18', '09:37');
    await morning('2026-12-18', '09:43');
    assert.deepStrictEqual([(await row()).status, (await row()).tries], ['failed', 3]);
    await morning('2026-12-18', '09:50');
    const told = (await newer(admin, before)).filter((x) => x.includes('morning plan email'));
    assert.strictEqual(told.length, 1, JSON.stringify(told));
    assert.match(told[0], /The plans are in each person's Inbox/);
    assert.ok(told[0].includes('asha@x.test'));
  });
  await test('morning email: stopped while sending is never sent again', async () => {
    await clean();
    await morning('2026-12-21', '09:31');
    const key = `am:${asha.id}`;
    // A row someone else took and never finished (a restart in the middle of sending).
    await store.addMail(dataDir, { date: '2026-12-21', key: `am:${boss.id}`, name: 'Maya', email: 'maya@x.test', status: 'sending', tries: 1 });
    await store.setMail(dataDir, '2026-12-21', `am:${boss.id}`, { updated_at: ist('2026-12-21', '09:00') });
    const calls = G.calls;
    await morning('2026-12-21', '09:40');
    assert.strictEqual((await store.listMail(dataDir, '2026-12-21')).find((r) => r.key === `am:${boss.id}`).status, 'unclear');
    assert.strictEqual(G.calls, calls, 'nothing re-sent');
    assert.strictEqual((await store.listMail(dataDir, '2026-12-21')).find((r) => r.key === key).status, 'sent');
  });
  await test('off stops what waits; disconnecting turns it off and forgets the key', async () => {
    await clean(); G.modes['maya@x.test'] = 'limit';
    await at('2026-12-16', '19:30');
    const r = await call('PUT', '', admin, { ...settings, on: false });
    assert.deepStrictEqual([r.body.on, r.body.next], [false, null]);
    assert.strictEqual((await states('2026-12-16'))['maya@x.test'], 'off');
    const on = await call('PUT', '', admin, { ...settings, on: true });
    assert.strictEqual(on.body.on, true);
    const calls = G.calls;
    await at('2026-12-16', '19:45');
    assert.strictEqual(G.calls, calls);
    const d = await call('DELETE', '/connect', admin);
    assert.deepStrictEqual([d.body.on, d.body.gmail.connected], [false, false]);
    assert.strictEqual(docstore.readJson(dataDir, path.join(dataDir, 'sales-health', 'report-gmail.json'), null), null);
  });
  await test('header tricks are refused; a subject with other letters is encoded', async () => {
    assert.strictEqual(await connect(), '/?reportmail=connected');
    G.calls = 0;
    for (const to of ['a@b.test\r\nBcc: c@d.test', 'a@b.test, c@d.test', '<a@b.test>', '']) await assert.rejects(gmail.send(dataDir, { to, subject: 's', text: 't', html: 'h', attachment: { name: 'a.xlsx', file: Buffer.from('x') } }), (e) => e.kind === 'refused');
    assert.strictEqual(G.calls, 0);
    const raw = gmail.buildMessage({ from: 'a@b.test', to: 'c@d.test', subject: `Größe ${'é'.repeat(60)}\r\nBcc: x@y.test`, text: 't', html: 'h', attachment: { name: 'a.xlsx', file: Buffer.from('x') } });
    const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
    assert.ok(/^[\x00-\x7f]*$/.test(head) && !/^Bcc:/m.test(head) && head.split('\r\n').every((l) => l.length <= 998));
  });
  await test('morning plans without a Gmail account: still in the Inbox, admins told once a day', async () => {
    await clean();
    await gmail.disconnect(dataDir);
    assert.strictEqual(gmail.connection(dataDir).connected, false);
    const before = await posts(admin);
    const r = await morning('2026-12-22', '09:31');
    assert.ok(r.alerts.includes(`morning:${asha.id}`));
    assert.deepStrictEqual(r.mails, []);
    assert.ok((await posts(asha)).some((x) => x.includes('Good morning, Asha')), 'the plan is in the Inbox');
    await morning('2026-12-22', '09:46');
    const told = (await newer(admin, before)).filter((x) => x.includes('went to the Inbox, but not by email'));
    assert.strictEqual(told.length, 1, 'once that day, not again for the team plans');
  });
  await test('rows older than 14 days are removed', async () => {
    await clean();
    await store.addMail(dataDir, { date: '2026-12-01', key: 'user:x', status: 'sent' });
    await store.addMail(dataDir, { date: '2026-12-10', key: 'user:x', status: 'sent' });
    await at('2026-12-22', '08:00');
    assert.deepStrictEqual([...new Set((await store.listMail(dataDir, '2026-01-01')).map((r) => r.date))].filter((d) => d < '2026-12-20'), ['2026-12-10']);
  });
  assert.ok(asha && service);

  server.close(); google.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, DE_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
