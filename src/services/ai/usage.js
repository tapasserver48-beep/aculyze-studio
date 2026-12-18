/**
 * Daily AI token accounting — server-side, per source (`zara` | `sales`).
 *
 * Why: the Command Centre page needs real "token usage today" numbers for the
 * Zara and Sales cards. Providers report `usage` when the API returns it
 * (non-streaming responses); streaming replies fall back to a chars/4
 * estimate so the number is still meaningful (labelled ≈ upstream).
 *
 * Storage: the document `ai-usage.json` through src/db/docstore.js, so on
 * Render it is a row in Postgres (app_documents) and survives deploys:
 *   { "2026-11-12": { zara: { prompt, completion, calls },
 *                     sales: { prompt, completion, calls } } }
 * Writes are debounced (1.5s) so every completion doesn't hit storage. Days
 * follow APP_TIMEZONE (see dayKey). Only the last 30 days are kept.
 *
 * Source tagging uses AsyncLocalStorage: server.js wraps its provider calls
 * with `withSource('sales', …)` — everything not tagged defaults to `zara`,
 * so the research pipeline, tool agent and mail drafts count as Zara usage.
 */
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const MAX_DAYS = 30;
const FLUSH_DELAY_MS = 1500;

/**
 * Billing source: 'zara' (default), 'sales', or 'emp:<EMPLOYEE_CODE>' for an
 * AI employee run (Phase 04.6 per-agent usage). Anything else bills to 'zara'.
 */
function normalizeSource(source) {
  if (source === 'sales') return 'sales';
  if (typeof source === 'string' && /^emp:[A-Za-z0-9_-]{1,40}$/.test(source)) return source;
  return 'zara';
}

/** Run `fn` with the usage source it should be billed to. */
function withSource(source, fn) {
  return als.run(normalizeSource(source), fn);
}

function currentSource() {
  return normalizeSource(als.getStore());
}

/** ~tokens for a string (chars/4, rounded up, min 1). */
function estimateTokens(text) {
  const s = typeof text === 'string' ? text : '';
  return s ? Math.max(1, Math.ceil(s.length / 4)) : 0;
}

function promptEstimate(messages) {
  if (!Array.isArray(messages)) return 0;
  let n = 0;
  for (const m of messages) {
    const c = m && m.content;
    n += estimateTokens(typeof c === 'string' ? c : JSON.stringify(c || ''));
  }
  return n;
}

/**
 * The company's calendar day (YYYY-MM-DD) in APP_TIMEZONE, so "today" and the
 * per-agent daily limits restart at the company's midnight, not the server's
 * (Render runs in UTC). Without APP_TIMEZONE the server's own day is used.
 */
function dayKey(d = new Date()) {
  const tz = String(process.env.APP_TIMEZONE || '').trim();
  if (tz) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    } catch { /* unknown zone: fall back to the server's day */ }
  }
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function dataDir() {
  return process.env.ACULYZE_DATA_DIR || path.join(process.cwd(), 'data');
}

function fileFor(dir) {
  return path.join(dir, 'ai-usage.json');
}

let cache = null;
let cacheFile = '';
let dirty = false;
let flushTimer = null;

function ensureLoaded(dir) {
  const f = fileFor(dir);
  if (cache && cacheFile === f) return cache;
  cache = {};
  cacheFile = f;
  const parsed = require('../../db/docstore').readJson(dir, f, null);
  if (parsed && typeof parsed === 'object') cache = parsed;
  return cache;
}

function prune(store) {
  const cutoff = dayKey(new Date(Date.now() - MAX_DAYS * 864e5));
  for (const k of Object.keys(store)) {
    if (k < cutoff) delete store[k];
  }
}

function scheduleFlush(dir) {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush(dir);
  }, FLUSH_DELAY_MS);
}

function flush(dir) {
  if (!dirty || !cache) return;
  dirty = false;
  try {
    require('../../db/docstore').writeJson(dir, fileFor(dir), cache);
  } catch (err) {
    dirty = true; // retry on the next record
    console.warn('[usage] flush failed:', String(err.message || err).slice(0, 140));
  }
}

/** Add one request's tokens for the active source. Never throws. */
function record({ prompt = 0, completion = 0, source } = {}) {
  try {
    const dir = dataDir();
    const store = ensureLoaded(dir);
    const day = dayKey();
    if (!store[day] || typeof store[day] !== 'object') store[day] = {};
    // No explicit source → bill to the active withSource() context (an agent run).
    const src = normalizeSource(source === undefined ? currentSource() : source);
    const cell = store[day][src] || (store[day][src] = { prompt: 0, completion: 0, calls: 0 });
    cell.prompt += Math.max(0, Math.round(prompt));
    cell.completion += Math.max(0, Math.round(completion));
    cell.calls += 1;
    prune(store);
    dirty = true;
    scheduleFlush(dir);
  } catch (err) {
    console.warn('[usage] record failed:', String(err.message || err).slice(0, 140));
  }
}

/**
 * Record a provider response. Uses the API's exact `usage` when present,
 * otherwise estimates from the message array and the completion text.
 */
function recordResponse({ usage, messages, content } = {}) {
  const prompt = Number(usage && usage.prompt_tokens) || promptEstimate(messages);
  const completion = Number(usage && usage.completion_tokens) || estimateTokens(content || '');
  if (!prompt && !completion) return;
  record({ prompt, completion, source: currentSource() });
}

/** Today's numbers for the Command Centre. */
function today() {
  const dir = dataDir();
  const store = ensureLoaded(dir);
  const day = dayKey();
  const empty = () => ({ prompt: 0, completion: 0, calls: 0 });
  const dayRec = (store[day] && typeof store[day] === 'object') ? store[day] : {};
  const zara = { ...empty(), ...(dayRec.zara || {}) };
  const sales = { ...empty(), ...(dayRec.sales || {}) };
  const total = {
    prompt: zara.prompt + sales.prompt,
    completion: zara.completion + sales.completion,
    calls: zara.calls + sales.calls,
  };
  total.tokens = total.prompt + total.completion;
  return {
    day,
    zara: { ...zara, tokens: zara.prompt + zara.completion },
    sales: { ...sales, tokens: sales.prompt + sales.completion },
    total,
  };
}

/**
 * Per-AI-employee token usage (Phase 04.6). Sums the `emp:<CODE>` sources over
 * the last `days` days (default 1 = today), by employee code.
 * @returns {{ today: { [code]: {prompt,completion,tokens,calls} }, window: {...}, days }}
 */
function agents({ days = 1 } = {}) {
  const dir = dataDir();
  const store = ensureLoaded(dir);
  const dayKeys = [];
  for (let i = 0; i < Math.max(1, days); i++) dayKeys.push(dayKey(new Date(Date.now() - i * 86400000)));
  const todayKey = dayKey();
  const out = { today: {}, window: {}, days };
  const add = (bucket, code, cell) => {
    const b = bucket[code] || (bucket[code] = { prompt: 0, completion: 0, tokens: 0, calls: 0 });
    b.prompt += cell.prompt || 0; b.completion += cell.completion || 0; b.calls += cell.calls || 0; b.tokens = b.prompt + b.completion;
  };
  for (const dk of dayKeys) {
    const rec = (store[dk] && typeof store[dk] === 'object') ? store[dk] : {};
    for (const [src, cell] of Object.entries(rec)) {
      if (!src.startsWith('emp:') || !cell || typeof cell !== 'object') continue;
      const code = src.slice(4);
      add(out.window, code, cell);
      if (dk === todayKey) add(out.today, code, cell);
    }
  }
  return out;
}

/** Today's token total for one employee code (for cost-limit checks). */
function todayTokensFor(code) {
  const a = agents({ days: 1 }).today[code];
  return a ? a.tokens : 0;
}

module.exports = {
  withSource,
  currentSource,
  record,
  recordResponse,
  today,
  agents,
  todayTokensFor,
  dayKey,
  estimateTokens,
  promptEstimate,
};
