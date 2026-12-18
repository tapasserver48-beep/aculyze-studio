/**
 * Tasks (Phase 02, central task engine). Runs twice: JSON files, then Postgres (pg-mem).
 *   - create, history, comments and delete on both storages (the live site uses Postgres)
 *   - who may see, change, comment on and delete which task
 *   - bad input is refused with a clear message, never a server error
 *
 *   node test/tasks.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.TASKS_TEST_PG === '1';
delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-'));
process.env.ACULYZE_DATA_DIR = dataDir;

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
  const store = require('../src/tasks/store');
  await store.ensureSchema();
  const authStore = require('../src/auth/store');
  const { createTasksRouter } = require('../src/tasks/routes');

  const mk = (name, role) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role });
  const admin = await mk('Ada', 'admin');
  const boss = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');
  const ravi = await mk('Ravi', 'employee');
  const zed = await mk('Zed', 'employee'); // in nobody's team
  // Asha and Ravi report to Maya (Admin › Manager): her team (Tasks redesign stage 4).
  for (const u of [asha, ravi]) await authStore.updateUser(dataDir, u.id, { managerId: boss.id });

  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const id = req.get('X-Test-User');
    const u = id && await authStore.findById(dataDir, id);
    if (u) { req.user = authStore.publicUser(u); req.authUid = u.id; }
    next();
  });
  app.use('/api/tasks', createTasksRouter({ dataDir }));
  const server = app.listen(0);
  const call = async (method, url, as, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/tasks${url}`, {
      method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  console.log('store');
  let first;
  await test('create writes the task and its "assigned" history line (Postgres refused this before)', async () => {
    first = await store.createTask(dataDir, { title: 'Call Metro Tiles', assignedTo: { type: 'human', id: asha.id }, assignedBy: { type: 'human', id: boss.id }, priority: 'high', dueDate: '2026-12-20T10:00:00Z' });
    const back = await store.getTask(dataDir, first.id);
    assert.deepStrictEqual([back.title, back.status, back.priority, back.assigned_to_id, back.due_date], ['Call Metro Tiles', 'todo', 'high', asha.id, Date.parse('2026-12-20T10:00:00Z')]);
    const history = await store.getTaskActivity(dataDir, first.id);
    assert.deepStrictEqual(history.map((a) => [a.action, a.actor_id]), [['assigned', boss.id]]);
  });
  await test('a due date that is not a date is left empty, never NaN', async () => {
    const t = await store.createTask(dataDir, { title: 'x', assignedTo: asha.id, assignedBy: boss.id, dueDate: 'next week-ish' });
    assert.strictEqual((await store.getTask(dataDir, t.id)).due_date, null);
    await store.deleteTask(dataDir, t.id);
  });
  await test('updates keep to the allowed columns; an injected key is dropped', async () => {
    const u = await store.updateTask(dataDir, first.id, { status: 'in_progress', progress: 40, "title = 'hacked', id": 'x', created_at: 1 });
    assert.deepStrictEqual([u.status, u.progress, u.title], ['in_progress', 40, 'Call Metro Tiles']);
    assert.notStrictEqual(Number(u.created_at), 1);
    assert.strictEqual(await store.updateTask(dataDir, 'task-missing', { status: 'todo' }), null);
  });
  await test('filters combine: a person and a status', async () => {
    const done = await store.createTask(dataDir, { title: 'Done one', assignedTo: asha.id, assignedBy: boss.id });
    await store.updateTask(dataDir, done.id, { status: 'completed' });
    await store.createTask(dataDir, { title: 'Ravi one', assignedTo: ravi.id, assignedBy: boss.id });
    const list = await store.listTasks(dataDir, { assignedTo: asha.id, status: 'completed' });
    assert.deepStrictEqual(list.map((t) => t.title), ['Done one']);
  });
  await test('comments in order; delete removes the task with its history and comments', async () => {
    const t = await store.createTask(dataDir, { title: 'Short-lived', assignedTo: asha.id, assignedBy: boss.id });
    await store.addComment(dataDir, { taskId: t.id, authorType: 'human', authorId: asha.id, content: 'first' });
    await store.addComment(dataDir, { taskId: t.id, authorType: 'human', authorId: boss.id, content: 'second' });
    assert.deepStrictEqual((await store.getTaskComments(dataDir, t.id)).map((c) => c.content), ['first', 'second']);
    assert.strictEqual(await store.deleteTask(dataDir, t.id), true);
    assert.strictEqual(await store.getTask(dataDir, t.id), null);
    assert.deepStrictEqual([(await store.getTaskActivity(dataDir, t.id)).length, (await store.getTaskComments(dataDir, t.id)).length], [0, 0]);
    assert.strictEqual(await store.deleteTask(dataDir, t.id), false);
  });

  console.log('who sees what');
  let mine;
  await test('signed out: 401 everywhere, also on the two older routes', async () => {
    for (const [m, u] of [['GET', '/'], ['GET', `/${first.id}`], ['GET', `/ai/${first.id}`], ['GET', `/${first.id}/activity`], ['GET', '/ai/task-missing'], ['GET', '/task-missing/activity'], ['POST', '/'], ['GET', '/summary']]) {
      assert.strictEqual((await call(m, u)).status, 401, `${m} ${u}`);
    }
  });
  await test('create through the API: the creator is the signed-in person, whatever the body says', async () => {
    const r = await call('POST', '/', ravi, { title: 'Send price list', assignedTo: { type: 'human', id: ravi.id }, assignedBy: { type: 'human', id: admin.id } });
    assert.strictEqual(r.status, 201);
    mine = r.body.task;
    assert.strictEqual(mine.assigned_by_id, ravi.id);
  });
  await test('only managers and up give a task to an AI employee', async () => {
    const ai = { type: 'ai', id: 'emp-ai-chief' };
    const r = await call('POST', '/', asha, { title: 'Summarize my week', assignedTo: ai });
    assert.deepStrictEqual([r.status, /Only managers, admins and founders/.test(r.body.error)], [403, true]);
    const ok = await call('POST', '/', boss, { title: 'Summarize the team week', assignedTo: ai });
    assert.strictEqual(ok.status, 201);
    assert.strictEqual((await call('DELETE', `/${ok.body.task.id}`, admin)).status, 200); // keep the counts below as they were
  });
  await test('bad input is refused with 422, never a server error', async () => {
    for (const body of [{ title: 'x' }, { assignedTo: asha.id }, { title: 'x', assignedTo: asha.id, priority: 'super' }, { title: 'x', assignedTo: { type: 'robot', id: 'r1' } }, { title: 'x', assignedTo: { type: 'human' } }]) {
      assert.strictEqual((await call('POST', '/', asha, body)).status, 422, JSON.stringify(body));
    }
    assert.strictEqual((await call('PATCH', `/${first.id}`, boss, { status: 'finished' })).status, 422);
    assert.strictEqual((await call('PATCH', `/${first.id}`, boss, { priority: 'super' })).status, 422);
    assert.strictEqual((await call('PATCH', `/${first.id}`, boss, { due_date: 'soon' })).status, 422);
    assert.strictEqual((await call('PATCH', `/${first.id}`, boss, { title: '   ' })).status, 422);
  });
  await test('an employee sees their own tasks and the ones they asked for; a manager sees their team\'s', async () => {
    const titles = async (u) => (await call('GET', '/', u)).body.tasks.map((t) => t.title).sort();
    assert.deepStrictEqual(await titles(asha), ['Call Metro Tiles', 'Done one']);
    assert.deepStrictEqual(await titles(ravi), ['Ravi one', 'Send price list']);
    assert.strictEqual((await titles(boss)).length, 4);
    assert.strictEqual((await call('GET', '/summary', asha)).body.stats.total, 2);
    assert.strictEqual((await call('GET', '/summary', admin)).body.stats.total, 4);
  });
  await test('one task: owner, the person who asked and managers; nobody else', async () => {
    assert.strictEqual((await call('GET', `/${first.id}`, asha)).status, 200);
    assert.strictEqual((await call('GET', `/${first.id}`, boss)).status, 200);
    assert.strictEqual((await call('GET', `/${first.id}`, ravi)).status, 403);
    assert.strictEqual((await call('GET', `/${first.id}/activity`, ravi)).status, 403);
    assert.strictEqual((await call('GET', `/${first.id}/comments`, ravi)).status, 403);
    assert.strictEqual((await call('GET', `/${first.id}/activity`, asha)).body.activity[0].action, 'assigned');
    assert.strictEqual((await call('GET', `/employee/${asha.id}`, ravi)).status, 403);
    assert.strictEqual((await call('GET', '/task-missing', boss)).status, 404);
  });
  await test('the people list says who each person reports to (My team, Company)', async () => {
    const people = (await call('GET', '/people', ravi)).body.people;
    assert.strictEqual(people.find((p) => p.id === asha.id).managerId, boss.id);
    assert.strictEqual(people.find((p) => p.id === zed.id).managerId, null);
  });
  await test('marking a task done records when; opening it again clears that (My day, monthly report)', async () => {
    const t = (await call('POST', '/', asha, { title: 'Send the brochure', assignedTo: { type: 'human', id: asha.id } })).body.task;
    const before = Date.now();
    const done = (await call('PATCH', `/${t.id}`, asha, { status: 'completed' })).body.task;
    assert.ok(Number(done.completed_at) >= before, `completed_at ${done.completed_at}`);
    const again = (await call('PATCH', `/${t.id}`, asha, { status: 'todo' })).body.task;
    assert.strictEqual(again.completed_at, null);
    assert.strictEqual((await call('DELETE', `/${t.id}`, admin)).status, 200); // keep the counts below as they were
  });
  await test('the owner moves their work forward but cannot re-plan or reassign it', async () => {
    const r = await call('PATCH', `/${first.id}`, asha, { status: 'completed', progress: 250, title: 'Renamed', assigned_to_id: ravi.id });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([r.body.task.status, r.body.task.progress, r.body.task.title, r.body.task.assigned_to_id], ['completed', 100, 'Call Metro Tiles', asha.id]);
    assert.ok(r.body.task.completed_at > 0);
    assert.strictEqual((await call('PATCH', `/${first.id}`, asha, { title: 'Renamed' })).status, 422); // nothing she may change
    assert.strictEqual((await call('PATCH', `/${first.id}`, ravi, { status: 'todo' })).status, 403);
    const m = await call('PATCH', `/${first.id}`, boss, { title: 'Call Metro Tiles again', assigned_to_id: ravi.id, priority: 'urgent' });
    assert.deepStrictEqual([m.body.task.title, m.body.task.assigned_to_id, m.body.task.priority], ['Call Metro Tiles again', ravi.id, 'urgent']);
  });
  await test('comments: owner and managers; others refused; empty refused', async () => {
    assert.strictEqual((await call('POST', `/${mine.id}/comments`, ravi, { content: 'On it' })).status, 201);
    assert.strictEqual((await call('POST', `/${mine.id}/comments`, asha, { content: 'Me too' })).status, 403);
    assert.strictEqual((await call('POST', `/${mine.id}/comments`, ravi, { content: '' })).status, 422);
    assert.deepStrictEqual((await call('GET', `/${mine.id}/comments`, boss)).body.comments.map((c) => c.content), ['On it']);
  });
  await test('only admins delete; the monthly report is for managers', async () => {
    assert.strictEqual((await call('DELETE', `/${mine.id}`, boss)).status, 403);
    assert.strictEqual((await call('DELETE', `/${mine.id}`, ravi)).status, 403);
    assert.strictEqual((await call('DELETE', `/${mine.id}`, admin)).status, 200);
    assert.strictEqual((await call('DELETE', `/${mine.id}`, admin)).status, 404);
    assert.strictEqual((await call('GET', '/reports/monthly', asha)).status, 403);
    const rep = await call('GET', '/reports/monthly', boss);
    assert.strictEqual(rep.status, 200);
    assert.ok(rep.body.report.stats.total >= 3);
  });

  console.log('who gives and sees which tasks (Tasks redesign stage 4)');
  await test('employees give tasks only to themselves', async () => {
    const r = await call('POST', '/', ravi, { title: 'Call Asha back', assignedTo: { type: 'human', id: asha.id } });
    assert.deepStrictEqual([r.status, /only to yourself/.test(r.body.error)], [403, true]);
    assert.strictEqual((await call('POST', '/', ravi, { title: 'My own', assignedTo: ravi.id })).status, 201);
  });
  let zeds;
  await test('managers give tasks to themselves and their team; founders and admins to anyone', async () => {
    assert.strictEqual((await call('POST', '/', boss, { title: 'For Asha', assignedTo: { type: 'human', id: asha.id } })).status, 201);
    assert.strictEqual((await call('POST', '/', boss, { title: 'For me', assignedTo: { type: 'human', id: boss.id } })).status, 201);
    const out = await call('POST', '/', boss, { title: 'For Zed', assignedTo: { type: 'human', id: zed.id } });
    assert.deepStrictEqual([out.status, /yourself and the people in your team/.test(out.body.error)], [403, true]);
    const a = await call('POST', '/', admin, { title: 'For Zed', assignedTo: { type: 'human', id: zed.id } });
    assert.strictEqual(a.status, 201);
    zeds = a.body.task;
  });
  await test('a manager cannot see, open, change or report on work outside their team', async () => {
    const list = (await call('GET', '/', boss)).body.tasks;
    assert.ok(!list.some((t) => t.id === zeds.id), 'not in the list');
    assert.ok(list.some((t) => t.title === 'For me') && list.some((t) => t.title === 'For Asha'));
    for (const [m, u] of [['GET', `/${zeds.id}`], ['GET', `/${zeds.id}/comments`], ['GET', `/${zeds.id}/activity`], ['GET', `/ai/${zeds.id}`], ['GET', `/employee/${zed.id}`], ['GET', `/reports/monthly?employeeId=${zed.id}`]]) {
      assert.strictEqual((await call(m, u, boss)).status, 403, `${m} ${u}`);
    }
    assert.strictEqual((await call('PATCH', `/${zeds.id}`, boss, { status: 'completed' })).status, 403);
    assert.strictEqual((await call('POST', `/${zeds.id}/comments`, boss, { content: 'Hi' })).status, 403);
    const rep = (await call('GET', '/reports/monthly', boss)).body.report.stats;
    assert.ok(!Object.keys(rep.by_employee).includes(`human:${zed.id}`), 'the report leaves out other teams');
    assert.ok(Object.keys(rep.by_employee).includes(`human:${asha.id}`));
    assert.strictEqual((await call('GET', `/${zeds.id}`, admin)).status, 200);
    assert.strictEqual((await call('GET', `/employee/${zed.id}`, admin)).status, 200);
  });
  await test('a manager may not hand team work to someone outside the team', async () => {
    const t = (await call('POST', '/', boss, { title: 'Move me', assignedTo: { type: 'human', id: asha.id } })).body.task;
    assert.strictEqual((await call('PATCH', `/${t.id}`, boss, { assigned_to_id: zed.id })).status, 403);
    assert.strictEqual((await call('PATCH', `/${t.id}`, boss, { assigned_to_id: ravi.id })).status, 200);
    assert.strictEqual((await call('PATCH', `/${t.id}`, admin, { assigned_to_id: zed.id })).status, 200);
    assert.strictEqual((await call('GET', `/${t.id}`, boss)).status, 200, 'still visible: she gave it');
  });
  await test('tasks someone gave before these rules stay visible to them', async () => {
    const old = await store.createTask(dataDir, { title: 'Given before', assignedTo: { type: 'human', id: zed.id }, assignedBy: { type: 'human', id: ravi.id } });
    assert.ok((await call('GET', '/', ravi)).body.tasks.some((t) => t.id === old.id));
    assert.strictEqual((await call('GET', `/${old.id}`, ravi)).status, 200);
    assert.strictEqual((await call('PATCH', `/${old.id}`, ravi, { status: 'completed' })).status, 403, 'but only the assignee moves it');
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, TASKS_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
