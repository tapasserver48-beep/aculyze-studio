/**
 * Event log (Phase 06 stage 1c): one line for every AI call, agent run, app action,
 * approval, task change, LMS copy, email, automation, WhatsApp message and server error.
 * The reliability dashboard (stage 1d) reads it.
 *
 * Rules:
 *  - Recording never throws and never makes the caller wait: lines are buffered and
 *    written every few seconds. A failed write is retried with the next batch.
 *  - No content: no prompts, answers, email bodies or message text. Only what happened,
 *    how long it took, whether it worked and a short error. Keys and tokens are blanked.
 *  - Kept for 30 days. Postgres (table app_events) on the live site; a file locally.
 *
 * One line: { id, at, kind, name, ok, ms, source, userId, detail, error }
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');

// check: a person marked a test question's answer right (ok) or wrong (Phase 06 stage 1e).
const KINDS = ['ai', 'agent', 'action', 'approval', 'task', 'sync', 'email', 'automation', 'whatsapp', 'http', 'check'];
const KEEP_DAYS = 30;
const FLUSH_MS = 2000;
const BATCH = 100;
const MAX_BUFFER = 5000; // if the database is down for long, the oldest lines go first

let buffer = [];
let timer = null;
let flushing = null;
let lastPrune = 0;
let seq = 0;
// Ids sort in the order lines were recorded, so lines of the same millisecond keep their order.
const nextId = (at) => `${String(at).padStart(14, '0')}-${String(seq++ % 1e6).padStart(6, '0')}-${crypto.randomBytes(3).toString('hex')}`;

const dataDir = () => process.env.ACULYZE_DATA_DIR || path.join(process.cwd(), 'data');
const fileOf = () => path.join(dataDir(), 'events', 'events.jsonl');

/** Keys, tokens and email addresses never reach the log. */
function clean(text, max = 300) {
  return String(text == null ? '' : text)
    .replace(/\b(ak_(live|test)_|nvapi-|sk-|ya29\.|EAA)[\w.-]+/g, '…')
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 …')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '(email)')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Only short plain values, at most 12 of them. */
function cleanDetail(detail) {
  if (!detail || typeof detail !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(detail).slice(0, 12)) {
    if (v == null) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = clean(v, 120);
  }
  return Object.keys(out).length ? out : null;
}

/** Add one line. Never throws. */
function record({ kind, name, ok = true, ms = null, source = '', userId = '', detail = null, error = '', at = Date.now() } = {}) {
  try {
    if (!KINDS.includes(kind)) return;
    if (!source && kind === 'ai') { try { source = require('../services/ai/usage').currentSource(); } catch { /* none */ } }
    buffer.push({
      id: nextId(Number(at) || Date.now()), at: Number(at) || Date.now(), kind, name: clean(name, 120) || kind, ok: !!ok,
      ms: Number.isFinite(Number(ms)) && ms !== null ? Math.max(0, Math.round(Number(ms))) : null,
      source: clean(source, 60), userId: clean(userId, 80), detail: cleanDetail(detail), error: ok ? '' : clean(error && error.message ? error.message : error),
    });
    if (buffer.length > MAX_BUFFER) buffer = buffer.slice(-MAX_BUFFER);
    if (buffer.length >= BATCH) flush();
    else if (!timer) { timer = setTimeout(flush, FLUSH_MS); if (timer.unref) timer.unref(); }
  } catch { /* the log must never break the work it describes */ }
}

/** Run `fn`, then record how long it took and whether it worked. Returns or throws as `fn` does. */
async function time(kind, name, fn, extra = {}) {
  const started = Date.now();
  try {
    const out = await fn();
    record({ ...extra, kind, name, ok: true, ms: Date.now() - started });
    return out;
  } catch (err) {
    record({ ...extra, kind, name, ok: false, ms: Date.now() - started, error: err, detail: { ...(extra.detail || {}), code: err && err.code ? String(err.code) : undefined } });
    throw err;
  }
}

async function ensureSchema() {
  if (!pg.enabled()) return;
  await pg.query(`CREATE TABLE IF NOT EXISTS app_events (
    id TEXT PRIMARY KEY, at BIGINT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, ok BOOLEAN NOT NULL,
    ms INTEGER, source TEXT NOT NULL DEFAULT '', user_id TEXT NOT NULL DEFAULT '', detail JSONB, error TEXT NOT NULL DEFAULT '')`);
  await pg.query('CREATE INDEX IF NOT EXISTS app_events_at ON app_events (at)');
  await pg.query('CREATE INDEX IF NOT EXISTS app_events_kind_at ON app_events (kind, at)');
}

const COLS = ['id', 'at', 'kind', 'name', 'ok', 'ms', 'source', 'user_id', 'detail', 'error'];
const rowOf = (e) => [e.id, e.at, e.kind, e.name, e.ok, e.ms, e.source, e.userId, e.detail ? JSON.stringify(e.detail) : null, e.error];

async function writeLines(lines) {
  if (pg.enabled()) {
    const values = lines.map((_, i) => `(${COLS.map((__, j) => `$${i * COLS.length + j + 1}`).join(', ')})`).join(', ');
    await pg.query(`INSERT INTO app_events (${COLS.join(', ')}) VALUES ${values}`, lines.flatMap(rowOf));
    return;
  }
  fs.mkdirSync(path.dirname(fileOf()), { recursive: true });
  fs.appendFileSync(fileOf(), lines.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

/** Drop lines older than 30 days, at most once an hour. */
async function prune(now = Date.now()) {
  if (now - lastPrune < 3600 * 1000) return;
  lastPrune = now;
  const before = now - KEEP_DAYS * 86400000;
  if (pg.enabled()) { await pg.query('DELETE FROM app_events WHERE at < $1', [before]); return; }
  const file = fileOf();
  if (!fs.existsSync(file)) return;
  const kept = fs.readFileSync(file, 'utf8').split('\n').filter((l) => { try { return JSON.parse(l).at >= before; } catch { return false; } });
  fs.writeFileSync(file, kept.length ? `${kept.join('\n')}\n` : '');
}

/** Write what is buffered. Safe to call at any time; tests and shutdown call it. */
function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (flushing) return flushing.catch(() => {}).then(() => (buffer.length ? flush() : undefined));
  if (!buffer.length) return Promise.resolve();
  const lines = buffer.splice(0, BATCH);
  flushing = writeLines(lines)
    .then(() => prune())
    .catch((err) => {
      buffer = lines.concat(buffer).slice(-MAX_BUFFER); // keep them for the next try
      console.warn(`[events] could not write the log: ${clean(err && err.message)}`);
      throw err;
    })
    .finally(() => {
      flushing = null;
      if (buffer.length && !timer) { timer = setTimeout(() => flush().catch(() => {}), FLUSH_MS); if (timer.unref) timer.unref(); }
    });
  return flushing.catch(() => {});
}

/** Lines from `from` to `to` (ms), newest first. Optional kind and ok filters. */
async function list({ from = 0, to = Date.now(), kind, ok, limit = 1000 } = {}) {
  await flush();
  const n = Math.max(1, Math.min(Number(limit) || 1000, 20000));
  if (pg.enabled()) {
    const where = ['at >= $1', 'at <= $2'];
    const params = [from, to];
    if (kind) { params.push(kind); where.push(`kind = $${params.length}`); }
    if (ok !== undefined) { params.push(!!ok); where.push(`ok = $${params.length}`); }
    params.push(n);
    const { rows } = await pg.query(`SELECT * FROM app_events WHERE ${where.join(' AND ')} ORDER BY at DESC, id DESC LIMIT $${params.length}`, params);
    return rows.map((r) => ({
      id: r.id, at: Number(r.at), kind: r.kind, name: r.name, ok: !!r.ok, ms: r.ms == null ? null : Number(r.ms), source: r.source,
      userId: r.user_id, detail: typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail, error: r.error,
    }));
  }
  const file = fileOf();
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e.at < from || e.at > to || (kind && e.kind !== kind) || (ok !== undefined && e.ok !== !!ok)) continue;
    out.push(e);
  }
  return out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1)).slice(0, n);
}

/**
 * Wrap an AI provider so every call is logged: how long it took, which model answered,
 * whether it fell back and whether the answer was cut off at the length limit.
 */
function instrumentAi(provider) {
  if (!provider || provider.__events) return provider;
  const wrap = (fn) => {
    const orig = provider[fn];
    if (typeof orig !== 'function') return null;
    return async function logged(opts = {}) {
      const started = Date.now();
      try {
        const r = await orig.call(provider, opts);
        record({
          kind: 'ai', name: fn === 'streamMessage' ? 'stream' : 'send', ok: true, ms: Date.now() - started,
          detail: { model: (r && r.model) || opts.model || '', fallback: !!(r && r.fallback), cutOff: !!(r && r.finishReason === 'length') },
        });
        return r;
      } catch (err) {
        record({ kind: 'ai', name: fn === 'streamMessage' ? 'stream' : 'send', ok: false, ms: Date.now() - started, error: err, detail: { model: opts.model || '', aborted: !!(opts.signal && opts.signal.aborted) } });
        throw err;
      }
    };
  };
  const send = wrap('sendMessage');
  const stream = wrap('streamMessage');
  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === '__events') return true;
      if (prop === 'sendMessage' && send) return send;
      if (prop === 'streamMessage' && stream) return stream;
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

/** Express: log every answer with a server error (5xx). Paths are shortened to their shape. */
function httpErrors() {
  const shape = (p) => String(p || '').split('?')[0].split('/')
    .map((s) => (/\d/.test(s) && s.length > 3 ? ':id' : s)).join('/').slice(0, 120);
  return (req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      if (res.statusCode < 500) return;
      record({
        kind: 'http', name: `${req.method} ${shape(req.originalUrl)}`, ok: false, ms: Date.now() - started,
        userId: req.authUid || '', detail: { status: res.statusCode }, error: `HTTP ${res.statusCode}`,
      });
    });
    next();
  };
}

/** For tests: forget what is buffered and when the log was last pruned. */
function _reset() { buffer = []; lastPrune = 0; if (timer) { clearTimeout(timer); timer = null; } }

module.exports = { KINDS, KEEP_DAYS, record, time, flush, list, prune, ensureSchema, instrumentAi, httpErrors, clean, _reset };
