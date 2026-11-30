/**
 * Phase 04.5.3 — Data Analyst: the query engine (profiling, number/date
 * coercion, aggregation, grouping, filters, plan clamping), the AI planner
 * (plan → deterministic result, bad columns rejected), and the /api/data
 * routes (dataset upload + analyze, limits, per-user isolation).
 * Run with: node test/data.test.js
 */
const assert = require('assert');
const express = require('express');

const engine = require('../src/data/engine');
const { analyze } = require('../src/data/planner');
const { EMPLOYEE_TEMPLATES } = require('../src/employees/store');
const { createDataRouter } = require('../src/data/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const COLUMNS = ['Region', 'Rep', 'Date', 'Revenue', 'Deals'];
const ROWS = [
  { Region: 'North', Rep: 'Anu', Date: '2026-01-05', Revenue: '1,200', Deals: 3 },
  { Region: 'South', Rep: 'Bala', Date: '2026-01-06', Revenue: '₹2,500', Deals: 5 },
  { Region: 'North', Rep: 'Chen', Date: '2026-02-05', Revenue: '800', Deals: 2 },
  { Region: 'South', Rep: 'Anu', Date: '2026-02-07', Revenue: '3000', Deals: 4 },
  { Region: 'East', Rep: 'Bala', Date: '2026-03-01', Revenue: '500', Deals: 1 },
];

(async () => {
  console.log('engine');
  await test('profiles column types and stats; coerces "1,200" / "₹2,500"', () => {
    const p = engine.profile(COLUMNS, ROWS);
    assert.strictEqual(p.rowCount, 5);
    const by = (n) => p.columns.find((c) => c.name === n);
    assert.strictEqual(by('Region').type, 'category');
    assert.strictEqual(by('Date').type, 'date');
    assert.strictEqual(by('Revenue').type, 'number');
    assert.strictEqual(by('Revenue').sum, 8000);
    assert.strictEqual(by('Deals').type, 'number');
    assert.strictEqual(by('Region').distinct, 3);
  });
  await test('normalizePlan clamps to real columns and valid ops', () => {
    const p = engine.profile(COLUMNS, ROWS);
    const plan = engine.normalizePlan({ type: 'bar', dimension: 'Region', measure: 'Revenue', agg: 'sum', filters: [{ column: 'Nope', op: '=', value: 'x' }, { column: 'Deals', op: '>', value: 1 }], limit: 999 }, p);
    assert.strictEqual(plan.dimension, 'Region');
    assert.strictEqual(plan.filters.length, 1, 'unknown-column filter dropped');
    assert.strictEqual(plan.limit, 100, 'limit clamped');
    const bad = engine.normalizePlan({ type: 'bar', dimension: 'Ghost', measure: 'Ghost', agg: 'weird' }, p);
    assert.ok(bad.dimension && engine.AGGS.includes(bad.agg), 'falls back to a real dimension + agg');
  });
  await test('runPlan: group + sum, sorted; numbers from the data', () => {
    const p = engine.profile(COLUMNS, ROWS);
    const r = engine.runPlan(p, ROWS, engine.normalizePlan({ type: 'bar', dimension: 'Region', measure: 'Revenue', agg: 'sum', sort: 'desc' }, p));
    assert.strictEqual(r.kind, 'chart');
    assert.deepStrictEqual(r.labels, ['South', 'North', 'East']);
    assert.deepStrictEqual(r.series, [5500, 2000, 500]);
  });
  await test('runPlan: kpi, count, filter, table, date ordering', () => {
    const p = engine.profile(COLUMNS, ROWS);
    assert.strictEqual(engine.runPlan(p, ROWS, engine.normalizePlan({ type: 'kpi', measure: 'Revenue', agg: 'sum' }, p)).value, 8000);
    assert.strictEqual(engine.runPlan(p, ROWS, engine.normalizePlan({ type: 'kpi', agg: 'count' }, p)).value, 5);
    const filtered = engine.runPlan(p, ROWS, engine.normalizePlan({ type: 'kpi', measure: 'Revenue', agg: 'sum', filters: [{ column: 'Region', op: '=', value: 'North' }] }, p));
    assert.strictEqual(filtered.value, 2000);
    const line = engine.runPlan(p, ROWS, engine.normalizePlan({ type: 'line', dimension: 'Date', measure: 'Deals', agg: 'sum' }, p));
    assert.deepStrictEqual(line.labels, ['2026-01-05', '2026-01-06', '2026-02-05', '2026-02-07', '2026-03-01']);
    const table = engine.runPlan(p, ROWS, engine.normalizePlan({ type: 'table', columns: ['Region', 'Revenue'], sortBy: 'Revenue', sort: 'desc', limit: 2 }, p));
    assert.strictEqual(table.kind, 'table');
    assert.deepStrictEqual(table.rows, [['South', '3000'], ['South', '₹2,500']]);
  });
  await test('suggestQuestions references real columns', () => {
    const q = engine.suggestQuestions(engine.profile(COLUMNS, ROWS));
    assert.ok(q.length >= 3 && q.every((s) => /Region|Revenue|Deals|Date|Rep/.test(s)));
  });

  console.log('planner');
  await test('AI plan → deterministic result; the model does not supply numbers', async () => {
    const p = engine.profile(COLUMNS, ROWS);
    const dataset = { name: 'Sales', columns: COLUMNS, rows: ROWS, profile: p };
    let sawSchema = false;
    const llm = { sendMessage: async (req) => { sawSchema = /Revenue \(number/.test(req.messages[0].content); return { content: '{"answer":"Total revenue by region.","type":"bar","dimension":"Region","measure":"Revenue","agg":"sum","sort":"desc"}' }; } };
    const out = await analyze({ dataset, question: 'revenue by region', llm });
    assert.match(out.answer, /Total revenue by region/);
    assert.deepStrictEqual(out.result.series, [5500, 2000, 500]);
    assert.ok(sawSchema, 'schema (with column types) sent to the model');
  });
  await test('unreadable AI plan is rejected', async () => {
    const dataset = { name: 'Sales', columns: COLUMNS, rows: ROWS, profile: engine.profile(COLUMNS, ROWS) };
    await assert.rejects(analyze({ dataset, question: 'x', llm: { sendMessage: async () => ({ content: 'sure!' }) } }), /unreadable plan/);
  });

  console.log('employee + routes');
  await test('Data Analyst is a registered built-in AI employee', () => {
    const t = EMPLOYEE_TEMPLATES['AI-DATA-001'];
    assert.ok(t && t.name === 'Data Analyst' && t.capabilities.includes('data_analysis'));
    assert.strictEqual(t.permissions.data, true);
  });

  const llm = { sendMessage: async () => ({ content: '{"answer":"Total revenue by region.","type":"bar","dimension":"Region","measure":"Revenue","agg":"sum"}' }) };
  const app = express();
  app.use(express.json({ limit: '16mb' }));
  app.use((req, _res, next) => { if (req.headers['x-user']) { req.user = { id: req.headers['x-user'] }; req.authUid = req.headers['x-user']; } next(); });
  app.use('/api/data', createDataRouter({ llm }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/data`;
  const call = async (method, p, body, user = 'd1') => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': user } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  let datasetId;
  await test('POST /dataset profiles and returns suggestions; analyze computes', async () => {
    const up = await call('POST', '/dataset', { name: 'Sales', columns: COLUMNS, rows: ROWS });
    assert.strictEqual(up.status, 201);
    assert.strictEqual(up.json.profile.rowCount, 5);
    assert.ok(up.json.suggestions.length >= 3);
    datasetId = up.json.datasetId;
    const an = await call('POST', '/analyze', { datasetId, question: 'revenue by region' });
    assert.strictEqual(an.status, 200);
    assert.deepStrictEqual(an.json.result.series, [5500, 2000, 500]);
  });
  await test('datasets are per-user; limits and sign-in enforced', async () => {
    assert.strictEqual((await call('POST', '/analyze', { datasetId, question: 'x' }, 'other')).status, 404, 'another user cannot use the dataset');
    assert.strictEqual((await call('POST', '/dataset', { name: 'empty', columns: [], rows: [] })).status, 400);
    assert.strictEqual((await call('POST', '/dataset', { name: 'big', columns: ['a'], rows: Array.from({ length: 50001 }, () => ({ a: 1 })) })).status, 400);
    assert.strictEqual((await call('POST', '/dataset', { name: 'x', columns: ['a'], rows: [{ a: 1 }] }, null)).status, 401);
  });
  server.close();

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
