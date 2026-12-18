/**
 * Reliability dashboard and alerts (Phase 06 stage 1d). Runs twice: files, then Postgres (pg-mem).
 *   - the six measures are worked out right from the event log, for 7 and 30 days
 *   - only admins and founders can read them
 *   - admins get one Inbox message when the same thing fails twice in a row, once a day
 *   - test questions: written, answered (asked or pasted), marked once; marks make answer accuracy
 *
 *   node test/reliability.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.REL_TEST_PG === '1';
delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reliability-'));
process.env.ACULYZE_DATA_DIR = dataDir;
process.env.APP_TIMEZONE = 'Asia/Kolkata';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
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
  const events = require('../src/reliability/events');
  await events.ensureSchema();
  const dashboard = require('../src/reliability/dashboard');
  const alerts = require('../src/reliability/alerts');
  const authStore = require('../src/auth/store');
  const inbox = require('../src/inbox/store');
  const { executiveAgent } = require('../src/executive/service');
  const { createReliabilityRouter } = require('../src/reliability/routes');

  const mk = (name, role) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role });
  const admin = await mk('Ada', 'admin');
  const founder = await mk('Fay', 'founder');
  const boss = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');

  const DAY = 86400000;
  const now = Date.now();
  const at = (daysAgo, ms = 0) => now - daysAgo * DAY - ms;
  const add = (e) => events.record(e);
  // Within 7 days
  add({ kind: 'agent', name: 'Chief of Staff', at: at(1), detail: { outcome: 'completed' } });
  add({ kind: 'agent', name: 'Chief of Staff', at: at(1, 10), detail: { outcome: 'completed' } });
  add({ kind: 'agent', name: 'Chief of Staff', at: at(2), detail: { outcome: 'completed' } });
  add({ kind: 'agent', name: 'Chief of Staff', ok: false, at: at(2, 10), error: 'No AI key', detail: { outcome: 'failed' } });
  add({ kind: 'task', name: 'created', at: at(1) });
  add({ kind: 'task', name: 'status completed', at: at(1) });
  add({ kind: 'task', name: 'status cancelled', at: at(3) });
  add({ kind: 'sync', name: 'lms activity', at: at(1) });
  add({ kind: 'sync', name: 'lms activity', ok: false, at: at(1, 20), error: 'LMS is down' });
  add({ kind: 'email', name: 'sales report', at: at(2) });
  add({ kind: 'action', name: 'gmail.search', at: at(2), ms: 400 });
  add({ kind: 'action', name: 'calendar.list', ok: false, at: at(2), error: 'timeout' });
  for (const ms of [100, 200, 300, 400, 5000]) add({ kind: 'ai', name: 'send', ms, at: at(3) });
  add({ kind: 'ai', name: 'send', ok: false, ms: 12000, at: at(3), error: 'aborted', detail: { aborted: true } });
  add({ kind: 'ai', name: 'send', ok: false, ms: 50, at: at(3), error: 'Provider down' });
  add({ kind: 'approval', name: 'approved', at: at(4) });
  add({ kind: 'approval', name: 'approved', at: at(4) });
  add({ kind: 'approval', name: 'rejected', at: at(4) });
  add({ kind: 'approval', name: 'expired', at: at(4) });
  add({ kind: 'http', name: 'GET /api/tasks', ok: false, at: at(5), error: 'HTTP 500' });
  // Only within 30 days
  add({ kind: 'agent', name: 'Chief of Staff', ok: false, at: at(20), error: 'old failure', detail: { outcome: 'failed' } });
  add({ kind: 'approval', name: 'rejected', at: at(20) });
  await events.flush();

  console.log('the six measures');
  await test('last 7 days: task, integration, failure, response time and approval numbers', async () => {
    const s = await dashboard.summary({ days: 7, now });
    assert.strictEqual(s.days, 7);
    assert.deepStrictEqual([s.accuracy.percent, s.accuracy.of], [null, 0]);
    assert.deepStrictEqual([s.tasks.ok, s.tasks.of, s.tasks.percent, s.tasks.completed, s.tasks.cancelled, s.tasks.created], [3, 4, 75, 1, 1, 1]);
    assert.deepStrictEqual([s.integrations.ok, s.integrations.of, s.integrations.percent], [3, 5, 60]);
    const lms = s.integrations.list.find((l) => l.name === 'Aculyze LMS');
    assert.deepStrictEqual([lms.ok, lms.of, lms.percent], [1, 2, 50]);
    assert.ok(s.integrations.list.find((l) => l.name === 'Google Calendar' && l.percent === 0));
    assert.strictEqual(s.integrations.list[0].percent, 0, 'the worst connection comes first');
    // failures: agent 1, action 1, ai 1 (the stopped call is not a failure), http 1, sync 1
    assert.deepStrictEqual(s.failures.byKind, { agent: 1, action: 1, ai: 1, http: 1, sync: 1 });
    assert.strictEqual(s.failures.count, 5);
    assert.deepStrictEqual([s.response.ai.count, s.response.ai.median, s.response.ai.slow, s.response.aiStopped, s.response.aiFailed], [5, 300, 5000, 1, 1]);
    assert.deepStrictEqual([s.approvals.approved, s.approvals.of, s.approvals.percent], [2, 3, 66.7]);
    assert.strictEqual(s.recent.length, 5);
    assert.ok(s.recent[0].at >= s.recent[4].at, 'newest failure first');
    assert.ok(s.recent.every((f) => f.error));
  });
  await test('last 30 days also counts older lines; any other number counts as 7', async () => {
    const s = await dashboard.summary({ days: 30, now });
    assert.deepStrictEqual([s.days, s.tasks.of, s.tasks.ok, s.approvals.of, s.failures.count], [30, 5, 3, 4, 6]);
    assert.strictEqual((await dashboard.summary({ days: 99, now })).days, 7);
  });
  await test('an empty period gives no percentages, not 0% or an error', async () => {
    const s = await dashboard.summary({ days: 7, now: now + 400 * DAY });
    assert.deepStrictEqual([s.tasks.percent, s.integrations.percent, s.approvals.percent, s.response.ai.median, s.recent.length], [null, null, null, null, 0]);
  });

  console.log('the page');
  const app = express();
  app.use(async (req, _res, next) => {
    const u = req.get('X-Test-User') && await authStore.findById(dataDir, req.get('X-Test-User'));
    if (u) { req.user = authStore.publicUser(u); req.authUid = u.id; }
    next();
  });
  app.use('/api/reliability', createReliabilityRouter({ dataDir, llm: null }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/reliability`;
  const get = async (as, q = '') => { const r = await fetch(`${base}/summary${q}`, { headers: as ? { 'X-Test-User': as.id } : {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  await test('admins and founders can read it; managers, employees and strangers cannot', async () => {
    assert.strictEqual((await get(admin)).status, 200);
    const r = await get(founder, '?days=30');
    assert.deepStrictEqual([r.status, r.body.summary.days], [200, 30]);
    assert.strictEqual((await get(boss)).status, 403);
    assert.strictEqual((await get(asha)).status, 403);
    assert.strictEqual((await get(null)).status, 401);
  });

  console.log('test questions');
  const send = async (as, method, url, body) => {
    const r = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  if (PG) await require('../src/customerExecutive/schema').ensureAll();
  const ws = await require('../src/customerExecutive/store').createWorkspace(dataDir, { creatorId: admin.id, name: 'Acme' });
  const bot = await require('../src/customerExecutive/chatbots').createChatbot(dataDir, { workspaceId: ws.id, name: 'Acme help', description: '', instructions: '', knowledgeIds: [], createdBy: admin.id });
  let qz; let qc;
  await test('only admins and founders; the fields are checked', async () => {
    assert.strictEqual((await send(boss, 'GET', '/questions')).status, 403);
    assert.strictEqual((await send(asha, 'POST', '/questions', { agent: 'zara', question: 'x', correct: 'y' })).status, 403);
    const list = await send(admin, 'GET', '/questions');
    assert.deepStrictEqual([list.status, list.body.questions.length, list.body.agents.length], [200, 0, 10]);
    assert.ok(list.body.chatbots.some((c) => c.id === bot.id && c.name === 'Acme help'));
    assert.match((await send(admin, 'POST', '/questions', { agent: 'nobody', question: 'x', correct: 'y' })).body.error, /Choose which AI employee/);
    assert.match((await send(admin, 'POST', '/questions', { agent: 'zara', question: '  ', correct: 'y' })).body.error, /The question is needed/);
    assert.strictEqual((await send(admin, 'POST', '/questions', { agent: 'zara', question: 'x'.repeat(1001), correct: 'y' })).status, 422);
    const a = await send(admin, 'POST', '/questions', { agent: 'zara', question: 'When is the Shah Retail meeting?', correct: 'Friday at 11' });
    assert.strictEqual(a.status, 201);
    qz = a.body.question;
    assert.deepStrictEqual([qz.agent, qz.chatbotId, qz.last, qz.createdBy], ['zara', null, null, String(admin.id)]);
    qc = (await send(founder, 'POST', '/questions', { agent: 'customer', chatbotId: bot.id, question: 'Do you deliver on Sundays?', correct: 'No, Monday to Saturday.' })).body.question;
    assert.strictEqual(qc.chatbotId, bot.id);
  });
  await test('Zara cannot be asked from here: its answer is pasted, then marked once', async () => {
    assert.match((await send(admin, 'POST', `/questions/${qz.id}/run`)).body.error, /Paste the answer/);
    assert.match((await send(admin, 'POST', `/questions/${qz.id}/mark`, { right: true })).body.error, /no answer to mark/);
    assert.strictEqual((await send(admin, 'POST', `/questions/${qz.id}/answer`, { answer: ' ' })).status, 422);
    const p = await send(admin, 'POST', `/questions/${qz.id}/answer`, { answer: 'Friday at 11 in the office.' });
    assert.deepStrictEqual([p.body.question.last.how, p.body.question.last.right], ['pasted', null]);
    assert.strictEqual((await send(admin, 'POST', `/questions/${qz.id}/mark`, { right: 'yes' })).status, 422);
    const m = await send(admin, 'POST', `/questions/${qz.id}/mark`, { right: true });
    assert.deepStrictEqual([m.status, m.body.question.last.right], [200, true]);
    assert.strictEqual((await send(admin, 'POST', `/questions/${qz.id}/mark`, { right: false })).status, 409, 'a mark is final');
    await send(admin, 'POST', `/questions/${qz.id}/answer`, { answer: 'Thursday.' });
    assert.strictEqual((await send(admin, 'POST', `/questions/${qz.id}/mark`, { right: false })).status, 200, 'a new answer can be marked');
  });
  await test('the Customer Executive answers by itself through its chatbot', async () => {
    const r = await send(admin, 'POST', `/questions/${qc.id}/run`);
    assert.strictEqual(r.status, 200);
    const l = r.body.question.last;
    assert.deepStrictEqual([l.how, l.right, l.grounded], ['asked', null, false]);
    assert.match(l.answer, /don't have that information/, 'no website pages: it says it does not know');
    await send(admin, 'POST', `/questions/${qc.id}/mark`, { right: true });
    const noBot = (await send(admin, 'POST', '/questions', { agent: 'customer', chatbotId: 'cb-gone', question: 'q', correct: 'c' })).body.question;
    assert.match((await send(admin, 'POST', `/questions/${noBot.id}/run`)).body.error, /Choose the chatbot/);
    assert.strictEqual((await send(admin, 'DELETE', `/questions/${noBot.id}`)).status, 200);
    assert.strictEqual((await send(admin, 'DELETE', `/questions/${noBot.id}`)).status, 404);
  });
  await test('changing the question clears an unmarked answer; a marked one stays', async () => {
    await send(admin, 'POST', `/questions/${qz.id}/answer`, { answer: 'Monday.' });
    let q = (await send(admin, 'PATCH', `/questions/${qz.id}`, { question: 'When is the Shah Retail review?' })).body.question;
    assert.deepStrictEqual([q.question, q.correct, q.last], ['When is the Shah Retail review?', 'Friday at 11', null]);
    q = (await send(admin, 'PATCH', `/questions/${qc.id}`, { correct: 'No. We deliver Monday to Saturday.' })).body.question;
    assert.strictEqual(q.last.right, true);
  });
  await test('answer accuracy = right marks / all marks, per AI employee too', async () => {
    await events.flush();
    const s = (await get(admin)).body.summary;
    assert.deepStrictEqual([s.accuracy.ok, s.accuracy.of, s.accuracy.percent], [2, 3, 66.7]);
    assert.deepStrictEqual(s.accuracy.list.map((r) => [r.agent, r.ok, r.of]), [['zara', 1, 2], ['customer', 1, 1]]);
    assert.ok(!s.recent.some((f) => f.kind === 'check'), 'a wrong answer is not a failed execution');
  });
  server.close();

  console.log('alerts');
  const exec = await executiveAgent(dataDir);
  const inboxOf = async (u) => (await inbox.listMessages(dataDir, `usr-${u.id}`, exec.id, 0)).messages.filter((m) => /failed twice in a row/.test(m.body));
  await test('one failure is not reported; two in a row are', async () => {
    const t = now + 2 * DAY; // a clean day: only these lines in the last 24 hours
    add({ kind: 'email', name: 'sales report', ok: false, at: t - 3000, error: 'Gmail refused' });
    add({ kind: 'sync', name: 'lms activity', at: t - 3000 });
    add({ kind: 'sync', name: 'lms activity', ok: false, at: t - 1000, error: 'LMS is down' });
    await events.flush();
    assert.deepStrictEqual(await alerts.check(dataDir, t), []);
    add({ kind: 'email', name: 'sales report', ok: false, at: t - 500, error: 'Gmail refused again' });
    await events.flush();
    assert.deepStrictEqual(await alerts.check(dataDir, t), ['email|sales report']);
    for (const u of [admin, founder]) {
      const m = await inboxOf(u);
      assert.strictEqual(m.length, 1, `${u.name} gets one message`);
      assert.match(m[0].body, /Sending the daily sales email failed twice in a row/);
      assert.match(m[0].body, /Gmail refused again/);
    }
    assert.strictEqual((await inboxOf(boss)).length, 0, 'managers are not told');
    assert.strictEqual((await inboxOf(asha)).length, 0);
  });
  await test('the same problem is told once a day; a new problem is told; tomorrow again', async () => {
    const t = now + 2 * DAY + 60000;
    assert.deepStrictEqual(await alerts.check(dataDir, t), []);
    add({ kind: 'sync', name: 'lms activity', ok: false, at: t - 100, error: 'LMS is down again' });
    await events.flush();
    assert.deepStrictEqual(await alerts.check(dataDir, t), ['sync|lms activity']);
    assert.strictEqual((await inboxOf(admin)).length, 2);
    const tomorrow = t + DAY - 120000;
    add({ kind: 'email', name: 'sales report', ok: false, at: tomorrow - 200, error: 'still refused' });
    add({ kind: 'email', name: 'sales report', ok: false, at: tomorrow - 100, error: 'still refused' });
    await events.flush();
    assert.ok((await alerts.check(dataDir, tomorrow)).includes('email|sales report'));
  });
  await test('a success in between clears it; AI calls stopped at their time limit do not count', async () => {
    const t = now + 10 * DAY;
    add({ kind: 'whatsapp', name: 'sendText', ok: false, at: t - 300, error: 'x' });
    add({ kind: 'whatsapp', name: 'sendText', at: t - 200 });
    add({ kind: 'whatsapp', name: 'sendText', ok: false, at: t - 100, error: 'x' });
    add({ kind: 'ai', name: 'send', ok: false, at: t - 300, error: 'aborted', detail: { aborted: true } });
    add({ kind: 'ai', name: 'stream', ok: false, at: t - 200, error: 'aborted', detail: { aborted: true } });
    add({ kind: 'action', name: 'gmail.search', ok: false, at: t - 200, error: 'reauth' });
    add({ kind: 'action', name: 'gmail.search', ok: false, at: t - 100, error: 'reauth' });
    await events.flush();
    assert.deepStrictEqual(await alerts.check(dataDir, t), []);
    add({ kind: 'ai', name: 'stream', ok: false, at: t - 50, error: 'Provider down' });
    add({ kind: 'ai', name: 'send', ok: false, at: t - 40, error: 'Provider down' });
    await events.flush();
    assert.deepStrictEqual(await alerts.check(dataDir, t), ['ai'], 'AI calls count as one service, send or stream');
  });
  await test('a broken check never throws', async () => {
    const orig = events.list;
    events.list = async () => { throw new Error('database gone'); };
    try { assert.deepStrictEqual(await alerts.check(dataDir, now), []); } finally { events.list = orig; }
  });

  await events.flush();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, REL_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
