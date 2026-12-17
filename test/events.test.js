/**
 * Event log (Phase 06 stage 1c). Runs twice: JSON file, then Postgres (pg-mem).
 *   - lines are written, listed newest first and filtered; nothing secret or personal is kept
 *   - recording never breaks the work: bad input, a database that is down for a moment
 *   - 30 days kept; AI calls, server errors, tasks, approvals and agent runs are logged
 *   - an app read is tried once more after a short outage; a write never is
 *
 *   node test/events.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.EVENTS_TEST_PG === '1';
delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-'));
process.env.ACULYZE_DATA_DIR = dataDir;
process.env.TOOL_RETRY_PAUSE_MS = '10';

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
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'file'}`);
  const events = require('../src/reliability/events');
  await events.ensureSchema();
  const pg = require('../src/db/pg');
  const latest = async (kind) => (await events.list({ kind, limit: 1 }))[0];

  console.log('the log');
  await test('lines are written and listed newest first; kind and result filter', async () => {
    const t = Date.now();
    events.record({ kind: 'sync', name: 'lms activity', ms: 1200, at: t - 2000, detail: { days: 2 } });
    events.record({ kind: 'sync', name: 'lms activity', ok: false, ms: 300, at: t - 1000, error: 'Server unavailable' });
    events.record({ kind: 'email', name: 'sales report', at: t });
    const all = await events.list({ from: t - 5000 });
    assert.deepStrictEqual(all.map((e) => [e.kind, e.ok]), [['email', true], ['sync', false], ['sync', true]]);
    const failed = await events.list({ from: t - 5000, kind: 'sync', ok: false });
    assert.deepStrictEqual([failed.length, failed[0].error, failed[0].ms], [1, 'Server unavailable', 300]);
    assert.deepStrictEqual((await events.list({ from: t - 5000, kind: 'sync', ok: true }))[0].detail, { days: 2 });
  });
  await test('keys, tokens and email addresses are blanked; details keep only short plain values', async () => {
    events.record({
      kind: 'action', name: 'gmail.search', ok: false,
      error: 'Bearer ya29.abcdef failed for asha@x.test with key ak_live_jWo4fR6ADN86Xl and nvapi-123',
      detail: { to: 'ravi@x.test', count: 3, nested: { a: 1 }, list: [1, 2], long: 'x'.repeat(500), flag: true },
    });
    const e = await latest('action');
    assert.ok(!/ya29|asha@|ak_live_jW|nvapi-123|ravi@/.test(JSON.stringify(e)), JSON.stringify(e));
    assert.deepStrictEqual(Object.keys(e.detail).sort(), ['count', 'flag', 'long', 'to']);
    assert.ok(e.detail.long.length <= 120);
  });
  await test('a bad line is ignored, never thrown', async () => {
    const before = (await events.list()).length;
    events.record({ kind: 'not-a-kind', name: 'x' });
    events.record();
    events.record({ kind: 'task', name: { toString() { throw new Error('boom'); } } });
    assert.ok((await events.list()).length - before <= 1);
  });
  await test('time(): records how long it took and whether it worked, then answers as the work did', async () => {
    assert.strictEqual(await events.time('whatsapp', 'text', async () => 'wamid.1'), 'wamid.1');
    await assert.rejects(events.time('whatsapp', 'text', async () => { throw Object.assign(new Error('Meta said no'), { code: 'refused' }); }), /Meta said no/);
    const [bad, good] = await events.list({ kind: 'whatsapp', limit: 2 });
    assert.deepStrictEqual([good.ok, bad.ok, bad.error, bad.detail.code], [true, false, 'Meta said no', 'refused']);
  });
  if (PG) {
    await test('the database is down for a moment: nothing is lost', async () => {
      const real = pg.query;
      let refused = 0;
      pg.query = async (sql, params) => { if (/INSERT INTO app_events/.test(sql) && refused++ === 0) throw new Error('connection reset'); return real(sql, params); };
      try {
        events.record({ kind: 'task', name: 'kept through an outage' });
        await events.flush();
        assert.strictEqual(refused, 1);
        assert.strictEqual((await latest('task')).name, 'kept through an outage');
      } finally { pg.query = real; }
    });
  }
  await test('30 days are kept, older lines go', async () => {
    const now = Date.now();
    events.record({ kind: 'http', name: 'old', ok: false, at: now - 31 * 86400000 });
    events.record({ kind: 'http', name: 'recent', ok: false, at: now - 29 * 86400000 });
    await events.flush();
    events._reset();
    await events.prune(now);
    assert.deepStrictEqual((await events.list({ kind: 'http' })).map((e) => e.name), ['recent']);
  });

  console.log('what is logged');
  await test('AI calls: model, time, fall-back and cut-off answers; failures too; other properties untouched', async () => {
    const fake = { name: 'fake', isConfigured: true, sendMessage: async (o) => ({ content: 'hi', model: 'm1', finishReason: o.cut ? 'length' : 'stop' }), streamMessage: async () => { throw new Error('stream broke'); } };
    const ai = events.instrumentAi(fake);
    assert.strictEqual(events.instrumentAi(ai), ai);
    assert.deepStrictEqual([ai.name, ai.isConfigured], ['fake', true]);
    await ai.sendMessage({ messages: [{ role: 'user', content: 'private question' }], cut: true });
    await assert.rejects(ai.streamMessage({}), /stream broke/);
    const [s, a] = await events.list({ kind: 'ai', limit: 2 });
    assert.deepStrictEqual([a.name, a.ok, a.detail.model, a.detail.cutOff, s.name, s.ok, s.error], ['send', true, 'm1', true, 'stream', false, 'stream broke']);
    assert.ok(!JSON.stringify([a, s]).includes('private question'));
  });
  await test('the router logs every AI call, whichever part of the app asks', async () => {
    const router = require('../src/services/ai/router').createRouterFromEnv({ AI_PROVIDER: 'lmstudio', LM_STUDIO_BASE_URL: 'http://127.0.0.1:9' });
    assert.strictEqual(router.active.__events, true);
  });
  await test('server errors (5xx) are logged with the shape of the path; other answers are not', async () => {
    const app = express();
    app.use(events.httpErrors());
    app.get('/api/tasks/:id', (req, res) => res.status(req.params.id === 'task-12345' ? 500 : 404).json({}));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    await fetch(`${base}/api/tasks/task-12345?secret=1`);
    await fetch(`${base}/api/tasks/task-99999`);
    await new Promise((r) => setTimeout(r, 50));
    server.close();
    const list = await events.list({ kind: 'http', from: Date.now() - 60000 });
    assert.deepStrictEqual(list.map((e) => [e.name, e.detail.status]), [['GET /api/tasks/:id', 500]]);
  });
  await test('tasks: created, and how they end', async () => {
    const tasks = require('../src/tasks/store');
    await tasks.ensureSchema();
    const t = await tasks.createTask(dataDir, { title: 'Call Metro Tiles', assignedTo: { type: 'human', id: 'user-asha' }, assignedBy: { type: 'human', id: 'user-maya' }, priority: 'high' });
    await tasks.updateTask(dataDir, t.id, { progress: 50 });
    await tasks.updateTask(dataDir, t.id, { status: 'completed' });
    const list = await events.list({ kind: 'task', limit: 2 });
    assert.deepStrictEqual(list.map((e) => e.name), ['status completed', 'created']);
    assert.deepStrictEqual([list[1].userId, list[1].detail.priority, list[0].detail.to], ['user-maya', 'high', 'human']);
    assert.ok(!JSON.stringify(list).includes('Metro Tiles'));
  });
  await test('approvals and agent runs', async () => {
    const approvals = require('../src/execution/approvals');
    const a = approvals.createApproval(dataDir, { taskId: 't1', employeeId: 'emp-1', initiatingUserId: 'user-maya', tool: 'gmail.send', args: {} });
    approvals.decideApproval(dataDir, a.id, { status: 'approved', userId: 'user-maya' });
    const ap = await latest('approval');
    assert.deepStrictEqual([ap.name, ap.userId, ap.detail.tool], ['approved', 'user-maya', 'gmail.send']);
    const runs = require('../src/execution/runs');
    runs.start({ taskId: 't1', employeeId: 'emp-1', userId: 'user-maya' }, async () => ({ outcome: 'submitted' }));
    runs.start({ taskId: 't2', employeeId: 'emp-1', userId: 'user-maya' }, async () => { throw new Error('model down'); });
    await new Promise((r) => setTimeout(r, 30));
    const [r2, r1] = await events.list({ kind: 'agent', limit: 2 });
    assert.deepStrictEqual([r1.ok, r1.detail.outcome, r2.ok, r2.error], [true, 'submitted', false, 'model down']);
  });

  console.log('one more try for reads');
  const { IntegrationManager } = require('../src/integrations/manager');
  const manager = new IntegrationManager({ dataDir, env: {} });
  const failing = (fails, code) => { let calls = 0; manager._runToolOnce = async () => { calls++; if (calls <= fails) throw Object.assign(new Error(`${code} error`), { code }); return { summary: 'ok' }; }; return () => calls; };
  await test('a read after a short outage: tried once more, then it works', async () => {
    const calls = failing(1, 'network');
    assert.deepStrictEqual(await manager.runTool('user-asha-001', 'gmail.search', {}), { summary: 'ok' });
    assert.strictEqual(calls(), 2);
    const e = await latest('action');
    assert.deepStrictEqual([e.name, e.ok, e.detail.tries, e.detail.write], ['gmail.search', true, 2, false]);
  });
  await test('a read that keeps failing: two tries, then the error', async () => {
    const calls = failing(5, 'timeout');
    await assert.rejects(manager.runTool('user-asha-001', 'gmail.search', {}), /timeout error/);
    assert.strictEqual(calls(), 2);
    assert.strictEqual((await latest('action')).ok, false);
  });
  await test('a refusal is not tried again; a write is never repeated', async () => {
    let calls = failing(5, 'reauth');
    await assert.rejects(manager.runTool('user-asha-001', 'gmail.search', {}), /reauth error/);
    assert.strictEqual(calls(), 1);
    calls = failing(5, 'network');
    await assert.rejects(manager.runTool('user-asha-001', 'gmail.create_draft', {}), /network error/);
    assert.strictEqual(calls(), 1);
    assert.deepStrictEqual((await latest('action')).detail, { write: true, tries: 1, code: 'network' });
  });

  await events.flush();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, EVENTS_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
