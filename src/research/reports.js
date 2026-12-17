/**
 * Saved research reports (Phase 04.5): the Research Analyst's output, kept per
 * user through the docstore (Postgres on Render), so reports survive restarts
 * and can be reopened and exported (PDF / Word).
 *
 *   research/<userId>.json → { reports: [Report] }
 *   Report = { id, title, brief, markdown, sources[{n,title,url,site}],
 *              queries, pagesRead, grounded, createdAt, updatedAt }
 */

const path = require('path');
const crypto = require('crypto');
const docstore = require('../db/docstore');

const MAX_REPORTS = 100;

function fileFor(dataDir, userId) {
  const safe = String(userId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!safe) throw new Error('A user is required.');
  return path.join(dataDir, 'research', `${safe}.json`);
}

function read(dataDir, userId) {
  const doc = docstore.readJson(dataDir, fileFor(dataDir, userId), null) || {};
  return { reports: Array.isArray(doc.reports) ? doc.reports : [] };
}

function write(dataDir, userId, doc) {
  docstore.writeJson(dataDir, fileFor(dataDir, userId), doc);
}

/** Summary rows (no body) for the list view, newest first. */
function list(dataDir, userId) {
  // Saved in order, so on the same millisecond the later one counts as newer.
  return read(dataDir, userId).reports.slice().reverse()
    .map((r) => ({ id: r.id, title: r.title, brief: r.brief, sourceCount: (r.sources || []).length, pagesRead: r.pagesRead, grounded: r.grounded, createdAt: r.createdAt, updatedAt: r.updatedAt }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

function get(dataDir, userId, id) {
  return read(dataDir, userId).reports.find((r) => r.id === id) || null;
}

function save(dataDir, userId, { title, brief, markdown, sources = [], queries = [], pagesRead = 0, grounded = false }) {
  const doc = read(dataDir, userId);
  const now = Date.now();
  const report = {
    id: `rep-${crypto.randomUUID().slice(0, 10)}`,
    title: String(title || brief || 'Research report').trim().slice(0, 200),
    brief: String(brief || '').slice(0, 2000),
    markdown: String(markdown || ''),
    sources: sources.slice(0, 60),
    queries: queries.slice(0, 10),
    pagesRead: Number(pagesRead) || 0,
    grounded: !!grounded,
    createdAt: now,
    updatedAt: now,
  };
  doc.reports.push(report);
  if (doc.reports.length > MAX_REPORTS) {
    doc.reports.sort((a, b) => b.createdAt - a.createdAt);
    doc.reports = doc.reports.slice(0, MAX_REPORTS);
  }
  write(dataDir, userId, doc);
  return report;
}

function rename(dataDir, userId, id, title) {
  const doc = read(dataDir, userId);
  const r = doc.reports.find((x) => x.id === id);
  if (!r) return null;
  r.title = String(title || '').trim().slice(0, 200) || r.title;
  r.updatedAt = Date.now();
  write(dataDir, userId, doc);
  return r;
}

function remove(dataDir, userId, id) {
  const doc = read(dataDir, userId);
  const before = doc.reports.length;
  doc.reports = doc.reports.filter((r) => r.id !== id);
  write(dataDir, userId, doc);
  return doc.reports.length < before;
}

/** Report → Markdown document (title, brief, body, numbered sources) for PDF/Word export. */
function toMarkdown(report) {
  const lines = [`# ${report.title}`, ''];
  if (report.brief && report.brief !== report.title) lines.push(`*Research brief: ${report.brief}*`, '');
  lines.push(report.markdown.trim(), '');
  if ((report.sources || []).length) {
    lines.push('## Sources', '');
    report.sources.forEach((s) => lines.push(`${s.n}. [${s.title || s.site || s.url}](${s.url})`));
  }
  return lines.join('\n');
}

module.exports = { list, get, save, rename, remove, toMarkdown, read, MAX_REPORTS };
