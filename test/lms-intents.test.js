const assert = require('assert');
const {
  classifyLmsIntent,
  comparisonDateRanges,
  dateRangeForQuestion,
  formatLmsAnswer,
} = require('../src/lms/intents');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const NOW = new Date('2026-12-29T12:00:00+05:30');

console.log('Sales Agent intent coverage');
test('recognizes hot leads as a lead query', () => {
  const intent = classifyLmsIntent('show me hot leads this month');
  assert.strictEqual(intent.isLead, true);
  assert.strictEqual(intent.wantsHot, true);
});
test('recognizes open proposals as a sales query', () => {
  const intent = classifyLmsIntent('which proposals are open?');
  assert.strictEqual(intent.isSale, true);
  assert.strictEqual(intent.wantsOpen, true);
});
test('resolves a bounded month period', () => {
  assert.deepStrictEqual(dateRangeForQuestion('sales this month', NOW), {
    from: '2026-12-01', to: '2026-12-29', label: 'this month',
  });
});
test('resolves current and previous periods for comparison', () => {
  assert.deepStrictEqual(comparisonDateRanges('compare this month vs last month', NOW), {
    current: { from: '2026-12-01', to: '2026-12-29', label: 'this month' },
    previous: { from: '2026-11-01', to: '2026-11-30', label: 'last month' },
  });
});
test('formats empty filtered results without inventing rows', () => {
  const intent = classifyLmsIntent('show hot leads this month');
  const answer = formatLmsAnswer(intent, 'show hot leads this month', {
    period: { from: '2026-12-01', to: '2026-12-29', label: 'this month' },
    leads: { rows: [], total: 0 },
  });
  assert.match(answer.directAnswer, /0 total/);
  assert.match(answer.directAnswer, /No matching leads/);
});
test('formats a comparison only from the two supplied summaries', () => {
  const intent = classifyLmsIntent('compare this month vs last month sales');
  const answer = formatLmsAnswer(intent, 'compare this month vs last month sales', {
    period: { from: '2026-12-01', to: '2026-12-29', label: 'this month' },
    summary: { summary: { total_sales: 120000, orders: 4, currency: 'INR' } },
    previousSummary: { summary: { total_sales: 90000, orders: 3, currency: 'INR' } },
  });
  assert.match(answer.directAnswer, /120000/);
  assert.match(answer.directAnswer, /90000/);
  assert.match(answer.directAnswer, /this month/);
});

console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
process.exit(process.exitCode || 0);
