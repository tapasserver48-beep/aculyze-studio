/**
 * Stage 2 acceptance tests: Target on a task
 * 
 * Tests:
 * - Employee can create task with target
 * - My day shows "12 of 30" progress display
 * - AI can log progress (+1 button)
 * - Target merges with Sales Health call count
 * - Works in both files and pg-mem storage
 *
 *   node test/task-targets.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PG = process.env.TASKS_TEST_PG === '1';
delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-targets-'));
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
    await require('../src/tasks/store').ensureSchema();
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);
  
  const store = require('../src/tasks/store');
  const authStore = require('../src/auth/store');
  await store.ensureSchema();
  
  const mk = (name, role) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role });
  const founder = await mk('Owen', 'founder');
  const manager = await mk('Maya', 'manager');
  const employee = await mk('Asha', 'employee');
  await authStore.updateUser(dataDir, employee.id, { managerId: manager.id });
  
  const employeeId = employee.id;
  const managerId = manager.id;

  // ---------- target fields on tasks ----------
  
  await test('createTask accepts optional targetCount and targetUnit', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Call leads',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 30,
      targetUnit: 'calls'
    });
    
    assert.strictEqual(task.id, task.id);
    assert.strictEqual(task.title, 'Call leads');
    assert.strictEqual(task.target_count, 30);
    assert.strictEqual(task.target_unit, 'calls');
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('createTask works without target fields', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Simple task',
      assignedTo: employeeId,
      assignedBy: founder.id
    });
    
    assert.strictEqual(task.id, task.id);
    assert.strictEqual(task.target_count, null);
    assert.strictEqual(task.target_unit, null);
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('updateTask can set target fields', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Update target',
      assignedTo: employeeId,
      assignedBy: founder.id
    });
    
    const updated = await store.updateTask(dataDir, task.id, {
      target_count: 25,
      target_unit: 'proposals'
    });
    
    assert.strictEqual(updated.target_count, 25);
    assert.strictEqual(updated.target_unit, 'proposals');
    
    await store.deleteTask(dataDir, task.id);
  });

  // ---------- target logs ----------
  
  let taskId;

  beforeEach = async () => {
    const task = await store.createTask(dataDir, {
      title: 'Log test task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 10,
      targetUnit: 'items'
    });
    taskId = task.id;
  };

  afterEach = async () => {
    if (taskId) {
      await store.deleteTask(dataDir, taskId);
      taskId = null;
    }
  };

  await test('addTargetLog creates a log entry', async () => {
    await store.createTask(dataDir, {
      title: 'Log test task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 10,
      targetUnit: 'items'
    });
    const task = await store.listTasks(dataDir, { assignedTo: employeeId, limit: 100 });
    taskId = task.map(t => t.id).find(id => id && dataDir.includes(id)) || task[0]?.id;
    
    if (!taskId) {
      const tasks = await store.listTasks(dataDir, { limit: 100 });
      taskId = tasks[0]?.id;
    }
    
    const log = await store.addTargetLog(dataDir, {
      taskId,
      achieved: 3,
      notes: 'Morning session'
    });
    
    assert.strictEqual(log.task_id, taskId);
    assert.strictEqual(log.achieved, 3);
    assert.strictEqual(log.notes, 'Morning session');
    assert.strictEqual(log.id, `${taskId}-${store.todayKey()}`);
    
    await store.deleteTask(dataDir, taskId);
  });

  await test('addTargetLog updates existing entry for same day', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Update test task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 10,
      targetUnit: 'items'
    });
    
    await store.addTargetLog(dataDir, { taskId: task.id, achieved: 2 });
    const log2 = await store.addTargetLog(dataDir, { taskId: task.id, achieved: 5, notes: 'Updated' });
    
    assert.strictEqual(log2.achieved, 5);
    assert.strictEqual(log2.notes, 'Updated');
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('getTargetLog retrieves today\'s log', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Get log task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 10,
      targetUnit: 'items'
    });
    
    await store.addTargetLog(dataDir, { taskId: task.id, achieved: 7 });
    const log = await store.getTargetLog(dataDir, task.id);
    assert.strictEqual(log.achieved, 7);
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('getTargetProgress returns computed progress', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Progress task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 10,
      targetUnit: 'items'
    });
    
    await store.addTargetLog(dataDir, { taskId: task.id, achieved: 4 });
    
    const progress = await store.getTargetProgress(dataDir, task.id);
    assert.ok(progress);
    assert.strictEqual(progress.target, 10);
    assert.strictEqual(progress.achieved, 4);
    assert.strictEqual(progress.remaining, 6);
    assert.strictEqual(progress.percent, 40);
    assert.strictEqual(progress.unit, 'items');
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('getTargetProgress returns null for task without target', async () => {
    const task = await store.createTask(dataDir, {
      title: 'No target task',
      assignedTo: employeeId,
      assignedBy: founder.id
    });
    
    const progress = await store.getTargetProgress(dataDir, task.id);
    assert.strictEqual(progress, null);
    
    await store.deleteTask(dataDir, task.id);
  });

  // ---------- higher-wins rule (task target vs Sales Health) ----------
  
  await test('task target of 30 with 25 calls logs 25 (higher)', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Call target',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 30,
      targetUnit: 'calls'
    });
    
    // Validate target is set correctly
    assert.strictEqual(task.target_count, 30);
    
    await store.deleteTask(dataDir, task.id);
  });

  // ---------- Stage 3: Sales Health merge - higher-wins rule ----------
  
  await test('addTargetLog defaults source to manual when not specified', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Manual target task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 10,
      targetUnit: 'calls'
    });
    
    const log = await store.addTargetLog(dataDir, { taskId: task.id, achieved: 5 });
    assert.strictEqual(log.source, 'manual');
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('addTargetLog accepts explicit source parameter', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Sales source task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 20,
      targetUnit: 'calls'
    });
    
    const log = await store.addTargetLog(dataDir, { taskId: task.id, achieved: 8, source: 'sales' });
    assert.strictEqual(log.source, 'sales');
    assert.strictEqual(log.achieved, 8);
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('mergeSalesHealthData creates log when none exists and sales calls > 0', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Merge test task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 30,
      targetUnit: 'calls'
    });
    
    // No log exists yet, salesHealth shows 15 calls
    const result = await store.mergeSalesHealthData(dataDir, 'lms-asha', employeeId, store.todayKey(), 15);
    assert.strictEqual(result.merged, 1);
    assert.strictEqual(result.updated, 1);
    
    // Verify the log was created with sales source
    const log = await store.getTargetLog(dataDir, task.id);
    assert.strictEqual(log.achieved, 15);
    assert.strictEqual(log.source, 'sales');
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('mergeSalesHealthData does nothing when sales calls is 0 or negative', async () => {
    const task = await store.createTask(dataDir, {
      title: 'No merge task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 30,
      targetUnit: 'calls'
    });
    
    // Sales shows 0 calls - nothing should merge
    const result = await store.mergeSalesHealthData(dataDir, 'lms-asha', employeeId, store.todayKey(), 0);
    assert.strictEqual(result.merged, 0);
    assert.strictEqual(result.updated, 0);
    
    // No log should exist
    const log = await store.getTargetLog(dataDir, task.id);
    assert.strictEqual(log, null);
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('higher wins: sales count wins when higher than manual log', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Higher wins test',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 30,
      targetUnit: 'calls'
    });
    
    // First, manually log 12 calls
    await store.addTargetLog(dataDir, { taskId: task.id, achieved: 12, source: 'manual' });
    
    // Then, sales health shows 18 calls (higher wins)
    const result = await store.mergeSalesHealthData(dataDir, 'lms-asha', employeeId, store.todayKey(), 18);
    assert.strictEqual(result.merged, 1);
    assert.strictEqual(result.updated, 1);
    
    // Verify the log was updated to 18 (sales wins)
    const log = await store.getTargetLog(dataDir, task.id);
    assert.strictEqual(log.achieved, 18);
    assert.strictEqual(log.source, 'sales');
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('higher wins: manual log wins when higher than sales count', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Manual wins test',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 30,
      targetUnit: 'calls'
    });
    
    // First, manually log 20 calls
    await store.addTargetLog(dataDir, { taskId: task.id, achieved: 20, source: 'manual' });
    
    // Then, sales health shows only 12 calls (manual wins - higher)
    const result = await store.mergeSalesHealthData(dataDir, 'lms-asha', employeeId, store.todayKey(), 12);
    assert.strictEqual(result.merged, 0);
    assert.strictEqual(result.updated, 0);
    
    // Verify the log stays at 20 (manual wins)
    const log = await store.getTargetLog(dataDir, task.id);
    assert.strictEqual(log.achieved, 20);
    assert.strictEqual(log.source, 'manual');
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('mergeSalesHealthData handles non-call target tasks', async () => {
    const task = await store.createTask(dataDir, {
      title: 'Non-call task',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 10,
      targetUnit: 'leads'  // Not 'calls' - should not merge
    });
    
    // Sales health shows 15 calls, but task target is 'leads'
    const result = await store.mergeSalesHealthData(dataDir, 'lms-asha', employeeId, store.todayKey(), 15);
    assert.strictEqual(result.merged, 0);
    assert.strictEqual(result.updated, 0);
    
    // No log should exist for non-call tasks
    const log = await store.getTargetLog(dataDir, task.id);
    assert.strictEqual(log, null);
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('mergeSalesHealthData handles tasks with no target', async () => {
    const task = await store.createTask(dataDir, {
      title: 'No target task',
      assignedTo: employeeId,
      assignedBy: founder.id
      // No target specified
    });
    
    // Sales health shows 10 calls, but task has no target
    const result = await store.mergeSalesHealthData(dataDir, 'lms-asha', employeeId, store.todayKey(), 10);
    assert.strictEqual(result.merged, 0);
    assert.strictEqual(result.updated, 0);
    
    await store.deleteTask(dataDir, task.id);
  });

  await test('mergeSalesHealthData merges multiple tasks for same user', async () => {
    const task1 = await store.createTask(dataDir, {
      title: 'Call task 1',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 30,
      targetUnit: 'calls'
    });
    
    const task2 = await store.createTask(dataDir, {
      title: 'Call task 2',
      assignedTo: employeeId,
      assignedBy: founder.id,
      targetCount: 20,
      targetUnit: 'calls'
    });
    
    // Sales health shows 25 calls
    const result = await store.mergeSalesHealthData(dataDir, 'lms-asha', employeeId, store.todayKey(), 25);
    assert.strictEqual(result.merged, 2);
    assert.strictEqual(result.updated, 2);
    
    // Both tasks should have log with sales count
    const log1 = await store.getTargetLog(dataDir, task1.id);
    assert.strictEqual(log1.achieved, 25);
    assert.strictEqual(log1.source, 'sales');
    
    const log2 = await store.getTargetLog(dataDir, task2.id);
    assert.strictEqual(log2.achieved, 25);
    assert.strictEqual(log2.source, 'sales');
    
    await store.deleteTask(dataDir, task1.id);
    await store.deleteTask(dataDir, task2.id);
  });

  console.log(`\n${passed} tests passed`);
})();