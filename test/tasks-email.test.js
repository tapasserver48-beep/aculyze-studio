/**
 * Daily completed-tasks email (docs/plan-daily-work.md, stage 4):
 *   node test/tasks-email.test.js
 * Runs with files storage; Google is replaced by a stand-in, so no email leaves this computer.
 * (The pg-mem variant of the tasks table has a pre-existing CHECK-constraint issue — same as
 *  stage 2 — so npm test runs this file on files; TASKS_TEST_PG=1 runs it on pg-mem by hand.)
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PG = process.env.TASKS_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.AUTH_REDIRECT_BASE;
delete process.env.INTEGRATIONS_REDIRECT_BASE;
delete process.env.RENDER_EXTERNAL_URL;
delete process.env.LMS_API_KEY;
process.env.APP_TIMEZONE = 'Asia/Kolkata';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-email-'));
process.env.ACULYZE_DATA_DIR = dataDir;
const ist = (date, hm) => Date.parse(`${date}T${hm}:00+05:30`);
let clock = ist('2026-12-22', '12:00'); // a Tuesday
Date.now = () => clock;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`); } catch (e) { console.log(`  FAIL ${name}\n${e.stack}`); process.exitCode = 1; }
}

(async () => {
  if (PG) {
    const { newDb } = require('pg-mem');
    const pgPath = require.resolve('pg');
    require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: newDb().adapters.createPg() };
    await require('../src/db/pg').init('postgres://test@localhost/test');
    await require('../src/tasks/store').ensureSchema();
    await require('../src/db/docstore').init(dataDir);
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);

  /* ---------- a stand-in for Gmail ---------- */
  const gmail = require('../src/salesHealth/reportMail');
  const G = { connected: true, mode: 'ok', sent: [], calls: 0 };
  gmail.connection = () => ({ connected: G.connected, account: 'reports@x.test', problem: null });
  gmail.studioLink = () => 'http://localhost:3000';
  gmail.send = async (_dataDir, mail) => {
    G.calls += 1;
    if (G.mode === 'limit') { const e = new Error('rate limited'); e.kind = 'retry'; throw e; }
    G.sent.push(mail);
  };

  const shStore = require('../src/salesHealth/store');
  await shStore.ensureSchema();
  const taskStore = require('../src/tasks/store');
  await taskStore.ensureSchema();
  const authStore = require('../src/auth/store');
  const inbox = require('../src/inbox/store');
  await require('../src/employees/store').initializeEmployee(dataDir, 'AI-EXEC-001');
  const tasksEmail = require('../src/salesHealth/tasksEmail');
  const daily = require('../src/salesHealth/dailyEmail');

  const mk = (name, role) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role });
  const founder = await mk('Owen', 'founder');
  const manager = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');

  const T = {};
  T.ashaCall = await taskStore.createTask(dataDir, { title: 'Call leads in Coimbatore', description: 'Call 30 leads from the Coimbatore list and log the outcome.', assignedTo: asha.id, assignedBy: manager.id });
  T.ashaReport = await taskStore.createTask(dataDir, { title: 'Send the weekly report', assignedTo: asha.id, assignedBy: manager.id });
  T.mayaReview = await taskStore.createTask(dataDir, { title: 'Review the pipeline', description: 'Check every open deal.', assignedTo: manager.id, assignedBy: founder.id });
  T.ashaOld = await taskStore.createTask(dataDir, { title: 'Yesterday task', assignedTo: asha.id, assignedBy: manager.id });
  T.ashaOpen = await taskStore.createTask(dataDir, { title: 'Still open task', description: 'Not done yet.', assignedTo: asha.id, assignedBy: manager.id });
  T.mayaLate = await taskStore.createTask(dataDir, { title: 'Fix the pricing sheet', description: 'Update prices for December.', assignedTo: manager.id, assignedBy: founder.id });
  T.ashaWeekend = await taskStore.createTask(dataDir, { title: 'Weekend follow-up', description: 'Call back the two warm leads.', assignedTo: asha.id, assignedBy: manager.id });

  const complete = (t) => taskStore.updateTask(dataDir, t.id, { status: 'completed' });
  const runAt = async (date, hm) => { clock = ist(date, hm); return tasksEmail.run(dataDir, clock); };
  const rowsOf = async (date) => (await shStore.listMail(dataDir, date)).filter((r) => r.date === date);
  const rowOf = async (date, key) => (await rowsOf(date)).find((r) => r.key === key);
  const mailTo = (email) => G.sent.filter((m) => m.to === email);
  const posts = async (user) => {
    const agent = await require('../src/executive/service').executiveAgent(dataDir);
    return (await inbox.listMessages(dataDir, `usr-${user.id}`, agent.id, 0)).messages.map((m) => m.body);
  };
  const newer = async (user, before) => { const old = before.slice(); return (await posts(user)).filter((x) => { const i = old.indexOf(x); if (i < 0) return true; old.splice(i, 1); return false; }); };

  // Yesterday's task is completed yesterday; today's three at 17:30.
  clock = ist('2026-12-22', '17:00');
  await complete(T.ashaOld);
  clock = ist('2026-12-23', '17:30');
  await complete(T.ashaCall);
  await complete(T.ashaReport);
  await complete(T.mayaReview);

  console.log('the day');
  await test('before 18:00 nothing is queued and nothing is sent', async () => {
    assert.deepStrictEqual(await runAt('2026-12-23', '17:59'), []);
    assert.deepStrictEqual(await rowsOf('2026-12-23'), [], 'no rows before the time');
    assert.strictEqual(G.sent.length, 0);
  });
  await test('at 18:00 everyone with completed tasks gets their own list, title and description', async () => {
    const handled = await runAt('2026-12-23', '18:00');
    assert.deepStrictEqual([...handled].sort(), [`tsk:${asha.id}`, `tsk:${manager.id}`].sort());
    assert.deepStrictEqual(G.sent.map((m) => m.to).sort(), ['asha@x.test', 'maya@x.test'], 'the founder completed nothing, gets nothing');
    const [ashaMail] = mailTo('asha@x.test');
    assert.strictEqual(ashaMail.subject, '2 tasks completed — Wed 23 Dec');
    assert.ok(ashaMail.text.includes('Call leads in Coimbatore'), 'the title');
    assert.ok(ashaMail.text.includes('Call 30 leads from the Coimbatore list and log the outcome.'), 'the description');
    assert.ok(ashaMail.text.includes('Send the weekly report'));
    assert.ok(!ashaMail.text.includes('**'), 'no markdown stars in the text part');
    assert.ok(ashaMail.html.includes('<strong>Call leads in Coimbatore</strong>'));
    assert.ok(ashaMail.html.includes('Open the Studio'));
    const [mayaMail] = mailTo('maya@x.test');
    assert.strictEqual(mayaMail.subject, '1 task completed — Wed 23 Dec');
    assert.ok(mayaMail.text.includes('Review the pipeline'));
    assert.ok(!mayaMail.text.includes('Call leads'), 'nobody gets another person’s tasks');
    assert.deepStrictEqual((await rowOf('2026-12-23', `tsk:${asha.id}`)).status, 'sent');
  });
  await test('only tasks completed that day appear: not yesterday’s, not still-open ones', async () => {
    const [ashaMail] = mailTo('asha@x.test');
    assert.ok(!ashaMail.text.includes('Yesterday task'), 'completed yesterday');
    assert.ok(!ashaMail.text.includes('Still open task'), 'not completed at all');
    assert.ok(!G.sent.some((m) => m.text.includes('Yesterday task')));
  });
  await test('a person who completed nothing gets no email and no log row', async () => {
    assert.deepStrictEqual(mailTo('owen@x.test'), []);
    assert.strictEqual(await rowOf('2026-12-23', `tsk:${founder.id}`), undefined);
  });
  await test('one email a day: later runs send nothing new', async () => {
    assert.deepStrictEqual(await runAt('2026-12-23', '18:01'), []);
    assert.deepStrictEqual(await runAt('2026-12-23', '19:00'), []);
    assert.strictEqual(G.sent.length, 2);
  });

  console.log('the sales report cannot see these rows');
  await test('the evening sales email’s day logic and page log ignore tsk rows', async () => {
    shStore.saveDailyEmail(dataDir, { on: true, time: '23:00', extra: [] }, ist('2026-12-22', '10:00'));
    clock = ist('2026-12-23', '19:00');
    assert.strictEqual(await daily.nextDate(dataDir, clock), '2026-12-23', 'today still counts as an unsent evening');
    const log = await daily.log(dataDir, clock);
    assert.ok(log.every((d) => d.rows.every((r) => !/tsk/.test(r.kind))), 'no tsk rows in the log page');
  });

  console.log('later that day and the next days');
  await test('a task completed at 18:30 still gets its email — still only one a day', async () => {
    assert.deepStrictEqual(await runAt('2026-12-24', '18:00'), [], 'nothing completed yet today');
    clock = ist('2026-12-24', '18:30');
    await complete(T.ashaOpen);
    assert.deepStrictEqual(await runAt('2026-12-24', '18:31'), [`tsk:${asha.id}`]);
    const [mail] = mailTo('asha@x.test').slice(-1);
    assert.strictEqual(mail.subject, '1 task completed — Thu 24 Dec');
    assert.ok(mail.text.includes('Still open task'));
    assert.ok(!mail.text.includes('Call leads in Coimbatore'), 'only today’s');
    assert.deepStrictEqual(await runAt('2026-12-24', '19:00'), [], 'one a day');
    assert.strictEqual(mailTo('asha@x.test').length, 2, 'one on the 23rd, one on the 24th');
  });
  await test('a Gmail failure is tried 3 times, 5 minutes apart, then admins are told once', async () => {
    const before = await posts(founder);
    G.mode = 'limit';
    G.sent = [];
    clock = ist('2026-12-25', '17:00');
    await complete(T.mayaLate);
    await runAt('2026-12-25', '18:00');
    assert.deepStrictEqual([(await rowOf('2026-12-25', `tsk:${manager.id}`)).status, (await rowOf('2026-12-25', `tsk:${manager.id}`)).tries], ['waiting', 1]);
    await runAt('2026-12-25', '18:06');
    assert.deepStrictEqual([(await rowOf('2026-12-25', `tsk:${manager.id}`)).status, (await rowOf('2026-12-25', `tsk:${manager.id}`)).tries], ['waiting', 2]);
    assert.strictEqual(G.sent.length, 0, 'nothing sent while Gmail refuses');
    await runAt('2026-12-25', '18:12');
    assert.deepStrictEqual([(await rowOf('2026-12-25', `tsk:${manager.id}`)).status, (await rowOf('2026-12-25', `tsk:${manager.id}`)).tries], ['failed', 3]);
    await runAt('2026-12-25', '18:20');
    assert.strictEqual((await rowOf('2026-12-25', '#tsk-notice')).status, 'sent', 'admins told once');
    const told = (await newer(founder, before)).filter((x) => x.includes('completed-tasks email'));
    assert.strictEqual(told.length, 1, JSON.stringify(told));
    assert.ok(told[0].includes('maya@x.test'));
    G.mode = 'ok';
  });
  await test('without a connected Gmail account nothing is sent and admins are told once', async () => {
    const before = await posts(founder);
    G.connected = false;
    G.sent = [];
    clock = ist('2026-12-26', '17:00');
    await complete(T.ashaWeekend);
    await runAt('2026-12-26', '18:00');
    await runAt('2026-12-26', '18:01');
    assert.strictEqual(G.sent.length, 0);
    const rows = await rowsOf('2026-12-26');
    assert.deepStrictEqual(rows.map((r) => [r.key, r.status]), [['#tsk-nogmail', 'sent']], 'one note, no tsk rows while disconnected');
    const told = (await newer(founder, before)).filter((x) => x.includes('no Gmail account is connected'));
    assert.strictEqual(told.length, 1, JSON.stringify(told));
    G.connected = true;
  });
  await test('turned off: nothing goes out; turning it on again the same evening still works', async () => {
    const sunday = await taskStore.createTask(dataDir, { title: 'Sunday planning', description: 'Plan the week ahead.', assignedTo: asha.id, assignedBy: manager.id });
    clock = ist('2026-12-27', '17:45');
    await complete(sunday);
    tasksEmail.saveSettings(dataDir, { on: false, time: '18:00' });
    assert.deepStrictEqual(await runAt('2026-12-27', '18:00'), []);
    assert.deepStrictEqual(await rowsOf('2026-12-27'), []);
    assert.strictEqual(G.sent.some((m) => m.text.includes('Sunday planning')), false);
    tasksEmail.saveSettings(dataDir, { on: true, time: '18:00' });
    assert.deepStrictEqual(await runAt('2026-12-27', '18:05'), [`tsk:${asha.id}`]);
    assert.ok(G.sent.some((m) => m.to === 'asha@x.test' && m.text.includes('Sunday planning')), 'on again: it goes out the same evening');
    assert.deepStrictEqual(tasksEmail.getSettings(dataDir), { on: true, time: '18:00' });
  });

  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
