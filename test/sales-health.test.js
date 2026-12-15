/**
 * Sales Health (Phase 05.3). Runs twice: JSON files, then Postgres (pg-mem).
 *   - score maths: pace, weights, caps, re-weighting, ranks, when no score is shown
 *   - sync against a mock LMS: backfill, stale rows, errors, emails never cached to disk
 *   - who sees what: employee, unlinked, manager, admin
 *   - targets, links, settings
 *   - alerts: right person, once a day, never from old numbers
 *
 *   node test/sales-health.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

const PG = process.env.SH_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.LMS_API_KEY;
delete process.env.ACULYZE_LMS_BASE_URL;
delete process.env.APP_TIMEZONE;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-health-'));
process.env.ACULYZE_DATA_DIR = dataDir;

// Wednesday 16 Dec 2026, 15:30 in India. A fixed clock keeps paces exact.
const ist = (date, hm) => Date.parse(`${date}T${hm}:00+05:30`);
let clock = ist('2026-12-16', '15:30');
Date.now = () => clock;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const score = require('../src/salesHealth/score');
const SETTINGS = { workdays: [1, 2, 3, 4, 5, 6], dayStart: '09:30', dayEnd: '18:30' };
const ZERO = score.sumDays([]);
const T = { calls_day: 30, connected_day: 12, appointments_month: 15, proposals_month: 8, sales_value_month: 0 };

async function scoreTests() {
  console.log('score');
  const ctx = { today: '2026-12-16', hm: '14:00', settings: SETTINGS };
  await test('periods, including across a year end', () => {
    assert.deepStrictEqual(score.periodRange('month', '2026-12-16'), { key: 'month', from: '2026-12-01', to: '2026-12-16' });
    assert.deepStrictEqual(score.periodRange('last_month', '2027-01-05'), { key: 'last_month', from: '2026-12-01', to: '2026-12-31' });
    assert.strictEqual(score.monthEnd('2028-02-03'), '2028-02-29');
  });
  await test('pace: Sundays off, today counts by the hour', () => {
    const p = score.pace('2026-12-01', '2026-12-16', ctx);
    assert.strictEqual(p.elapsed, 13.5); // 13 full workdays + half of today
    assert.ok(Math.abs(p.monthShare - 13.5 / 27) < 1e-9);
    assert.strictEqual(score.pace('2026-12-13', '2026-12-13', ctx).elapsed, 0);
  });
  const month = score.periodRange('month', '2026-12-16');
  await test('exactly on pace scores 100; more than that does not go higher', () => {
    const totals = { ...ZERO, calls: 4000, calls_connected: 162, appointments: 8, proposals: 4, follow_ups_completed: 5, follow_ups_on_time: 5 };
    const e = score.evaluate({ totals, targets: T, period: month, ctx });
    assert.strictEqual(e.score, 100);
    assert.strictEqual(e.status, 'on_track');
  });
  await test('many calls cannot hide missed follow-ups', () => {
    const totals = { ...ZERO, calls: 4000, calls_connected: 4000, appointments: 99, proposals: 99, follow_ups_completed: 1, follow_ups_on_time: 0 };
    const e = score.evaluate({ totals, targets: T, overdue: 9, period: month, ctx });
    // activity 40 + results 20 of 90 counted points (sales value is not counted)
    assert.strictEqual(e.score, Math.round((60 / 90) * 100));
    assert.strictEqual(e.parts.find((p) => p.key === 'discipline').score, 0);
  });
  await test('overdue now does not count against last month', () => {
    const totals = { ...ZERO, follow_ups_completed: 2, follow_ups_on_time: 2 };
    const e = score.evaluate({ totals, targets: T, overdue: 9, period: score.periodRange('last_month', '2026-12-16'), ctx });
    assert.strictEqual(e.parts.find((p) => p.key === 'discipline').score, 100);
  });
  await test('no score: today, too early, team idle, nothing to measure', () => {
    const e = (o) => score.evaluate({ totals: ZERO, targets: T, period: month, ctx, ...o });
    assert.strictEqual(e({ period: score.periodRange('today', '2026-12-16') }).reason, 'today');
    assert.strictEqual(e({ period: score.periodRange('month', '2026-12-01'), ctx: { ...ctx, today: '2026-12-01' } }).reason, 'too_early');
    assert.strictEqual(e({ idle: true }).reason, 'idle');
    assert.strictEqual(e({ targets: Object.fromEntries(Object.keys(T).map((k) => [k, 0])) }).reason, 'no_targets');
    assert.strictEqual(e({}).score, 0);
  });
  await test('ranks: ties share a place, no score goes last', () => {
    const r = score.rank([{ name: 'A', s: 70 }, { name: 'B', s: null }, { name: 'C', s: 90 }, { name: 'D', s: 70 }, { name: 'E', s: 10 }], (x) => x.s);
    assert.deepStrictEqual(r.map((x) => [x.name, x.rank]), [['C', 1], ['A', 2], ['D', 2], ['E', 4], ['B', null]]);
  });
  await test('tips name the gap in plain numbers', () => {
    const totals = { ...ZERO, calls: 135, calls_connected: 20, appointments: 2, proposals: 8 };
    const e = score.evaluate({ totals, targets: T, period: month, ctx });
    const t = score.tips({ evaluation: e, totals, person: { overdue: 1, due_today: 0 }, targets: T, period: month, ctx });
    assert.deepStrictEqual(t, [
      '1 follow-up is overdue. Clear it first.',
      'You average 10 calls a workday. The target is 30.',
      "13 more appointments to reach this month's target, with 14 workdays left.",
    ]);
  });
}

/* ---------- mock LMS ---------- */
const mock = { mode: 'ok', hits: [], days: [], employees: [], followUps: [], goodKey: 'good-key' };
function startMock() {
  const app = express();
  app.get('/api/v1/activity/daily', (req, res) => {
    mock.hits.push({ ...req.query, key: String(req.get('authorization')).slice(7) });
    const err = (s, m) => res.status(s).json({ success: false, error: { message: m } });
    if (mock.mode === '404') return err(404, 'Not found');
    if (mock.mode === '403') return err(403, 'Forbidden');
    if (mock.mode === '500') return err(500, 'Oops');
    if (String(req.get('authorization')) !== `Bearer ${mock.goodKey}`) return err(401, 'Bad key');
    const { date_from: f, date_to: t } = req.query;
    res.json({
      success: true,
      data: {
        timezone: 'Asia/Kolkata', currency: 'INR', period: { from: f, to: t },
        employees: mock.mode === 'empty' ? [] : mock.employees,
        days: mock.days.filter((d) => d.date >= f && d.date <= t),
        follow_ups_now: mock.followUps,
      },
    });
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
  } else {
    await scoreTests();
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);

  const authStore = require('../src/auth/store');
  const inbox = require('../src/inbox/store');
  const store = require('../src/salesHealth/store');
  const sync = require('../src/salesHealth/sync');
  const service = require('../src/salesHealth/service');
  const { createSalesHealthRouter } = require('../src/salesHealth/routes');
  await store.ensureSchema();

  const mk = (name, role, extra = {}) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role, ...extra });
  const admin = await mk('Ada', 'admin');
  const boss = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');
  const ravi = await mk('Ravi', 'employee');
  const newbie = await mk('Nia', 'employee');
  const blocked = await mk('Blake', 'employee', { permissions: { health: false } });
  await authStore.updateUser(dataDir, asha.id, { managerId: boss.id });
  await authStore.updateUser(dataDir, blocked.id, { permissions: { health: false } });

  const lmsServer = await startMock();
  process.env.ACULYZE_LMS_BASE_URL = `http://127.0.0.1:${lmsServer.address().port}/api/v1`;

  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const u = (await authStore.listUsers(dataDir)).find((x) => x.id === req.get('X-Test-User'));
    if (u) { req.user = u; req.authUid = u.id; }
    next();
  });
  app.use('/api/sales-health', createSalesHealthRouter({ dataDir }));
  const server = app.listen(0);
  const call = async (method, url, as, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/sales-health${url}`, {
      method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const alertsFor = async (user) => {
    const agent = await require('../src/executive/service').executiveAgent(dataDir);
    return (await inbox.listMessages(dataDir, `usr-${user.id}`, agent.id, 0)).messages.map((m) => m.body);
  };

  const day = (employee_id, date, x = {}) => ({ employee_id, date, calls: 0, calls_connected: 0, follow_ups_completed: 0, follow_ups_on_time: 0, appointments: 0, demos: 0, leads: 0, proposals: 0, sales: 0, sales_value: 0, ...x });
  mock.employees = [
    { id: 1, name: 'Asha LMS', email: 'ASHA@x.test', role: 'employee', manager_id: 3 },
    { id: 2, name: 'Ravi LMS', email: 'ravi@x.test', role: 'employee', manager_id: null },
    { id: 3, name: 'Maya LMS', email: 'maya@x.test', role: 'manager', manager_id: null },
  ];
  mock.followUps = [{ employee_id: 1, pending: 5, due_today: 1, overdue: 3 }];
  mock.days = [
    day(1, '2026-12-16', { calls: 5, calls_connected: 2 }),
    day(1, '2026-12-15', { calls: 30, calls_connected: 12, follow_ups_completed: 2, follow_ups_on_time: 1, appointments: 2, sales: 1, sales_value: 1500.5 }),
    day(2, '2026-12-15', { calls: 40, calls_connected: 20, appointments: 3 }),
    day(2, '2026-09-20', { calls: 7 }),
  ];

  console.log('sync');
  await test('no key: says so, nothing crashes', async () => {
    const r = await sync.runSync(dataDir);
    assert.strictEqual(r.category, 'not_connected');
    assert.match(store.getStatus(dataDir).error, /No LMS key/);
  });
  await test('each LMS problem has its own message and keeps the schedule', async () => {
    process.env.LMS_API_KEY = 'wrong-key';
    assert.strictEqual((await sync.runSync(dataDir)).category, 'invalid_key');
    for (const [mode, cat, text] of [['404', 'not_found', /activity update/], ['403', 'permission', /reports:read/], ['500', 'server_unavailable', /could not be reached/]]) {
      mock.mode = mode;
      const r = await sync.runSync(dataDir);
      assert.strictEqual(r.category, cat); assert.match(r.error, text);
    }
    mock.mode = 'ok';
    assert.strictEqual(store.getStatus(dataDir).backfilledAt, undefined);
    assert.strictEqual(sync.isDue(dataDir), false);
    assert.strictEqual(sync.isDue(dataDir, clock + 15 * 60000), true);
  });
  await test("a bad server key falls back to an admin's saved connection; first run covers 90 days", async () => {
    const integ = require('../src/integrations/store');
    const u = integ.loadUser(dataDir, admin.id);
    u.connections['aculyze-lms'] = { apiKey: integ.encrypt(dataDir, 'good-key'), baseUrl: process.env.ACULYZE_LMS_BASE_URL };
    integ.saveUser(dataDir, admin.id, u);
    mock.hits = [];
    const r = await sync.runSync(dataDir);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.deepStrictEqual(mock.hits.map((h) => h.key), ['wrong-key', 'good-key', 'good-key', 'good-key']);
    assert.deepStrictEqual([mock.hits[1].date_from, mock.hits[3].date_to], ['2026-09-18', '2026-12-16']);
    for (const h of mock.hits) assert.ok((Date.parse(h.date_to) - Date.parse(h.date_from)) / 864e5 <= 30);
    const days = await store.listDays(dataDir, '2026-09-01', '2026-12-31');
    assert.strictEqual(days.length, 4);
    assert.strictEqual(days.find((d) => d.sales_value).sales_value, 1500.5);
    process.env.LMS_API_KEY = 'good-key';
  });
  await test('the quick sync asks for 2 days and removes what the LMS deleted, only in that range', async () => {
    mock.hits = [];
    const kept = mock.days;
    mock.days = kept.filter((d) => !(d.employee_id === 2 && d.date === '2026-12-15') && d.date !== '2026-09-20');
    mock.days[0] = { ...mock.days[0], calls: 6 };
    clock += 1000;
    await sync.runSync(dataDir);
    assert.deepStrictEqual(mock.hits.map((h) => [h.date_from, h.date_to]), [['2026-12-15', '2026-12-16']]);
    const days = await store.listDays(dataDir, '2026-09-01', '2026-12-31');
    assert.deepStrictEqual(days.map((d) => [d.lms_id, d.date, d.calls]).sort(), [['1', '2026-12-15', 30], ['1', '2026-12-16', 6], ['2', '2026-09-20', 7]]);
    mock.days = kept;
    clock += 1000;
    await sync.runSync(dataDir);
  });
  await test('an empty staff list is refused; a person who leaves is hidden but kept', async () => {
    mock.mode = 'empty';
    assert.strictEqual((await sync.runSync(dataDir)).category, 'bad_data');
    mock.mode = 'ok';
    assert.ok((await store.listPeople(dataDir)).every((p) => p.active));
    const all = mock.employees;
    mock.employees = all.slice(0, 2).map(({ email, ...e }) => ({ ...e, email: null }));
    clock += 1000;
    await sync.runSync(dataDir);
    const people = await store.listPeople(dataDir);
    assert.strictEqual(people.find((p) => p.lms_id === '3').active, false);
    assert.strictEqual(people.find((p) => p.lms_id === '1').email, 'asha@x.test'); // known email kept
    mock.employees = all;
    clock += 1000;
    await sync.runSync(dataDir);
  });
  await test('two syncs at once share one run; emails never reach the LMS cache file', async () => {
    mock.hits = [];
    const [a, b] = await Promise.all([sync.runSync(dataDir), sync.runSync(dataDir)]);
    assert.strictEqual(a, b);
    assert.strictEqual(mock.hits.length, 1);
    assert.strictEqual(fs.existsSync(path.join(dataDir, 'lms-cache.json')), false);
  });
  await test('after 02:00 the first run of a day re-checks 35 days', async () => {
    const was = clock;
    clock = ist('2026-12-17', '02:05'); mock.hits = [];
    await sync.runSync(dataDir); await sync.runSync(dataDir);
    assert.deepStrictEqual(mock.hits.map((h) => h.date_from), ['2026-11-13', '2026-12-14', '2026-12-16']);
    clock = was;
    store.patchStatus(dataDir, { lastSuccessAt: was });
  });

  console.log('linking and visibility');
  await test('signed out 401, page switched off 403, admin area for admins only', async () => {
    assert.strictEqual((await call('GET', '/overview')).status, 401);
    assert.strictEqual((await call('GET', '/overview', blocked)).status, 403);
    for (const u of [asha, boss]) {
      assert.strictEqual((await call('GET', '/admin', u)).status, 403);
      assert.strictEqual((await call('POST', '/admin/sync', u)).status, 403);
      assert.strictEqual((await call('PUT', `/admin/links/${u.id}`, u, { lmsId: '1' })).status, 403);
    }
  });
  await test('not linked: no colleagues, no sync error text', async () => {
    const r = await call('GET', '/overview', newbie);
    assert.strictEqual(r.body.linked, false);
    assert.deepStrictEqual([r.body.leaderboard, r.body.team, r.body.me], [[], [], null]);
    assert.strictEqual('error' in r.body.freshness, false);
  });
  await test('admin: email suggests, linking is one to one', async () => {
    const a = await call('GET', '/admin', admin);
    assert.strictEqual(a.body.users.find((u) => u.id === asha.id).suggestion, '1');
    assert.strictEqual(a.body.users.find((u) => u.id === newbie.id).suggestion, null);
    assert.ok(!JSON.stringify(a.body).includes('good-key'));
    assert.strictEqual((await call('PUT', `/admin/links/${asha.id}`, admin, { lmsId: '1' })).status, 200);
    assert.strictEqual((await call('PUT', `/admin/links/${newbie.id}`, admin, { lmsId: '1' })).status, 409);
    assert.strictEqual((await call('PUT', `/admin/links/${newbie.id}`, admin, { lmsId: '99' })).status, 404);
    assert.strictEqual((await call('PUT', '/admin/links/nobody', admin, { lmsId: '2' })).status, 404);
    await call('PUT', `/admin/links/${ravi.id}`, admin, { lmsId: '2' });
  });
  await test('employee: own details, colleagues only as rank, name, score, calls, appointments', async () => {
    const { body } = await call('GET', '/overview?period=month', asha);
    assert.strictEqual(body.me.id, '1');
    assert.strictEqual(body.me.days.length, 16);
    assert.strictEqual(body.me.followUps.overdue, 3);
    assert.deepStrictEqual(body.team, []);
    assert.deepStrictEqual(body.leaderboard.map((r) => r.name).sort(), ['Asha LMS', 'Ravi LMS']); // manager is not on the board
    const peer = body.leaderboard.find((r) => r.name === 'Ravi LMS');
    assert.deepStrictEqual(Object.keys(peer).sort(), ['appointments', 'calls', 'id', 'name', 'rank', 'score', 'you']);
    assert.strictEqual(peer.id, null);
    assert.strictEqual((await call('GET', '/people/2', asha)).status, 404);
    assert.strictEqual((await call('GET', '/people/1', asha)).status, 200);
    assert.strictEqual((await call('GET', '/targets', asha)).status, 403);
  });
  await test('manager: own team only, from Studio or from the LMS', async () => {
    let { body } = await call('GET', '/overview', boss);
    assert.deepStrictEqual(body.team.map((t) => t.id), ['1']);
    assert.strictEqual(body.leaderboard.length, 2);
    assert.strictEqual((await call('GET', '/people/2', boss)).status, 404);
    await authStore.updateUser(dataDir, asha.id, { managerId: null });
    assert.deepStrictEqual((await call('GET', '/overview', boss)).body.team, []);
    await call('PUT', `/admin/links/${boss.id}`, admin, { lmsId: '3' });
    ({ body } = await call('GET', '/overview', boss));
    assert.strictEqual(body.me, null); // not on the board: no personal score
    assert.deepStrictEqual(body.team.map((t) => t.id), ['1']);
  });
  await test('admin sees everyone; on/off the leaderboard', async () => {
    assert.strictEqual((await call('GET', '/overview', admin)).body.team.length, 2);
    await call('PATCH', '/admin/people/3', admin, { onBoard: true });
    assert.strictEqual((await call('GET', '/overview', admin)).body.team.length, 3);
    await call('PATCH', '/admin/people/3', admin, { onBoard: false });
    assert.strictEqual((await call('GET', '/overview', admin)).body.team.length, 2);
  });

  console.log('targets and settings');
  await test('starter values until an admin saves; a person overrides only what is set', async () => {
    assert.strictEqual((await call('GET', '/targets', admin)).body.default.starter, true);
    const all = { calls_day: 20, connected_day: 10, appointments_month: 10, proposals_month: 5, sales_value_month: 0 };
    const r = await call('PUT', '/targets/default', admin, all);
    assert.strictEqual(r.body.default.starter, false);
    assert.strictEqual((await call('PUT', '/targets/1', boss, { calls_day: 50 })).status, 200);
    const { body } = await call('GET', '/people/1', asha);
    assert.deepStrictEqual(body.person.goals.map((g) => g.target), [50, 10, 10, 5, 0]);
  });
  await test('managers cannot set the default, other teams or themselves; bad numbers refused', async () => {
    for (const key of ['default', '2', '3']) assert.strictEqual((await call('PUT', `/targets/${key}`, boss, { calls_day: 1 })).status, 403);
    assert.strictEqual((await call('PUT', '/targets/1', asha, { calls_day: 1 })).status, 403);
    assert.strictEqual((await call('PUT', '/targets/999', admin, { calls_day: 1 })).status, 403);
    for (const v of [-1, 'abc', 5000, true]) assert.strictEqual((await call('PUT', '/targets/1', admin, { calls_day: v })).status, 400);
    assert.strictEqual((await call('PUT', '/targets/default', admin, { calls_day: 5 })).status, 400);
  });
  await test('settings are checked', async () => {
    const good = { ...store.getSettings(dataDir) };
    assert.strictEqual((await call('PUT', '/admin/settings', admin, good)).status, 200);
    for (const x of [{ workdays: [] }, { dayEnd: '08:00' }, { dayStart: '25:00' }, { alerts: {} }]) {
      assert.strictEqual((await call('PUT', '/admin/settings', admin, { ...good, ...x })).status, 400);
    }
  });

  console.log('alerts');
  await test('15:30: behind target reaches only the person who is behind, once', async () => {
    assert.deepStrictEqual((await service.runAlerts(dataDir, clock)).sort(), [`behind:${asha.id}`, `behind:${ravi.id}`].sort());
    assert.deepStrictEqual(await service.runAlerts(dataDir, clock + 60000), []);
    const [msg] = await alertsFor(asha);
    assert.match(msg, /5 of 50 calls logged today.*about 33/);
  });
  await test('09:30: overdue follow-ups, next day again', async () => {
    const t = ist('2026-12-17', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: t - 60000 });
    assert.deepStrictEqual(await service.runAlerts(dataDir, t), [`overdue:${asha.id}`]);
    assert.match((await alertsFor(asha)).pop(), /3 follow-ups are overdue/);
  });
  await test('18:30: the manager gets their team only', async () => {
    const t = ist('2026-12-17', '18:40');
    store.patchStatus(dataDir, { lastSuccessAt: t });
    assert.deepStrictEqual(await service.runAlerts(dataDir, t), [`summary:${boss.id}`]);
    const [msg] = await alertsFor(boss);
    assert.ok(msg.includes('Asha LMS') && !msg.includes('Ravi LMS'));
  });
  await test('silent: old data, day off, too late, switched off, nobody logging calls', async () => {
    const t = ist('2026-12-18', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: t - 3 * 3600e3 });
    assert.deepStrictEqual(await service.runAlerts(dataDir, t), []);
    const sunday = ist('2026-12-20', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: sunday });
    assert.deepStrictEqual(await service.runAlerts(dataDir, sunday), []);
    const late = ist('2026-12-21', '11:31');
    store.patchStatus(dataDir, { lastSuccessAt: late });
    assert.deepStrictEqual(await service.runAlerts(dataDir, late), []);
    const quiet = ist('2026-12-28', '15:01');
    store.patchStatus(dataDir, { lastSuccessAt: quiet });
    assert.deepStrictEqual(await service.runAlerts(dataDir, quiet), []);
    const s = store.getSettings(dataDir); s.alerts.overdue.on = false; store.saveSettings(dataDir, s);
    const off = ist('2026-12-21', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: off });
    assert.deepStrictEqual(await service.runAlerts(dataDir, off), []);
  });
  await test('team idle: banner, no scores, no ranks', async () => {
    clock = ist('2027-01-20', '12:00');
    const { body } = await call('GET', '/overview?period=month', admin);
    assert.deepStrictEqual(body.noCallsSince, { last: '2026-12-16' });
    assert.ok(body.leaderboard.every((r) => r.score === null && r.rank === null));
  });

  server.close(); lmsServer.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, SH_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
