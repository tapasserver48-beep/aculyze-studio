/**
 * Deals pipeline (Phase 05.2 F): pipelines → stages → deals, per Customer
 * Executive workspace (one business). Idea from wacrm (MIT,
 * github.com/ArnasDon/wacrm).
 *
 * A stage is 'open', 'won' or 'lost'. A deal in a won/lost stage has
 * closed_at set; moving it back to an open stage clears it. Deals keep an
 * integer position inside their stage (the Kanban order); a move renumbers
 * that one column.
 *
 * Postgres tables come from ../customerExecutive/schema.js; without
 * DATABASE_URL the records live in data/customer/crm_*.json. Updates
 * whitelist their columns — names never come from the caller.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');

const newId = (prefix) => `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
const KINDS = ['open', 'won', 'lost'];
const DEFAULT_STAGES = [
  ['New', 'open'], ['Qualified', 'open'], ['Proposal sent', 'open'], ['Negotiation', 'open'], ['Won', 'won'], ['Lost', 'lost'],
];
const MAX_STAGES = 12;
const MAX_PIPELINES = 10;
const LIMITS = { title: 120, notes: 4000, pipeline: 60, stage: 40 };
const MAX_VALUE = 1e12;

/* ---------- file backend ---------- */
const fileFor = (dataDir, name) => path.join(dataDir || '.', 'data', 'customer', `${name}.json`);
function readItems(dataDir, name) {
  try { return JSON.parse(fs.readFileSync(fileFor(dataDir, name), 'utf8')).items || []; } catch { return []; }
}
function writeItems(dataDir, name, items) {
  const file = fileFor(dataDir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
const placeholders = (n, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');
const num = (v) => (v == null ? null : Number(v));
const fixDeal = (d) => (d ? {
  ...d, value_cents: num(d.value_cents), position: Number(d.position) || 0,
  closed_at: num(d.closed_at), created_at: Number(d.created_at), updated_at: Number(d.updated_at),
} : null);
const byPos = (a, b) => (Number(a.position) - Number(b.position)) || (Number(a.created_at) - Number(b.created_at));

/* ---------- cleaning ---------- */
function cleanText(v, max) {
  return String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max);
}
function cleanCurrency(v) {
  const c = String(v || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : null;
}
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Clean a deal patch from the caller: known fields only.
 *   { title, value, currency, expectedClose, notes } → column names, or { error }.
 */
function cleanDealFields(raw, { partial = true } = {}) {
  const out = {};
  if (raw.title !== undefined || !partial) {
    const t = cleanText(raw.title, LIMITS.title);
    if (!t) return { error: 'Give the deal a name.' };
    out.title = t;
  }
  if (raw.value !== undefined) {
    if (raw.value === null || raw.value === '') out.value_cents = null;
    else {
      const n = Number(String(raw.value).replace(/[,\s]/g, ''));
      if (!Number.isFinite(n) || n < 0 || n > MAX_VALUE) return { error: 'The value must be a positive number.' };
      out.value_cents = Math.round(n * 100);
    }
  }
  if (raw.currency !== undefined) {
    const c = cleanCurrency(raw.currency);
    if (!c) return { error: 'Use a 3-letter currency code such as INR or USD.' };
    out.currency = c;
  }
  if (raw.expectedClose !== undefined) {
    const s = String(raw.expectedClose || '').trim();
    if (s && !validDate(s)) return { error: 'The expected close date isn\'t valid.' };
    out.expected_close = s || null;
  }
  if (raw.notes !== undefined) {
    const n = String(raw.notes == null ? '' : raw.notes).trim().slice(0, LIMITS.notes);
    out.notes = n || null;
  }
  return { fields: out };
}

/* ---------- pipelines + stages ---------- */
async function listPipelinesRaw(dataDir, workspaceId) {
  if (pg.enabled()) {
    return (await pg.query('SELECT * FROM crm_pipelines WHERE workspace_id = $1 ORDER BY position, created_at', [workspaceId])).rows;
  }
  return readItems(dataDir, 'crm_pipelines').filter((p) => p.workspace_id === workspaceId).sort(byPos);
}

async function stagesFor(dataDir, pipelineIds) {
  if (!pipelineIds.length) return [];
  if (pg.enabled()) {
    return (await pg.query(
      `SELECT * FROM crm_pipeline_stages WHERE pipeline_id IN (${placeholders(pipelineIds.length)}) ORDER BY position, created_at`,
      pipelineIds)).rows;
  }
  const set = new Set(pipelineIds);
  return readItems(dataDir, 'crm_pipeline_stages').filter((s) => set.has(s.pipeline_id)).sort(byPos);
}

async function insertPipeline(dataDir, row, stages) {
  if (pg.enabled()) {
    // Fixed ids for the default pipeline: two first visits at once create it once.
    const r = await pg.query(
      `INSERT INTO crm_pipelines (id, workspace_id, name, currency, position, created_at) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO NOTHING`,
      [row.id, row.workspace_id, row.name, row.currency, row.position, row.created_at]);
    if (r.rowCount === 0) return;
    for (const s of stages) {
      await pg.query(
        'INSERT INTO crm_pipeline_stages (id, pipeline_id, name, kind, position, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING',
        [s.id, s.pipeline_id, s.name, s.kind, s.position, s.created_at]);
    }
    return;
  }
  const all = readItems(dataDir, 'crm_pipelines');
  if (all.some((p) => p.id === row.id)) return;
  writeItems(dataDir, 'crm_pipelines', all.concat([row]));
  writeItems(dataDir, 'crm_pipeline_stages', readItems(dataDir, 'crm_pipeline_stages').concat(stages));
}

function stageRows(pipelineId, list, now, idFor) {
  return list.map(([name, kind], i) => ({
    id: idFor ? idFor(i) : newId('stg'), pipeline_id: pipelineId, name, kind, position: i, created_at: now,
  }));
}

/** Every workspace starts with one "Sales" pipeline. */
async function ensureDefaultPipeline(dataDir, workspaceId) {
  const existing = await listPipelinesRaw(dataDir, workspaceId);
  if (existing.length) return;
  const now = Date.now();
  const id = `pl-${crypto.createHash('sha1').update(String(workspaceId)).digest('hex').slice(0, 16)}`;
  await insertPipeline(dataDir, { id, workspace_id: workspaceId, name: 'Sales', currency: 'INR', position: 0, created_at: now },
    stageRows(id, DEFAULT_STAGES, now, (i) => `${id}-s${i + 1}`));
}

/** Pipelines of a workspace with their stages, in order (creates the default one). */
async function listPipelines(dataDir, workspaceId) {
  await ensureDefaultPipeline(dataDir, workspaceId);
  const pipes = await listPipelinesRaw(dataDir, workspaceId);
  const stages = await stagesFor(dataDir, pipes.map((p) => p.id));
  return pipes.map((p) => ({ ...p, stages: stages.filter((s) => s.pipeline_id === p.id) }));
}

async function getPipeline(dataDir, id) {
  let p;
  if (pg.enabled()) p = (await pg.query('SELECT * FROM crm_pipelines WHERE id = $1', [id])).rows[0];
  else p = readItems(dataDir, 'crm_pipelines').find((x) => x.id === id);
  return p ? { ...p, stages: await stagesFor(dataDir, [p.id]) } : null;
}

async function getStage(dataDir, id) {
  if (pg.enabled()) return (await pg.query('SELECT * FROM crm_pipeline_stages WHERE id = $1', [id])).rows[0] || null;
  return readItems(dataDir, 'crm_pipeline_stages').find((s) => s.id === id) || null;
}

async function createPipeline(dataDir, workspaceId, { name, currency }) {
  const existing = await listPipelinesRaw(dataDir, workspaceId);
  if (existing.length >= MAX_PIPELINES) return { error: `At most ${MAX_PIPELINES} pipelines per business.` };
  const n = cleanText(name, LIMITS.pipeline);
  if (!n) return { error: 'Give the pipeline a name.' };
  const now = Date.now();
  const row = {
    id: newId('pl'), workspace_id: workspaceId, name: n, currency: cleanCurrency(currency) || 'INR',
    position: existing.length ? Math.max(...existing.map((p) => Number(p.position) || 0)) + 1 : 0, created_at: now,
  };
  await insertPipeline(dataDir, row, stageRows(row.id, DEFAULT_STAGES, now));
  return { pipeline: await getPipeline(dataDir, row.id) };
}

async function updatePipeline(dataDir, id, { name, currency }) {
  const patch = {};
  if (name !== undefined) {
    const n = cleanText(name, LIMITS.pipeline);
    if (!n) return { error: 'Give the pipeline a name.' };
    patch.name = n;
  }
  if (currency !== undefined) {
    const c = cleanCurrency(currency);
    if (!c) return { error: 'Use a 3-letter currency code such as INR or USD.' };
    patch.currency = c;
  }
  if (pg.enabled()) {
    if (patch.name !== undefined) await pg.query('UPDATE crm_pipelines SET name = $1 WHERE id = $2', [patch.name, id]);
    if (patch.currency !== undefined) await pg.query('UPDATE crm_pipelines SET currency = $1 WHERE id = $2', [patch.currency, id]);
  } else {
    writeItems(dataDir, 'crm_pipelines', readItems(dataDir, 'crm_pipelines').map((p) => (p.id === id ? {
      ...p, ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
    } : p)));
  }
  return { pipeline: await getPipeline(dataDir, id) };
}

async function deletePipeline(dataDir, id) {
  if (pg.enabled()) {
    await pg.query('DELETE FROM crm_pipeline_stages WHERE pipeline_id = $1', [id]);
    await pg.query('DELETE FROM crm_pipelines WHERE id = $1', [id]);
    return;
  }
  writeItems(dataDir, 'crm_pipeline_stages', readItems(dataDir, 'crm_pipeline_stages').filter((s) => s.pipeline_id !== id));
  writeItems(dataDir, 'crm_pipelines', readItems(dataDir, 'crm_pipelines').filter((p) => p.id !== id));
}

/**
 * Replace a pipeline's stage list. `list` is the new order: [{ id?, name, kind }].
 * Known ids are renamed/re-kinded/re-ordered, new rows are added, and stages
 * left out are removed — only if no deal is in them.
 */
async function saveStages(dataDir, pipelineId, list) {
  const pipe = await getPipeline(dataDir, pipelineId);
  if (!pipe) return { error: 'Pipeline not found.' };
  if (!Array.isArray(list) || !list.length) return { error: 'A pipeline needs at least one stage.' };
  if (list.length > MAX_STAGES) return { error: `At most ${MAX_STAGES} stages.` };
  const current = new Map(pipe.stages.map((s) => [s.id, s]));
  const rows = [];
  const names = new Set();
  for (const raw of list) {
    const name = cleanText(raw && raw.name, LIMITS.stage);
    if (!name) return { error: 'Every stage needs a name.' };
    if (names.has(name.toLowerCase())) return { error: `Two stages are called "${name}".` };
    names.add(name.toLowerCase());
    const kind = KINDS.includes(raw.kind) ? raw.kind : 'open';
    const id = raw.id && current.has(String(raw.id)) ? String(raw.id) : null;
    rows.push({ id, name, kind });
  }
  if (!rows.some((r) => r.kind === 'open')) return { error: 'Keep at least one open stage (not Won or Lost).' };
  const keep = new Set(rows.filter((r) => r.id).map((r) => r.id));
  const removed = pipe.stages.filter((s) => !keep.has(s.id));
  if (removed.length) {
    const counts = await countByStage(dataDir, removed.map((s) => s.id));
    const busy = removed.find((s) => counts.get(s.id));
    if (busy) return { error: `"${busy.name}" still has ${counts.get(busy.id)} deal(s). Move them first.` };
  }
  const now = Date.now();
  const kindChanged = [];
  rows.forEach((r, i) => {
    r.position = i;
    if (!r.id) { r.id = newId('stg'); r.isNew = true; } else if (current.get(r.id).kind !== r.kind) kindChanged.push(r);
  });
  if (pg.enabled()) {
    for (const s of removed) await pg.query('DELETE FROM crm_pipeline_stages WHERE id = $1', [s.id]);
    for (const r of rows) {
      if (r.isNew) {
        await pg.query('INSERT INTO crm_pipeline_stages (id, pipeline_id, name, kind, position, created_at) VALUES ($1,$2,$3,$4,$5,$6)',
          [r.id, pipelineId, r.name, r.kind, r.position, now]);
      } else {
        await pg.query('UPDATE crm_pipeline_stages SET name = $1, kind = $2, position = $3 WHERE id = $4', [r.name, r.kind, r.position, r.id]);
      }
    }
  } else {
    const gone = new Set(removed.map((s) => s.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const others = readItems(dataDir, 'crm_pipeline_stages').filter((s) => !gone.has(s.id) && !(byId.has(s.id) && !byId.get(s.id).isNew));
    const mine = rows.map((r) => ({
      id: r.id, pipeline_id: pipelineId, name: r.name, kind: r.kind, position: r.position,
      created_at: r.isNew ? now : current.get(r.id).created_at,
    }));
    writeItems(dataDir, 'crm_pipeline_stages', others.concat(mine));
  }
  // A stage that became won/lost (or open again) closes/reopens its deals.
  for (const r of kindChanged) await setClosedForStage(dataDir, r.id, r.kind === 'open' ? null : now);
  return { pipeline: await getPipeline(dataDir, pipelineId) };
}

async function setClosedForStage(dataDir, stageId, closedAt) {
  if (pg.enabled()) {
    if (closedAt == null) await pg.query('UPDATE crm_deals SET closed_at = NULL WHERE stage_id = $1', [stageId]);
    else await pg.query('UPDATE crm_deals SET closed_at = $1 WHERE stage_id = $2 AND closed_at IS NULL', [closedAt, stageId]);
    return;
  }
  writeItems(dataDir, 'crm_deals', readItems(dataDir, 'crm_deals').map((d) => {
    if (d.stage_id !== stageId) return d;
    return { ...d, closed_at: closedAt == null ? null : (d.closed_at || closedAt) };
  }));
}

/** stage id → number of deals in it. */
async function countByStage(dataDir, stageIds) {
  const out = new Map();
  if (!stageIds.length) return out;
  if (pg.enabled()) {
    const { rows } = await pg.query(
      `SELECT stage_id, COUNT(*) AS n FROM crm_deals WHERE stage_id IN (${placeholders(stageIds.length)}) GROUP BY stage_id`, stageIds);
    for (const r of rows) out.set(r.stage_id, Number(r.n));
    return out;
  }
  const set = new Set(stageIds);
  for (const d of readItems(dataDir, 'crm_deals')) if (set.has(d.stage_id)) out.set(d.stage_id, (out.get(d.stage_id) || 0) + 1);
  return out;
}

async function countByPipeline(dataDir, pipelineId) {
  if (pg.enabled()) return Number((await pg.query('SELECT COUNT(*) AS n FROM crm_deals WHERE pipeline_id = $1', [pipelineId])).rows[0].n);
  return readItems(dataDir, 'crm_deals').filter((d) => d.pipeline_id === pipelineId).length;
}

/* ---------- deals ---------- */
async function getDeal(dataDir, id) {
  if (pg.enabled()) return fixDeal((await pg.query('SELECT * FROM crm_deals WHERE id = $1', [id])).rows[0]);
  return fixDeal(readItems(dataDir, 'crm_deals').find((d) => d.id === id));
}

/** Deals of one pipeline (the board), in stage order. */
async function listDeals(dataDir, pipelineId, { limit = 2000 } = {}) {
  if (pg.enabled()) {
    return (await pg.query('SELECT * FROM crm_deals WHERE pipeline_id = $1 ORDER BY position, created_at LIMIT $2', [pipelineId, limit])).rows.map(fixDeal);
  }
  return readItems(dataDir, 'crm_deals').filter((d) => d.pipeline_id === pipelineId).sort(byPos).slice(0, limit).map(fixDeal);
}

/** Deals for the contact panel: this contact's, or linked to this chat. */
async function dealsForContact(dataDir, workspaceId, { contactId = null, conversationId = null }) {
  if (!contactId && !conversationId) return [];
  let list;
  if (pg.enabled()) {
    list = (await pg.query(
      `SELECT * FROM crm_deals WHERE workspace_id = $1 AND (contact_id = $2 OR conversation_id = $3)
       ORDER BY updated_at DESC LIMIT 20`, [workspaceId, contactId || '', conversationId || ''])).rows;
  } else {
    list = readItems(dataDir, 'crm_deals')
      .filter((d) => d.workspace_id === workspaceId && ((contactId && d.contact_id === contactId) || (conversationId && d.conversation_id === conversationId)))
      .sort((a, b) => b.updated_at - a.updated_at).slice(0, 20);
  }
  return list.map(fixDeal);
}

async function stageEdge(dataDir, stageId, which) {
  const fn = which === 'min' ? 'MIN' : 'MAX';
  if (pg.enabled()) {
    const v = (await pg.query(`SELECT ${fn}(position) AS p FROM crm_deals WHERE stage_id = $1`, [stageId])).rows[0].p;
    return v == null ? null : Number(v);
  }
  const ps = readItems(dataDir, 'crm_deals').filter((d) => d.stage_id === stageId).map((d) => Number(d.position) || 0);
  if (!ps.length) return null;
  return which === 'min' ? Math.min(...ps) : Math.max(...ps);
}

/**
 * Create a deal (fields already cleaned) at the top of its stage.
 * d: { workspaceId, pipelineId, stage, title, value_cents, currency, expected_close, notes, contactId, conversationId, ownerId, createdBy }
 */
async function createDeal(dataDir, d) {
  const now = Date.now();
  const top = await stageEdge(dataDir, d.stage.id, 'min');
  const row = {
    id: newId('deal'),
    workspace_id: d.workspaceId,
    pipeline_id: d.pipelineId,
    stage_id: d.stage.id,
    title: d.title,
    value_cents: d.value_cents == null ? null : d.value_cents,
    currency: d.currency || null,
    expected_close: d.expected_close || null,
    contact_id: d.contactId || null,
    conversation_id: d.conversationId || null,
    owner_id: d.ownerId || null,
    notes: d.notes || null,
    position: top == null ? 0 : top - 1,
    closed_at: d.stage.kind === 'open' ? null : now,
    created_by: d.createdBy || null,
    created_at: now,
    updated_at: now,
  };
  if (pg.enabled()) {
    await pg.query(
      `INSERT INTO crm_deals (id, workspace_id, pipeline_id, stage_id, title, value_cents, currency, expected_close, contact_id,
         conversation_id, owner_id, notes, position, closed_at, created_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [row.id, row.workspace_id, row.pipeline_id, row.stage_id, row.title, row.value_cents, row.currency, row.expected_close,
        row.contact_id, row.conversation_id, row.owner_id, row.notes, row.position, row.closed_at, row.created_by, row.created_at, row.updated_at]);
  } else {
    writeItems(dataDir, 'crm_deals', readItems(dataDir, 'crm_deals').concat([row]));
  }
  return fixDeal(row);
}

const DEAL_COLUMNS = ['title', 'value_cents', 'currency', 'expected_close', 'contact_id', 'conversation_id', 'owner_id', 'notes'];

/** Update whitelisted columns of a deal. */
async function updateDeal(dataDir, id, patch) {
  const keys = DEAL_COLUMNS.filter((k) => patch[k] !== undefined);
  const now = Date.now();
  if (pg.enabled()) {
    if (keys.length) {
      const sets = keys.map((k, i) => `${k} = $${i + 1}`);
      await pg.query(`UPDATE crm_deals SET ${sets.join(', ')}, updated_at = $${keys.length + 1} WHERE id = $${keys.length + 2}`,
        [...keys.map((k) => patch[k]), now, id]);
    }
  } else {
    writeItems(dataDir, 'crm_deals', readItems(dataDir, 'crm_deals').map((d) => {
      if (d.id !== id) return d;
      const next = { ...d, updated_at: now };
      for (const k of keys) next[k] = patch[k];
      return next;
    }));
  }
  return getDeal(dataDir, id);
}

/**
 * Move a deal to `stage` (same pipeline) at `index` in that column
 * (null = top). Renumbers that column 0..n-1.
 */
async function moveDeal(dataDir, id, stage, index = null) {
  const deal = await getDeal(dataDir, id);
  if (!deal) return null;
  const now = Date.now();
  let column;
  if (pg.enabled()) {
    column = (await pg.query('SELECT id, position FROM crm_deals WHERE stage_id = $1 AND id <> $2 ORDER BY position, created_at', [stage.id, id])).rows;
  } else {
    column = readItems(dataDir, 'crm_deals').filter((d) => d.stage_id === stage.id && d.id !== id).sort(byPos);
  }
  const at = index == null ? 0 : Math.max(0, Math.min(column.length, Math.floor(Number(index)) || 0));
  const order = column.map((d) => d.id);
  order.splice(at, 0, id);
  // Reordering inside a column keeps the close time; any stage change into
  // won/lost (Won → Lost too) is a new decision with a new time.
  let closed = null;
  if (stage.kind !== 'open') closed = deal.stage_id === stage.id ? (deal.closed_at || now) : now;
  if (pg.enabled()) {
    await pg.query('UPDATE crm_deals SET stage_id = $1, closed_at = $2, updated_at = $3 WHERE id = $4', [stage.id, closed, now, id]);
    const old = new Map(column.map((d) => [d.id, Number(d.position)]));
    for (let i = 0; i < order.length; i++) {
      if (order[i] === id || old.get(order[i]) !== i) await pg.query('UPDATE crm_deals SET position = $1 WHERE id = $2', [i, order[i]]);
    }
  } else {
    const pos = new Map(order.map((x, i) => [x, i]));
    writeItems(dataDir, 'crm_deals', readItems(dataDir, 'crm_deals').map((d) => {
      if (d.id === id) return { ...d, stage_id: stage.id, closed_at: closed, updated_at: now, position: pos.get(id) };
      return pos.has(d.id) ? { ...d, position: pos.get(d.id) } : d;
    }));
  }
  return getDeal(dataDir, id);
}

async function deleteDeal(dataDir, id) {
  if (pg.enabled()) { await pg.query('DELETE FROM crm_deals WHERE id = $1', [id]); return; }
  writeItems(dataDir, 'crm_deals', readItems(dataDir, 'crm_deals').filter((d) => d.id !== id));
}

/** Contact merge: the duplicate's deals move to the kept contact. */
async function reassignContact(dataDir, fromId, toId) {
  if (pg.enabled()) { await pg.query('UPDATE crm_deals SET contact_id = $1 WHERE contact_id = $2', [toId, fromId]); return; }
  writeItems(dataDir, 'crm_deals', readItems(dataDir, 'crm_deals').map((d) => (d.contact_id === fromId ? { ...d, contact_id: toId } : d)));
}

module.exports = {
  KINDS, MAX_STAGES, MAX_PIPELINES, DEFAULT_STAGES,
  cleanDealFields, cleanCurrency, validDate,
  ensureDefaultPipeline, listPipelines, getPipeline, getStage, createPipeline, updatePipeline, deletePipeline, saveStages,
  countByStage, countByPipeline,
  getDeal, listDeals, dealsForContact, createDeal, updateDeal, moveDeal, deleteDeal, reassignContact,
};
