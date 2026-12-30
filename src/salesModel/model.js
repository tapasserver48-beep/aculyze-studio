'use strict';

/** Canonical sales records shared by LMS, CSV and future CRM connectors. */
const SOURCES = new Set(['lms', 'csv', 'inbox', 'zoho', 'hubspot', 'salesforce', 'manual']);

function sourceOf(source) {
  const value = String(source || '').trim().toLowerCase();
  if (!SOURCES.has(value)) throw new Error(`Unsupported sales source: ${value || 'empty'}`);
  return value;
}

function text(value, max = 240) {
  return String(value ?? '').trim().slice(0, max);
}

function sourceKey(source, id) {
  return { source: sourceOf(source), source_id: text(id, 160) };
}

function date(value) {
  const v = text(value, 30);
  return v && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(v) ? v.slice(0, 10) : null;
}

function amount(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function leadFrom(source, row = {}) {
  return {
    ...sourceKey(source, row.id),
    account_source_id: text(row.customer_id || row.account_id, 160) || null,
    owner_source_id: text(row.employee_id || row.assignee_id, 160) || null,
    company_name: text(row.company || row.company_name, 200),
    status: text(row.status || row.status_label, 60).toLowerCase(),
    lost: row.is_lost === true || text(row.status || row.status_label, 60).toLowerCase() === 'lost',
    stage: text(row.stage, 80),
    temperature: text(row.temperature || row.temperature_label, 40).toLowerCase(),
    created_on: date(row.created_at || row.created),
    updated_on: date(row.updated_at || row.updated),
  };
}

function opportunityFrom(source, row = {}) {
  return {
    ...sourceKey(source, row.id),
    lead_source_id: text(row.lead_id, 160) || null,
    account_source_id: text(row.customer_id || row.account_id, 160) || null,
    owner_source_id: text(row.employee_id || row.assignee_id, 160) || null,
    proposal_number: text(row.proposal_number, 120),
    customer_name: text(row.customer, 200),
    status: text(row.status, 40).toLowerCase(),
    stage: text(row.stage, 80),
    amount: amount(row.amount),
    currency: text(row.currency || 'INR', 10).toUpperCase(),
    opened_on: date(row.created_at || row.created),
    sent_on: date(row.sent_at),
    outcome_on: date(row.date || row.updated_at || row.updated),
    updated_on: date(row.updated_at || row.updated || row.date),
  };
}

module.exports = { SOURCES, sourceOf, sourceKey, leadFrom, opportunityFrom };
