'use strict';

const assert = require('assert');
const { summarizeTasks, dateKey, rangeDays } = require('../src/salesHealth/execution');

const day = (s) => Date.parse(`${s}T12:00:00+05:30`);

assert.strictEqual(dateKey(day('2026-12-26'), 'Asia/Kolkata'), '2026-12-26');
assert.deepStrictEqual(rangeDays('2026-12-24', '2026-12-26'), ['2026-12-24', '2026-12-25', '2026-12-26']);

const tasks = [
  { id: 'a', assigned_to_type: 'human', assigned_to_id: 'asha', status: 'completed', due_date: day('2026-12-24'), completed_at: day('2026-12-24') },
  { id: 'b', assigned_to_type: 'human', assigned_to_id: 'asha', status: 'completed', due_date: day('2026-12-24'), completed_at: day('2026-12-25') },
  { id: 'c', assigned_to_type: 'human', assigned_to_id: 'asha', status: 'todo', due_date: day('2026-12-25'), completed_at: null },
  { id: 'd', assigned_to_type: 'human', assigned_to_id: 'ravi', status: 'completed', due_date: day('2026-12-26'), completed_at: day('2026-12-26') },
  { id: 'e', assigned_to_type: 'ai', assigned_to_id: 'emp-chief', status: 'completed', due_date: day('2026-12-24'), completed_at: day('2026-12-24') },
  { id: 'f', assigned_to_type: 'human', assigned_to_id: 'asha', status: 'cancelled', due_date: day('2026-12-24'), completed_at: null },
];

const result = summarizeTasks(tasks, { from: '2026-12-24', to: '2026-12-26', timeZone: 'Asia/Kolkata' });
assert.deepStrictEqual(result.totals, { assigned: 4, completed: 3, completedOnTime: 2, overdue: 1, completionRate: 50, onTimeRate: 67 });
assert.deepStrictEqual(result.people.map((p) => [p.id, p.assigned, p.completed, p.completedOnTime, p.overdue, p.completionRate]), [
  ['asha', 3, 2, 1, 1, 33],
  ['ravi', 1, 1, 1, 0, 100],
]);
assert.deepStrictEqual(result.days.map((d) => [d.date, d.assigned, d.completed, d.completedOnTime]), [
  ['2026-12-24', 2, 2, 1],
  ['2026-12-25', 1, 0, 0],
  ['2026-12-26', 1, 1, 1],
]);

console.log('sales execution metrics: ok');
