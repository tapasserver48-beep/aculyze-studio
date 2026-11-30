/**
 * In-memory dataset store (Phase 04.5.3). An uploaded spreadsheet lives here
 * for the analysis session only — it is NOT persisted (datasets can be large
 * and sensitive, and they're easy to re-upload). Keyed per user, evicted by
 * age and count, cleared on restart.
 */

const crypto = require('crypto');
const { profile } = require('./engine');

const MAX_ROWS = 50000;
const MAX_COLS = 80;
const PER_USER = 5;
const GLOBAL_MAX = 200;
const TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

const datasets = new Map(); // key `${userId}:${id}` → { userId, id, name, columns, rows, profile, createdAt, lastUsed }

function evict() {
  const now = Date.now();
  for (const [k, d] of datasets) if (now - d.lastUsed > TTL_MS) datasets.delete(k);
  if (datasets.size > GLOBAL_MAX) {
    const sorted = [...datasets.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (let i = 0; i < sorted.length - GLOBAL_MAX; i++) datasets.delete(sorted[i][0]);
  }
}

/** Validate + store a dataset. Returns { id, profile } or throws. */
function create(userId, { name, columns, rows }) {
  if (!userId) throw new Error('A user is required.');
  if (!Array.isArray(columns) || !columns.length) throw new Error('No columns found in the file.');
  if (!Array.isArray(rows) || !rows.length) throw new Error('No rows found in the file.');
  if (columns.length > MAX_COLS) throw new Error(`Too many columns (${columns.length}); the limit is ${MAX_COLS}.`);
  if (rows.length > MAX_ROWS) throw new Error(`Too many rows (${rows.length.toLocaleString()}); the limit is ${MAX_ROWS.toLocaleString()}. Try a smaller export.`);
  const cols = columns.map((c) => String(c).slice(0, 120));
  const prof = profile(cols, rows);

  // Keep only the newest PER_USER datasets for this user.
  const mine = [...datasets.values()].filter((d) => d.userId === userId).sort((a, b) => b.lastUsed - a.lastUsed);
  for (let i = PER_USER - 1; i < mine.length; i++) datasets.delete(`${userId}:${mine[i].id}`);

  const id = `ds-${crypto.randomUUID().slice(0, 10)}`;
  const now = Date.now();
  datasets.set(`${userId}:${id}`, { userId, id, name: String(name || 'dataset').slice(0, 160), columns: cols, rows, profile: prof, createdAt: now, lastUsed: now });
  evict();
  return { id, profile: prof };
}

function get(userId, id) {
  const d = datasets.get(`${userId}:${id}`);
  if (d) d.lastUsed = Date.now();
  return d || null;
}

function remove(userId, id) {
  return datasets.delete(`${userId}:${id}`);
}

module.exports = { create, get, remove, MAX_ROWS, MAX_COLS, _datasets: datasets };
