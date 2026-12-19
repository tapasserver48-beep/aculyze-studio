/**
 * Sales Health (Phase 05.3). Runs twice: JSON files, then Postgres (pg-mem).
 *   - score maths: pace, weights, caps, re-weighting, ranks, when no score is shown
 *   - days off: holidays, leave, start dates and target changes inside a period
 *   - sync against a mock LMS: 12-month copy, pause and continue, weekly re-check, upgrade from 05.3, stale rows, errors, emails never cached to disk
 *   - who sees what: employee, unlinked, manager, admin
 *   - targets, links, settings
 *   - alerts: right person, once a day, never from old numbers
 *
 *   node test/sales-health.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

const PG = process.env.SH_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.LMS_API_KEY;
delete process.env.ACULYZE_LMS_BASE_URL;
delete process.env.APP_TIMEZONE;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sales-health-'));
process.env.ACULYZE_DATA_DIR = dataDir;

// Wednesday 16 Dec 2026, 15:30 in India. A fixed clock keeps paces exact.
const ist = (date, hm) => Date.parse(`${date}T${hm}:00+05:30`);
let clock = ist('2026-12-16', '15:30');
Date.now = () => clock;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const score = require('../src/salesHealth/score');
const SETTINGS = { workdays: [1, 2, 3, 4, 5, 6], dayStart: '09:30', dayEnd: '18:30' };
const ZERO = score.sumDays([]);
const T = { calls_day: 30, connected_day: 12, appointments_month: 15, proposals_month: 8, sales_value_month: 0 };

async function scoreTests() {
  console.log('score');
  const ctx = { today: '2026-12-16', hm: '14:00', settings: SETTINGS };
  await test('periods, including across a year end', () => {
    assert.deepStrictEqual(score.periodRange('month', '2026-12-16'), { key: 'month', from: '2026-12-01', to: '2026-12-16' });
    assert.deepStrictEqual(score.periodRange('last_month', '2027-01-05'), { key: 'last_month', from: '2026-12-01', to: '2026-12-31' });
    assert.strictEqual(score.monthEnd('2028-02-03'), '2028-02-29');
  });
  await test('pace: Sundays off, today counts by the hour', () => {
    const p = score.pace('2026-12-01', '2026-12-16', ctx);
    assert.strictEqual(p.elapsed, 13.5); // 13 full workdays + half of today
    assert.ok(Math.abs(p.monthShare - 13.5 / 27) < 1e-9);
    assert.strictEqual(score.pace('2026-12-13', '2026-12-13', ctx).elapsed, 0);
  });
  const month = score.periodRange('month', '2026-12-16');
  await test('exactly on pace scores 100; more than that does not go higher', () => {
    const totals = { ...ZERO, calls: 4000, calls_connected: 162, appointments: 8, proposals: 4, follow_ups_completed: 5, follow_ups_on_time: 5 };
    const e = score.evaluate({ totals, targets: T, period: month, ctx });
    assert.strictEqual(e.score, 100);
    assert.strictEqual(e.status, 'on_track');
  });
  await test('many calls cannot hide missed follow-ups', () => {
    const totals = { ...ZERO, calls: 4000, calls_connected: 4000, appointments: 99, proposals: 99, follow_ups_completed: 1, follow_ups_on_time: 0 };
    const e = score.evaluate({ totals, targets: T, overdue: 9, period: month, ctx });
    // activity 40 + results 20 of 90 counted points (sales value is not counted)
    assert.strictEqual(e.score, Math.round((60 / 90) * 100));
    assert.strictEqual(e.parts.find((p) => p.key === 'discipline').score, 0);
  });
  await test('overdue now does not count against last month', () => {
    const totals = { ...ZERO, follow_ups_completed: 2, follow_ups_on_time: 2 };
    const e = score.evaluate({ totals, targets: T, overdue: 9, period: score.periodRange('last_month', '2026-12-16'), ctx });
    assert.strictEqual(e.parts.find((p) => p.key === 'discipline').score, 100);
  });
  await test('no score: today, too early, team idle, nothing to measure', () => {
    const e = (o) => score.evaluate({ totals: ZERO, targets: T, period: month, ctx, ...o });
    assert.strictEqual(e({ period: score.periodRange('today', '2026-12-16') }).reason, 'today');
    assert.strictEqual(e({ period: score.periodRange('month', '2026-12-01'), ctx: { ...ctx, today: '2026-12-01' } }).reason, 'too_early');
    assert.strictEqual(e({ idle: true }).reason, 'idle');
    assert.strictEqual(e({ targets: Object.fromEntries(Object.keys(T).map((k) => [k, 0])) }).reason, 'no_targets');
    assert.strictEqual(e({}).score, 0);
  });
  await test('ranks: ties share a place, no score goes last', () => {
    const r = score.rank([{ name: 'A', s: 70 }, { name: 'B', s: null }, { name: 'C', s: 90 }, { name: 'D', s: 70 }, { name: 'E', s: 10 }], (x) => x.s);
    assert.deepStrictEqual(r.map((x) => [x.name, x.rank]), [['C', 1], ['A', 2], ['D', 2], ['E', 4], ['B', null]]);
  });
  const dec = { key: 'custom', from: '2026-12-01', to: '2026-12-15' };
  const after = { today: '2026-12-16', hm: '14:00', settings: SETTINGS, holidays: new Set(['2026-12-08']), person: { start: null, leave: new Map([['2026-12-10', 0]]) } };
  const callsOf = (e) => e.goals.find((g) => g.key === 'calls');
  await test("the plan's example: 13 workdays, 1 holiday, 1 leave day, 297 calls = 330 ideal, 90%", () => {
    const e = score.evaluate({ totals: { ...ZERO, calls: 297 }, targets: T, period: dec, ctx: after });
    assert.strictEqual(e.elapsed, 11);
    assert.deepStrictEqual([callsOf(e).expected, callsOf(e).percent], [330, 90]);
  });
  await test('half-day leave counts half; days before the start date do not count', () => {
    const e = (person) => callsOf(score.evaluate({ totals: ZERO, targets: T, period: dec, ctx: { ...after, person } })).expected;
    assert.strictEqual(e({ leave: new Map([['2026-12-10', 0.5]]) }), 345);
    assert.strictEqual(e({ start: '2026-12-14', leave: new Map() }), 60);
  });
  await test('a full month: a holiday does not lower the monthly ideal, leave does', () => {
    const nov = { key: 'custom', from: '2026-11-01', to: '2026-11-30' }; // 25 workdays, 24 after the holiday
    const ap = (person) => score.evaluate({ totals: ZERO, targets: T, period: nov, ctx: { ...after, holidays: new Set(['2026-11-09']), person } }).goals.find((g) => g.key === 'appointments').expected;
    assert.strictEqual(ap(null), 15);
    assert.strictEqual(ap({ leave: new Map([['2026-11-10', 0], ['2026-11-11', 0], ['2026-11-12', 0], ['2026-11-13', 0], ['2026-11-14', 0], ['2026-11-16', 0]]) }), 11.3); // 18 of 24 days
  });
  await test('a target changed inside the period counts from its own day', () => {
    const h = { default: [{ from: '2026-12-01', ...T }, { from: '2026-12-09', ...T, calls_day: 40 }], byPerson: new Map([['7', [{ from: '2026-12-14', calls_day: 10 }]]]) };
    const on = (id) => (d) => score.targetsOn(h, T, id, d);
    const ctx2 = { today: '2026-12-16', hm: '14:00', settings: SETTINGS };
    const all = callsOf(score.evaluate({ totals: ZERO, targets: on('1'), period: dec, ctx: ctx2 }));
    assert.deepStrictEqual([all.expected, all.target, all.changed], [7 * 30 + 6 * 40, 40, true]);
    // own target from the 14th; the company default before that
    assert.strictEqual(callsOf(score.evaluate({ totals: ZERO, targets: on('7'), period: dec, ctx: ctx2 })).expected, 7 * 30 + 4 * 40 + 2 * 10);
    assert.strictEqual(score.targetsOn(h, T, '1', '2026-01-01').calls_day, 30); // before the first default
  });
  await test('report rows: days, weeks from Monday, months; no day lost or repeated', () => {
    assert.strictEqual(score.buckets('2026-12-01', '2026-12-31').unit, 'day');
    const w = score.buckets('2026-11-11', '2026-12-16');
    assert.strictEqual(w.unit, 'week');
    assert.deepStrictEqual([w.rows[0], w.rows[1], w.rows[w.rows.length - 1]], [{ from: '2026-11-11', to: '2026-11-15' }, { from: '2026-11-16', to: '2026-11-22' }, { from: '2026-12-14', to: '2026-12-16' }]);
    const m = score.buckets('2026-01-15', '2026-12-16');
    assert.deepStrictEqual([m.unit, m.rows.length, m.rows[1]], ['month', 12, { from: '2026-02-01', to: '2026-02-28' }]);
    for (const b of [w, m]) b.rows.slice(1).forEach((r, i) => assert.strictEqual(r.from, score.addDays(b.rows[i].to, 1)));
    assert.deepStrictEqual(score.previousRange('2026-12-01', '2026-12-15'), { from: '2026-11-16', to: '2026-11-30' });
  });
  await test('away for the whole period: no score, not 0', () => {
    const e = score.evaluate({ totals: ZERO, targets: T, period: dec, ctx: { ...after, person: { start: '2027-01-01', leave: new Map() } } });
    assert.deepStrictEqual([e.score, e.reason], [null, 'away']);
  });
  const L = 100000;
  const month22 = (o = {}) => score.salesMonth({ ctx: { today: '2026-12-22', hm: '14:00', settings: SETTINGS, ...o.ctx }, targetOn: o.on || (() => 30 * L), days: o.days || [{ date: '2026-12-10', sales_value: 17.68 * L }, { date: '2026-12-22', sales_value: 0.92 * L }, { date: '2026-11-30', sales_value: 99 * L }] });
  await test("the concept's month: 18.6 of 30 lakh = 62%, 21.1 due by today, 1.37 needed a day, 9 workdays left", () => {
    const p = score.salesProgress(month22());
    assert.deepStrictEqual([p.target, p.achieved, p.gap, p.percent], [30 * L, 1860000, 1140000, 62]);
    assert.deepStrictEqual([p.due, p.duePercent, p.left], [2111111, 70, 9]);
    assert.deepStrictEqual([p.dayTarget, p.today, p.dayPercent, p.status], [136889, 92000, 67, 'on_track']);
  });
  await test('needed per day stays the same while sales come in today', () => {
    const more = score.salesProgress(month22({ days: [{ date: '2026-12-10', sales_value: 17.68 * L }, { date: '2026-12-22', sales_value: 5 * L }] }));
    assert.strictEqual(more.dayTarget, 136889);
  });
  await test('first day, last workday, after it, day off, target reached, no target', () => {
    const at = (today, x = {}) => score.salesProgress(month22({ days: [], ...x, ctx: { today, ...x.ctx } }));
    assert.deepStrictEqual([at('2026-12-01').status, at('2026-12-01').left, at('2026-12-01').dayTarget], [null, 27, 111111]);
    assert.strictEqual(at('2026-12-02').status, 'needs_help');
    assert.deepStrictEqual([at('2026-12-31').left, at('2026-12-31').dayTarget], [1, 30 * L]);
    const sunday = at('2026-12-20');
    assert.deepStrictEqual([sunday.dayTarget, sunday.dayOff, sunday.left], [null, true, 10]);
    const end = at('2027-01-31'); // a Sunday, the last day of its month
    assert.deepStrictEqual([end.left, end.dayTarget, end.gap], [0, null, 30 * L]);
    const won = at('2026-12-22', { days: [{ date: '2026-12-01', sales_value: 31 * L }] });
    assert.deepStrictEqual([won.gap, won.percent, won.dayTarget], [-L, 103, 0]);
    assert.strictEqual(at('2026-12-22', { days: [{ date: '2026-12-01', sales_value: 29.95 * L }] }).percent, 99); // not 100 yet
    const none = at('2026-12-22', { on: () => 0, days: [{ date: '2026-12-01', sales_value: 5 }] });
    assert.deepStrictEqual([none.target, none.percent, none.status, none.gap, none.achieved], [0, null, null, null, 5]);
  });
  await test('month target: holiday, leave, half day, start date, change halfway, first target entered late', () => {
    const t = (ctx, on) => Math.round(month22({ ctx, on }).target);
    assert.strictEqual(t({ holidays: new Set(['2026-12-25']) }), 30 * L); // spread over 26 days
    assert.strictEqual(month22({ ctx: { holidays: new Set(['2026-12-25']) } }).left, 8);
    assert.strictEqual(t({ person: { leave: new Map([['2026-12-24', 0], ['2026-12-26', 0.5]]) } }), Math.round((30 * L * 25.5) / 27));
    assert.strictEqual(t({ person: { start: '2026-12-16', leave: new Map() } }), Math.round((30 * L * 14) / 27));
    assert.strictEqual(t({}, (d) => (d < '2026-12-16' ? 27 * L : 54 * L)), (13 * 1 + 14 * 2) * L);
    assert.strictEqual(t({}, (d) => (d < '2026-12-16' ? 0 : 27 * L)), 27 * L);
    const half = score.salesProgress(month22({ days: [], ctx: { person: { leave: new Map([['2026-12-22', 0.5]]) } } }));
    assert.strictEqual(half.dayTarget, Math.round((((30 * L * 26.5) / 27) / 8.5) * 0.5));
  });
  await test('conversion: none, under 10, normal, above 100%', () => {
    assert.deepStrictEqual([score.conversion(0, 0).percent, score.conversion(6, 8).percent, score.conversion(6, 48).percent, score.conversion(12, 10).percent], [null, null, 12.5, 120]);
  });
  const pipe = require('../src/salesHealth/pipeline');
  const sale = (id, o = {}) => pipe.cleanDeal({ id, lead_id: 100 + id, employee_id: 1, customer: `Firm ${id}`, amount: L, status: 'open', stage: 'sent', sent_at: '2026-12-10', created_at: '2026-12-01T09:00:00+05:30', updated_at: 'x', ...o });
  const lead = (id, o = {}) => pipe.cleanLead({ id, assigned_employee: { id: 1 }, stage: 'validated', is_lost: false, created_at: '2026-12-05T09:00:00+05:30', requirement_details: 'secret need', ...o });
  const look = (leads, deals, o = {}) => pipe.summary({ leads, deals, ids: new Set(['1']), chances: pipe.CHANCES, today: '2026-12-22', nameOf: (id) => `P${id}`, ...o });
  await test('notes are never kept; a company name only while the proposal is open', () => {
    assert.ok(!JSON.stringify(lead(1)).includes('secret'));
    assert.deepStrictEqual(['open', 'hold', 'won', 'lost'].map((status) => sale(1, { status }).company), ['Firm 1', 'Firm 1', '', '']);
  });
  await test("the concept's forecast: value x chance per stage", () => {
    const p = look([], [sale(1, { amount: 600000 }), sale(2, { amount: 1430000, stage: 'being_prepared', sent_at: null })], { chances: { sent: 60, being_prepared: 30, hold: 0 } });
    assert.deepStrictEqual([p.expected, p.openDeals, p.openValue], [789000, 2, 2030000]);
  });
  await test('stages: a lead with a proposal, a lost lead, a closed or refused proposal are not counted twice or at all', () => {
    const p = look([lead(101), lead(1), lead(2, { stage: 'demo_scheduled_or_done' }), lead(3, { is_lost: true }), lead(4, { assigned_employee: { id: 2 } }), lead(5, { stage: 'something_new' })],
      [sale(1), sale(2, { status: 'hold' }), sale(3, { status: 'won' }), sale(4, { status: 'lost' }), sale(5, { stage: 'customer_rejected' }), sale(6, { employee_id: 2 }), sale(7, { amount: null })]);
    assert.deepStrictEqual(p.stages.map((s) => s.count), [1, 1, 1, 0, 2, 1]);
    assert.deepStrictEqual([p.noValue, p.expected, p.closed], [1, 0.4 * L + 0.1 * L, null]);
  });
  await test('ageing from the sent day: 7, 8, 30, 31, 60 and 61 days', () => {
    const at = (n) => score.addDays('2026-12-22', -n);
    const p = look([], [0, 7, 8, 30, 31, 60, 61].map((n, i) => sale(i + 1, { sent_at: at(n) })));
    assert.deepStrictEqual(p.ages.map((a) => a.count), [2, 2, 2, 1]);
    assert.deepStrictEqual([p.old.count, p.old.value], [3, 3 * L]);
    assert.strictEqual(look([], [sale(1, { sent_at: null })]).deals[0].age, 21); // not sent: from the day it was created
  });
  await test('exact conversion follows the leads of three months; older ones do not count', () => {
    const leads = [...Array(12)].map((_, i) => lead(101 + i, { created_at: '2026-10-01T10:00:00+05:30' })).concat(lead(150, { created_at: '2026-09-30T10:00:00+05:30' }));
    const c = look(leads, [sale(1, { status: 'won' }), sale(2, { status: 'won', employee_id: 2 }), sale(3), sale(50, { status: 'won' })]).cohort;
    assert.deepStrictEqual(c, { from: '2026-10-01', done: 2, of: 12, percent: 16.7 });
  });
  const adv = require('../src/salesHealth/advisor');
  const advCtx = { today: '2026-12-22', hm: '14:00', settings: SETTINGS };
  const progress = (o) => ({ ...score.salesProgress(month22({ days: [] })), ...o });
  const openDeal = (id, o) => ({ id, company: `Firm ${id}`, ownerId: '2', owner: 'Ravi', value: 3 * L, stage: 'sent', chance: 40, age: 5, ...o });
  const advise = (o = {}) => adv.rules({
    month: { own: false, sales: progress({}), team: [{ id: '2', name: 'Ravi', ...progress({ percent: 20, duePercent: 70, achieved: 2 * L, due: 7 * L, status: 'needs_help' }) }, { id: '3', name: 'Divya', ...progress({ status: 'on_track' }) }] },
    pipeline: { old: { days: 30 }, deals: [openDeal('1', { age: 34, value: 3.2 * L }), openDeal('2', { stage: 'hold', age: 90, value: 0.5 * L }), openDeal('3', { value: 2.4 * L, chance: 60 }), openDeal('4', { value: 1.6 * L }), openDeal('5', { value: null, age: 99 })] },
    people: [{ id: '2', name: 'Ravi', overdue: 11 }, { id: '3', name: 'Divya', overdue: 6 }, { id: '4', name: 'Nia', overdue: 0 }],
    own: false, viewer: '9', ctx: advCtx, currency: 'INR', ...o,
  });
  await test('advisor rules: at most 5, high priority first, then the money; numbers worked out, names as tokens', () => {
    const { tips, names } = advise();
    // 5 lakh behind the pace weighs more than a 3.2 lakh proposal
    assert.deepStrictEqual(tips.map((t) => [t.kind, t.priority]), [['behind', 'high'], ['old', 'high'], ['old', 'high'], ['close', 'medium'], ['overdue', 'medium']]);
    assert.strictEqual(tips[1].title, 'Call Deal A today'); // 3.2 lakh is over 10% of 30 lakh
    assert.strictEqual(tips[1].text, '₹3.2L proposal, waiting 34 days. Person 1 is responsible.');
    assert.strictEqual(tips[3].text, 'Together they add ₹4L and bring the month to ₹4L.');
    assert.match(tips[0].text, /Person 1 is at 20% of the target, where 70% is expected by today\. 11 follow-ups are overdue/);
    assert.deepStrictEqual([tips[0].owner, tips[0].due, tips[3].due], ['9', '2026-12-22', '2026-12-24']);
    assert.deepStrictEqual(names, { 'Deal A': 'Firm 1', 'Person 1': 'Ravi', 'Deal B': 'Firm 2', 'Deal C': 'Firm 3', 'Deal D': 'Firm 4', 'Person 2': 'Divya', 'Person 3': 'Nia' });
    assert.ok(!JSON.stringify(tips).match(/Firm|Ravi|Divya/));
  });
  await test('advisor for an employee speaks to them, about them only', () => {
    const { tips } = advise({ own: true, viewer: '2', month: { own: true, sales: progress({ percent: 20, duePercent: 70, achieved: 2 * L, due: 7 * L, status: 'needs_help' }), team: [] }, people: [{ id: '2', name: 'Ravi', overdue: 2 }] });
    assert.ok(tips.every((t) => !/Person/.test(t.title + t.text)), JSON.stringify(tips));
    assert.ok(tips.some((t) => t.title === 'Catch up on your sales target' && /^You are at 20%/.test(t.text)));
  });
  await test('AI wording is used only when it keeps every name and number; else the plain sentence', async () => {
    const { tips } = advise();
    const llm = (reply) => ({ sendMessage: async (m) => { llm.seen = m.messages.map((x) => x.content).join(' '); return { content: JSON.stringify({ tips: reply(tips) }) }; } });
    const good = llm((list) => list.map((t) => ({ title: `${t.title}!`, text: `Please note: ${t.text}` })));
    const a = await adv.reword(tips, { llm: good });
    assert.ok(a.every((t) => t.ai && t.text.startsWith('Please note')));
    assert.ok(!/Firm|Ravi|Divya|Nia/.test(llm.seen), 'no real names to the AI');
    const bad = llm((list) => list.map((t, i) => (i === 0 ? { title: t.title, text: t.text.replace(/\d+/, (n) => n + 1) } : i === 1 ? { title: `${t.title} with Person 9`, text: t.text } : { title: t.title, text: `${t.text} Offer 10% off.` })));
    assert.ok((await adv.reword(tips, { llm: bad })).every((t, i) => !t.ai && t.text === tips[i].text));
    const broken = { sendMessage: async () => { throw new Error('down'); } };
    assert.ok((await adv.reword(tips, { llm: broken })).every((t) => !t.ai));
    const deaf = { sendMessage: () => new Promise((ok) => { setTimeout(() => ok({ content: '{}' }), 2000); }) }; // ignores the time limit
    const t0 = Date.now();
    assert.ok((await adv.reword(tips, { llm: deaf, timeoutMs: 200 })).every((t) => !t.ai) && Date.now() - t0 < 1000);
    assert.strictEqual(adv.named('Person 1 and Person 12 with Deal A', { 'Person 1': 'Ravi', 'Person 12': 'Mia', 'Deal A': 'Firm 1' }), 'Ravi and Mia with Firm 1');
  });
  await test('tips name the gap in plain numbers', () => {
    const totals = { ...ZERO, calls: 135, calls_connected: 20, appointments: 2, proposals: 8 };
    const e = score.evaluate({ totals, targets: T, period: month, ctx });
    const t = score.tips({ evaluation: e, totals, person: { overdue: 1, due_today: 0 }, targets: T, period: month, ctx });
    assert.deepStrictEqual(t, [
      '1 follow-up is overdue. Clear it first.',
      'You average 10 calls a workday. The target is 30.',
      "13 more appointments to reach this month's target, with 14 workdays left.",
    ]);
  });
}

/* ---------- mock LMS ---------- */
const mock = { pipe: null, pipeHits: [], leads: [], sales: [], mode: 'ok', hits: [], days: [], employees: [], followUps: [], goodKey: 'good-key' };
function startMock() {
  const app = express();
  app.get('/api/v1/activity/daily', (req, res) => {
    mock.hits.push({ ...req.query, key: String(req.get('authorization')).slice(7) });
    const err = (s, m) => res.status(s).json({ success: false, error: { message: m } });
    if (mock.mode === '404') return err(404, 'Not found');
    if (mock.mode === '403') return err(403, 'Forbidden');
    if (mock.mode === '500' || (mock.failBefore && req.query.date_from < mock.failBefore)) return err(500, 'Oops');
    if (String(req.get('authorization')) !== `Bearer ${mock.goodKey}`) return err(401, 'Bad key');
    const { date_from: f, date_to: t } = req.query;
    res.json({
      success: true,
      data: {
        timezone: 'Asia/Kolkata', currency: 'INR', period: { from: f, to: t },
        employees: mock.mode === 'empty' ? [] : mock.employees,
        days: mock.days.filter((d) => d.date >= f && d.date <= t),
        follow_ups_now: mock.followUps,
      },
    });
  });
  for (const kind of ['leads', 'sales']) {
    app.get(`/api/v1/${kind}`, (req, res) => {
      mock.pipeHits.push({ kind, ...req.query });
      if (!mock.pipe) return res.status(404).json({ success: false });
      if (mock.pipe === '403') return res.status(403).json({ success: false, error: { message: 'Forbidden' } });
      if (mock.pipe === 'odd') return res.json({ success: true, data: { message: 'maintenance' } });
      const all = mock[kind].slice().sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const page = Number(req.query.page); const size = mock.pageSize || 100;
      res.json({ success: true, data: all.slice((page - 1) * size, page * size), pagination: { current_page: page, per_page: size, total: all.length, last_page: Math.max(1, Math.ceil(all.length / size)) } });
    });
  }
  return new Promise((resolve) => { const s = http.createServer(app).listen(0, () => resolve(s)); });
}

(async () => {
  if (PG) {
    const { newDb } = require('pg-mem');
    const pgPath = require.resolve('pg');
    require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: newDb().adapters.createPg() };
    await require('../src/db/pg').init('postgres://test@localhost/test');
    await require('../src/employees/store').ensureSchema();
    await require('../src/db/docstore').init(dataDir);
    await require('../src/tasks/store').ensureSchema();
  } else {
    await scoreTests();
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);

  const authStore = require('../src/auth/store');
  const inbox = require('../src/inbox/store');
  const store = require('../src/salesHealth/store');
  const sync = require('../src/salesHealth/sync');
  const service = require('../src/salesHealth/service');
  const { createSalesHealthRouter } = require('../src/salesHealth/routes');
  await store.ensureSchema();

  const mk = (name, role, extra = {}) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role, ...extra });
  const admin = await mk('Ada', 'admin');
  const boss = await mk('Maya', 'manager');
  const asha = await mk('Asha', 'employee');
  const ravi = await mk('Ravi', 'employee');
  const newbie = await mk('Nia', 'employee');
  const blocked = await mk('Blake', 'employee', { permissions: { health: false } });
  await authStore.updateUser(dataDir, asha.id, { managerId: boss.id });
  await authStore.updateUser(dataDir, blocked.id, { permissions: { health: false } });

  const lmsServer = await startMock();
  process.env.ACULYZE_LMS_BASE_URL = `http://127.0.0.1:${lmsServer.address().port}/api/v1`;

  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    const u = (await authStore.listUsers(dataDir)).find((x) => x.id === req.get('X-Test-User'));
    if (u) { req.user = u; req.authUid = u.id; }
    next();
  });
  app.use('/api/sales-health', createSalesHealthRouter({ dataDir }));
  const server = app.listen(0);
  const call = async (method, url, as, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/sales-health${url}`, {
      method, headers: { 'Content-Type': 'application/json', ...(as ? { 'X-Test-User': as.id } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const excel = async (q, as) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/sales-health/report/overall.xlsx?${q}`, { headers: { 'X-Test-User': as.id } });
    if (r.status !== 200) return { status: r.status };
    const zip = await require('jszip').loadAsync(Buffer.from(await r.arrayBuffer()));
    return { status: 200, disposition: r.headers.get('content-disposition'), sheets: await Promise.all([1, 2].map((n) => zip.file(`xl/worksheets/sheet${n}.xml`).async('string'))) };
  };
  const alertsFor = async (user) => {
    const agent = await require('../src/executive/service').executiveAgent(dataDir);
    return (await inbox.listMessages(dataDir, `usr-${user.id}`, agent.id, 0)).messages.map((m) => m.body);
  };

  const day = (employee_id, date, x = {}) => ({ employee_id, date, calls: 0, calls_connected: 0, follow_ups_completed: 0, follow_ups_on_time: 0, appointments: 0, demos: 0, leads: 0, proposals: 0, sales: 0, sales_value: 0, ...x });
  mock.employees = [
    { id: 1, name: 'Asha LMS', email: 'ASHA@x.test', role: 'employee', manager_id: 3 },
    { id: 2, name: 'Ravi LMS', email: 'ravi@x.test', role: 'employee', manager_id: null },
    { id: 3, name: 'Maya LMS', email: 'maya@x.test', role: 'manager', manager_id: null },
  ];
  mock.followUps = [{ employee_id: 1, pending: 5, due_today: 1, overdue: 3 }];
  mock.days = [
    day(1, '2026-12-16', { calls: 5, calls_connected: 2 }),
    day(1, '2026-12-15', { calls: 30, calls_connected: 12, follow_ups_completed: 2, follow_ups_on_time: 1, appointments: 2, sales: 1, sales_value: 1500.5 }),
    day(2, '2026-12-15', { calls: 40, calls_connected: 20, appointments: 3 }),
    day(2, '2026-09-20', { calls: 7 }),
  ];

  console.log('sync');
  await test('no key: says so, nothing crashes', async () => {
    const r = await sync.runSync(dataDir);
    assert.strictEqual(r.category, 'not_connected');
    assert.match(store.getStatus(dataDir).error, /No LMS key/);
  });
  await test('each LMS problem has its own message and keeps the schedule', async () => {
    process.env.LMS_API_KEY = 'wrong-key';
    assert.strictEqual((await sync.runSync(dataDir)).category, 'invalid_key');
    for (const [mode, cat, text] of [['404', 'not_found', /activity update/], ['403', 'permission', /reports:read/], ['500', 'server_unavailable', /could not be reached/]]) {
      mock.mode = mode;
      const r = await sync.runSync(dataDir);
      assert.strictEqual(r.category, cat); assert.match(r.error, text);
    }
    mock.mode = 'ok';
    assert.strictEqual(store.getStatus(dataDir).backfilledAt, undefined);
    assert.strictEqual(sync.isDue(dataDir), false);
    assert.strictEqual(sync.isDue(dataDir, clock + 15 * 60000), true);
  });
  await test("a bad server key falls back to an admin's saved connection; the first run stops at a problem and continues later", async () => {
    const integ = require('../src/integrations/store');
    const u = integ.loadUser(dataDir, admin.id);
    u.connections['aculyze-lms'] = { apiKey: integ.encrypt(dataDir, 'good-key'), baseUrl: process.env.ACULYZE_LMS_BASE_URL };
    integ.saveUser(dataDir, admin.id, u);
    mock.hits = []; mock.failBefore = '2026-06-01';
    let r = await sync.runSync(dataDir);
    assert.strictEqual(r.ok, true, JSON.stringify(r)); // fresh numbers are fine even when old months fail
    assert.deepStrictEqual(mock.hits.slice(0, 3).map((h) => [h.key, h.date_from, h.date_to]), [['wrong-key', '2026-11-16', '2026-12-16'], ['good-key', '2026-11-16', '2026-12-16'], ['good-key', '2026-11-12', '2026-11-15']]);
    let st = store.getStatus(dataDir);
    assert.strictEqual(st.error, null);
    assert.ok(st.historyError && st.historyFrom >= '2026-06-01' && st.historyFrom < '2026-07-15', st.historyFrom);
    const reached = st.historyFrom;
    mock.hits = []; mock.failBefore = '';
    r = await sync.runSync(dataDir);
    st = store.getStatus(dataDir);
    assert.deepStrictEqual([st.historyFrom, st.historyGoal, st.historyError], ['2025-12-16', '2025-12-16', null]);
    const old = mock.hits.filter((h) => h.key === 'good-key').slice(1);
    assert.strictEqual(old[0].date_to, score.addDays(reached, -1)); // continues, does not start over
    for (const h of mock.hits) assert.ok((Date.parse(h.date_to) - Date.parse(h.date_from)) / 864e5 <= 30);
    const days = await store.listDays(dataDir, '2026-09-01', '2026-12-31');
    assert.strictEqual(days.length, 4);
    assert.strictEqual(days.find((d) => d.sales_value).sales_value, 1500.5);
    process.env.LMS_API_KEY = 'good-key';
  });
  await test('the quick sync asks for 2 days and removes what the LMS deleted, only in that range', async () => {
    mock.hits = [];
    const kept = mock.days;
    mock.days = kept.filter((d) => !(d.employee_id === 2 && d.date === '2026-12-15') && d.date !== '2026-09-20');
    mock.days[0] = { ...mock.days[0], calls: 6 };
    clock += 1000;
    await sync.runSync(dataDir);
    assert.deepStrictEqual(mock.hits.map((h) => [h.date_from, h.date_to]), [['2026-12-15', '2026-12-16']]);
    const days = await store.listDays(dataDir, '2026-09-01', '2026-12-31');
    assert.deepStrictEqual(days.map((d) => [d.lms_id, d.date, d.calls]).sort(), [['1', '2026-12-15', 30], ['1', '2026-12-16', 6], ['2', '2026-09-20', 7]]);
    mock.days = kept;
    clock += 1000;
    await sync.runSync(dataDir);
  });
  await test('an empty staff list is refused; a person who leaves is hidden but kept', async () => {
    mock.mode = 'empty';
    assert.strictEqual((await sync.runSync(dataDir)).category, 'bad_data');
    mock.mode = 'ok';
    assert.ok((await store.listPeople(dataDir)).every((p) => p.active));
    const all = mock.employees;
    mock.employees = all.slice(0, 2).map(({ email, ...e }) => ({ ...e, email: null }));
    clock += 1000;
    await sync.runSync(dataDir);
    const people = await store.listPeople(dataDir);
    assert.strictEqual(people.find((p) => p.lms_id === '3').active, false);
    assert.strictEqual(people.find((p) => p.lms_id === '1').email, 'asha@x.test'); // known email kept
    mock.employees = all;
    clock += 1000;
    await sync.runSync(dataDir);
  });
  await test('two syncs at once share one run; emails never reach the LMS cache file', async () => {
    mock.hits = [];
    const [a, b] = await Promise.all([sync.runSync(dataDir), sync.runSync(dataDir)]);
    assert.strictEqual(a, b);
    assert.strictEqual(mock.hits.length, 1);
    assert.strictEqual(fs.existsSync(path.join(dataDir, 'lms-cache.json')), false);
  });
  await test('after 02:00 the first run of a day re-checks 35 days', async () => {
    const was = clock;
    clock = ist('2026-12-17', '02:05'); mock.hits = [];
    await sync.runSync(dataDir); await sync.runSync(dataDir);
    assert.deepStrictEqual(mock.hits.map((h) => h.date_from), ['2026-11-17', '2026-11-13', '2026-12-16']);
    clock = was;
    store.patchStatus(dataDir, { lastSuccessAt: was });
  });

  await test('Sunday re-check: an edited old sale moves, it is not counted twice', async () => {
    const was = clock; const kept = mock.days;
    mock.days = kept.concat(day(2, '2026-08-03', { sales: 1, sales_value: 900 }));
    clock = ist('2026-12-20', '02:05'); // Sunday
    await sync.runSync(dataDir);
    mock.days = kept.concat(day(2, '2026-12-20', { sales: 1, sales_value: 900 }));
    clock = ist('2026-12-21', '02:05'); mock.hits = [];
    await sync.runSync(dataDir);
    assert.strictEqual(mock.hits.length, 2); // a normal night reads 35 days only
    clock = ist('2026-12-27', '02:05');
    await sync.runSync(dataDir);
    const sold = (await store.listDays(dataDir, '2026-01-01', '2026-12-31')).filter((d) => d.sales_value === 900);
    assert.deepStrictEqual(sold.map((d) => d.date), ['2026-12-20']);
    mock.days = kept; clock = was;
    await store.saveDays(dataDir, '2026-12-17', '2026-12-31', []);
    store.patchStatus(dataDir, { lastSuccessAt: was, lastAttemptAt: was, lastFullDate: '2026-12-16', lastWeeklyDate: '2026-12-16' });
  });
  await test('upgrade from 05.3: the 90 days already copied are kept, only older months are read', async () => {
    const st = store.getStatus(dataDir);
    store.patchStatus(dataDir, { historyFrom: undefined, historyGoal: undefined, lastWeeklyDate: undefined });
    mock.hits = [];
    await sync.runSync(dataDir);
    assert.deepStrictEqual(mock.hits.slice(0, 2).map((h) => [h.date_from, h.date_to]), [['2026-12-15', '2026-12-16'], ['2026-08-18', '2026-09-17']]);
    assert.strictEqual(store.getStatus(dataDir).historyFrom, '2025-12-16');
    store.patchStatus(dataDir, st);
  });
  await test('upgrade from 05.3: saved targets keep applying to every day', async () => {
    const old = { target_key: '2', calls_day: 22, connected_day: null, appointments_month: null, proposals_month: null, sales_value_month: null, updated_by: null, updated_at: 5 };
    if (PG) {
      await require('../src/db/pg').query('INSERT INTO sales_health_targets (target_key, calls_day, updated_at) VALUES ($1, $2, $3)', ['2', 22, 5]);
      const pg = require('../src/db/pg'); const q = pg.query; // pg-mem rejects CREATE … IF NOT EXISTS for a table that exists
      pg.query = (sql, x) => (/^\s*CREATE/i.test(sql) ? Promise.resolve({ rows: [] }) : q(sql, x));
      await store.ensureSchema(); await store.ensureSchema();
      pg.query = q;
    } else {
      const f = path.join(dataDir, 'sales-health', 'records.json');
      const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
      delete doc.targetHistory; doc.targets = [old];
      fs.writeFileSync(f, JSON.stringify(doc));
    }
    const h = await store.targetHistory(dataDir);
    assert.deepStrictEqual(h.byPerson.get('2').map((t) => [t.from, t.calls_day]), [['2000-01-01', 22]]);
    await store.setTarget(dataDir, '2', {}, admin.id, '2000-01-01');
  });

  console.log('linking and visibility');
  await test('signed out 401, page switched off 403, admin area for admins only', async () => {
    assert.strictEqual((await call('GET', '/overview')).status, 401);
    assert.strictEqual((await call('GET', '/overview', blocked)).status, 403);
    for (const u of [asha, boss]) {
      assert.strictEqual((await call('GET', '/admin', u)).status, 403);
      assert.strictEqual((await call('POST', '/admin/sync', u)).status, 403);
      assert.strictEqual((await call('PUT', `/admin/links/${u.id}`, u, { lmsId: '1' })).status, 403);
    }
  });
  await test('not linked: no colleagues, no sync error text', async () => {
    const r = await call('GET', '/overview', newbie);
    assert.strictEqual(r.body.linked, false);
    assert.deepStrictEqual([r.body.leaderboard, r.body.team, r.body.me], [[], [], null]);
    assert.strictEqual('error' in r.body.freshness, false);
  });
  await test('admin: email suggests, linking is one to one', async () => {
    const a = await call('GET', '/admin', admin);
    assert.strictEqual(a.body.users.find((u) => u.id === asha.id).suggestion, '1');
    assert.strictEqual(a.body.users.find((u) => u.id === newbie.id).suggestion, null);
    assert.ok(!JSON.stringify(a.body).includes('good-key'));
    assert.strictEqual((await call('PUT', `/admin/links/${asha.id}`, admin, { lmsId: '1' })).status, 200);
    assert.strictEqual((await call('PUT', `/admin/links/${newbie.id}`, admin, { lmsId: '1' })).status, 409);
    assert.strictEqual((await call('PUT', `/admin/links/${newbie.id}`, admin, { lmsId: '99' })).status, 404);
    assert.strictEqual((await call('PUT', '/admin/links/nobody', admin, { lmsId: '2' })).status, 404);
    await call('PUT', `/admin/links/${ravi.id}`, admin, { lmsId: '2' });
  });
  await test('employee: own details, colleagues only as rank, name, score, calls, appointments', async () => {
    const { body } = await call('GET', '/overview?period=month', asha);
    assert.strictEqual(body.me.id, '1');
    assert.strictEqual(body.me.days.length, 16);
    assert.strictEqual(body.me.followUps.overdue, 3);
    assert.deepStrictEqual(body.team, []);
    assert.deepStrictEqual(body.leaderboard.map((r) => r.name).sort(), ['Asha LMS', 'Ravi LMS']); // manager is not on the board
    const peer = body.leaderboard.find((r) => r.name === 'Ravi LMS');
    assert.deepStrictEqual(Object.keys(peer).sort(), ['appointments', 'calls', 'id', 'name', 'rank', 'score', 'you']);
    assert.strictEqual(peer.id, null);
    assert.strictEqual((await call('GET', '/people/2', asha)).status, 404);
    assert.strictEqual((await call('GET', '/people/1', asha)).status, 200);
    assert.strictEqual((await call('GET', '/targets', asha)).status, 403);
  });
  await test('manager: own team only, from Studio or from the LMS', async () => {
    let { body } = await call('GET', '/overview', boss);
    assert.deepStrictEqual(body.team.map((t) => t.id), ['1']);
    assert.strictEqual(body.leaderboard.length, 2);
    assert.strictEqual((await call('GET', '/people/2', boss)).status, 404);
    await authStore.updateUser(dataDir, asha.id, { managerId: null });
    assert.deepStrictEqual((await call('GET', '/overview', boss)).body.team, []);
    await call('PUT', `/admin/links/${boss.id}`, admin, { lmsId: '3' });
    ({ body } = await call('GET', '/overview', boss));
    assert.strictEqual(body.me, null); // not on the board: no personal score
    assert.deepStrictEqual(body.team.map((t) => t.id), ['1']);
  });
  await test('admin sees everyone; on/off the leaderboard', async () => {
    assert.strictEqual((await call('GET', '/overview', admin)).body.team.length, 2);
    await call('PATCH', '/admin/people/3', admin, { onBoard: true });
    assert.strictEqual((await call('GET', '/overview', admin)).body.team.length, 3);
    await call('PATCH', '/admin/people/3', admin, { onBoard: false });
    assert.strictEqual((await call('GET', '/overview', admin)).body.team.length, 2);
  });

  await test('this month: each role gets its own people; the same for every chosen period', async () => {
    const get = async (u, q = '') => (await call('GET', `/overview${q}`, u)).body.month;
    const own = await get(asha);
    assert.deepStrictEqual([own.own, own.people, own.team, own.sales.achieved], [true, 1, [], 1500.5]);
    assert.ok(!JSON.stringify(own).includes('Ravi'));
    const team = await get(boss);
    assert.deepStrictEqual(team.team.map((t) => t.name), ['Asha LMS']);
    const all = await get(admin);
    assert.deepStrictEqual([all.team.length, all.sales.target, all.sales.achieved, all.days.length], [2, 1500000, 1500.5, 31]);
    assert.strictEqual(all.days[15].done, 1500.5);
    assert.strictEqual(all.days[16].done, null);
    assert.strictEqual(all.days[30].plan, all.sales.target);
    assert.strictEqual(all.score, Math.round((await call('GET', '/overview', admin)).body.team.reduce((a, t) => a + t.score, 0) / 2));
    assert.deepStrictEqual(all.team.find((t) => t.id === '1').conversion.calls, { done: 2, of: 14, percent: 14.3 });
    assert.deepStrictEqual(await get(admin, '?period=7d'), all);
    assert.strictEqual(await get(newbie), null);
  });

  console.log('leads and proposals');
  const stamp = (n) => `2026-12-${String(n).padStart(2, '0')}T10:00:00+05:30`;
  const mockLead = (id, who, n) => ({ id, company: `Lead firm ${id}`, requirement_details: 'private note', stage: 'validated', is_lost: false, assigned_employee: { id: who, name: 'x' }, created_at: stamp(1), updated_at: stamp(n) });
  const mockSale = (id, who, n, o = {}) => ({ id, lead_id: 900 + id, customer: `Firm ${id}`, employee_id: who, amount: 100000, status: 'open', stage: 'sent', sent_at: '2026-12-10', created_at: stamp(1), updated_at: stamp(n), ...o });
  const pipeOf = async (u) => (await call('GET', '/overview', u)).body;
  await test('not copied yet, or no permission: no sections, admins see why, activity still works', async () => {
    assert.strictEqual((await pipeOf(admin)).pipeline, null);
    mock.pipe = '403';
    assert.strictEqual((await sync.runSync(dataDir)).ok, true);
    const a = await pipeOf(admin);
    assert.strictEqual(a.pipeline, null);
    assert.match(a.freshness.pipelineError, /leads:read and sales:read/);
    assert.strictEqual('forecast' in a.month.sales, false);
    assert.strictEqual('pipelineError' in (await pipeOf(boss)).freshness, false);
  });
  await test('first copy reads every page; later ones only what changed; notes and lead names are not stored', async () => {
    Object.assign(mock, { pipe: 'ok', pageSize: 2, leads: [1, 2, 3, 4, 5].map((n) => mockLead(n, n % 2 + 1, n)), sales: [mockSale(1, 1, 1), mockSale(2, 2, 2), mockSale(3, 2, 3, { status: 'hold' }), mockSale(4, 1, 4, { status: 'won' }), mockSale(5, 3, 5)] });
    mock.pipeHits = [];
    await sync.runSync(dataDir);
    assert.deepStrictEqual(mock.pipeHits.map((h) => [h.kind, h.page]), [['leads', '1'], ['leads', '2'], ['leads', '3'], ['sales', '1'], ['sales', '2'], ['sales', '3']]);
    const kept = await store.listPipeline(dataDir);
    assert.deepStrictEqual([kept.leads.length, kept.deals.length], [5, 5]);
    assert.ok(!/private note|Lead firm|Firm 4/.test(JSON.stringify(kept)));
    mock.sales.find((s) => s.id === 2).status = 'won';
    mock.sales.find((s) => s.id === 2).updated_at = stamp(6);
    mock.pipeHits = [];
    await sync.runSync(dataDir);
    assert.ok(mock.pipeHits.length <= 4, JSON.stringify(mock.pipeHits));
    const after = (await store.listPipeline(dataDir)).deals.find((d) => d.id === '2');
    assert.deepStrictEqual([after.status, after.company], ['won', '']);
  });
  await test('each role gets only its own deals; the forecast adds won and expected', async () => {
    const a = await pipeOf(admin);
    assert.deepStrictEqual(a.pipeline.deals.map((d) => d.company).sort(), ['Firm 1', 'Firm 3']);
    assert.deepStrictEqual([a.pipeline.others, a.pipeline.expected, a.month.sales.forecast], [1, 50000, Math.round(1500.5 + 50000)]); // Firm 5 belongs to someone not on the board
    for (const u of [boss, asha]) {
      const p = (await pipeOf(u)).pipeline;
      assert.deepStrictEqual([p.deals.map((d) => d.company), p.others], [['Firm 1'], 0]);
      assert.ok(!/Firm [2345]|Ravi/.test(JSON.stringify(p)));
    }
    assert.strictEqual((await pipeOf(newbie)).pipeline, null);
  });
  await test('revenue per month and the chance to reach the target, per role', async () => {
    const kept = await store.listDays(dataDir, '2025-12-01', '2026-11-30');
    const put = async (rows) => { clock += 1000; await store.saveDays(dataDir, '2025-12-01', '2026-11-30', rows); };
    // Person 1 reaches enough after mid-month in July, September and November; person 3 is not on the board.
    const big = [['06-02', 100000, 1], ['07-28', 2000000, 2], ['08-03', 100000, 1], ['09-28', 2000000, 2], ['10-02', 100000, 1], ['11-27', 2000000, 2]];
    const rows = big.map(([d, v, n]) => day(1, `2026-${d}`, { sales_value: v, sales: n }))
      .concat(day(2, '2026-11-03', { sales_value: 50000, sales: 1 }), day(3, '2026-10-28', { sales_value: 9000000, sales: 4 }));
    await put(rows);
    try {
      const a = await pipeOf(admin);
      const r = a.revenue;
      const last = r.months.slice(-7);
      assert.deepStrictEqual(last.map((m) => [m.month, m.won, m.sales]), [['2026-06', 100000, 1], ['2026-07', 2000000, 2], ['2026-08', 100000, 1], ['2026-09', 2000000, 2], ['2026-10', 100000, 1], ['2026-11', 2050000, 3], ['2026-12', 1500.5, a.month.salesCount]]);
      assert.ok(r.months.length <= 12 && r.months.every((m, i) => !i || m.month > r.months[i - 1].month));
      assert.deepStrictEqual([last[6].current, last[6].expected, r.change, r.lastMonth, r.withSales], [true, 50000, Math.round(((a.month.sales.forecast - 2050000) / 2050000) * 100), '2026-11', 6]);
      assert.deepStrictEqual(a.month.sales.probability, { percent: 50, reached: 3, of: 6 });
      const boss1 = await pipeOf(boss);
      assert.strictEqual(boss1.revenue.months.find((m) => m.month === '2026-11').won, 2000000); // only Asha
      const own = await pipeOf(asha);
      assert.strictEqual(own.revenue, null); // section 07 is for managers and admins
      assert.deepStrictEqual(own.month.sales.probability, { percent: 50, reached: 3, of: 6 });
      // Five months with sales are not enough.
      await put(rows.filter((x) => x.date !== '2026-06-02'));
      const five = await pipeOf(admin);
      assert.deepStrictEqual([five.month.sales.probability, five.revenue.withSales], [null, 5]);
    } finally { await put(kept.map((d) => ({ ...d, employee_id: d.lms_id }))); }
  });
  await test('what is deleted in the LMS goes with a full copy; a failed copy keeps the last good one', async () => {
    mock.sales = mock.sales.filter((s) => s.id !== 1);
    clock += 1000;
    await sync.runSync(dataDir, { full: true });
    assert.deepStrictEqual((await store.listPipeline(dataDir)).deals.map((d) => d.id).sort(), ['2', '3', '4', '5']);
    mock.pipe = 'odd';
    await sync.runSync(dataDir, { full: true });
    assert.strictEqual((await store.listPipeline(dataDir)).deals.length, 4);
    mock.pipe = null;
    await sync.runSync(dataDir, { full: true });
    const a = await pipeOf(admin);
    assert.deepStrictEqual([a.pipeline.deals.length, a.pipeline.stale], [1, true]);
    mock.pipe = 'ok';
    await sync.runSync(dataDir);
    assert.strictEqual((await pipeOf(admin)).pipeline.stale, false);
  });
  await test('chances: admins only, 0 to 100, used right away', async () => {
    const c = { being_prepared: 10, sent: 50, hold: 30 };
    assert.strictEqual((await call('PUT', '/admin/chances', boss, c)).status, 403);
    for (const x of [{ ...c, hold: 101 }, { ...c, sent: null }, { sent: 5 }, {}]) assert.strictEqual((await call('PUT', '/admin/chances', admin, x)).status, 400);
    const r = await call('PUT', '/admin/chances', admin, c);
    assert.deepStrictEqual(r.body.chances.map((x) => x.percent), [10, 50, 30]);
    assert.strictEqual((await pipeOf(admin)).pipeline.expected, 30000);
    mock.pipe = null;
  });

  await test('advisor through the API: once a day, own scope only, a task once', async () => {
    mock.pipe = 'ok';
    mock.sales = [mockSale(11, 1, 7, { amount: 900000, sent_at: '2026-10-01' }), mockSale(12, 2, 7, { amount: 400000 })];
    await sync.runSync(dataDir, { full: true });
    let asked = 0;
    service.setAdvisorLlm(() => ({ sendMessage: async () => { asked++; return { content: 'not json' }; } }));
    const a = (await call('GET', '/advisor', admin)).body.advice;
    assert.ok(a.tips.length >= 1 && a.tips.length <= 5, JSON.stringify(a));
    assert.strictEqual(a.tips[0].title, 'Call Firm 11 today');
    assert.deepStrictEqual([a.tips[0].assignee, a.tips[0].canTask], ['Asha', true]);
    assert.ok(asked > 0 && a.tips.every((t) => t.ai === false));
    const again = asked;
    assert.deepStrictEqual((await call('GET', '/advisor', admin)).body.advice, a);
    assert.strictEqual(asked, again, 'written once a day');
    assert.ok(!JSON.stringify((await call('GET', '/advisor', asha)).body).includes('Firm 12'));
    assert.ok(!JSON.stringify((await call('GET', '/advisor', boss)).body).includes('Firm 12'));
    assert.strictEqual((await call('GET', '/advisor', newbie)).body.advice.tips.length, 0);
    const t1 = await call('POST', `/advisor/tasks/${a.tips[0].id}`, admin);
    assert.strictEqual(t1.status, 201);
    const id = t1.body.advice.tips[0].taskId;
    assert.ok(id);
    assert.strictEqual((await call('POST', `/advisor/tasks/${a.tips[0].id}`, admin)).body.advice.tips[0].taskId, id);
    const task = (await require('../src/tasks/store').listTasks(dataDir, {})).filter((t) => t.id === id);
    assert.deepStrictEqual([task.length, task[0].assigned_to_id, task[0].assigned_by_id, task[0].priority, task[0].title], [1, asha.id, admin.id, 'high', 'Call Firm 11 today']);
    assert.strictEqual((await call('POST', `/advisor/tasks/${a.tips[0].id}`, ravi)).status, 404); // not among Ravi's tips
    assert.strictEqual((await call('POST', '/advisor/tasks/nothing', admin)).status, 404);
    clock += 61000;
    const fresh = (await call('POST', '/advisor/refresh', admin)).body.advice;
    assert.ok(asked > again && fresh.tips[0].taskId === id, 'a refresh keeps the task');
    service.setAdvisorLlm(() => null);
    mock.pipe = null;
  });

  console.log('targets and settings');
  await test('starter values until an admin saves; a person overrides only what is set', async () => {
    assert.strictEqual((await call('GET', '/targets', admin)).body.default.starter, true);
    const all = { calls_day: 20, connected_day: 10, appointments_month: 10, proposals_month: 5, sales_value_month: 0 };
    const r = await call('PUT', '/targets/default', admin, all);
    assert.strictEqual(r.body.default.starter, false);
    assert.strictEqual((await call('PUT', '/targets/1', boss, { calls_day: 50 })).status, 200);
    const { body } = await call('GET', '/people/1', asha);
    assert.deepStrictEqual(body.person.goals.map((g) => g.target), [50, 10, 10, 5, 0]);
    // The first company default covers earlier days; a personal target starts today.
    const calls = body.person.goals[0];
    assert.ok(calls.changed && calls.expected > 13 * 20 && calls.expected < 14 * 50, JSON.stringify(calls));
    const last = await call('GET', '/people/1?period=last_month', asha);
    assert.strictEqual(last.body.person.goals[0].target, 20);
  });
  await test('managers cannot set the default, other teams or themselves; bad numbers refused', async () => {
    for (const key of ['default', '2', '3']) assert.strictEqual((await call('PUT', `/targets/${key}`, boss, { calls_day: 1 })).status, 403);
    assert.strictEqual((await call('PUT', '/targets/1', asha, { calls_day: 1 })).status, 403);
    assert.strictEqual((await call('PUT', '/targets/999', admin, { calls_day: 1 })).status, 403);
    for (const v of [-1, 'abc', 5000, true]) assert.strictEqual((await call('PUT', '/targets/1', admin, { calls_day: v })).status, 400);
    assert.strictEqual((await call('PUT', '/targets/default', admin, { calls_day: 5 })).status, 400);
  });
  await test('settings are checked', async () => {
    const good = { ...store.getSettings(dataDir) };
    assert.strictEqual((await call('PUT', '/admin/settings', admin, good)).status, 200);
    for (const x of [{ workdays: [] }, { dayEnd: '08:00' }, { dayStart: '25:00' }, { alerts: {} }]) {
      assert.strictEqual((await call('PUT', '/admin/settings', admin, { ...good, ...x })).status, 400);
    }
  });

  console.log('days off');
  await test('holidays: admins change them, managers read them, employees neither', async () => {
    assert.strictEqual((await call('GET', '/calendar', asha)).status, 403);
    assert.strictEqual((await call('PUT', '/holidays/2026-12-08', boss, { name: 'X' })).status, 403);
    assert.strictEqual((await call('DELETE', '/holidays/2026-12-08', boss)).status, 403);
    for (const d of ['2026-02-31', 'today', '2026-13-01']) assert.strictEqual((await call('PUT', `/holidays/${d}`, admin, { name: 'X' })).status, 400);
    assert.strictEqual((await call('PUT', '/holidays/2026-12-08', admin, { name: ' ' })).status, 400);
    const before = (await call('GET', '/people/1', asha)).body.person;
    await call('PUT', '/holidays/2026-12-08', admin, { name: 'Festival' });
    assert.deepStrictEqual((await call('GET', '/calendar', boss)).body.holidays, [{ date: '2026-12-08', name: 'Festival' }]);
    const now = (await call('GET', '/people/1', asha)).body.person;
    assert.strictEqual(Math.round((before.workdays - now.workdays) * 10) / 10, 1);
    const d = now.days.find((x) => x.date === '2026-12-08');
    assert.deepStrictEqual([d.workday, d.off], [false, 'Festival']);
  });
  await test('leave: own team only, checked, no overlap', async () => {
    const add = (as, b) => call('POST', '/leave', as, b);
    assert.strictEqual((await add(asha, { personId: '1', from: '2026-12-10' })).status, 403);
    assert.strictEqual((await add(boss, { personId: '2', from: '2026-12-10' })).status, 403);
    assert.strictEqual((await add(boss, { personId: '3', from: '2026-12-10' })).status, 403); // not for yourself
    assert.strictEqual((await add(admin, { personId: 'default', from: '2026-12-10' })).status, 403);
    for (const b of [{ from: 'x' }, { from: '2026-12-10', to: '2026-12-09' }, { from: '2026-12-10', to: '2028-12-10' }, { from: '2026-12-10', to: '2026-12-11', half: true }]) {
      assert.strictEqual((await add(boss, { personId: '1', ...b })).status, 400);
    }
    const r = await add(boss, { personId: '1', from: '2026-12-10', to: '2026-12-11' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await add(admin, { personId: '1', from: '2026-12-11', half: true })).status, 409);
    assert.strictEqual((await call('GET', '/people/1', asha)).body.person.days.find((x) => x.date === '2026-12-11').off, 'On leave');
    await add(admin, { personId: '2', from: '2026-12-11' });
    const seen = (await call('GET', '/calendar', boss)).body;
    assert.deepStrictEqual(seen.leave.map((l) => l.personId), ['1']);
    const other = (await call('GET', '/calendar', admin)).body.leave.find((l) => l.personId === '2');
    assert.strictEqual((await call('DELETE', `/leave/${other.id}`, boss)).status, 404);
    for (const l of (await call('GET', '/calendar', admin)).body.leave) assert.strictEqual((await call('DELETE', `/leave/${l.id}`, admin)).status, 200);
    await call('DELETE', '/holidays/2026-12-08', admin);
  });
  await test('start date: admins only, survives a sync', async () => {
    assert.strictEqual((await call('PATCH', '/admin/people/1', boss, { startDate: '2026-12-14' })).status, 403);
    assert.strictEqual((await call('PATCH', '/admin/people/1', admin, { startDate: '2026-02-30' })).status, 400);
    await call('PATCH', '/admin/people/1', admin, { startDate: '2026-12-14' });
    await sync.runSync(dataDir);
    const p = (await call('GET', '/people/1', asha)).body.person;
    assert.deepStrictEqual([p.days[0].off, p.workdays], ['Before start date', 2.7]);
    await call('PATCH', '/admin/people/1', admin, { startDate: null });
    assert.strictEqual((await store.listPeople(dataDir)).find((x) => x.lms_id === '1').start_date, null);
  });

  console.log('date reports');
  const rep = (as, id, q) => call('GET', `/report/person/${id}?${q}`, as);
  await test('dates are checked', async () => {
    for (const q of ['from=2026-12-01', 'from=2026-02-31&to=2026-12-01', 'from=2026-12-10&to=2026-12-01', 'from=2026-12-01&to=2026-12-17', 'from=2025-12-15&to=2025-12-20']) {
      for (const url of ['/overview', '/people/1', '/report/person/1', '/report/overall']) assert.strictEqual((await call('GET', `${url}?${q}`, admin)).status, 400, url + q);
    }
    const r = await call('GET', '/overview?from=2025-12-16&to=2026-12-16', admin);
    assert.deepStrictEqual([r.status, r.body.period, r.body.bounds], [200, { key: 'custom', from: '2025-12-16', to: '2026-12-16' }, { min: '2025-12-16', max: '2026-12-16' }]);
  });
  await test('who may open which report', async () => {
    const q = 'from=2026-12-01&to=2026-12-15';
    assert.strictEqual((await rep(asha, '2', q)).status, 404);
    assert.strictEqual((await rep(boss, '2', q)).status, 404);
    assert.strictEqual((await rep(asha, 'default', q)).status, 404);
    assert.strictEqual((await call('GET', `/report/overall?${q}`, asha)).status, 403);
    assert.strictEqual((await rep(blocked, 'me', q)).status, 403);
    const mine = (await rep(asha, 'me', q)).body;
    assert.deepStrictEqual([mine.report.id, mine.report.own, mine.people], ['1', true, [{ id: '1', name: 'Asha LMS' }]]);
    assert.strictEqual((await rep(newbie, 'me', q)).body.report, null);
    assert.deepStrictEqual((await rep(boss, 'me', q)).body.people.map((p) => p.id), ['1']);
    assert.deepStrictEqual((await call('GET', `/report/overall?${q}`, boss)).body.rows.map((r) => r.id), ['1']);
    assert.strictEqual((await call('GET', `/report/overall?${q}`, admin)).body.rows.length, 2);
  });
  await test("the plan's example through the API: 330 ideal, 297 made, gap -33, 90%", async () => {
    const kept = await store.listDays(dataDir, '2026-12-01', '2026-12-15');
    const days = Array.from({ length: 11 }, (_, i) => day(2, `2026-12-${String([1, 2, 3, 4, 5, 7, 9, 11, 12, 14, 15][i]).padStart(2, '0')}`, { calls: 27, calls_connected: 10 }));
    await store.saveDays(dataDir, '2026-12-01', '2026-12-15', days.concat(day(2, '2026-12-15', { calls: 27, follow_ups_completed: 4, follow_ups_on_time: 3 })));
    await store.saveDays(dataDir, '2026-11-16', '2026-11-30', [day(2, '2026-11-20', { calls: 270 })]);
    await store.setTarget(dataDir, '2', { calls_day: 30 }, admin.id, '2026-01-01');
    await store.saveHoliday(dataDir, { date: '2026-12-08', name: 'Festival' });
    await store.addLeave(dataDir, { lmsId: '2', from: '2026-12-10', to: '2026-12-10' });
    const { report, previous } = (await rep(ravi, '2', 'from=2026-12-01&to=2026-12-15')).body;
    const c = report.goals[0];
    assert.deepStrictEqual([report.workdays, c.expected, c.actual, c.gap, c.percent], [11, 330, 297, -33, 90]);
    assert.deepStrictEqual([previous, c.before, c.change], [{ from: '2026-11-16', to: '2026-11-30' }, 270, 10]);
    assert.deepStrictEqual(report.daysOff, [{ date: '2026-12-08', reason: 'Festival' }, { date: '2026-12-10', reason: 'On leave' }]);
    assert.deepStrictEqual([report.followUps.percent, report.overdue], [75, null]);
    assert.strictEqual(report.breakdown.unit, 'day');
    const total = (k) => report.breakdown.rows.reduce((a, r) => a + r.goals[0][k], 0);
    assert.deepStrictEqual([total('ideal'), total('actual')], [330, 297]); // the rows add up to the total
    const all = (await call('GET', '/report/overall?from=2026-12-01&to=2026-12-15', admin)).body;
    const row = all.rows.find((r) => r.id === '2');
    assert.deepStrictEqual([row.goals[0].ideal, row.goals[0].percent, row.score], [330, 90, report.score]);
    assert.strictEqual(all.total[0].actual, all.rows.reduce((a, r) => a + r.goals[0].actual, 0));
    // the Excel file: the same numbers, names never as formulas
    const people = await store.listPeople(dataDir);
    const oddName = '=HYPERLINK("http://x.test","<Ravi> & co")\u0007';
    const again = (name) => store.savePeople(dataDir, people.filter((p) => p.active).map((p) => ({ ...p, id: p.lms_id, manager_id: p.manager_lms_id, name: p.lms_id === '2' ? name || p.name : p.name })), people.map((p) => ({ ...p, employee_id: p.lms_id })));
    await again(oddName);
    const book = await excel('from=2026-12-01&to=2026-12-15', admin);
    assert.strictEqual(book.status, 200);
    assert.match(book.disposition, /sales-health_2026-12-01_to_2026-12-15\.xlsx/);
    const [one, two] = book.sheets;
    assert.ok(!/<f[ >]/.test(one + two), 'no formulas');
    const line = one.match(/<row r="\d+"[^>]*>(?:(?!<\/row>).)*HYPERLINK.*?<\/row>/)[0];
    assert.ok(line.includes('=HYPERLINK(&quot;http://x.test&quot;,&quot;&lt;Ravi&gt; &amp; co&quot;)</t>'), line.slice(0, 300));
    assert.deepStrictEqual([...line.matchAll(/<v>(.*?)<\/v>/g)].slice(0, 6).map((m) => Number(m[1])), [report.score, 11, 330, 297, -33, 0.9]);
    assert.ok(one.includes('1 Dec 2026 to 15 Dec 2026') && one.includes('LMS: 16 Dec 2026'));
    for (const head of ['Calls to appointments %', 'Leads received', 'Sales won', 'Leads to sales %']) assert.ok(one.includes(head), head);
    assert.ok(!two.includes('Leads received'));
    const daily = [...two.matchAll(/<row [^>]*>.*?<\/row>/g)].map((m) => m[0]).filter((x) => x.includes('HYPERLINK'));
    assert.strictEqual(daily.length, report.breakdown.rows.length);
    assert.ok(daily.some((x) => x.includes('Festival')) && daily[0].includes('<v>46357</v>')); // 1 Dec 2026 as a real date
    const bossBook = await excel('from=2026-12-01&to=2026-12-15', boss);
    assert.ok(!bossBook.sheets.join('').includes('HYPERLINK') && bossBook.sheets[0].includes('Asha LMS'));
    assert.strictEqual((await excel('from=2026-12-01&to=2026-12-15', ravi)).status, 403);
    assert.strictEqual((await excel('from=2026-12-15&to=2026-12-01', admin)).status, 400);
    await again();
    // the earliest dates have nothing before them
    const first = (await rep(ravi, '2', 'from=2025-12-16&to=2025-12-31')).body;
    assert.deepStrictEqual([first.previous, first.report.goals[0].change, first.report.scoreChange], [null, null, null]);
    await store.removeHoliday(dataDir, '2026-12-08');
    for (const l of await store.listLeave(dataDir)) await store.removeLeave(dataDir, l.id);
    await store.setTarget(dataDir, '2', {}, admin.id, '2026-01-01');
    await store.saveDays(dataDir, '2026-11-16', '2026-11-30', []);
    await store.saveDays(dataDir, '2026-12-01', '2026-12-15', kept.map((d) => ({ ...d, employee_id: d.lms_id })));
  });

  console.log('daily email');
  await test('settings: admins only, 19:30 by default, checked and kept', async () => {
    for (const [m, u] of [['GET', ''], ['PUT', ''], ['GET', `/preview?user=${boss.id}&date=2026-12-15`], ['GET', `/preview.xlsx?user=${boss.id}&date=2026-12-15`]]) {
      assert.strictEqual((await call(m, `/admin/daily-email${u}`, boss, m === 'PUT' ? {} : undefined)).status, 403);
      assert.strictEqual((await call(m, `/admin/daily-email${u}`, null, m === 'PUT' ? {} : undefined)).status, 401);
    }
    const first = (await call('GET', '/admin/daily-email', admin)).body;
    assert.strictEqual(first.time, '19:30');
    assert.deepStrictEqual(first.extra, []);
    const put = (b) => call('PUT', '/admin/daily-email', admin, b);
    for (const b of [{ time: '25:00' }, { time: '' }, { time: '19:00', extra: ['nope'] }, { time: '19:00', extra: ['a@b.test, c@d.test'] }, { time: '19:00', extra: ['x@y.test\r\nBcc: z@y.test'] },
      { time: '19:00', extra: ['<b>@y.test'] }, { time: '19:00', extra: [''] }, { time: '19:00', extra: ['MAYA@x.test'] }, { time: '19:00', extra: Array.from({ length: 21 }, (_, i) => `p${i}@y.test`) }]) assert.strictEqual((await put(b)).status, 400, JSON.stringify(b));
    const { body } = await put({ time: '20:15', extra: [' Boss@Head.test ', 'boss@head.test'], evil: 1 });
    assert.deepStrictEqual([body.time, body.extra], ['20:15', ['boss@head.test']]);
    assert.deepStrictEqual(store.getDailyEmail(dataDir), { on: false, time: '20:15', extra: ['boss@head.test'], since: 0 });
  });
  await test('who gets it, and why someone does not', async () => {
    const { receivers } = (await call('GET', '/admin/daily-email', admin)).body;
    const of = (u) => receivers.find((r) => r.id === u.id);
    assert.ok(receivers.every((r) => ['admin', 'manager'].includes(r.role)));
    assert.strictEqual(of(admin).everyone, true);
    assert.strictEqual(of(admin).skip, '');
    assert.deepStrictEqual([of(boss).everyone, of(boss).people, of(boss).skip], [false, 1, '']);
    const alone = await mk('Lena', 'manager');
    const list = await service.reportReceivers(dataDir);
    assert.strictEqual(list.list.find((r) => r.id === alone.id).skip, 'Nobody reports to them');
    await store.addLeave(dataDir, { lmsId: '3', from: '2026-12-16', to: '2026-12-16', half: false }, admin.id);
    const away = await service.reportReceivers(dataDir);
    assert.strictEqual(away.list.find((r) => r.id === boss.id).skip, 'On leave today');
    for (const l of (await store.listLeave(dataDir)).filter((x) => x.lms_id === '3')) await store.removeLeave(dataDir, l.id);
    await authStore.deleteUser(dataDir, alone.id);
  });
  await test("a manager's email has only their team, in the text, the page and the Excel", async () => {
    const at = (u, d) => call('GET', `/admin/daily-email/preview?user=${u.id}&date=${d}`, admin);
    const mine = (await at(boss, '2026-12-15')).body;
    for (const part of [mine.html, mine.text]) assert.ok(part.includes('Asha LMS') && !part.includes('Ravi LMS') && part.includes('Your team'));
    const all = (await at(admin, '2026-12-15')).body;
    for (const part of [all.html, all.text]) assert.ok(part.includes('Asha LMS') && part.includes('Ravi LMS') && part.includes('Everyone'));
    assert.match(mine.subject, /^Sales report, Tue 15 Dec: \d+ calls?, \d+% of target$/);
    assert.strictEqual((await at(asha, '2026-12-15')).status, 404);
    for (const d of ['2026-12-17', '2020-01-01', '2026-02-31', '']) assert.strictEqual((await at(boss, d)).status, 400, d);
  });
  await test('today counts against the whole day, and the Excel says the same', async () => {
    const data = await service.dailyReport(dataDir, boss, '2026-12-16', clock);
    const asha1 = data.people.find((p) => p.name === 'Asha LMS');
    const target = (await call('GET', '/targets', admin)).body;
    const full = target.people.find((p) => p.name === 'Asha LMS').calls_day ?? target.default.calls_day;
    assert.strictEqual(asha1.callsTarget, full);
    const partly = (await call('GET', '/report/overall?from=2026-12-16&to=2026-12-16', boss)).body;
    assert.ok(partly.total[0].ideal < full, 'the page still counts the passed part');
    const { name, file } = await service.dailyExcel(dataDir, boss, '2026-12-16', clock);
    assert.strictEqual(name, 'sales-report_2026-12-16.xlsx');
    const zip = await require('jszip').loadAsync(file);
    const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
    assert.ok(sheet.includes('Asha LMS') && !sheet.includes('Ravi LMS') && !sheet.includes('Today counts by'));
    assert.ok(sheet.includes(`<v>${full}</v>`));
  });
  await test('holiday and weekly day off are marked; leave is shown and not blamed', async () => {
    assert.strictEqual((await service.dailyReport(dataDir, admin, '2026-12-13', clock)).dayOff, 'Not a workday');
    await store.saveHoliday(dataDir, { date: '2026-12-16', name: 'Founders day' }, admin.id);
    assert.strictEqual((await service.dailyReport(dataDir, admin, '2026-12-16', clock)).dayOff, 'Founders day');
    await store.removeHoliday(dataDir, '2026-12-16');
    await store.addLeave(dataDir, { lmsId: '2', from: '2026-12-16', to: '2026-12-16', half: false }, admin.id);
    const mail = await service.dailyEmail(dataDir, admin, '2026-12-16', { link: 'https://s.test', now: clock });
    assert.match(mail.text, /- Ravi LMS: On leave/);
    assert.ok(!mail.text.split('Each person')[0].includes('Ravi LMS'));
    for (const l of (await store.listLeave(dataDir)).filter((x) => x.lms_id === '2' && x.from_date === '2026-12-16')) await store.removeLeave(dataDir, l.id);
  });
  await test('the email: empty day, old numbers, names are text, long lists, size', async () => {
    const { reportEmail } = require('../src/salesHealth/reportEmail');
    const person = (x) => ({ name: 'P', off: '', away: false, calls: 30, callsTarget: 30, callsPercent: 100, connected: 9, appointments: 1, proposals: 0, salesValue: 0, overdue: 0, score: 80, status: 'on_track', ...x });
    const base = { date: '2026-12-16', isToday: true, currency: 'INR', timeZone: 'Asia/Kolkata', idle: false, stale: false, behindAt: 60, lastSuccessAt: ist('2026-12-16', '19:28'),
      total: [{ key: 'calls', label: 'Calls', ideal: 100, actual: 1, percent: 1 }, { key: 'sales_value', label: 'Sales value', money: true, ideal: 0, actual: 0, percent: null }], people: [person()] };
    const make = (x) => reportEmail({ ...base, ...x }, { who: 'Everyone', link: 'https://s.test/?a=1&b="2"' });
    assert.strictEqual(make({}).subject, 'Sales report, Wed 16 Dec: 1 call, 1% of target');
    assert.ok(!make({}).html.includes('Needs attention') && !make({}).html.includes('Sales value') && make({}).html.includes('19:28'));
    const empty = make({ idle: true, people: [person({ calls: 0, callsPercent: 0, name: 'Quiet' }), person({ name: 'Late', calls: 0, callsPercent: 0, overdue: 2 })] });
    assert.match(empty.subject, /nothing logged$/);
    assert.ok(empty.text.includes('Nobody logged any activity') && !empty.text.includes('Quiet') && empty.text.includes('Late: 2 overdue follow-ups'));
    const old = make({ stale: true, idle: true });
    assert.match(old.subject, /out of date$/);
    assert.ok(old.html.includes('last read on') && !old.html.includes('Nobody logged'));
    const evil = make({ people: [person({ name: '<img src=x onerror=1>"', calls: 0, callsPercent: 0, off: '<b>x' })] });
    assert.ok(!evil.html.includes('<img') && !evil.html.includes('<b>x') && evil.html.includes('&lt;img') && evil.html.includes('b=&quot;2&quot;'));
    const look = make({ people: [person({ name: 'Zero', calls: 0, callsPercent: 0 }), person({ name: 'Low', calls: 17, callsPercent: 57 }), person({ name: 'Edge', calls: 18, callsPercent: 60 }), person({ name: 'Free', calls: 0, callsTarget: 0, callsPercent: null })] });
    const part = look.text.split('Needs attention')[1].split('Each person')[0];
    assert.ok(part.includes('Zero: no calls logged') && part.includes('Low: 17 calls, 57% of target') && !part.includes('Edge') && !part.includes('Free'));
    const many = make({ people: Array.from({ length: 200 }, (_, i) => person({ name: `A rather long LMS person name ${i}`, calls: 0, callsPercent: 0, overdue: 12, off: 'Half-day leave', status: 'needs_help' })) });
    assert.ok(many.html.includes('And 140 more in the Excel file') && many.html.includes('and 185 more'));
    assert.ok(Buffer.byteLength(many.html) < 100000, `${Buffer.byteLength(many.html)} bytes`);
  });

  console.log('alerts');
  await test('no alerts on a holiday or to someone on leave', async () => {
    await store.saveHoliday(dataDir, { date: '2026-12-16', name: 'Off' });
    assert.deepStrictEqual(await service.runAlerts(dataDir, clock), []);
    await store.removeHoliday(dataDir, '2026-12-16');
    const t = ist('2026-12-18', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: t });
    await store.addLeave(dataDir, { lmsId: '1', from: '2026-12-18', to: '2026-12-18' });
    // Asha is on leave: nothing for her. Ravi still gets his morning plan.
    assert.deepStrictEqual(await service.runAlerts(dataDir, t), [`morning:${ravi.id}`]);
    for (const l of await store.listLeave(dataDir)) await store.removeLeave(dataDir, l.id);
    store.patchStatus(dataDir, { lastSuccessAt: clock });
  });
  await test('15:30: behind target reaches only the person who is behind, once', async () => {
    assert.deepStrictEqual((await service.runAlerts(dataDir, clock)).sort(), [`behind:${asha.id}`, `behind:${ravi.id}`].sort());
    assert.deepStrictEqual(await service.runAlerts(dataDir, clock + 60000), []);
    const [msg] = await alertsFor(asha);
    assert.match(msg, /5 calls logged today\. Your target is 50\..*about 33/);
  });
  await test('09:30: overdue follow-ups, next day again', async () => {
    const t = ist('2026-12-17', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: t - 60000 });
    const tasks = require('../src/tasks/store');
    const by = { type: 'human', id: boss.id };
    const open = ['todo', 'in_progress', 'pending', 'under_review'];
    const lateBefore = (await tasks.listTasks(dataDir, { assignedTo: asha.id, limit: 1000 }))
      .filter((x) => x.assigned_to_id === asha.id && open.includes(x.status) && x.due_date && x.due_date < ist('2026-12-17', '00:00')).length;
    const made = [
      await tasks.createTask(dataDir, { title: 'Due today', assignedTo: { type: 'human', id: asha.id }, assignedBy: by, dueDate: ist('2026-12-17', '17:00') }),
      await tasks.createTask(dataDir, { title: 'Late one', assignedTo: { type: 'human', id: asha.id }, assignedBy: by, dueDate: ist('2026-12-15', '17:00') }),
      await tasks.createTask(dataDir, { title: 'Done late one', assignedTo: { type: 'human', id: asha.id }, assignedBy: by, dueDate: ist('2026-12-14', '17:00') }),
    ];
    await tasks.updateTask(dataDir, made[2].id, { status: 'completed' });
    // The morning plan goes to everyone, also when nothing is late (Ravi); the overdue alert stays.
    assert.deepStrictEqual((await service.runAlerts(dataDir, t)).sort(), [`morning:${asha.id}`, `morning:${ravi.id}`, `overdue:${asha.id}`].sort());
    const msgs = await alertsFor(asha);
    assert.ok(msgs.some((m) => /3 follow-ups are overdue/.test(m)), 'the overdue alert still goes out');
    const plan = msgs.filter((m) => m.includes('Good morning')).pop();
    assert.match(plan, /Good morning, Asha\. Your plan for /);
    assert.match(plan, /Calls:\*\* target 50 today/);
    assert.match(plan, /Follow-ups:\*\* 3 overdue \(do these first\), 1 due today, 5 open in total/);
    assert.ok(!/Month:/.test(plan), 'no money target in this test: no month line');
    assert.ok(plan.includes(`Tasks:** 1 task due today, ${lateBefore + 1} late`), plan);
    const ravisPlan = (await alertsFor(ravi)).filter((m) => m.includes('Good morning')).pop();
    assert.match(ravisPlan, /Follow-ups:\*\* nothing due today/);
    assert.match(ravisPlan, /Tasks:\*\* nothing due today/);
    assert.deepStrictEqual(await service.runAlerts(dataDir, t + 60000), [], 'once a day');
    for (const x of made) await tasks.deleteTask(dataDir, x.id);
  });
  await test('09:45: morning team plan, a manager gets their team, an admin the whole company by manager', async () => {
    const t = ist('2026-12-17', '09:46');
    store.patchStatus(dataDir, { lastSuccessAt: t - 60000 });
    assert.deepStrictEqual((await service.runAlerts(dataDir, t)).sort(), [`team-morning:${admin.id}`, `team-morning:${boss.id}`].sort());
    const mine = (await alertsFor(boss)).filter((m) => m.includes('Team plan')).pop();
    assert.match(mine, /Team plan for .*\(your team, 1 person\)/);
    assert.match(mine, /Asha LMS: 50 calls · 3 overdue, 1 due today/);
    assert.ok(!mine.includes('Ravi LMS'), 'only her team');
    const all = (await alertsFor(admin)).filter((m) => m.includes('Team plan')).pop();
    assert.match(all, /\(whole company, 2 people\)/);
    assert.match(all, /70 calls planned · ⏰ 3 follow-ups overdue, 1 due today/);
    const mayaTeam = all.search(/\*\*Maya[^*]*'s team\*\*/);
    assert.ok(mayaTeam >= 0 && mayaTeam < all.indexOf('Asha LMS') && all.indexOf('Asha LMS') < all.indexOf('**No manager**')
      && all.indexOf('**No manager**') < all.indexOf('Ravi LMS'), all);
    assert.deepStrictEqual(await service.runAlerts(dataDir, t + 60000), [], 'once a day');
  });
  await test("My day card: only your own numbers for today; nothing without an LMS link or the page", async () => {
    const was = clock;
    clock = ist('2026-12-17', '11:00');
    store.patchStatus(dataDir, { lastSuccessAt: clock - 60000 });
    const { status, body } = await call('GET', '/me/today', asha);
    assert.strictEqual(status, 200);
    assert.deepStrictEqual([body.linked, body.date, body.dayOff, body.stale], [true, '2026-12-17', false, false]);
    assert.deepStrictEqual(body.calls, { done: body.calls.done, target: 50 });
    assert.ok(Number.isInteger(body.calls.done));
    assert.deepStrictEqual(body.followUps, { overdue: 3, dueToday: 1, pending: 5 });
    assert.strictEqual(body.month, null, 'no money target in this test');
    assert.ok(!JSON.stringify(body).includes('Ravi'), 'nobody else in it');
    assert.deepStrictEqual((await call('GET', '/me/today', newbie)).body, { linked: false });
    assert.strictEqual((await call('GET', '/me/today', blocked)).status, 403, 'Sales Health page blocked');
    store.patchStatus(dataDir, { lastSuccessAt: clock - 3 * 3600e3 });
    assert.strictEqual((await call('GET', '/me/today', asha)).body.stale, true, 'old numbers are marked');
    clock = ist('2026-12-20', '11:00'); // a Sunday
    const sunday = (await call('GET', '/me/today', asha)).body;
    assert.deepStrictEqual([sunday.dayOff, sunday.calls.target], [true, null]);
    clock = was;
    store.patchStatus(dataDir, { lastSuccessAt: clock });
  });
  await test('team plan text: behind on the month, leave, long teams', async () => {
    const { teamPlan } = require('../src/salesHealth/morning');
    const p = (name, x = {}) => ({ name, callTarget: 40, overdue: 0, dueToday: 0, month: { percent: 50, duePercent: 52 }, behind: false, away: false, ...x });
    const text = teamPlan({ dateLabel: 'Fri 18 Dec', scope: 'your team', groups: [{ name: null, people: [p('Asha', { overdue: 2, dueToday: 6 }), p('Nia', { month: { percent: 31, duePercent: 52 }, behind: true }), p('Ravi', { away: true })] }] });
    const order = teamPlan({ dateLabel: 'x', scope: 'your team', groups: [{ name: null, people: [p('Ben', { month: { percent: 35, duePercent: 52 }, behind: true }), p('Cleo', { month: { percent: 10, duePercent: 52 }, behind: true })] }] });
    assert.match(order, /Behind on the month:\*\* Cleo .*, Ben /, 'furthest behind first');
    assert.match(text, /\(your team, 3 people\)/);
    assert.match(text, /80 calls planned · ⏰ 2 follow-ups overdue, 6 due today/, 'people on leave are not counted');
    assert.match(text, /Behind on the month:\*\* Nia \(31%, 52% expected\)/);
    assert.match(text, /Asha: 40 calls · 2 overdue, 6 due today · month 50%/);
    assert.match(text, /Nia: 40 calls · no follow-ups due · month 31%/);
    assert.match(text, /On leave today: Ravi/);
    assert.ok(!/- Ravi:/.test(text));
    const many = teamPlan({ dateLabel: 'x', scope: 'whole company', groups: [{ name: "Maya's team", people: Array.from({ length: 35 }, (_, i) => p(`P${i}`)) }] });
    assert.match(many, /- and 5 more people/);
  });
  await test('morning plan text: month line, target reached, nothing to do', async () => {
    const { employeePlan } = require('../src/salesHealth/morning');
    const month = { target: 750000, achieved: 320000, percent: 43, duePercent: 52, gap: 430000, dayTarget: 28000 };
    const full = employeePlan({ name: 'Asha Menon', dateLabel: 'Thu 18 Dec', callTarget: 40, followUps: { overdue: 2, dueToday: 6, pending: 18 }, month, tasks: { dueToday: 2, late: 1 } });
    assert.match(full, /Good morning, Asha\. Your plan for Thu 18 Dec/);
    assert.match(full, /Calls:\*\* target 40 today/);
    assert.match(full, /Month:\*\* ₹3\.2L of ₹7\.5L done \(43%, 52% expected by today\)\. ₹4\.3L left, about ₹28,000 a day\./);
    assert.match(full, /Tasks:\*\* 2 tasks due today, 1 late/);
    const reached = employeePlan({ name: '', dateLabel: 'x', callTarget: null, followUps: {}, month: { ...month, achieved: 800000, percent: 107, gap: -50000, dayTarget: 0 }, tasks: null });
    assert.match(reached, /^☀️ \*\*Good morning\. /);
    assert.match(reached, /Target reached\. Well done!/);
    assert.ok(!/Calls:|Tasks:/.test(reached), 'no call target and unreadable tasks: lines left out');
  });
  await test('18:30: the manager gets their team only', async () => {
    const t = ist('2026-12-17', '18:40');
    store.patchStatus(dataDir, { lastSuccessAt: t });
    assert.deepStrictEqual(await service.runAlerts(dataDir, t), [`summary:${boss.id}`]);
    const [msg] = await alertsFor(boss);
    assert.ok(msg.includes('Asha LMS') && !msg.includes('Ravi LMS'));
  });
  await test('silent: old data, day off, too late, switched off, nobody logging calls', async () => {
    const t = ist('2026-12-18', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: t - 3 * 3600e3 });
    assert.deepStrictEqual(await service.runAlerts(dataDir, t), []);
    const sunday = ist('2026-12-20', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: sunday });
    assert.deepStrictEqual(await service.runAlerts(dataDir, sunday), []);
    const late = ist('2026-12-21', '11:50'); // past every morning window (09:30 and 09:45, 2 hours each)
    store.patchStatus(dataDir, { lastSuccessAt: late });
    assert.deepStrictEqual(await service.runAlerts(dataDir, late), []);
    const quiet = ist('2026-12-28', '15:01');
    store.patchStatus(dataDir, { lastSuccessAt: quiet });
    assert.deepStrictEqual(await service.runAlerts(dataDir, quiet), []);
    const s = store.getSettings(dataDir); s.alerts.overdue.on = false; s.alerts.morning.on = false; store.saveSettings(dataDir, s);
    const off = ist('2026-12-21', '09:31');
    store.patchStatus(dataDir, { lastSuccessAt: off });
    assert.deepStrictEqual(await service.runAlerts(dataDir, off), []);
  });
  await test('team idle: banner, no scores, no ranks', async () => {
    clock = ist('2027-01-20', '12:00');
    const { body } = await call('GET', '/overview?period=month', admin);
    assert.deepStrictEqual(body.noCallsSince, { last: '2026-12-16' });
    assert.ok(body.leaderboard.every((r) => r.score === null && r.rank === null));
  });

  await test('12 months for 50 people opens in under 2 seconds', async () => {
    clock = ist('2026-12-16', '15:30');
    const ids = Array.from({ length: 50 }, (_, i) => 100 + i);
    await store.savePeople(dataDir, ids.map((id) => ({ id, name: `P${id}`, role: 'employee' })), []);
    const all = score.eachDay('2025-12-16', '2026-12-16');
    for (let i = 0; i < all.length; i += 61) {
      const part = all.slice(i, i + 61);
      await store.saveDays(dataDir, part[0], part[part.length - 1], part.flatMap((d) => ids.map((id) => day(id, d, { calls: 20 }))));
    }
    const t = performance.now();
    const r = await call('GET', '/report/overall?from=2025-12-16&to=2026-12-16', admin);
    const ms = Math.round(performance.now() - t);
    assert.strictEqual(r.body.rows.length, 50);
    console.log(`    ${ms} ms`);
    const t2 = performance.now();
    assert.strictEqual((await excel('from=2025-12-16&to=2026-12-16', admin)).status, 200);
    console.log(`    Excel ${Math.round(performance.now() - t2)} ms`);
    if (!PG) assert.ok(ms < 2000, `${ms} ms`); // pg-mem is a slow stand-in, not a database to time
  });

  server.close(); lmsServer.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, SH_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
