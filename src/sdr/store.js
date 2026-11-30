/**
 * Saved outreach records (Phase 04.5.2), per user via the docstore
 * (Postgres on Render): the account brief + drafted email, so a rep can
 * revisit, edit and send later.
 *
 *   sdr/<userId>.json → { records: [Outreach] }
 *   Outreach = { id, company, person, role, goal, to, brief, sources,
 *                email:{subject,body}, status, createdAt, updatedAt, sentAt? }
 */

const path = require('path');
const crypto = require('crypto');
const docstore = require('../db/docstore');

const MAX_RECORDS = 200;
const STATUSES = ['draft', 'gmail_draft', 'sent'];

function fileFor(dataDir, userId) {
  const safe = String(userId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!safe) throw new Error('A user is required.');
  return path.join(dataDir, 'sdr', `${safe}.json`);
}
function read(dataDir, userId) {
  const doc = docstore.readJson(dataDir, fileFor(dataDir, userId), null) || {};
  return { records: Array.isArray(doc.records) ? doc.records : [] };
}
function write(dataDir, userId, doc) { docstore.writeJson(dataDir, fileFor(dataDir, userId), doc); }

function summary(r) {
  return { id: r.id, company: r.company, person: r.person, role: r.role, to: r.to, subject: r.email && r.email.subject, status: r.status, sourceCount: (r.sources || []).length, createdAt: r.createdAt, updatedAt: r.updatedAt, sentAt: r.sentAt || null };
}

function list(dataDir, userId) {
  return read(dataDir, userId).records.map(summary).sort((a, b) => b.createdAt - a.createdAt);
}
function get(dataDir, userId, id) {
  return read(dataDir, userId).records.find((r) => r.id === id) || null;
}

function save(dataDir, userId, { company, person, role, goal, to, brief, sources = [], email = {}, queries = [], pagesRead = 0, grounded = false }) {
  const doc = read(dataDir, userId);
  const now = Date.now();
  const rec = {
    id: `out-${crypto.randomUUID().slice(0, 10)}`,
    company: String(company || '').slice(0, 160),
    person: String(person || '').slice(0, 120),
    role: String(role || '').slice(0, 120),
    goal: String(goal || '').slice(0, 500),
    to: String(to || '').slice(0, 200),
    brief: String(brief || ''),
    sources: sources.slice(0, 60),
    email: { subject: String(email.subject || '').slice(0, 200), body: String(email.body || '').slice(0, 4000) },
    queries: queries.slice(0, 10),
    pagesRead: Number(pagesRead) || 0,
    grounded: !!grounded,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  };
  doc.records.push(rec);
  if (doc.records.length > MAX_RECORDS) {
    doc.records.sort((a, b) => b.createdAt - a.createdAt);
    doc.records = doc.records.slice(0, MAX_RECORDS);
  }
  write(dataDir, userId, doc);
  return rec;
}

/** Edit the email / recipient / status of a saved record. */
function update(dataDir, userId, id, patch = {}) {
  const doc = read(dataDir, userId);
  const r = doc.records.find((x) => x.id === id);
  if (!r) return null;
  if (patch.email && typeof patch.email === 'object') {
    r.email = { subject: String(patch.email.subject ?? r.email.subject).slice(0, 200), body: String(patch.email.body ?? r.email.body).slice(0, 4000) };
  }
  if (typeof patch.to === 'string') r.to = patch.to.slice(0, 200);
  if (typeof patch.status === 'string' && STATUSES.includes(patch.status)) {
    r.status = patch.status;
    if (patch.status === 'sent') r.sentAt = Date.now();
  }
  r.updatedAt = Date.now();
  write(dataDir, userId, doc);
  return r;
}

function remove(dataDir, userId, id) {
  const doc = read(dataDir, userId);
  const before = doc.records.length;
  doc.records = doc.records.filter((r) => r.id !== id);
  write(dataDir, userId, doc);
  return doc.records.length < before;
}

module.exports = { list, get, save, update, remove, read, MAX_RECORDS, STATUSES };
