/**
 * Phase 04.6 — Agent controls: per-employee usage tracking, the controls store
 * (pause switches, daily token limit), the canRun gate, cancelling a run, and
 * the /api/controls routes (founder/admin only).
 * Run with: node test/agent-controls.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controls-test-'));
process.env.ACULYZE_DATA_DIR = dataDir;

const usage = require('../src/services/ai/usage');
const controls = require('../src/agentControls/store');
const runs = require('../src/execution/runs');
const { createControlsRouter } = require('../src/agentControls/routes');
const employeesStore = require('../src/employees/store');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

(async () => {
  console.log('usage per-agent');
  await test('model calls under withSource("emp:CODE") bill to that employee', () => {
    usage.withSource('emp:AI-RESEARCH-001', () => usage.record({ prompt: 100, completion: 40 }));
    usage.withSource('emp:AI-RESEARCH-001', () => usage.record({ prompt: 60, completion: 20 }));
    usage.withSource('emp:AI-SALES-001', () => usage.record({ prompt: 10, completion: 5 }));
    usage.record({ prompt: 999, completion: 999 }); // default → zara, not an agent
    const a = usage.agents({ days: 1 });
    assert.strictEqual(a.today['AI-RESEARCH-001'].tokens, 220);
    assert.strictEqual(a.today['AI-RESEARCH-001'].calls, 2);
    assert.strictEqual(a.today['AI-SALES-001'].tokens, 15);
    assert.strictEqual(usage.todayTokensFor('AI-RESEARCH-001'), 220);
    assert.ok(!a.today.zara, 'zara is not an agent bucket');
    assert.strictEqual(usage.today().zara.tokens >= 1998, true, 'default billing still goes to zara');
  });

  console.log('controls store + gate');
  const emp = { id: 'emp-ai-research', employee_code: 'AI-RESEARCH-001', name: 'Research Analyst' };
  await test('canRun: allowed by default', () => {
    assert.strictEqual(controls.canRun(dataDir, emp).allowed, true);
  });
  await test('global pause blocks every agent', () => {
    controls.setGlobalPause(dataDir, true);
    const r = controls.canRun(dataDir, emp);
    assert.strictEqual(r.allowed, false);
    assert.strictEqual(r.code, 'global_paused');
    controls.setGlobalPause(dataDir, false);
    assert.strictEqual(controls.canRun(dataDir, emp).allowed, true);
  });
  await test('per-agent pause blocks only that agent', () => {
    controls.setAgent(dataDir, emp.id, { paused: true });
    assert.strictEqual(controls.canRun(dataDir, emp).code, 'agent_paused');
    assert.strictEqual(controls.canRun(dataDir, { id: 'other', employee_code: 'AI-SALES-001', name: 'SDR' }).allowed, true);
    controls.setAgent(dataDir, emp.id, { paused: false });
  });
  await test('daily token limit blocks once today usage reaches it', () => {
    controls.setAgent(dataDir, emp.id, { dailyTokenLimit: 200 });
    // already used 220 for AI-RESEARCH-001 above
    const r = controls.canRun(dataDir, emp);
    assert.strictEqual(r.allowed, false);
    assert.strictEqual(r.code, 'limit_reached');
    controls.setAgent(dataDir, emp.id, { dailyTokenLimit: 100000 });
    assert.strictEqual(controls.canRun(dataDir, emp).allowed, true);
    controls.setAgent(dataDir, emp.id, { dailyTokenLimit: null });
    assert.strictEqual(controls.agentConfig(dataDir, emp.id).dailyTokenLimit, null, 'limit cleared');
  });

  console.log('runs cancel');
  await test('cancel aborts a running run; non-running returns false', async () => {
    let sawAbort = false;
    // Work polls signal.aborted, exactly like the runtime's round loop.
    const run = runs.start({ taskId: 't1', employeeId: emp.id, userId: 'u1', kind: 'execute' }, (r) => new Promise((resolve) => {
      const tick = setInterval(() => { if (r.controller.signal.aborted) { sawAbort = true; clearInterval(tick); resolve({ outcome: 'cancelled' }); } }, 5);
    }));
    await new Promise((r) => setTimeout(r, 10)); // let work start
    assert.strictEqual(runs.listRunning().some((x) => x.executionId === run.id), true);
    assert.strictEqual(runs.cancel(run.id), true);
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(sawAbort, true, 'the run saw the abort signal');
    assert.strictEqual(runs.cancel(run.id), false, 'already finished');
  });

  console.log('routes (founder/admin only)');
  await employeesStore.initializeEmployee(dataDir, 'AI-RESEARCH-001');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const role = req.headers['x-role']; if (role) { req.user = { id: 'u1', role }; req.authUid = 'u1'; } next(); });
  app.use('/api/controls', createControlsRouter({ dataDir }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/controls`;
  const call = async (method, p, body, role = 'founder') => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(role ? { 'x-role': role } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  await test('dashboard lists AI employees with usage; employees stay non-paused', async () => {
    const r = await call('GET', '/');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.paused, false);
    const research = r.json.employees.find((e) => e.code === 'AI-RESEARCH-001');
    assert.ok(research, 'research employee listed');
    assert.strictEqual(research.usage.today.tokens, 220);
  });
  await test('pause-all, per-agent patch, and stop are founder/admin only', async () => {
    assert.strictEqual((await call('GET', '/', null, 'manager')).status, 403);
    assert.strictEqual((await call('GET', '/', null, null)).status, 401);
    assert.strictEqual((await call('POST', '/pause-all', { paused: true })).json.paused, true);
    assert.strictEqual(controls.read(dataDir).paused, true);
    await call('POST', '/pause-all', { paused: false });
    const research = (await call('GET', '/')).json.employees.find((e) => e.code === 'AI-RESEARCH-001');
    const patched = await call('PATCH', `/agents/${research.id}`, { paused: true, dailyTokenLimit: 5000 });
    assert.strictEqual(patched.json.config.paused, true);
    assert.strictEqual(patched.json.config.dailyTokenLimit, 5000);
    assert.strictEqual((await call('POST', '/runs/nope/stop')).json.stopped, false);
  });
  server.close();

  console.log('gate integration');
  await test('a paused agent\'s executeTask returns blocked without running or touching the task', async () => {
    const tasksStore = require('../src/tasks/store');
    const runtime = require('../src/execution/agentRuntime');
    const research = (await employeesStore.listEmployees(dataDir)).find((e) => e.employee_code === 'AI-RESEARCH-001');
    const task = await tasksStore.createTask(dataDir, { title: 'Research X', description: 'x', assignedTo: { type: 'ai', id: research.id }, assignedBy: { type: 'human', id: 'u1' }, priority: 'low', initiatingUserId: 'u1' });
    controls.setGlobalPause(dataDir, true);
    let modelCalled = false;
    const provider = { name: 'fake', async sendMessage() { modelCalled = true; return { toolCalls: [] }; } };
    const out = await runtime.executeTask(dataDir, { employeeId: research.id, taskId: task.id, initiatingUserId: 'u1', provider, manager: { listApps: () => [] } });
    assert.strictEqual(out.outcome, 'blocked');
    assert.match(out.error, /paused/);
    assert.strictEqual(modelCalled, false, 'the model was never called');
    assert.strictEqual((await tasksStore.getTask(dataDir, task.id)).status, 'todo', 'task left untouched');
    controls.setGlobalPause(dataDir, false);
  });

  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
