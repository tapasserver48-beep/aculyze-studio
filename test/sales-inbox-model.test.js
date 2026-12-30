'use strict';

const assert = require('assert');
const { dealToOpportunity } = require('../src/salesModel/inbox');

const opportunity = dealToOpportunity({
  id: 'deal-1', title: 'Website renewal', value_cents: 250000,
  currency: 'INR', contact_id: 'contact-1', owner_id: 'user-1',
  created_at: Date.parse('2026-12-01T10:00:00Z'), updated_at: Date.parse('2026-12-02T10:00:00Z'),
}, { name: 'Qualified', kind: 'open' });

assert.deepStrictEqual(opportunity, {
  source: 'inbox', source_id: 'deal-1', lead_source_id: 'contact-1', account_source_id: null,
  owner_source_id: 'user-1', proposal_number: '', customer_name: 'Website renewal',
  status: 'open', stage: 'Qualified', amount: 2500, currency: 'INR',
  opened_on: '2026-12-01', sent_on: null, outcome_on: null, updated_on: '2026-12-02',
});
assert.strictEqual(dealToOpportunity({ id: 'deal-2', title: 'Won', closed_at: Date.parse('2026-12-03') }, { name: 'Won', kind: 'won' }).status, 'won');
console.log('sales inbox model: ok');
