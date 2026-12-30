'use strict';

function day(value) {
  if (!value) return null;
  const d = new Date(Number(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function dealToOpportunity(deal, stage = {}) {
  const kind = ['open', 'won', 'lost'].includes(stage.kind) ? stage.kind : (deal.closed_at ? 'won' : 'open');
  return {
    source: 'inbox',
    source_id: String(deal.id || ''),
    lead_source_id: deal.contact_id ? String(deal.contact_id) : null,
    account_source_id: null,
    owner_source_id: deal.owner_id ? String(deal.owner_id) : null,
    proposal_number: '',
    customer_name: String(deal.title || '').trim().slice(0, 200),
    status: kind,
    stage: String(stage.name || '').trim().slice(0, 80),
    amount: deal.value_cents == null ? null : Number(deal.value_cents) / 100,
    currency: String(deal.currency || 'INR').toUpperCase().slice(0, 10),
    opened_on: day(deal.created_at),
    sent_on: null,
    outcome_on: deal.closed_at ? day(deal.closed_at) : null,
    updated_on: day(deal.updated_at),
  };
}

module.exports = { dealToOpportunity };
