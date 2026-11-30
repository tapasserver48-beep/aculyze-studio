/**
 * Saved meeting briefs (Phase 04.5.4), per user via the docstore (Postgres on
 * Render): the prep brief + cited sources, so it can be reopened and exported.
 *
 *   meetings/<userId>.json → { briefs: [Brief] }
 */

const path = require('path');
const crypto = require('crypto');
const docstore = require('../db/docstore');

const MAX_BRIEFS = 100;

function fileFor(dataDir, userId) {
  const safe = String(userId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!safe) throw new Error('A user is required.');
  return path.join(dataDir, 'meetings', `${safe}.json`);
}
function read(dataDir, userId) {
  const doc = docstore.readJson(dataDir, fileFor(dataDir, userId), null) || {};
  return { briefs: Array.isArray(doc.briefs) ? doc.briefs : [] };
}
function write(dataDir, userId, doc) { docstore.writeJson(dataDir, fileFor(dataDir, userId), doc); }

function summary(b) {
  return { id: b.id, title: b.title, company: b.company, when: b.when, attendees: b.attendees, sourceCount: (b.sources || []).length, createdAt: b.createdAt, updatedAt: b.updatedAt };
}
function list(dataDir, userId) {
  return read(dataDir, userId).briefs.map(summary).sort((a, b) => b.createdAt - a.createdAt);
}
function get(dataDir, userId, id) {
  return read(dataDir, userId).briefs.find((b) => b.id === id) || null;
}

function save(dataDir, userId, { title, company, when, location, attendees = [], agenda, brief, sources = [], queries = [], pagesRead = 0, grounded = false }) {
  const doc = read(dataDir, userId);
  const now = Date.now();
  const rec = {
    id: `mtg-${crypto.randomUUID().slice(0, 10)}`,
    title: String(title || company || 'Meeting').slice(0, 200),
    company: String(company || '').slice(0, 160),
    when: String(when || '').slice(0, 120),
    location: String(location || '').slice(0, 200),
    attendees: Array.isArray(attendees) ? attendees.slice(0, 25) : [],
    agenda: String(agenda || '').slice(0, 2000),
    brief: String(brief || ''),
    sources: sources.slice(0, 60),
    queries: queries.slice(0, 10),
    pagesRead: Number(pagesRead) || 0,
    grounded: !!grounded,
    createdAt: now,
    updatedAt: now,
  };
  doc.briefs.push(rec);
  if (doc.briefs.length > MAX_BRIEFS) {
    doc.briefs.sort((a, b) => b.createdAt - a.createdAt);
    doc.briefs = doc.briefs.slice(0, MAX_BRIEFS);
  }
  write(dataDir, userId, doc);
  return rec;
}

function rename(dataDir, userId, id, title) {
  const doc = read(dataDir, userId);
  const b = doc.briefs.find((x) => x.id === id);
  if (!b) return null;
  b.title = String(title || '').trim().slice(0, 200) || b.title;
  b.updatedAt = Date.now();
  write(dataDir, userId, doc);
  return b;
}

function remove(dataDir, userId, id) {
  const doc = read(dataDir, userId);
  const before = doc.briefs.length;
  doc.briefs = doc.briefs.filter((b) => b.id !== id);
  write(dataDir, userId, doc);
  return doc.briefs.length < before;
}

/** Brief → Markdown document (title, meta, body, sources) for PDF/Word export. */
function toMarkdown(b) {
  const lines = [`# ${b.title}`, ''];
  const meta = [b.when && `When: ${b.when}`, b.location && `Where: ${b.location}`, b.company && `Company: ${b.company}`, (b.attendees || []).length && `Attendees: ${b.attendees.map((a) => a.name || a.email).filter(Boolean).join(', ')}`].filter(Boolean);
  if (meta.length) lines.push(`*${meta.join(' · ')}*`, '');
  lines.push(b.brief.trim(), '');
  if ((b.sources || []).length) {
    lines.push('## Sources', '');
    b.sources.forEach((s) => lines.push(`${s.n}. [${s.title || s.site || s.url}](${s.url})`));
  }
  return lines.join('\n');
}

module.exports = { list, get, save, rename, remove, toMarkdown, read, MAX_BRIEFS };
