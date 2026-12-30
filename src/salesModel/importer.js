'use strict';

const { leadFrom, opportunityFrom } = require('./model');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 10000;
const ENTITIES = {
  leads: {
    label: 'Leads',
    aliases: {
      id: ['id', 'lead_id', 'source_id'],
      company: ['company', 'company_name', 'customer', 'account'],
      status: ['status', 'lead_status'],
      stage: ['stage', 'lead_stage'],
      temperature: ['temperature', 'priority'],
      employee_id: ['employee_id', 'owner_id', 'assignee_id', 'employee'],
      customer_id: ['customer_id', 'account_id', 'account_source_id'],
      created_at: ['created_at', 'created', 'created_on'],
      updated_at: ['updated_at', 'updated', 'updated_on'],
      is_lost: ['is_lost', 'lost'],
    },
  },
  opportunities: {
    label: 'Opportunities',
    aliases: {
      id: ['id', 'opportunity_id', 'proposal_id', 'source_id'],
      lead_id: ['lead_id'],
      customer: ['customer', 'customer_name', 'company', 'account'],
      status: ['status', 'proposal_status'],
      stage: ['stage', 'proposal_stage'],
      amount: ['amount', 'value', 'sales_value', 'revenue'],
      currency: ['currency'],
      employee_id: ['employee_id', 'owner_id', 'assignee_id', 'employee'],
      customer_id: ['customer_id', 'account_id', 'account_source_id'],
      proposal_number: ['proposal_number', 'proposal_no', 'deal_number'],
      created_at: ['created_at', 'created', 'opened_on'],
      sent_at: ['sent_at', 'sent_on'],
      date: ['date', 'outcome_on', 'closed_on', 'updated_on'],
      updated_at: ['updated_at', 'updated', 'last_updated'],
    },
  },
};

function fail(message) { const err = new Error(message); err.status = 422; throw err; }
function cleanHeader(v) { return String(v || '').trim().toLowerCase().replace(/^\uFEFF/, ''); }

function parseCsv(input) {
  const text = String(input || '');
  if (!text.trim()) fail('The CSV file is empty.');
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) fail('The CSV file must be 2 MB or smaller.');
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (quoted) fail('The CSV has an unfinished quoted value.');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const columns = (rows.shift() || []).map((v) => String(v).trim());
  if (!columns.length || columns.every((v) => !v.trim())) fail('The CSV needs a header row.');
  const normalized = columns.map(cleanHeader);
  if (new Set(normalized).size !== normalized.length) fail('The CSV has duplicate column names.');
  const data = rows.filter((r) => r.some((v) => String(v || '').trim())).slice(0, MAX_ROWS + 1);
  if (data.length > MAX_ROWS) fail('The CSV can contain at most ' + MAX_ROWS.toLocaleString('en-IN') + ' rows.');
  return { columns, rows: data.map((r) => Object.fromEntries(columns.map((c, i) => [c, String(r[i] ?? '').trim()]))), normalized };
}

function inferMapping(entity, columns, given = {}) {
  const config = ENTITIES[entity];
  if (!config) fail('Choose Leads or Opportunities.');
  const lower = new Map(columns.map((c) => [cleanHeader(c), c]));
  const mapping = {};
  for (const [field, aliases] of Object.entries(config.aliases)) {
    const requested = given[field] && lower.get(cleanHeader(given[field]));
    mapping[field] = requested || aliases.map((a) => lower.get(a)).find(Boolean) || '';
  }
  return mapping;
}

function preview(entity, csv, givenMapping = {}) {
  const parsed = parseCsv(csv);
  const mapping = inferMapping(entity, parsed.columns, givenMapping);
  if (!mapping.id) fail('Map a source ID column. Every row needs a stable ID for duplicate-safe imports.');
  const raw = parsed.rows.map((row) => Object.fromEntries(Object.entries(mapping).map(([field, column]) => [field, column ? row[column] : ''])));
  const records = raw.map((row) => entity === 'leads' ? leadFrom('csv', row) : opportunityFrom('csv', row));
  const errors = []; const seen = new Set();
  records.forEach((record, index) => {
    if (!record.source_id) errors.push({ row: index + 2, message: 'Source ID is empty.' });
    const key = record.source_id;
    if (key && seen.has(key)) errors.push({ row: index + 2, message: 'Duplicate source ID "' + key + '" in this file.' });
    if (key) seen.add(key);
  });
  return {
    entity, label: ENTITIES[entity].label, columns: parsed.columns, mapping,
    rows: records.slice(0, 5), totalRows: records.length, validRows: records.length - errors.length,
    duplicateRows: errors.filter((e) => e.message.startsWith('Duplicate')).length, errors: errors.slice(0, 50),
  };
}

module.exports = { ENTITIES, MAX_BYTES, MAX_ROWS, parseCsv, inferMapping, preview };
