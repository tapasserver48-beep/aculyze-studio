/**
 * WhatsApp broadcasts (Phase 05.2 E): one approved template sent to every
 * opted-in contact with chosen tags.
 *
 * A broadcast is a header row plus one recipient row per contact, frozen when
 * it is created (later tag changes don't move people in or out). Recipient
 * statuses only move forward: queued → sent → delivered → read → replied;
 * failed/skipped are final. Postgres tables come from
 * ../customerExecutive/schema.js; without DATABASE_URL the records live in
 * data/customer/crm_broadcast*.json.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');

const newId = (prefix) => `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
const B_STATUSES = ['scheduled', 'sending', 'done', 'cancelled', 'failed'];
const R_STATUSES = ['queued', 'sent', 'delivered', 'read', 'replied', 'failed', 'skipped'];
const RANK = { queued: 0, sent: 1, delivered: 2, read: 3, replied: 4 };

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
const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const fixB = (b) => (b ? { ...b, var_map: json(b.var_map) || [], tag_ids: json(b.tag_ids) || [] } : null);
const fixR = (r) => (r ? { ...r, params: json(r.params) || [] } : null);

/** May a recipient go from `current` to `next`? (webhooks arrive out of order and twice) */
function recipientMovesForward(current, next) {
  if (!R_STATUSES.includes(next) || current === next) return false;
  if (current === 'failed' || current === 'skipped') return false;
  if (next === 'failed') return current === 'queued' || current === 'sent';
  if (next === 'skipped') return current === 'queued';
  return (RANK[next] || 0) > (RANK[current] || 0);
}

/* ---------- broadcasts ---------- */
async function createBroadcast(dataDir, b, recipients) {
  const now = Date.now();
  const row = {
    id: newId('bc'),
    workspace_id: b.workspaceId,
    account_id: b.accountId,
    name: String(b.name || '').slice(0, 120),
    template_id: b.templateId || null,
    template_name: b.templateName,
    language: b.language,
    body: b.body || '',
    var_map: b.varMap || [],
    tag_ids: b.tagIds || [],
    status: 'scheduled',
    scheduled_at: Number(b.scheduledAt) || now,
    started_at: null,
    finished_at: null,
    error_text: null,
    created_by: b.createdBy || null,
    created_at: now,
  };
  const rows = recipients.map((r) => ({
    id: newId('bcr'),
    broadcast_id: row.id,
    contact_id: r.contactId,
    phone: r.phone,
    name: r.name || null,
    params: r.params || [],
    status: r.status === 'skipped' ? 'skipped' : 'queued',
    external_id: null,
    error_text: r.errorText || null,
    sent_at: null,
    updated_at: now,
  }));
  if (pg.enabled()) {
    await pg.query(
      `INSERT INTO crm_broadcasts (id, workspace_id, account_id, name, template_id, template_name, language, body, var_map, tag_ids,
         status, scheduled_at, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [row.id, row.workspace_id, row.account_id, row.name, row.template_id, row.template_name, row.language, row.body,
        JSON.stringify(row.var_map), JSON.stringify(row.tag_ids), row.status, row.scheduled_at, row.created_by, row.created_at]);
    for (const r of rows) {
      await pg.query(
        `INSERT INTO crm_broadcast_recipients (id, broadcast_id, contact_id, phone, name, params, status, error_text, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [r.id, r.broadcast_id, r.contact_id, r.phone, r.name, JSON.stringify(r.params), r.status, r.error_text, r.updated_at]);
    }
  } else {
    writeItems(dataDir, 'crm_broadcasts', readItems(dataDir, 'crm_broadcasts').concat([row]));
    writeItems(dataDir, 'crm_broadcast_recipients', readItems(dataDir, 'crm_broadcast_recipients').concat(rows));
  }
  return row;
}

async function getBroadcast(dataDir, id) {
  if (pg.enabled()) return fixB((await pg.query('SELECT * FROM crm_broadcasts WHERE id = $1', [id])).rows[0]);
  return fixB(readItems(dataDir, 'crm_broadcasts').find((b) => b.id === id));
}

async function listBroadcasts(dataDir, workspaceId) {
  if (pg.enabled()) {
    return (await pg.query('SELECT * FROM crm_broadcasts WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 200', [workspaceId])).rows.map(fixB);
  }
  return readItems(dataDir, 'crm_broadcasts').filter((b) => b.workspace_id === workspaceId)
    .sort((a, b) => b.created_at - a.created_at).slice(0, 200).map(fixB);
}

/** Broadcasts the worker should look at: scheduled and due, or mid-send (after a restart too). */
async function listDue(dataDir, now = Date.now()) {
  if (pg.enabled()) {
    return (await pg.query(
      "SELECT * FROM crm_broadcasts WHERE status = 'sending' OR (status = 'scheduled' AND scheduled_at <= $1) ORDER BY scheduled_at LIMIT 20",
      [now])).rows.map(fixB);
  }
  return readItems(dataDir, 'crm_broadcasts')
    .filter((b) => b.status === 'sending' || (b.status === 'scheduled' && b.scheduled_at <= now))
    .sort((a, b) => a.scheduled_at - b.scheduled_at).slice(0, 20).map(fixB);
}

/** Set status (+ timestamps / error). `from` makes it conditional (no cancel/send race). */
async function setBroadcastStatus(dataDir, id, status, { from = null, errorText = null } = {}) {
  if (!B_STATUSES.includes(status)) throw new Error(`Unknown broadcast status: ${status}`);
  const now = Date.now();
  const started = status === 'sending' ? now : null;
  const finished = ['done', 'cancelled', 'failed'].includes(status) ? now : null;
  const err = errorText ? String(errorText).slice(0, 300) : null;
  const froms = from ? [].concat(from) : null;
  if (pg.enabled()) {
    const params = [status, started, finished, err, id];
    let where = 'id = $5';
    if (froms) {
      where += ` AND status IN (${froms.map((_, i) => `$${6 + i}`).join(',')})`;
      params.push(...froms);
    }
    const { rows } = await pg.query(
      `UPDATE crm_broadcasts SET status = $1, started_at = COALESCE(started_at, $2), finished_at = COALESCE($3, finished_at),
         error_text = COALESCE($4, error_text) WHERE ${where} RETURNING *`, params);
    return fixB(rows[0]);
  }
  const items = readItems(dataDir, 'crm_broadcasts');
  const b = items.find((x) => x.id === id);
  if (!b || (froms && !froms.includes(b.status))) return null;
  b.status = status;
  if (started && !b.started_at) b.started_at = started;
  if (finished) b.finished_at = finished;
  if (err) b.error_text = err;
  writeItems(dataDir, 'crm_broadcasts', items);
  return fixB(b);
}

/* ---------- recipients ---------- */
async function listRecipients(dataDir, broadcastId, { status = null, limit = 5000 } = {}) {
  if (pg.enabled()) {
    const params = [broadcastId];
    let sql = 'SELECT * FROM crm_broadcast_recipients WHERE broadcast_id = $1';
    if (status) { params.push(status); sql += ' AND status = $2'; }
    params.push(Math.min(Number(limit) || 5000, 50000));
    sql += ` ORDER BY name, phone LIMIT $${params.length}`;
    return (await pg.query(sql, params)).rows.map(fixR);
  }
  return readItems(dataDir, 'crm_broadcast_recipients')
    .filter((r) => r.broadcast_id === broadcastId && (!status || r.status === status))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) || a.phone.localeCompare(b.phone))
    .slice(0, limit).map(fixR);
}

/** { queued, sent, delivered, read, replied, failed, skipped, total } */
async function countRecipients(dataDir, broadcastId) {
  const out = Object.fromEntries(R_STATUSES.map((s) => [s, 0]));
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT status, COUNT(*) AS n FROM crm_broadcast_recipients WHERE broadcast_id = $1 GROUP BY status', [broadcastId]);
    for (const r of rows) if (r.status in out) out[r.status] = Number(r.n);
  } else {
    for (const r of readItems(dataDir, 'crm_broadcast_recipients')) if (r.broadcast_id === broadcastId && r.status in out) out[r.status] += 1;
  }
  out.total = R_STATUSES.reduce((n, s) => n + out[s], 0);
  return out;
}

async function getRecipientByExternalId(dataDir, externalId) {
  if (!externalId) return null;
  if (pg.enabled()) return fixR((await pg.query('SELECT * FROM crm_broadcast_recipients WHERE external_id = $1', [externalId])).rows[0]);
  return fixR(readItems(dataDir, 'crm_broadcast_recipients').find((r) => r.external_id === externalId));
}

/** Write a recipient's new state (callers check recipientMovesForward first). Columns are fixed here. */
async function updateRecipient(dataDir, id, { status, externalId, errorText, sentAt }) {
  const now = Date.now();
  if (pg.enabled()) {
    const { rows } = await pg.query(
      `UPDATE crm_broadcast_recipients SET status = $1, external_id = COALESCE($2, external_id), error_text = $3,
         sent_at = COALESCE($4, sent_at), updated_at = $5 WHERE id = $6 RETURNING *`,
      [status, externalId || null, errorText ? String(errorText).slice(0, 300) : null, sentAt || null, now, id]);
    return fixR(rows[0]);
  }
  const items = readItems(dataDir, 'crm_broadcast_recipients');
  const r = items.find((x) => x.id === id);
  if (!r) return null;
  r.status = status;
  if (externalId) r.external_id = externalId;
  r.error_text = errorText ? String(errorText).slice(0, 300) : null;
  if (sentAt && !r.sent_at) r.sent_at = sentAt;
  r.updated_at = now;
  writeItems(dataDir, 'crm_broadcast_recipients', items);
  return fixR(r);
}

/** A Meta status webhook for a broadcast message. Returns the updated row or null. */
async function updateRecipientDelivery(dataDir, externalId, status, errorText) {
  const r = await getRecipientByExternalId(dataDir, externalId);
  if (!r || !recipientMovesForward(r.status, status)) return null;
  return updateRecipient(dataDir, r.id, { status, errorText: status === 'failed' ? errorText || 'Not delivered' : null });
}

/** The customer wrote back: mark the latest broadcast they got (within `withinMs`) as replied. */
async function markReplied(dataDir, accountId, phone, withinMs = 7 * 24 * 60 * 60 * 1000) {
  const since = Date.now() - withinMs;
  let candidates;
  if (pg.enabled()) {
    candidates = (await pg.query(
      `SELECT r.*, b.name AS broadcast_name FROM crm_broadcast_recipients r JOIN crm_broadcasts b ON b.id = r.broadcast_id
       WHERE r.phone = $1 AND b.account_id = $2 AND r.sent_at >= $3 ORDER BY r.sent_at DESC LIMIT 1`,
      [phone, accountId, since])).rows;
  } else {
    const mine = new Map(readItems(dataDir, 'crm_broadcasts').filter((b) => b.account_id === accountId).map((b) => [b.id, b]));
    candidates = readItems(dataDir, 'crm_broadcast_recipients')
      .filter((r) => r.phone === phone && mine.has(r.broadcast_id) && r.sent_at && r.sent_at >= since)
      .sort((a, b) => b.sent_at - a.sent_at).slice(0, 1)
      .map((r) => ({ ...r, broadcast_name: mine.get(r.broadcast_id).name }));
  }
  const r = candidates[0];
  if (!r || !recipientMovesForward(r.status, 'replied')) return null;
  const updated = await updateRecipient(dataDir, r.id, { status: 'replied', errorText: null });
  return updated ? { ...updated, broadcast_name: r.broadcast_name } : null;
}

module.exports = {
  B_STATUSES, R_STATUSES, recipientMovesForward,
  createBroadcast, getBroadcast, listBroadcasts, listDue, setBroadcastStatus,
  listRecipients, countRecipients, getRecipientByExternalId, updateRecipient, updateRecipientDelivery, markReplied,
};
