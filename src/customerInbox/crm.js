/**
 * Customer Inbox stage C — contacts, tags and quick replies (Phase 05.2 C).
 *
 * Everything belongs to a Customer Executive workspace (one business).
 * Postgres tables come from ../customerExecutive/schema.js (create + repair);
 * without DATABASE_URL the same records live in data/customer/crm_*.json.
 *
 * Matching: one person = one contact per workspace, found by email first,
 * then by phone. A web visitor and (stage D) a WhatsApp number meet on phone.
 * Updates whitelist their columns — names never come from the caller.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');

const CONTACT_FIELDS = ['name', 'email', 'phone', 'company', 'notes'];
const LIMITS = { name: 100, email: 200, phone: 40, company: 120, notes: 4000 };
const TAG_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b'];

const newId = (prefix) => `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

/* ---------- normalising ---------- */
function normEmail(v) {
  const e = String(v == null ? '' : v).trim().toLowerCase().slice(0, LIMITS.email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

/** "+91 98765-43210" → "+919876543210"; "0044 20…" → "+4420…"; no country code → digits only. */
function normPhone(v) {
  let p = String(v == null ? '' : v).trim();
  if (!p) return '';
  const plus = p.startsWith('+') || p.startsWith('00');
  p = p.replace(/\D/g, '');
  if (p.startsWith('00')) p = p.slice(2);
  if (p.length < 6 || p.length > 15) return '';
  return plus ? `+${p}` : p;
}

function clip(field, v) {
  if (v == null) return null;
  const s = String(v).trim().slice(0, LIMITS[field] || 200);
  return s || null;
}

/** Clean a contact patch: known fields only, normalised. Bad email/phone → error. */
function cleanContactFields(raw, { partial = true } = {}) {
  const out = {};
  for (const f of CONTACT_FIELDS) {
    if (raw[f] === undefined) continue;
    if (f === 'email') {
      const e = raw.email ? normEmail(raw.email) : '';
      if (raw.email && !e) return { error: 'That email address does not look right.' };
      out.email = e || null;
    } else if (f === 'phone') {
      const p = raw.phone ? normPhone(raw.phone) : '';
      if (raw.phone && !p) return { error: 'That phone number does not look right.' };
      out.phone = p || null;
    } else out[f] = clip(f, raw[f]);
  }
  if (!partial && !out.name && !out.email && !out.phone) return { error: 'Add at least a name, email or phone.' };
  return { fields: out };
}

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

/* ---------- contacts ---------- */
async function getContact(dataDir, id) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM crm_contacts WHERE id = $1', [id]);
    return rows[0] || null;
  }
  return readItems(dataDir, 'crm_contacts').find((c) => c.id === id) || null;
}

async function getContactsByIds(dataDir, ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return [];
  if (pg.enabled()) {
    const { rows } = await pg.query(`SELECT * FROM crm_contacts WHERE id IN (${placeholders(list.length)})`, list);
    return rows;
  }
  const set = new Set(list);
  return readItems(dataDir, 'crm_contacts').filter((c) => set.has(c.id));
}

/** Contacts of a workspace, optional search over name/email/phone/company. */
async function listContacts(dataDir, workspaceId, { q = '', limit = 50 } = {}) {
  const needle = String(q || '').trim().toLowerCase().slice(0, 100);
  let rows;
  if (pg.enabled()) {
    ({ rows } = await pg.query('SELECT * FROM crm_contacts WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 2000', [workspaceId]));
  } else {
    rows = readItems(dataDir, 'crm_contacts').filter((c) => c.workspace_id === workspaceId)
      .sort((a, b) => b.updated_at - a.updated_at);
  }
  if (needle) rows = rows.filter((c) => [c.name, c.email, c.phone, c.company].some((v) => v && String(v).toLowerCase().includes(needle)));
  return rows.slice(0, limit);
}

/** Existing contact with this email (first) or phone, in this workspace. */
async function findContact(dataDir, workspaceId, { email, phone }) {
  const e = normEmail(email);
  const p = normPhone(phone);
  if (pg.enabled()) {
    if (e) {
      const { rows } = await pg.query('SELECT * FROM crm_contacts WHERE workspace_id = $1 AND email = $2 ORDER BY created_at LIMIT 1', [workspaceId, e]);
      if (rows[0]) return rows[0];
    }
    if (p) {
      const { rows } = await pg.query('SELECT * FROM crm_contacts WHERE workspace_id = $1 AND phone = $2 ORDER BY created_at LIMIT 1', [workspaceId, p]);
      if (rows[0]) return rows[0];
    }
    return null;
  }
  const all = readItems(dataDir, 'crm_contacts').filter((c) => c.workspace_id === workspaceId).sort((a, b) => a.created_at - b.created_at);
  return (e && all.find((c) => c.email === e)) || (p && all.find((c) => c.phone === p)) || null;
}

async function createContact(dataDir, workspaceId, fields) {
  const now = Date.now();
  const c = { id: newId('ct'), workspace_id: workspaceId, name: null, email: null, phone: null, company: null, notes: null, created_at: now, updated_at: now };
  for (const f of CONTACT_FIELDS) if (fields[f] !== undefined) c[f] = fields[f];
  if (pg.enabled()) {
    const { rows } = await pg.query(
      `INSERT INTO crm_contacts (id, workspace_id, name, email, phone, company, notes, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [c.id, workspaceId, c.name, c.email, c.phone, c.company, c.notes, now, now]);
    return rows[0];
  }
  const items = readItems(dataDir, 'crm_contacts');
  items.push(c);
  writeItems(dataDir, 'crm_contacts', items);
  return c;
}

async function updateContact(dataDir, id, patch) {
  const clean = {};
  for (const f of CONTACT_FIELDS) if (patch[f] !== undefined) clean[f] = patch[f];
  if (!Object.keys(clean).length) return getContact(dataDir, id);
  const now = Date.now();
  if (pg.enabled()) {
    const keys = Object.keys(clean);
    const sets = keys.map((k, i) => `${k} = $${i + 1}`);
    const { rows } = await pg.query(
      `UPDATE crm_contacts SET ${sets.join(', ')}, updated_at = $${keys.length + 1} WHERE id = $${keys.length + 2} RETURNING *`,
      [...keys.map((k) => clean[k]), now, id]);
    return rows[0] || null;
  }
  const items = readItems(dataDir, 'crm_contacts');
  const c = items.find((x) => x.id === id);
  if (!c) return null;
  Object.assign(c, clean, { updated_at: now });
  writeItems(dataDir, 'crm_contacts', items);
  return c;
}

/**
 * Find-or-create from details a visitor or staff member gave. Blank fields on
 * an existing contact are filled in; known values are never overwritten here.
 */
async function resolveContact(dataDir, workspaceId, raw) {
  const { fields, error } = cleanContactFields(raw || {}, { partial: false });
  if (error) return { error };
  const found = (fields.email || fields.phone) ? await findContact(dataDir, workspaceId, fields) : null;
  if (!found) return { contact: await createContact(dataDir, workspaceId, fields), created: true };
  const fill = {};
  for (const f of CONTACT_FIELDS) if (fields[f] && !found[f]) fill[f] = fields[f];
  const contact = Object.keys(fill).length ? await updateContact(dataDir, found.id, fill) : found;
  return { contact, created: false };
}

async function deleteContact(dataDir, id) {
  if (pg.enabled()) {
    await pg.query('DELETE FROM crm_contact_tags WHERE contact_id = $1', [id]);
    await pg.query('DELETE FROM crm_contacts WHERE id = $1', [id]);
    return;
  }
  writeItems(dataDir, 'crm_contact_tags', readItems(dataDir, 'crm_contact_tags').filter((x) => x.contact_id !== id));
  writeItems(dataDir, 'crm_contacts', readItems(dataDir, 'crm_contacts').filter((x) => x.id !== id));
}

/**
 * Merge `dropId` into `keepId` (same workspace): blanks filled from the
 * duplicate, notes joined, tags united, chats moved; the duplicate is removed.
 */
async function mergeContacts(dataDir, keepId, dropId, { reassignConversations }) {
  const keep = await getContact(dataDir, keepId);
  const drop = await getContact(dataDir, dropId);
  if (!keep || !drop || keep.id === drop.id) return { error: 'Pick two different contacts.' };
  if (keep.workspace_id !== drop.workspace_id) return { error: 'Contacts from different businesses cannot be merged.' };
  const patch = {};
  for (const f of ['name', 'email', 'phone', 'company']) if (!keep[f] && drop[f]) patch[f] = drop[f];
  if (drop.notes) patch.notes = keep.notes ? `${keep.notes}\n\n${drop.notes}`.slice(0, LIMITS.notes) : drop.notes;
  for (const t of await tagsForContact(dataDir, drop.id)) await addTag(dataDir, keep.id, t.id);
  // WhatsApp consent: an opt-out always wins; otherwise keep an opt-in from either.
  if (drop.wa_opt_in === 'out' || (keep.wa_opt_in !== 'out' && !keep.wa_opt_in && drop.wa_opt_in === 'in')) {
    await setWaOptIn(dataDir, keep.id, drop.wa_opt_in, drop.wa_opt_in_source, Number(drop.wa_opt_in_at) || Date.now());
  }
  await reassignConversations(drop.id, keep.id);
  await deleteContact(dataDir, drop.id);
  return { contact: await updateContact(dataDir, keep.id, patch) };
}

/* ---------- tags ---------- */
async function listTags(dataDir, workspaceId) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM crm_tags WHERE workspace_id = $1 ORDER BY name', [workspaceId]);
    return rows;
  }
  return readItems(dataDir, 'crm_tags').filter((t) => t.workspace_id === workspaceId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function getTag(dataDir, id) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM crm_tags WHERE id = $1', [id]);
    return rows[0] || null;
  }
  return readItems(dataDir, 'crm_tags').find((t) => t.id === id) || null;
}

/** Create a tag, or return the existing one with the same name (any case). */
async function createTag(dataDir, workspaceId, { name, color }) {
  const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!n) return { error: 'Give the tag a name.' };
  const existing = (await listTags(dataDir, workspaceId)).find((t) => t.name.toLowerCase() === n.toLowerCase());
  if (existing) return { tag: existing, created: false };
  const all = await listTags(dataDir, workspaceId);
  const col = /^#[0-9a-f]{6}$/i.test(String(color || '')) ? String(color).toLowerCase() : TAG_COLORS[all.length % TAG_COLORS.length];
  const t = { id: newId('tag'), workspace_id: workspaceId, name: n, color: col, created_at: Date.now() };
  if (pg.enabled()) {
    const { rows } = await pg.query('INSERT INTO crm_tags (id, workspace_id, name, color, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [t.id, t.workspace_id, t.name, t.color, t.created_at]);
    return { tag: rows[0], created: true };
  }
  const items = readItems(dataDir, 'crm_tags');
  items.push(t);
  writeItems(dataDir, 'crm_tags', items);
  return { tag: t, created: true };
}

async function deleteTag(dataDir, id) {
  if (pg.enabled()) {
    await pg.query('DELETE FROM crm_contact_tags WHERE tag_id = $1', [id]);
    await pg.query('DELETE FROM crm_tags WHERE id = $1', [id]);
    return;
  }
  writeItems(dataDir, 'crm_contact_tags', readItems(dataDir, 'crm_contact_tags').filter((x) => x.tag_id !== id));
  writeItems(dataDir, 'crm_tags', readItems(dataDir, 'crm_tags').filter((x) => x.id !== id));
}

async function addTag(dataDir, contactId, tagId) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT 1 FROM crm_contact_tags WHERE contact_id = $1 AND tag_id = $2', [contactId, tagId]);
    if (!rows.length) await pg.query('INSERT INTO crm_contact_tags (contact_id, tag_id, created_at) VALUES ($1,$2,$3)', [contactId, tagId, Date.now()]);
    return;
  }
  const items = readItems(dataDir, 'crm_contact_tags');
  if (!items.some((x) => x.contact_id === contactId && x.tag_id === tagId)) {
    items.push({ contact_id: contactId, tag_id: tagId, created_at: Date.now() });
    writeItems(dataDir, 'crm_contact_tags', items);
  }
}

async function removeTag(dataDir, contactId, tagId) {
  if (pg.enabled()) {
    await pg.query('DELETE FROM crm_contact_tags WHERE contact_id = $1 AND tag_id = $2', [contactId, tagId]);
    return;
  }
  writeItems(dataDir, 'crm_contact_tags', readItems(dataDir, 'crm_contact_tags').filter((x) => !(x.contact_id === contactId && x.tag_id === tagId)));
}

/** contactId → [tag] for many contacts at once. */
async function tagsForContacts(dataDir, contactIds) {
  const ids = [...new Set((contactIds || []).filter(Boolean).map(String))];
  const map = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  let links;
  let tags;
  if (pg.enabled()) {
    ({ rows: links } = await pg.query(`SELECT contact_id, tag_id FROM crm_contact_tags WHERE contact_id IN (${placeholders(ids.length)})`, ids));
    const tagIds = [...new Set(links.map((l) => l.tag_id))];
    tags = tagIds.length ? (await pg.query(`SELECT * FROM crm_tags WHERE id IN (${placeholders(tagIds.length)})`, tagIds)).rows : [];
  } else {
    const set = new Set(ids);
    links = readItems(dataDir, 'crm_contact_tags').filter((l) => set.has(l.contact_id));
    tags = readItems(dataDir, 'crm_tags');
  }
  const byId = new Map(tags.map((t) => [t.id, t]));
  for (const l of links) {
    const t = byId.get(l.tag_id);
    if (t) map.get(l.contact_id).push({ id: t.id, name: t.name, color: t.color });
  }
  for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return map;
}
async function tagsForContact(dataDir, contactId) {
  return (await tagsForContacts(dataDir, [contactId])).get(String(contactId)) || [];
}

async function contactIdsWithTag(dataDir, tagId) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT contact_id FROM crm_contact_tags WHERE tag_id = $1', [tagId]);
    return new Set(rows.map((r) => r.contact_id));
  }
  return new Set(readItems(dataDir, 'crm_contact_tags').filter((x) => x.tag_id === tagId).map((x) => x.contact_id));
}

/* ---------- quick replies ---------- */
function cleanQuickReply(raw) {
  const shortcut = String(raw.shortcut || '').trim().toLowerCase().replace(/^\//, '').replace(/[^a-z0-9_-]/g, '').slice(0, 30);
  const body = String(raw.body || '').trim().slice(0, 2000);
  if (!shortcut) return { error: 'Give it a short name, like "hours" (letters, numbers, - and _).' };
  if (!body) return { error: 'Write the reply text.' };
  return { fields: { shortcut, body } };
}

async function listQuickReplies(dataDir, workspaceId) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM crm_quick_replies WHERE workspace_id = $1 ORDER BY shortcut', [workspaceId]);
    return rows;
  }
  return readItems(dataDir, 'crm_quick_replies').filter((q) => q.workspace_id === workspaceId)
    .sort((a, b) => a.shortcut.localeCompare(b.shortcut));
}

async function getQuickReply(dataDir, id) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM crm_quick_replies WHERE id = $1', [id]);
    return rows[0] || null;
  }
  return readItems(dataDir, 'crm_quick_replies').find((q) => q.id === id) || null;
}

async function saveQuickReply(dataDir, workspaceId, raw, { id = null, userId = null } = {}) {
  const { fields, error } = cleanQuickReply(raw || {});
  if (error) return { error };
  const clash = (await listQuickReplies(dataDir, workspaceId)).find((q) => q.shortcut === fields.shortcut && q.id !== id);
  if (clash) return { error: `There is already a quick reply called /${fields.shortcut}.` };
  const now = Date.now();
  if (pg.enabled()) {
    if (id) {
      const { rows } = await pg.query('UPDATE crm_quick_replies SET shortcut = $1, body = $2, updated_at = $3 WHERE id = $4 RETURNING *',
        [fields.shortcut, fields.body, now, id]);
      return { reply: rows[0] || null };
    }
    const { rows } = await pg.query(
      'INSERT INTO crm_quick_replies (id, workspace_id, shortcut, body, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [newId('qr'), workspaceId, fields.shortcut, fields.body, userId, now, now]);
    return { reply: rows[0] };
  }
  const items = readItems(dataDir, 'crm_quick_replies');
  if (id) {
    const q = items.find((x) => x.id === id);
    if (!q) return { reply: null };
    Object.assign(q, fields, { updated_at: now });
    writeItems(dataDir, 'crm_quick_replies', items);
    return { reply: q };
  }
  const q = { id: newId('qr'), workspace_id: workspaceId, ...fields, created_by: userId, created_at: now, updated_at: now };
  items.push(q);
  writeItems(dataDir, 'crm_quick_replies', items);
  return { reply: q };
}

async function deleteQuickReply(dataDir, id) {
  if (pg.enabled()) {
    await pg.query('DELETE FROM crm_quick_replies WHERE id = $1', [id]);
    return;
  }
  writeItems(dataDir, 'crm_quick_replies', readItems(dataDir, 'crm_quick_replies').filter((q) => q.id !== id));
}

/* ---------- WhatsApp consent (stage E) ---------- */
const OPT_STATES = ['in', 'out'];
/** Record consent: 'in', 'out' or null (clear). `source` says how we know ("replied STOP", "Priya: agreed on a call"). */
async function setWaOptIn(dataDir, id, state, source, at = Date.now()) {
  const value = OPT_STATES.includes(state) ? state : null;
  const src = value ? String(source || '').trim().slice(0, 200) || null : null;
  const when = value ? at : null;
  if (pg.enabled()) {
    const { rows } = await pg.query(
      'UPDATE crm_contacts SET wa_opt_in = $1, wa_opt_in_source = $2, wa_opt_in_at = $3, updated_at = $4 WHERE id = $5 RETURNING *',
      [value, src, when, Date.now(), id]);
    return rows[0] || null;
  }
  const items = readItems(dataDir, 'crm_contacts');
  const c = items.find((x) => x.id === id);
  if (!c) return null;
  Object.assign(c, { wa_opt_in: value, wa_opt_in_source: src, wa_opt_in_at: when, updated_at: Date.now() });
  writeItems(dataDir, 'crm_contacts', items);
  return c;
}

/** Every contact of a workspace (for broadcast audiences). */
async function listWorkspaceContacts(dataDir, workspaceId) {
  if (pg.enabled()) {
    return (await pg.query('SELECT * FROM crm_contacts WHERE workspace_id = $1 ORDER BY created_at LIMIT 50000', [workspaceId])).rows;
  }
  return readItems(dataDir, 'crm_contacts').filter((c) => c.workspace_id === workspaceId);
}

/** Every contact's name, email and phone, in all workspaces (files only; the Lead finder's "Already have"). */
async function listAllContacts(dataDir) {
  return readItems(dataDir, 'crm_contacts').map((c) => ({ name: c.name, email: c.email, phone: c.phone }));
}

module.exports = {
  setWaOptIn, listWorkspaceContacts, listAllContacts,
  TAG_COLORS, normEmail, normPhone, cleanContactFields,
  getContact, getContactsByIds, listContacts, findContact, createContact, updateContact, resolveContact, deleteContact, mergeContacts,
  listTags, getTag, createTag, deleteTag, addTag, removeTag, tagsForContacts, tagsForContact, contactIdsWithTag,
  listQuickReplies, getQuickReply, saveQuickReply, deleteQuickReply,
};
