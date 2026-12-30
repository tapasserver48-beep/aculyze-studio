'use strict';

const assert = require('assert');
const { leadFrom, opportunityFrom, sourceKey, sourceOf } = require('../src/salesModel/model');
const { snapshotFromLms } = require('../src/salesModel/lms');

assert.deepStrictEqual(sourceKey('LMS', 123), { source: 'lms', source_id: '123' });
assert.throws(() => sourceOf('unknown-crm'), /Unsupported sales source/);

const lead = leadFrom('lms', {
  id: 88, company: 'Example Co', status: 'Open', stage: 'qualified', temperature: 'Hot',
  employee_id: 7, created_at: '2026-12-01T09:00:00+05:30', updated_at: '2026-12-20T09:00:00+05:30',
});
assert.deepStrictEqual(lead, {
  source: 'lms', source_id: '88', account_source_id: null, owner_source_id: '7',
  company_name: 'Example Co', status: 'open', lost: false, stage: 'qualified', temperature: 'hot',
  created_on: '2026-12-01', updated_on: '2026-12-20',
});

const opportunity = opportunityFrom('lms', {
  id: 123, proposal_number: 'ACU-PR-1', customer: 'Example Co', status: 'won', stage: 'customer_accepted',
  amount: '25000', currency: 'inr', customer_id: 45, employee_id: 7,
  created_at: '2026-12-10T09:00:00+05:30', date: '2026-12-23',
});
assert.strictEqual(opportunity.source_id, '123');
assert.strictEqual(opportunity.amount, 25000);
assert.strictEqual(opportunity.currency, 'INR');
assert.strictEqual(opportunity.opened_on, '2026-12-10');
assert.strictEqual(opportunity.sent_on, null);
assert.strictEqual(opportunity.outcome_on, '2026-12-23');

const snapshot = snapshotFromLms({
  leads: [{ id: 88, company: 'Example Co', status: 'open', employee_id: 7 }],
  deals: [{ id: 123, lead_id: 88, customer: 'Example Co', status: 'won', amount: 25000, employee_id: 7 }],
});
assert.deepStrictEqual(snapshot.leads.map((row) => row.source_id), ['88']);
assert.deepStrictEqual(snapshot.opportunities.map((row) => row.source_id), ['123']);

async function schemaTest() {
  const { newDb } = require('pg-mem');
  const pgPath = require.resolve('pg');
  const mem = newDb();
  require.cache[pgPath] = {
    id: pgPath,
    filename: pgPath,
    loaded: true,
    exports: mem.adapters.createPg(),
  };

  const pgStore = require('../src/db/pg');
  await pgStore.init('postgres://test@localhost/test');
  const store = require('../src/salesModel/store');
  await store.ensureSchema();

  const tables = [
    'sales_model_accounts', 'sales_model_activities', 'sales_model_contacts',
    'sales_model_leads', 'sales_model_opportunities', 'sales_model_orders',
    'sales_model_targets',
  ];
  for (const table of tables) {
    await pgStore.query(`SELECT 1 FROM ${table} LIMIT 1`);
  }
  console.log('sales model: ok');
}

schemaTest().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
