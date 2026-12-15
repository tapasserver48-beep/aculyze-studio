/**
 * Sales Health sync (Phase 05.3): copies daily activity counts from the LMS
 * (GET /activity/daily, read-only, counts only) into Studio.
 *
 *   first run   the last 90 days
 *   nightly     first run after 02:00: the last 35 days (late edits, deletions)
 *   otherwise   the last 2 days, every 15 minutes
 *
 * There is no signed-in user here, so the key comes from LMS_API_KEY on the
 * server, then from an admin's saved "Aculyze LMS" connection.
 */
const lms = require('../lms/client');
const store = require('./store');
const { addDays } = require('./score');
const { localParts } = require('../executive/service');

const BACKFILL_DAYS = 90;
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

/** Oldest first, so the newest people snapshot is the one that stays. */
function chunks(from, to) {
  const out = [];
  for (let a = from; a <= to; a = addDays(a, CHUNK_DAYS)) {
    const b = addDays(a, CHUNK_DAYS - 1);
    out.push([a, b < to ? b : to]);
  }
  return out;
}

async function doSync(dataDir, { full = false, now = Date.now(), candidates } = {}) {
  const before = store.getStatus(dataDir);
  const { date: today, hm } = localParts(now, zone(dataDir));
  const nightly = before.lastFullDate !== today && hm >= NIGHTLY_AFTER;
  const days = !before.backfilledAt ? BACKFILL_DAYS : (full || nightly ? NIGHTLY_DAYS : 2);
  const ranges = chunks(addDays(today, 1 - days), today);
  store.patchStatus(dataDir, { lastAttemptAt: now });

  try {
    const creds = candidates || await credentialCandidates(dataDir);
    if (!creds.length) throw fail('not_connected', 'No key');
    let cred = null; let first = null; let firstErr = null;
    for (const c of creds) {
      try { first = await fetchRange(c, ...ranges[0]); cred = c; break; } catch (err) {
        firstErr = firstErr || err;
        if (!['invalid_key', 'permission', 'not_found'].includes(err.category)) throw err;
      }
    }
    if (!cred) throw firstErr;

    let rows = 0; let last = first;
    for (let i = 0; i < ranges.length; i++) {
      last = i === 0 ? first : await fetchRange(cred, ...ranges[i]);
      rows += await store.saveDays(dataDir, ranges[i][0], ranges[i][1], last.days);
    }
    await store.savePeople(dataDir, last.employees, last.follow_ups_now);
    const patch = {
      lastSuccessAt: Date.now(), error: null, errorCategory: null,
      timezone: typeof last.timezone === 'string' ? last.timezone : before.timezone,
      currency: typeof last.currency === 'string' && /^[A-Z]{3}$/.test(last.currency) ? last.currency : (before.currency || 'INR'),
    };
    if (days > 2) patch.lastFullDate = today;
    if (!before.backfilledAt) patch.backfilledAt = Date.now();
    store.patchStatus(dataDir, patch);
    return { ok: true, days, rows, people: last.employees.length };
  } catch (err) {
    const category = err.category || 'failed';
    if (!err.category) console.warn(`[sales-health] sync failed: ${err.message}`);
    store.patchStatus(dataDir, { error: explain(err), errorCategory: category, errorAt: Date.now() });
    return { ok: false, category, error: explain(err) };
  }
}

const running = new Map(); // dataDir → promise
/** A second call while one is running gets the running one's result. */
function runSync(dataDir, opts) {
  if (!running.has(dataDir)) running.set(dataDir, doSync(dataDir, opts).finally(() => running.delete(dataDir)));
  return running.get(dataDir);
}

const isDue = (dataDir, now = Date.now()) => now - (store.getStatus(dataDir).lastAttemptAt || 0) >= EVERY_MS;

module.exports = { runSync, isDue, zone, credentialCandidates, pointsAtSelf, explain, chunks, EVERY_MS };
