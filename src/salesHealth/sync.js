/**
 * Sales Health sync (Phase 05.3): copies daily activity counts from the LMS
 * (GET /activity/daily, read-only, counts only) into Studio.
 *
 *   every 15 minutes  the last 2 days
 *   nightly           first run after 02:00: the last 35 days (late edits, deletions)
 *   weekly            Sunday after 02:00: all 12 months. The LMS dates a sale by its last
 *                     edit, so an old sale that is edited moves to a new day; without
 *                     this it would be counted on both days.
 *   once              12 months of history, newest first, one step at a time. Each step
 *                     is remembered, so a stop halfway continues at the next sync.
 *
 * There is no signed-in user here, so the key comes from LMS_API_KEY on the
 * server, then from an admin's saved "Aculyze LMS" connection.
 */
const lms = require('../lms/client');
const store = require('./store');
const { addDays } = require('./score');
const { localParts } = require('../executive/service');

const HISTORY_DAYS = 366;
const FIRST_COPY_DAYS = 90; // what 05.3 copied before history was tracked
const NIGHTLY_DAYS = 35;
const CHUNK_DAYS = 31; // the endpoint's limit for one call
const EVERY_MS = 15 * 60 * 1000;
const NIGHTLY_AFTER = '02:00';

const fail = (category, message) => Object.assign(new Error(message), { category });

/** The LMS decides what "today" is; until it has answered once, use the app's zone. */
function zone(dataDir, env = process.env) {
  const tz = store.getStatus(dataDir).timezone || String(env.APP_TIMEZONE || '').trim() || 'Asia/Kolkata';
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } catch { return 'Asia/Kolkata'; }
}

/** A saved base URL that points back at Studio would make it call itself. */
function pointsAtSelf(baseUrl, env = process.env) {
  try {
    const u = new URL(baseUrl);
    const own = String(env.RENDER_EXTERNAL_HOSTNAME || '').toLowerCase();
    if (own && u.hostname.toLowerCase() === own) return true;
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && port === Number(env.PORT || 3000);
  } catch { return true; }
}

/** Keys to try, in order. Never logged and never sent to the browser. */
async function credentialCandidates(dataDir, env = process.env) {
  const envBase = String(env.ACULYZE_LMS_BASE_URL || '').trim() || lms.LMS_DEFAULT_BASE_URL;
  const out = [];
  const envKey = String(env.LMS_API_KEY || '').trim();
  if (envKey) out.push({ apiKey: envKey, baseUrl: envBase });
  const { listUsers } = require('../auth/store');
  const { loadUser, decrypt } = require('../integrations/store');
  for (const u of await listUsers(dataDir)) {
    if (u.role !== 'admin' && u.role !== 'founder') continue;
    try {
      const conn = loadUser(dataDir, u.id).connections['aculyze-lms'];
      const apiKey = conn && conn.apiKey ? decrypt(dataDir, conn.apiKey) : '';
      if (!apiKey || out.some((c) => c.apiKey === apiKey)) continue;
      out.push({ apiKey, baseUrl: conn.baseUrl && !pointsAtSelf(conn.baseUrl, env) ? conn.baseUrl : envBase });
    } catch { /* unreadable connection: try the next one */ }
  }
  return out;
}

function explain(err) {
  switch (err.category) {
    case 'not_connected': return 'No LMS key is set up. Connect Aculyze LMS in Apps with an admin account.';
    case 'invalid_key': return 'The LMS rejected the API key. Create a new key in the LMS and save it in Apps.';
    case 'permission': return 'The LMS API key needs the permissions lms:read and reports:read.';
    case 'not_found': return 'The LMS needs the activity update: /api/v1/activity/daily is not on the server yet.';
    case 'rate_limited': return 'The LMS is limiting requests. Studio will try again in 15 minutes.';
    case 'bad_data': return err.message;
    case 'server_unavailable': return 'The LMS could not be reached. Studio will try again in 15 minutes.';
    default: return 'The sync did not finish. Studio will try again in 15 minutes.';
  }
}

async function fetchRange(cred, from, to) {
  const r = await lms.lmsRequest(lms.ENDPOINTS.activityDaily, { ...cred, query: { date_from: from, date_to: to }, timeoutMs: 30000, noStore: true });
  const d = r.json && r.json.data;
  if (!d || !Array.isArray(d.employees) || !Array.isArray(d.days)) throw fail('bad_data', 'The LMS sent an unexpected answer. Nothing was changed.');
  if (!d.employees.length) throw fail('bad_data', 'The LMS sent an empty staff list. Nothing was changed.');
  return d;
}

/** [from, to] steps the endpoint accepts, newest first. */
function chunks(from, to) {
  const out = [];
  for (let b = to; b >= from; b = addDays(b, -CHUNK_DAYS)) {
    const a = addDays(b, 1 - CHUNK_DAYS);
    out.push([a > from ? a : from, b]);
  }
  return out;
}

/** The oldest day Studio holds, and the oldest it wants. */
function historyState(status, today, tz) {
  const goal = status.historyGoal || addDays(today, 1 - HISTORY_DAYS);
  let from = status.historyFrom || null;
  if (!from && status.backfilledAt) from = addDays(localParts(status.backfilledAt, tz).date, 1 - FIRST_COPY_DAYS);
  return { goal, from, done: !!from && from <= goal };
}

async function doSync(dataDir, { full = false, now = Date.now(), candidates } = {}) {
  const before = store.getStatus(dataDir);
  const tz = zone(dataDir);
  const { date: today, hm, weekday } = localParts(now, tz);
  const history = historyState(before, today, tz);
  const night = hm >= NIGHTLY_AFTER;
  const last = before.lastWeeklyDate;
  const weekly = history.done && night && last !== today && (!last || weekday === 0 || today >= addDays(last, 7));
  const wide = full || !history.from || (night && before.lastFullDate !== today);
  const days = weekly ? HISTORY_DAYS : (wide ? NIGHTLY_DAYS : 2);
  const start = addDays(today, 1 - days);
  const ranges = chunks(start, today);
  store.patchStatus(dataDir, { lastAttemptAt: now });

  let cred = null;
  let rows = 0;
  let people = 0;
  try {
    const creds = candidates || await credentialCandidates(dataDir);
    if (!creds.length) throw fail('not_connected', 'No key');
    let first = null; let firstErr = null;
    for (const c of creds) {
      try { first = await fetchRange(c, ...ranges[0]); cred = c; break; } catch (err) {
        firstErr = firstErr || err;
        if (!['invalid_key', 'permission', 'not_found'].includes(err.category)) throw err;
      }
    }
    if (!cred) throw firstErr;

    for (let i = 0; i < ranges.length; i++) {
      const data = i === 0 ? first : await fetchRange(cred, ...ranges[i]);
      rows += await store.saveDays(dataDir, ranges[i][0], ranges[i][1], data.days);
    }
    await store.savePeople(dataDir, first.employees, first.follow_ups_now);
    people = first.employees.length;
    const patch = {
      lastSuccessAt: Date.now(), error: null, errorCategory: null,
      timezone: typeof first.timezone === 'string' ? first.timezone : before.timezone,
      currency: typeof first.currency === 'string' && /^[A-Z]{3}$/.test(first.currency) ? first.currency : (before.currency || 'INR'),
      historyGoal: history.goal, historyFrom: history.from && history.from < start ? history.from : start,
    };
    if (days > 2) patch.lastFullDate = today;
    if (weekly) patch.lastWeeklyDate = today;
    if (!before.backfilledAt) patch.backfilledAt = Date.now();
    store.patchStatus(dataDir, patch);
  } catch (err) {
    const category = err.category || 'failed';
    if (!err.category) console.warn(`[sales-health] sync failed: ${err.message}`);
    store.patchStatus(dataDir, { error: explain(err), errorCategory: category, errorAt: Date.now() });
    return { ok: false, category, error: explain(err) };
  }

  // Older months. A problem here does not spoil the fresh numbers above.
  const from = store.getStatus(dataDir).historyFrom;
  if (from > history.goal) {
    try {
      for (const [a, b] of chunks(history.goal, addDays(from, -1))) {
        rows += await store.saveDays(dataDir, a, b, (await fetchRange(cred, a, b)).days);
        store.patchStatus(dataDir, { historyFrom: a, historyError: null });
      }
      store.patchStatus(dataDir, { lastWeeklyDate: today }); // everything was just read
    } catch (err) {
      console.warn(`[sales-health] history copy paused: ${err.message}`);
      store.patchStatus(dataDir, { historyError: explain(err) });
    }
  }
  return { ok: true, days, rows, people };
}

const running = new Map(); // dataDir → promise
/** A second call while one is running gets the running one's result. */
function runSync(dataDir, opts) {
  if (!running.has(dataDir)) running.set(dataDir, doSync(dataDir, opts).finally(() => running.delete(dataDir)));
  return running.get(dataDir);
}

const isDue = (dataDir, now = Date.now()) => now - (store.getStatus(dataDir).lastAttemptAt || 0) >= EVERY_MS;

module.exports = { runSync, historyState, isDue, zone, credentialCandidates, pointsAtSelf, explain, chunks, EVERY_MS };
