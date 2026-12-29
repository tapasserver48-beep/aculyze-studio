const assert = require('assert');
const { ageDays, buildSalesRecommendations } = require('../src/salesRecommendations');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const now = new Date('2026-12-29T12:00:00Z');

console.log('Sales recommendation coverage');
test('calculates age in whole days', () => {
  assert.strictEqual(ageDays('2026-12-20T12:00:00Z', now), 9);
});
test('recommends a task for a hot lead', () => {
  const rows = buildSalesRecommendations({
    now,
    leads: [{ id: 7, company: 'Kovai Textiles', temperature: 'hot', assigned_employee: { name: 'Asha' } }],
  });
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].kind, 'hot_lead');
  assert.match(rows[0].title, /Kovai Textiles/);
  assert.strictEqual(rows[0].source, 'Aculyze LMS');
});
test('recommends only open proposals unchanged for at least seven days', () => {
  const rows = buildSalesRecommendations({
    now,
    sales: [
      { id: 1, proposal_number: 'PR-1', customer: 'Old Co', status: 'open', updated_at: '2026-12-10T12:00:00Z' },
      { id: 2, proposal_number: 'PR-2', customer: 'New Co', status: 'open', updated_at: '2026-12-27T12:00:00Z' },
      { id: 3, proposal_number: 'PR-3', customer: 'Won Co', status: 'won', updated_at: '2026-12-01T12:00:00Z' },
    ],
  });
  assert.deepStrictEqual(rows.map((r) => r.id), ['stalled-proposal-1']);
  assert.match(rows[0].reason, /19 days/);
});
test('caps recommendations and returns a clean empty state', () => {
  const rows = buildSalesRecommendations({
    now,
    limit: 2,
    leads: [1, 2, 3, 4].map((id) => ({ id, company: `Lead ${id}`, temperature: 'hot' })),
  });
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(buildSalesRecommendations({ now }), []);
});

console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
process.exit(process.exitCode || 0);
