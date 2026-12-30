'use strict';

const pg = require('../db/pg');
const docstore = require('../db/docstore');
const path = require('path');

const DOC = (dataDir) => path.join(dataDir, 'sales-model', 'records.json');
let schemaReady = false;

const TABLES = {
  leads: {
    table: 'sales_model_leads',
    columns: ['source', 'source_id', 'account_source_id', 'owner_source_id', 'company_name', 'status', 'lost', 'stage', 'temperature', 'created_on', 'updated_on'],
  },
  opportunities: {
    table: 'sales_model_opportunities',
    columns: ['source', 'source_id', 'lead_source_id', 'account_source_id', 'owner_source_id', 'proposal_number', 'customer_name', 'status', 'stage', 'amount', 'currency', 'opened_on', 'sent_on', 'outcome_on', 'updated_on'],
  },
};

async function ensureSchema() {
  if (!pg.enabled()) return;
  if (schemaReady) return;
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
  await pg.query('ALTER TABLE sales_model_leads ADD COLUMN IF NOT EXISTS lost BOOLEAN NOT NULL DEFAULT FALSE');
  await pg.query('ALTER TABLE sales_model_opportunities ADD COLUMN IF NOT EXISTS sent_on TEXT');
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_model_sync_runs (
    id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL,
    started_at BIGINT NOT NULL DEFAULT 0, finished_at BIGINT NOT NULL DEFAULT 0,
    counts JSONB NOT NULL DEFAULT '{}'::jsonb, error TEXT NOT NULL DEFAULT ''
  )`);
  schemaReady = true;
}

function read(dataDir) {
  return docstore.readJson(dataDir, DOC(dataDir), {
    accounts: [], contacts: [], leads: [], opportunities: [], activities: [], orders: [], targets: [], syncRuns: [],
  });
}

const uniqueRows = (rows) => [...new Map((Array.isArray(rows) ? rows : [])
  .filter((row) => row && row.source && row.source_id)
  .map((row) => [`${row.source}:${row.source_id}`, row])).values()];

async function upsertTable(table, rows, at) {
  const config = TABLES[table];
  const list = uniqueRows(rows);
  if (!pg.enabled()) return list;
  const cols = [...config.columns, 'synced_at'];
  const updates = cols.slice(2).map((column) => `${column} = EXCLUDED.${column}`).join(', ');
  for (const row of list) {
    const values = [...config.columns.map((column) => row[column] ?? null), at];
    const placeholders = cols.map((_, index) => `$${index + 1}`).join(', ');
    await pg.query(`INSERT INTO ${config.table} (${cols.join(', ')}) VALUES (${placeholders})
      ON CONFLICT (source, source_id) DO UPDATE SET ${updates}`, values);
  }
  return list;
}

async function recordSync(dataDir, { source = 'lms', status, startedAt = Date.now(), finishedAt = Date.now(), counts = {}, error = '' } = {}) {
  await ensureSchema();
  const row = { source, status, started_at: startedAt, finished_at: finishedAt, counts, error: String(error || '').slice(0, 500) };
  if (pg.enabled()) {
    await pg.query('INSERT INTO sales_model_sync_runs (source, status, started_at, finished_at, counts, error) VALUES ($1, $2, $3, $4, $5, $6)',
      [row.source, row.status, row.started_at, row.finished_at, JSON.stringify(row.counts), row.error]);
    return row;
  }
  const doc = read(dataDir);
  doc.syncRuns = [...doc.syncRuns, row].slice(-100);
  docstore.writeJson(dataDir, DOC(dataDir), doc);
  return row;
}

/** Save a read-only connector snapshot. Existing source rows are updated in place. */
async function saveSnapshot(dataDir, snapshot, { all = false, at = Date.now(), startedAt = at } = {}) {
  await ensureSchema();
  const leads = await upsertTable('leads', snapshot.leads, at);
  const opportunities = await upsertTable('opportunities', snapshot.opportunities, at);
  if (pg.enabled() && all) {
    for (const { table } of Object.values(TABLES)) {
      await pg.query(`DELETE FROM ${table} WHERE source = $1 AND synced_at <> $2`, ['lms', at]);
    }
  }
  if (!pg.enabled()) {
    const doc = read(dataDir);
    const merge = (old, fresh) => {
      const next = new Map(old.map((row) => [`${row.source}:${row.source_id}`, row]));
      fresh.forEach((row) => next.set(`${row.source}:${row.source_id}`, { ...row, synced_at: at }));
      return all ? fresh.map((row) => ({ ...row, synced_at: at })) : [...next.values()];
    };
    doc.leads = merge(doc.leads, leads);
    doc.opportunities = merge(doc.opportunities, opportunities);
    docstore.writeJson(dataDir, DOC(dataDir), doc);
  }
  const counts = { leads: leads.length, opportunities: opportunities.length };
  await recordSync(dataDir, { status: 'completed', startedAt, finishedAt: Date.now(), counts });
  return counts;
}

async function listSnapshot(dataDir) {
  await ensureSchema();
  if (pg.enabled()) {
    const [leads, opportunities, sync] = await Promise.all([
      pg.query('SELECT source, source_id, account_source_id, owner_source_id, company_name, status, lost, stage, temperature, created_on, updated_on, synced_at FROM sales_model_leads'),
      pg.query('SELECT source, source_id, lead_source_id, account_source_id, owner_source_id, proposal_number, customer_name, status, stage, amount, currency, opened_on, sent_on, outcome_on, updated_on, synced_at FROM sales_model_opportunities'),
      pg.query("SELECT finished_at FROM sales_model_sync_runs WHERE source = 'lms' AND status = 'completed' ORDER BY finished_at DESC LIMIT 1"),
    ]);
    if (!sync.rows[0]) return null;
    return { leads: leads.rows, opportunities: opportunities.rows, syncedAt: Number(sync.rows[0].finished_at) || 0 };
  }
  const doc = read(dataDir);
  const sync = [...doc.syncRuns].reverse().find((row) => row.source === 'lms' && row.status === 'completed');
  return sync ? { leads: doc.leads, opportunities: doc.opportunities, syncedAt: Number(sync.finished_at) || 0 } : null;
}

async function saveImported(dataDir, entity, records, { startedAt = Date.now() } = {}) {
  await ensureSchema();
  if (!TABLES[entity]) throw new Error('Only leads and opportunities can be imported at this time.');
  const rows = await upsertTable(entity, records, Date.now());
  if (!pg.enabled()) {
    const doc = read(dataDir);
    const existing = new Map(doc[entity].map((row) => [row.source + ':' + row.source_id, row]));
    rows.forEach((row) => existing.set(row.source + ':' + row.source_id, { ...row, synced_at: Date.now() }));
    doc[entity] = [...existing.values()];
    docstore.writeJson(dataDir, DOC(dataDir), doc);
  }
  const counts = { [entity]: rows.length };
  await recordSync(dataDir, { source: 'csv', status: 'completed', startedAt, finishedAt: Date.now(), counts });
  return counts;
}

async function saveRecord(dataDir, entity, record, { source = 'inbox', startedAt = Date.now() } = {}) {
  await ensureSchema();
  if (!TABLES[entity]) throw new Error('Unsupported common sales record.');
  const row = { ...record, source };
  const rows = await upsertTable(entity, [row], Date.now());
  if (!pg.enabled()) {
    const doc = read(dataDir);
    const existing = new Map(doc[entity].map((item) => [item.source + ':' + item.source_id, item]));
    rows.forEach((item) => existing.set(item.source + ':' + item.source_id, { ...item, synced_at: Date.now() }));
    doc[entity] = [...existing.values()];
    docstore.writeJson(dataDir, DOC(dataDir), doc);
  }
  await recordSync(dataDir, { source, status: 'completed', startedAt, finishedAt: Date.now(), counts: { [entity]: 1 } });
  return row;
}

async function saveRecords(dataDir, entity, records, { source = 'inbox', startedAt = Date.now() } = {}) {
  await ensureSchema();
  if (!TABLES[entity]) throw new Error('Unsupported common sales record.');
  const rows = await upsertTable(entity, (records || []).map((record) => ({ ...record, source })), Date.now());
  if (!pg.enabled()) {
    const doc = read(dataDir);
    const existing = new Map(doc[entity].map((item) => [item.source + ':' + item.source_id, item]));
    rows.forEach((item) => existing.set(item.source + ':' + item.source_id, { ...item, synced_at: Date.now() }));
    doc[entity] = [...existing.values()];
    docstore.writeJson(dataDir, DOC(dataDir), doc);
  }
  if (rows.length) {
    await recordSync(dataDir, { source, status: 'completed', startedAt, finishedAt: Date.now(), counts: { [entity]: rows.length } });
  }
  return rows;
}

async function removeRecord(dataDir, entity, source, sourceId) {
  await ensureSchema();
  if (!TABLES[entity]) throw new Error('Unsupported common sales record.');
  if (pg.enabled()) {
    await pg.query('DELETE FROM ' + TABLES[entity].table + ' WHERE source = $1 AND source_id = $2', [source, String(sourceId)]);
    return;
  }
  const doc = read(dataDir);
  doc[entity] = doc[entity].filter((item) => !(item.source === source && item.source_id === String(sourceId)));
  docstore.writeJson(dataDir, DOC(dataDir), doc);
}

async function importHistory(dataDir) {
  if (pg.enabled()) {
    await ensureSchema();
    return (await pg.query("SELECT source, status, started_at, finished_at, counts, error FROM sales_model_sync_runs WHERE source = 'csv' ORDER BY finished_at DESC LIMIT 20")).rows;
  }
  return read(dataDir).syncRuns.filter((row) => row.source === 'csv').slice(-20).reverse();
}

module.exports = { ensureSchema, read, saveSnapshot, recordSync, listSnapshot, saveImported, importHistory, saveRecord, saveRecords, removeRecord };
