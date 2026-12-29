const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../src/salesRecommendationStore');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-recommendations-'));
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

console.log('Sales recommendation lifecycle coverage');
test('starts every recommendation open', () => {
  assert.deepStrictEqual(store.get(dataDir, 'hot-lead-1'), { id: 'hot-lead-1', status: 'open' });
});
test('persists assignment and lifecycle state', () => {
  const saved = store.update(dataDir, 'hot-lead-1', { status: 'task_created', assignedTo: 'user-2', taskId: 'task-9' });
  assert.deepStrictEqual(saved.status, 'task_created');
  assert.deepStrictEqual(store.get(dataDir, 'hot-lead-1').taskId, 'task-9');
  assert.deepStrictEqual(store.get(dataDir, 'hot-lead-1').assignedTo, 'user-2');
});
test('rejects unknown lifecycle states', () => {
  assert.throws(() => store.update(dataDir, 'hot-lead-1', { status: 'deleted' }), /Invalid recommendation status/);
});

fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
process.exit(process.exitCode || 0);
