'use strict';

const pg = require('../db/pg');
const docstore = require('../db/docstore');
const path = require('path');

const DOC = (dataDir) => path.join(dataDir, 'sales-model', 'records.json');

async function ensureSchema() {
  if (!pg.enabled()) return;
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_accounts (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '',
    owner_source_id TEXT, created_on TEXT, updated_on TEXT, synced_at BIGINT NOT NULL DEFAULT 0,
    UNIQUE (source, source_id))`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_contacts (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    account_source_id TEXT, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT '', updated_on TEXT, synced_at BIGINT NOT NULL DEFAULT 0,
    UNIQUE (source, source_id))`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_leads (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    account_source_id TEXT, owner_source_id TEXT, company_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '', temperature TEXT NOT NULL DEFAULT '',
    created_on TEXT, updated_on TEXT, synced_at BIGINT NOT NULL DEFAULT 0,
    UNIQUE (source, source_id))`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_opportunities (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    lead_source_id TEXT, account_source_id TEXT, owner_source_id TEXT,
    proposal_number TEXT NOT NULL DEFAULT '', customer_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '', amount DOUBLE PRECISION,
    currency TEXT NOT NULL DEFAULT 'INR', opened_on TEXT, outcome_on TEXT, updated_on TEXT,
    synced_at BIGINT NOT NULL DEFAULT 0, UNIQUE (source, source_id))`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_activities (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    lead_source_id TEXT, opportunity_source_id TEXT, owner_source_id TEXT,
    kind TEXT NOT NULL DEFAULT '', happened_on TEXT, status TEXT NOT NULL DEFAULT '',
    details JSONB NOT NULL DEFAULT '{}'::jsonb, synced_at BIGINT NOT NULL DEFAULT 0,
    UNIQUE (source, source_id))`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_orders (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    opportunity_source_id TEXT, account_source_id TEXT, owner_source_id TEXT,
    order_number TEXT NOT NULL DEFAULT '', amount DOUBLE PRECISION, currency TEXT NOT NULL DEFAULT 'INR',
    ordered_on TEXT, status TEXT NOT NULL DEFAULT '', synced_at BIGINT NOT NULL DEFAULT 0,
    UNIQUE (source, source_id))`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_targets (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL,
    owner_source_id TEXT, metric TEXT NOT NULL DEFAULT '', target_value DOUBLE PRECISION,
    period_from TEXT, period_to TEXT, synced_at BIGINT NOT NULL DEFAULT 0,
    UNIQUE (source, source_id))`);
  await pg.query('CREATE INDEX IF NOT EXISTS sales_model_leads_status ON sales_model_leads (status, temperature)');
  await pg.query('CREATE INDEX IF NOT EXISTS sales_model_opportunities_status ON sales_model_opportunities (status, updated_on)');
}

function read(dataDir) {
  return docstore.readJson(dataDir, DOC(dataDir), { accounts: [], contacts: [], leads: [], opportunities: [], activities: [], orders: [], targets: [] });
}

module.exports = { ensureSchema, read };
