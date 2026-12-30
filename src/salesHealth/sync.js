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
 * Leads and proposals (05.6) come along: every 15 minutes what changed, with the nightly
 * run all of them, so that what was deleted in the LMS disappears here too.
 *
 * There is no signed-in user here, so the key comes from LMS_API_KEY on the
 * server, then from an admin's saved "Aculyze LMS" connection.
 */
const lms = require('../lms/client');
const store = require('./store');
const events = require('../reliability/events');
const { addDays } = require('./score');
const { cleanLead, cleanDeal } = require('./pipeline');
const { localParts } = require('../executive/service');
const salesModel = require('../salesModel/lms');
const salesModelStore = require('../salesModel/store');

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

const PAGES = 100; // 10,000 records; more than that is not a list to read every night
/**
 * Newest change first, so a quick run stops at the first record it already has.
 * since: the latest change Studio holds, or '' for everything.
 */
async function fetchList(cred, path, query, since) {
  const rows = [];
  for (let page = 1; page <= PAGES; page++) {
    // noStore: customer names must not land in the LMS cache file.
    const r = await lms.lmsRequest(path, { ...cred, query: { ...query, page, per_page: 100 }, timeoutMs: 30000, noStore: true });
    const { pagination } = lms.normalizeEnvelope(r.json);
    const part = r.json && r.json.data;
    // Anything but a proper list must not pass for "there are none" and empty the copy.
    if (!Array.isArray(part) || !pagination) throw fail('bad_data', 'The LMS sent an unexpected answer for leads or proposals.');
    rows.push(...part);
    const last = part[part.length - 1];
    if (!last || page >= pagination.lastPage || (since && String(last.updated_at) < since)) return rows;
  }
  throw fail('bad_data', 'The LMS has more leads or proposals than Studio can copy.');
}

/** A problem here never spoils the activity numbers; the last good copy stays. */
async function syncPipeline(dataDir, cred, all) {
  const t0 = Date.now();
  try {
    const whole = all || !store.getStatus(dataDir).pipelineAt;
    const held = whole ? null : await store.listPipeline(dataDir);
    const since = (list) => (held ? list.reduce((m, r) => (r.updated > m ? r.updated : m), '') : '');
    const leads = await fetchList(cred, lms.ENDPOINTS.leads, {}, since(held ? held.leads : []));
    const deals = await fetchList(cred, lms.ENDPOINTS.sales, { status: 'all' }, since(held ? held.deals : []));
    await store.savePipeline(dataDir, 'leads', leads.map(cleanLead), { all: whole });
    await store.savePipeline(dataDir, 'deals', deals.map(cleanDeal), { all: whole });
    try {
      await salesModelStore.saveSnapshot(dataDir, salesModel.snapshotFromLms({ leads, deals }), { all: whole, startedAt: t0 });
    } catch (modelErr) {
      try {
        await salesModelStore.recordSync(dataDir, { status: 'failed', startedAt: t0, finishedAt: Date.now(), error: modelErr.message });
      } catch { /* model storage failure must not discard the good Sales Health copy */ }
      events.record({ kind: 'sync', name: 'lms common sales model', ok: false, ms: Date.now() - t0, error: modelErr.message });
    }
    store.patchStatus(dataDir, { pipelineAt: Date.now(), pipelineError: null });
    events.record({ kind: 'sync', name: 'lms leads and proposals', ms: Date.now() - t0, detail: { whole, leads: leads.length, deals: deals.length } });
  } catch (err) {
    events.record({ kind: 'sync', name: 'lms leads and proposals', ok: false, ms: Date.now() - t0, error: explain(err), detail: { category: err.category || 'failed' } });
    if (!err.category) console.warn(`[sales-health] pipeline copy failed: ${err.message}`);
    store.patchStatus(dataDir, { pipelineError: err.category === 'permission' ? 'The LMS API key needs the permissions leads:read and sales:read for leads and proposals.' : `Leads and proposals: ${explain(err)}` });
  }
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
  const t0 = Date.now();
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
    events.record({ kind: 'sync', name: 'lms activity', ms: Date.now() - t0, detail: { days, people, rows } });
  } catch (err) {
    const category = err.category || 'failed';
    events.record({ kind: 'sync', name: 'lms activity', ok: false, ms: Date.now() - t0, error: explain(err), detail: { category } });
    if (!err.category) console.warn(`[sales-health] sync failed: ${err.message}`);
    store.patchStatus(dataDir, { error: explain(err), errorCategory: category, errorAt: Date.now() });
    return { ok: false, category, error: explain(err) };
  }

  await syncPipeline(dataDir, cred, days > 2);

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
  
  // Merge Sales Health call counts into task target logs (Stage 3)
  await mergeTargetLogs(dataDir, today, Date.now());
  return { ok: true, days, rows, people, merged: true };
}

/**
 * Merge Sales Health daily call counts into task target logs.
 * This runs after a successful sync to apply the higher-wins rule.
 * 
 * @param {string} dataDir - Data directory
 * @param {string} today - Today's date in YYYY-MM-DD format
 * @param {number} now - Current timestamp
 * @returns {Promise<{merged: number, updated: number}>} - Stats about the merge
 */
async function mergeTargetLogs(dataDir, today, now = Date.now()) {
  const { mergeSalesHealthData, listTasks } = require('../tasks/store');
  const { listLinks, listDays } = store;
  
  // Get all users linked to LMS people
  const links = await listLinks(dataDir);
  const lmsToUser = new Map(links.map(l => [l.lms_id, l.user_id]));
  
  // Get today's daily activity from LMS sync
  const todayStr = today.replace(/-/g, ''); // Convert YYYY-MM-DD to YYYYMMDD
  const days = await listDays(dataDir, today, today);
  
  let merged = 0;
  let updated = 0;
  
  // For each LMS person with calls today, merge into their tasks
  for (const day of days) {
    if (!day.calls || day.calls <= 0) continue;
    
    const userId = lmsToUser.get(String(day.lms_id));
    if (!userId) continue;
    
    // Get all tasks assigned to this user
    const tasks = await listTasks(dataDir, { assignedTo: userId });
    const callTasks = tasks.filter(t => t.target_unit === 'calls');
    
    for (const task of callTasks) {
      if (!task.target_count) continue;
      
      const result = await mergeSalesHealthData(dataDir, day.lms_id, userId, todayStr, day.calls);
      merged += result.merged;
      updated += result.updated;
    }
  }
  
  return { merged, updated };
}

/**
 * Public function to trigger target log merge (for testing or manual sync)
 */
async function doMerge(dataDir) {
  const { localParts } = require('../executive/service');
  const tz = store.zone(dataDir);
  const today = localParts(Date.now(), tz).date;
  return mergeTargetLogs(dataDir, today);
}

const running = new Map(); // dataDir → promise
/** A second call while one is running gets the running one's result. */
function runSync(dataDir, opts) {
  if (!running.has(dataDir)) running.set(dataDir, doSync(dataDir, opts).finally(() => running.delete(dataDir)));
  return running.get(dataDir);
}

const isDue = (dataDir, now = Date.now()) => now - (store.getStatus(dataDir).lastAttemptAt || 0) >= EVERY_MS;

module.exports = { runSync, historyState, isDue, zone, credentialCandidates, pointsAtSelf, explain, chunks, EVERY_MS };
