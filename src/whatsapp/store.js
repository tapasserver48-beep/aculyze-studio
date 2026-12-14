/**
 * WhatsApp numbers and their message templates (Phase 05.2 D).
 *
 * One number per Customer Executive workspace; the workspace's chatbot (its
 * website knowledge and reply settings) answers it. The Meta access token is
 * encrypted with the integrations key and is never returned to the browser.
 * Postgres tables come from ../customerExecutive/schema.js; without
 * DATABASE_URL the records live in data/customer/wa_*.json.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');
const { encrypt, decrypt } = require('../integrations/store');

const newId = (prefix) => `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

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

/* ---------- accounts ---------- */
async function getAccount(dataDir, id) {
  if (!id) return null;
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM wa_accounts WHERE id = $1', [id]);
    return rows[0] || null;
  }
  return readItems(dataDir, 'wa_accounts').find((a) => a.id === id) || null;
}

async function getAccountByPhoneNumberId(dataDir, phoneNumberId) {
  if (!phoneNumberId) return null;
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM wa_accounts WHERE phone_number_id = $1', [String(phoneNumberId)]);
    return rows[0] || null;
  }
  return readItems(dataDir, 'wa_accounts').find((a) => a.phone_number_id === String(phoneNumberId)) || null;
}

async function getAccountByWorkspace(dataDir, workspaceId) {
  if (!workspaceId) return null;
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM wa_accounts WHERE workspace_id = $1', [workspaceId]);
    return rows[0] || null;
  }
  return readItems(dataDir, 'wa_accounts').find((a) => a.workspace_id === workspaceId) || null;
}

async function listAccounts(dataDir) {
  if (pg.enabled()) return (await pg.query('SELECT * FROM wa_accounts ORDER BY created_at')).rows;
  return readItems(dataDir, 'wa_accounts');
}

/** Connect (or replace the details of) the number of a workspace. */
async function saveAccount(dataDir, { workspaceId, chatbotId, phoneNumberId, wabaId, token, displayPhone, verifiedName, userId }) {
  const now = Date.now();
  const existing = await getAccountByWorkspace(dataDir, workspaceId);
  const taken = await getAccountByPhoneNumberId(dataDir, phoneNumberId);
  if (taken && (!existing || taken.id !== existing.id)) {
    return { error: 'This WhatsApp number is already connected to another workspace.' };
  }
  const tokenEnc = token ? encrypt(dataDir, token) : existing && existing.token_enc;
  if (!tokenEnc) return { error: 'Paste the access token.' };
  const rec = {
    id: existing ? existing.id : newId('wa'),
    workspace_id: workspaceId,
    chatbot_id: chatbotId,
    phone_number_id: String(phoneNumberId),
    waba_id: wabaId ? String(wabaId) : null,
    display_phone: displayPhone || null,
    verified_name: verifiedName || null,
    token_enc: tokenEnc,
    created_by: existing ? existing.created_by : (userId || null),
    created_at: existing ? Number(existing.created_at) : now,
    updated_at: now,
    last_webhook_at: existing ? existing.last_webhook_at || null : null,
    templates_synced_at: existing ? existing.templates_synced_at || null : null,
  };
  if (pg.enabled()) {
    if (existing) {
      const { rows } = await pg.query(
        `UPDATE wa_accounts SET chatbot_id = $1, phone_number_id = $2, waba_id = $3, display_phone = $4, verified_name = $5,
           token_enc = $6, updated_at = $7 WHERE id = $8 RETURNING *`,
        [rec.chatbot_id, rec.phone_number_id, rec.waba_id, rec.display_phone, rec.verified_name, rec.token_enc, now, rec.id]);
      return { account: rows[0] };
    }
    const { rows } = await pg.query(
      `INSERT INTO wa_accounts (id, workspace_id, chatbot_id, phone_number_id, waba_id, display_phone, verified_name, token_enc,
         created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [rec.id, rec.workspace_id, rec.chatbot_id, rec.phone_number_id, rec.waba_id, rec.display_phone, rec.verified_name,
       rec.token_enc, rec.created_by, rec.created_at, rec.updated_at]);
    return { account: rows[0] };
  }
  const items = readItems(dataDir, 'wa_accounts').filter((a) => a.id !== rec.id);
  items.push(rec);
  writeItems(dataDir, 'wa_accounts', items);
  return { account: rec };
}

async function touchWebhook(dataDir, id) {
  const now = Date.now();
  if (pg.enabled()) { await pg.query('UPDATE wa_accounts SET last_webhook_at = $1 WHERE id = $2', [now, id]); return; }
  const items = readItems(dataDir, 'wa_accounts');
  const a = items.find((x) => x.id === id);
  if (a) { a.last_webhook_at = now; writeItems(dataDir, 'wa_accounts', items); }
}

async function deleteAccount(dataDir, id) {
  if (pg.enabled()) {
    await pg.query('DELETE FROM wa_templates WHERE account_id = $1', [id]);
    await pg.query('DELETE FROM wa_accounts WHERE id = $1', [id]);
    return;
  }
  writeItems(dataDir, 'wa_accounts', readItems(dataDir, 'wa_accounts').filter((a) => a.id !== id));
  writeItems(dataDir, 'wa_templates', readItems(dataDir, 'wa_templates').filter((t) => t.account_id !== id));
}

/** The decrypted token, for a Graph call. '' when it can't be read (key changed). */
function tokenOf(dataDir, account) {
  return account ? decrypt(dataDir, account.token_enc) : '';
}

/** What the browser may see about an account (never the token). */
function wireAccount(a) {
  if (!a) return null;
  return {
    id: a.id, workspaceId: a.workspace_id, chatbotId: a.chatbot_id,
    phoneNumberId: a.phone_number_id, wabaId: a.waba_id || null,
    displayPhone: a.display_phone || null, verifiedName: a.verified_name || null,
    connectedAt: Number(a.created_at) || null, lastWebhookAt: Number(a.last_webhook_at) || null,
    templatesSyncedAt: Number(a.templates_synced_at) || null,
  };
}

/* ---------- templates ---------- */
/** Body text of a Meta template ("Hi {{1}}, your order {{2}}…"). */
function templateBody(components) {
  const body = (components || []).find((c) => String(c.type).toUpperCase() === 'BODY');
  return body && body.text ? String(body.text) : '';
}

/** Number of {{n}} variables in the body. */
function templateVarCount(body) {
  let max = 0;
  for (const m of String(body || '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)) max = Math.max(max, Number(m[1]));
  return max;
}

/** Templates we can send without media headers or buttons that need input. */
function sendableTemplate(components) {
  return !(components || []).some((c) => {
    const type = String(c.type).toUpperCase();
    if (type === 'HEADER') return String(c.format || 'TEXT').toUpperCase() !== 'TEXT' || /\{\{/.test(c.text || '');
    if (type === 'BUTTONS') return (c.buttons || []).some((b) => /\{\{/.test(b.url || ''));
    return false;
  });
}

/** Replace the stored list with what Meta returned. */
async function replaceTemplates(dataDir, accountId, list) {
  const now = Date.now();
  const rows = (list || []).filter((t) => t && t.name && t.language).slice(0, 200).map((t) => ({
    id: newId('wat'),
    account_id: accountId,
    name: String(t.name).slice(0, 512),
    language: String(t.language).slice(0, 15),
    category: t.category ? String(t.category).slice(0, 40) : null,
    status: t.status ? String(t.status).slice(0, 40) : null,
    body: templateBody(t.components).slice(0, 1024),
    components: Array.isArray(t.components) ? t.components : [],
    synced_at: now,
  }));
  if (pg.enabled()) {
    await pg.query('DELETE FROM wa_templates WHERE account_id = $1', [accountId]);
    for (const r of rows) {
      await pg.query(
        `INSERT INTO wa_templates (id, account_id, name, language, category, status, body, components, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [r.id, r.account_id, r.name, r.language, r.category, r.status, r.body, JSON.stringify(r.components), r.synced_at]);
    }
    await pg.query('UPDATE wa_accounts SET templates_synced_at = $1 WHERE id = $2', [now, accountId]);
  } else {
    writeItems(dataDir, 'wa_templates', readItems(dataDir, 'wa_templates').filter((t) => t.account_id !== accountId).concat(rows));
    const items = readItems(dataDir, 'wa_accounts');
    const a = items.find((x) => x.id === accountId);
    if (a) { a.templates_synced_at = now; writeItems(dataDir, 'wa_accounts', items); }
  }
  return rows;
}

async function listTemplates(dataDir, accountId) {
  let rows;
  if (pg.enabled()) {
    rows = (await pg.query('SELECT * FROM wa_templates WHERE account_id = $1 ORDER BY name, language', [accountId])).rows;
  } else {
    rows = readItems(dataDir, 'wa_templates').filter((t) => t.account_id === accountId)
      .sort((a, b) => a.name.localeCompare(b.name) || a.language.localeCompare(b.language));
  }
  return rows.map((t) => ({
    ...t,
    components: typeof t.components === 'string' ? JSON.parse(t.components) : (t.components || []),
  }));
}

async function getTemplate(dataDir, id) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM wa_templates WHERE id = $1', [id]);
    const t = rows[0];
    return t ? { ...t, components: typeof t.components === 'string' ? JSON.parse(t.components) : (t.components || []) } : null;
  }
  return readItems(dataDir, 'wa_templates').find((t) => t.id === id) || null;
}

function wireTemplate(t) {
  return {
    id: t.id, name: t.name, language: t.language, category: t.category, status: t.status,
    body: t.body || '', variables: templateVarCount(t.body),
    sendable: String(t.status || '').toUpperCase() === 'APPROVED' && sendableTemplate(t.components),
  };
}

module.exports = {
  getAccount, getAccountByPhoneNumberId, getAccountByWorkspace, listAccounts, saveAccount, deleteAccount, touchWebhook,
  tokenOf, wireAccount,
  replaceTemplates, listTemplates, getTemplate, wireTemplate, templateBody, templateVarCount, sendableTemplate,
};
