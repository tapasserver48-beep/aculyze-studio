/**
 * Sales Health storage (Phase 05.3): a local copy of the LMS activity counts,
 * the Studio user ↔ LMS person links, and the targets.
 *
 * Postgres tables when DATABASE_URL is set, otherwise one JSON document under
 * data/sales-health/. Settings, sync status and the sent-alert log are small
 * documents and always go through the docstore (a table row on Render).
 * Column names are fixed lists here; they never come from a caller.
 */
const crypto = require('crypto');
const path = require('path');
const pg = require('../db/pg');
const docstore = require('../db/docstore');
const { CHANCES } = require('./pipeline');

const METRICS = [
  'calls', 'calls_connected', 'follow_ups_completed', 'follow_ups_on_time',
  'appointments', 'demos', 'leads', 'proposals', 'sales', 'sales_value',
];
const TARGET_KEYS = ['calls_day', 'connected_day', 'appointments_month', 'proposals_month', 'sales_value_month'];
/** Starter values — an admin confirms or changes them on the page. */
const STARTER_TARGETS = { calls_day: 30, connected_day: 12, appointments_month: 15, proposals_month: 8, sales_value_month: 750000 };
const DEFAULT_SETTINGS = {
  workdays: [1, 2, 3, 4, 5, 6],
  dayStart: '09:30',
  dayEnd: '18:30',
  alerts: {
    morning: { on: true, time: '09:30' },
    teamMorning: { on: true, time: '09:45' },
    overdue: { on: true, time: '09:30' },
    behind: { on: true, time: '15:00' },
    summary: { on: true, time: '18:30' },
  },
};

const BEGINNING = '2000-01-01';
const DOC = (dataDir, name) => path.join(dataDir, 'sales-health', `${name}.json`);
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const marks = (n, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

async function ensureSchema() {
  if (!pg.enabled()) return;
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_people (
    lms_id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '',
    manager_lms_id TEXT, active BOOLEAN NOT NULL DEFAULT TRUE, included BOOLEAN,
    pending INTEGER NOT NULL DEFAULT 0, due_today INTEGER NOT NULL DEFAULT 0, overdue INTEGER NOT NULL DEFAULT 0,
    updated_at BIGINT NOT NULL DEFAULT 0)`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_daily (
    lms_id TEXT NOT NULL, date TEXT NOT NULL,
    ${METRICS.map((m) => `${m} ${m === 'sales_value' ? 'DOUBLE PRECISION' : 'INTEGER'} NOT NULL DEFAULT 0`).join(', ')},
    synced_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (lms_id, date))`);
  await pg.query('CREATE INDEX IF NOT EXISTS sales_health_daily_date ON sales_health_daily (date)');
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_links (
    user_id TEXT PRIMARY KEY, lms_id TEXT NOT NULL UNIQUE, linked_by TEXT, linked_at BIGINT NOT NULL DEFAULT 0)`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_targets (
    target_key TEXT PRIMARY KEY, ${TARGET_KEYS.map((k) => `${k} DOUBLE PRECISION`).join(', ')},
    updated_by TEXT, updated_at BIGINT NOT NULL DEFAULT 0)`);
  // 05.4: targets keep their history; holidays and leave leave the ideal.
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_target_history (
    target_key TEXT NOT NULL, from_date TEXT NOT NULL, ${TARGET_KEYS.map((k) => `${k} DOUBLE PRECISION`).join(', ')},
    updated_by TEXT, updated_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (target_key, from_date))`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_holidays (
    date TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', created_by TEXT, created_at BIGINT NOT NULL DEFAULT 0)`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_leave (
    id TEXT PRIMARY KEY, lms_id TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL, half BOOLEAN NOT NULL DEFAULT FALSE,
    created_by TEXT, created_at BIGINT NOT NULL DEFAULT 0)`);
  await pg.query('ALTER TABLE sales_health_people ADD COLUMN IF NOT EXISTS start_date TEXT');
  // 05.5: the daily email. One row per receiver per day; it decides who may send, so it is a table, not a document.
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_mail (
    date TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, next_at BIGINT NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', inbox BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (date, key))`);
  // 05.6: leads and proposals, without notes or contact details. A company name only while a proposal is open.
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_leads (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '', lost BOOLEAN NOT NULL DEFAULT FALSE,
    created TEXT NOT NULL DEFAULT '', updated TEXT NOT NULL DEFAULT '', synced_at BIGINT NOT NULL DEFAULT 0)`);
  await pg.query(`CREATE TABLE IF NOT EXISTS sales_health_deals (
    id TEXT PRIMARY KEY, lead_id TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
    value DOUBLE PRECISION, company TEXT NOT NULL DEFAULT '', sent TEXT NOT NULL DEFAULT '', created TEXT NOT NULL DEFAULT '',
    updated TEXT NOT NULL DEFAULT '', synced_at BIGINT NOT NULL DEFAULT 0)`);
  // Targets saved before 05.4 applied to every day, so they start at the beginning.
  const { rows } = await pg.query('SELECT * FROM sales_health_targets');
  const cols = ['target_key', 'from_date', ...TARGET_KEYS, 'updated_by', 'updated_at'];
  for (const r of rows) {
    await pg.query(`INSERT INTO sales_health_target_history (${cols.join(', ')}) VALUES (${marks(cols.length)}) ON CONFLICT (target_key, from_date) DO NOTHING`,
      cols.map((c) => (c === 'from_date' ? BEGINNING : r[c])));
  }
}

/* ---------- file backend ---------- */
const EMPTY = () => ({ people: [], daily: [], links: [], targets: [], holidays: [], leave: [] });
function read(dataDir) {
  const doc = { ...EMPTY(), ...docstore.readJson(dataDir, DOC(dataDir, 'records'), {}) };
  if (!doc.targetHistory) doc.targetHistory = doc.targets.map((t) => ({ ...t, from_date: BEGINNING }));
  return doc;
}
const write = (dataDir, doc) => docstore.writeJson(dataDir, DOC(dataDir, 'records'), doc);

/* ---------- people ---------- */
function cleanPerson(p) {
  return {
    lms_id: String(p.id),
    name: String(p.name || '').trim().slice(0, 120),
    email: String(p.email || '').trim().toLowerCase().slice(0, 200),
    role: String(p.role || '').trim().toLowerCase().slice(0, 40),
    manager_lms_id: p.manager_id == null || p.manager_id === '' ? null : String(p.manager_id),
  };
}
const fixPerson = (r) => ({
  lms_id: String(r.lms_id), name: r.name || '', email: r.email || '', role: r.role || '',
  manager_lms_id: r.manager_lms_id || null, active: r.active !== false,
  included: typeof r.included === 'boolean' ? r.included : null,
  start_date: r.start_date || null,
  pending: Number(r.pending) || 0, due_today: Number(r.due_today) || 0, overdue: Number(r.overdue) || 0,
});

/**
 * Replace the people snapshot. Anyone the LMS no longer sends becomes inactive
 * (history kept). `included` is an admin's choice and is never touched here.
 * A key without employees:read sends no emails — a known email is kept.
 */
async function savePeople(dataDir, employees, followUps, at = Date.now()) {
  const now = new Map((followUps || []).map((f) => [String(f.employee_id), f]));
  const rows = employees.map((e) => {
    const f = now.get(String(e.id)) || {};
    return { ...cleanPerson(e), pending: Math.round(num(f.pending)), due_today: Math.round(num(f.due_today)), overdue: Math.round(num(f.overdue)) };
  });
  if (pg.enabled()) {
    for (const p of rows) {
      await pg.query(`INSERT INTO sales_health_people (lms_id, name, email, role, manager_lms_id, active, pending, due_today, overdue, updated_at)
        VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, $8, $9)
        ON CONFLICT (lms_id) DO UPDATE SET name = EXCLUDED.name,
          email = CASE WHEN EXCLUDED.email = '' THEN sales_health_people.email ELSE EXCLUDED.email END,
          role = EXCLUDED.role, manager_lms_id = EXCLUDED.manager_lms_id, active = TRUE,
          pending = EXCLUDED.pending, due_today = EXCLUDED.due_today, overdue = EXCLUDED.overdue, updated_at = EXCLUDED.updated_at`,
      [p.lms_id, p.name, p.email, p.role, p.manager_lms_id, p.pending, p.due_today, p.overdue, at]);
    }
    await pg.query(`UPDATE sales_health_people SET active = FALSE, pending = 0, due_today = 0, overdue = 0
      WHERE lms_id NOT IN (${marks(rows.length)})`, rows.map((p) => p.lms_id));
    return;
  }
  const doc = read(dataDir);
  const old = new Map(doc.people.map((p) => [p.lms_id, p]));
  const next = rows.map((p) => {
    const was = old.get(p.lms_id) || {};
    old.delete(p.lms_id);
    return { ...p, email: p.email || was.email || '', included: was.included ?? null, start_date: was.start_date || null, active: true, updated_at: at };
  });
  for (const gone of old.values()) next.push({ ...gone, active: false, pending: 0, due_today: 0, overdue: 0 });
  doc.people = next;
  write(dataDir, doc);
}

async function listPeople(dataDir) {
  const rows = pg.enabled()
    ? (await pg.query('SELECT * FROM sales_health_people')).rows
    : read(dataDir).people;
  return rows.map(fixPerson).sort((a, b) => a.name.localeCompare(b.name));
}

/** true/false = admin's choice, null = default (LMS role "employee" is on the board). */
async function setIncluded(dataDir, lmsId, included) {
  const v = typeof included === 'boolean' ? included : null;
  if (pg.enabled()) {
    const r = await pg.query('UPDATE sales_health_people SET included = $2 WHERE lms_id = $1 RETURNING lms_id', [String(lmsId), v]);
    return r.rows.length > 0;
  }
  const doc = read(dataDir);
  const p = doc.people.find((x) => x.lms_id === String(lmsId));
  if (!p) return false;
  p.included = v;
  write(dataDir, doc);
  return true;
}

/** First day that counts for this person ('YYYY-MM-DD'), or null for no limit. */
async function setStartDate(dataDir, lmsId, date) {
  if (pg.enabled()) {
    const r = await pg.query('UPDATE sales_health_people SET start_date = $2 WHERE lms_id = $1 RETURNING lms_id', [String(lmsId), date || null]);
    return r.rows.length > 0;
  }
  const doc = read(dataDir);
  const p = doc.people.find((x) => x.lms_id === String(lmsId));
  if (!p) return false;
  p.start_date = date || null;
  write(dataDir, doc);
  return true;
}

/* ---------- daily counts ---------- */
function cleanDay(d) {
  const row = { lms_id: String(d.employee_id), date: String(d.date) };
  for (const m of METRICS) row[m] = m === 'sales_value' ? num(d[m]) : Math.round(num(d[m]));
  return row;
}
const fixDay = (r) => {
  const out = { lms_id: String(r.lms_id), date: String(r.date) };
  for (const m of METRICS) out[m] = Number(r[m]) || 0;
  return out;
};

/** Make the stored range equal to `days`: upsert first, then drop rows the LMS no longer has. */
async function saveDays(dataDir, from, to, days, at = Date.now()) {
  const byKey = new Map();
  for (const d of days) {
    const row = cleanDay(d);
    if (/^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.date >= from && row.date <= to) byKey.set(`${row.lms_id}|${row.date}`, row);
  }
  const rows = [...byKey.values()];
  if (pg.enabled()) {
    const cols = ['lms_id', 'date', ...METRICS, 'synced_at'];
    for (let i = 0; i < rows.length; i += 100) {
      const part = rows.slice(i, i + 100);
      const values = part.map((_, n) => `(${marks(cols.length, n * cols.length + 1)})`).join(', ');
      const params = part.flatMap((r) => [r.lms_id, r.date, ...METRICS.map((m) => r[m]), at]);
      await pg.query(`INSERT INTO sales_health_daily (${cols.join(', ')}) VALUES ${values}
        ON CONFLICT (lms_id, date) DO UPDATE SET ${[...METRICS, 'synced_at'].map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`, params);
    }
    await pg.query('DELETE FROM sales_health_daily WHERE date >= $1 AND date <= $2 AND synced_at <> $3', [from, to, at]);
    return rows.length;
  }
  const doc = read(dataDir);
  doc.daily = doc.daily.filter((d) => d.date < from || d.date > to).concat(rows);
  write(dataDir, doc);
  return rows.length;
}

async function listDays(dataDir, from, to) {
  const rows = pg.enabled()
    ? (await pg.query('SELECT * FROM sales_health_daily WHERE date >= $1 AND date <= $2 ORDER BY date', [from, to])).rows
    : read(dataDir).daily.filter((d) => d.date >= from && d.date <= to).sort((a, b) => a.date.localeCompare(b.date));
  return rows.map(fixDay);
}

/** Last day anyone logged a call, or null. */
async function lastCallDate(dataDir) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT date FROM sales_health_daily WHERE calls > 0 ORDER BY date DESC LIMIT 1');
    return rows[0] ? String(rows[0].date) : null;
  }
  return read(dataDir).daily.reduce((m, d) => (d.calls > 0 && (!m || d.date > m) ? d.date : m), null);
}

/* ---------- leads and proposals ---------- */
const PIPE = {
  leads: { table: 'sales_health_leads', cols: ['id', 'owner', 'stage', 'lost', 'created', 'updated'] },
  deals: { table: 'sales_health_deals', cols: ['id', 'lead_id', 'owner', 'stage', 'status', 'value', 'company', 'sent', 'created', 'updated'] },
};
const readPipe = (dataDir) => ({ leads: [], deals: [], ...docstore.readJson(dataDir, DOC(dataDir, 'pipeline'), {}) });

/** kind: 'leads' | 'deals'. all: the LMS sent everything, so what is not in `rows` no longer exists there. */
async function savePipeline(dataDir, kind, rows, { all = false, at = Date.now() } = {}) {
  const { table, cols } = PIPE[kind];
  const list = [...new Map(rows.filter((r) => r.id).map((r) => [r.id, r])).values()];
  if (pg.enabled()) {
    const names = [...cols, 'synced_at'];
    for (let i = 0; i < list.length; i += 100) {
      const part = list.slice(i, i + 100);
      await pg.query(`INSERT INTO ${table} (${names.join(', ')}) VALUES ${part.map((_, n) => `(${marks(names.length, n * names.length + 1)})`).join(', ')}
        ON CONFLICT (id) DO UPDATE SET ${names.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`, part.flatMap((r) => [...cols.map((c) => r[c]), at]));
    }
    if (all) await pg.query(`DELETE FROM ${table} WHERE synced_at <> $1`, [at]);
    return;
  }
  const doc = readPipe(dataDir);
  const fresh = new Set(list.map((r) => r.id));
  doc[kind] = (all ? [] : doc[kind].filter((r) => !fresh.has(r.id))).concat(list);
  docstore.writeJson(dataDir, DOC(dataDir, 'pipeline'), doc);
}
async function listPipeline(dataDir) {
  if (!pg.enabled()) return readPipe(dataDir);
  const [leads, deals] = await Promise.all(Object.values(PIPE).map(async ({ table, cols }) => (await pg.query(`SELECT ${cols.join(', ')} FROM ${table}`)).rows));
  return { leads, deals: deals.map((d) => ({ ...d, value: d.value == null ? null : Number(d.value) })) };
}

/** The chance in percent that an open proposal becomes a sale, per stage. */
const getChances = (dataDir) => ({ ...CHANCES, ...docstore.readJson(dataDir, DOC(dataDir, 'chances'), {}) });
const saveChances = (dataDir, c) => docstore.writeJson(dataDir, DOC(dataDir, 'chances'), Object.fromEntries(Object.keys(CHANCES).map((k) => [k, c[k]])));

/** The advisor's tips of today, per Studio user. Other days are dropped on every write. */
const getAdvice = (dataDir, userId, date) => { const a = (docstore.readJson(dataDir, DOC(dataDir, 'advisor'), {}) || {})[String(userId)]; return a && a.date === date ? a : null; };
function saveAdvice(dataDir, userId, advice) {
  const all = docstore.readJson(dataDir, DOC(dataDir, 'advisor'), {}) || {};
  const keep = Object.fromEntries(Object.entries(all).filter(([, a]) => a && a.date === advice.date));
  docstore.writeJson(dataDir, DOC(dataDir, 'advisor'), { ...keep, [String(userId)]: advice });
}

/* ---------- links ---------- */
async function listLinks(dataDir) {
  const rows = pg.enabled() ? (await pg.query('SELECT * FROM sales_health_links')).rows : read(dataDir).links;
  return rows.map((r) => ({ user_id: String(r.user_id), lms_id: String(r.lms_id), linked_by: r.linked_by || null, linked_at: Number(r.linked_at) || 0 }));
}

async function removeLink(dataDir, userId) {
  if (pg.enabled()) { await pg.query('DELETE FROM sales_health_links WHERE user_id = $1', [String(userId)]); return; }
  const doc = read(dataDir);
  doc.links = doc.links.filter((l) => l.user_id !== String(userId));
  write(dataDir, doc);
}

/** One LMS person per user and one user per LMS person. False when the person is taken. */
async function setLink(dataDir, userId, lmsId, by) {
  const row = { user_id: String(userId), lms_id: String(lmsId), linked_by: by ? String(by) : null, linked_at: Date.now() };
  if (pg.enabled()) {
    try {
      await pg.query(`INSERT INTO sales_health_links (user_id, lms_id, linked_by, linked_at) VALUES ($1, $2, $3, $4)
        ON CONFLICT (user_id) DO UPDATE SET lms_id = EXCLUDED.lms_id, linked_by = EXCLUDED.linked_by, linked_at = EXCLUDED.linked_at`,
      [row.user_id, row.lms_id, row.linked_by, row.linked_at]);
      return true;
    } catch (err) {
      if (pg.isUniqueViolation(err) || /unique|duplicate/i.test(err.message)) return false;
      throw err;
    }
  }
  const doc = read(dataDir);
  if (doc.links.some((l) => l.lms_id === row.lms_id && l.user_id !== row.user_id)) return false;
  doc.links = doc.links.filter((l) => l.user_id !== row.user_id).concat(row);
  write(dataDir, doc);
  return true;
}

/* ---------- targets ---------- */
const fixTarget = (r) => {
  const out = { key: String(r.target_key), from: String(r.from_date), updated_by: r.updated_by || null, updated_at: Number(r.updated_at) || 0 };
  for (const k of TARGET_KEYS) out[k] = r[k] == null ? null : Number(r[k]);
  return out;
};

/** { default: [oldest … newest], byPerson: Map(lmsId → [oldest … newest]) }; null in a person's row = the company default. */
async function targetHistory(dataDir) {
  const rows = (pg.enabled() ? (await pg.query('SELECT * FROM sales_health_target_history')).rows : read(dataDir).targetHistory)
    .map(fixTarget).sort((a, b) => a.from.localeCompare(b.from));
  const byPerson = new Map();
  for (const r of rows) {
    if (r.key === 'default') continue;
    if (!byPerson.has(r.key)) byPerson.set(r.key, []);
    byPerson.get(r.key).push(r);
  }
  return { default: rows.filter((r) => r.key === 'default'), byPerson };
}

/** In force from `from` until the next change. values: { calls_day: number|null, … } */
async function setTarget(dataDir, key, values, by, from) {
  const row = { target_key: String(key), from_date: from, updated_by: by ? String(by) : null, updated_at: Date.now() };
  for (const k of TARGET_KEYS) row[k] = values[k] == null ? null : Number(values[k]);
  if (pg.enabled()) {
    const cols = ['target_key', 'from_date', ...TARGET_KEYS, 'updated_by', 'updated_at'];
    await pg.query(`INSERT INTO sales_health_target_history (${cols.join(', ')}) VALUES (${marks(cols.length)})
      ON CONFLICT (target_key, from_date) DO UPDATE SET ${cols.slice(2).map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`, cols.map((c) => row[c]));
    return;
  }
  const doc = read(dataDir);
  doc.targetHistory = doc.targetHistory.filter((t) => t.target_key !== row.target_key || t.from_date !== from).concat(row);
  write(dataDir, doc);
}

/* ---------- days off ---------- */
async function listHolidays(dataDir) {
  const rows = pg.enabled() ? (await pg.query('SELECT * FROM sales_health_holidays')).rows : read(dataDir).holidays;
  return rows.map((r) => ({ date: String(r.date), name: r.name || '' })).sort((a, b) => a.date.localeCompare(b.date));
}
async function saveHoliday(dataDir, { date, name }, by) {
  const row = { date, name, created_by: by ? String(by) : null, created_at: Date.now() };
  if (pg.enabled()) {
    await pg.query(`INSERT INTO sales_health_holidays (date, name, created_by, created_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT (date) DO UPDATE SET name = EXCLUDED.name`, [row.date, row.name, row.created_by, row.created_at]);
    return;
  }
  const doc = read(dataDir);
  doc.holidays = doc.holidays.filter((h) => h.date !== date).concat(row);
  write(dataDir, doc);
}
async function removeHoliday(dataDir, date) {
  if (pg.enabled()) { await pg.query('DELETE FROM sales_health_holidays WHERE date = $1', [date]); return; }
  const doc = read(dataDir);
  doc.holidays = doc.holidays.filter((h) => h.date !== date);
  write(dataDir, doc);
}

/** Dates only. No reason is stored: why someone is away is not this page's business. */
async function listLeave(dataDir) {
  const rows = pg.enabled() ? (await pg.query('SELECT * FROM sales_health_leave')).rows : read(dataDir).leave;
  return rows.map((r) => ({ id: String(r.id), lms_id: String(r.lms_id), from: String(r.from_date), to: String(r.to_date), half: r.half === true }))
    .sort((a, b) => b.from.localeCompare(a.from));
}
async function addLeave(dataDir, { lmsId, from, to, half }, by) {
  const row = { id: `lv-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`, lms_id: String(lmsId), from_date: from, to_date: to, half: !!half, created_by: by ? String(by) : null, created_at: Date.now() };
  if (pg.enabled()) {
    await pg.query('INSERT INTO sales_health_leave (id, lms_id, from_date, to_date, half, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [row.id, row.lms_id, row.from_date, row.to_date, row.half, row.created_by, row.created_at]);
    return;
  }
  const doc = read(dataDir);
  doc.leave.push(row);
  write(dataDir, doc);
}
async function removeLeave(dataDir, id) {
  if (pg.enabled()) { await pg.query('DELETE FROM sales_health_leave WHERE id = $1', [String(id)]); return; }
  const doc = read(dataDir);
  doc.leave = doc.leave.filter((l) => l.id !== String(id));
  write(dataDir, doc);
}

/* ---------- settings, sync status, sent alerts ---------- */
function getSettings(dataDir) {
  const s = docstore.readJson(dataDir, DOC(dataDir, 'settings'), {}) || {};
  const alerts = {};
  for (const k of Object.keys(DEFAULT_SETTINGS.alerts)) alerts[k] = { ...DEFAULT_SETTINGS.alerts[k], ...((s.alerts || {})[k] || {}) };
  return {
    workdays: Array.isArray(s.workdays) && s.workdays.length ? s.workdays : DEFAULT_SETTINGS.workdays.slice(),
    dayStart: s.dayStart || DEFAULT_SETTINGS.dayStart,
    dayEnd: s.dayEnd || DEFAULT_SETTINGS.dayEnd,
    alerts,
  };
}
const saveSettings = (dataDir, s) => docstore.writeJson(dataDir, DOC(dataDir, 'settings'), s);

/** The daily report email: on or off, when, and which addresses besides managers and admins. since: the last change of on or time. */
function getDailyEmail(dataDir) {
  const s = docstore.readJson(dataDir, DOC(dataDir, 'daily-email'), {}) || {};
  return { on: s.on === true, time: s.time || '19:30', extra: Array.isArray(s.extra) ? s.extra : [], since: s.since || 0 };
}
function saveDailyEmail(dataDir, s, now = Date.now()) {
  const old = getDailyEmail(dataDir);
  const on = s.on === true;
  docstore.writeJson(dataDir, DOC(dataDir, 'daily-email'), { on, time: s.time, extra: s.extra, since: on && (!old.on || old.time !== s.time) ? now : old.since });
}

/* ---------- daily email log ---------- */
const MAIL = ['date', 'key', 'name', 'email', 'status', 'tries', 'next_at', 'error', 'inbox', 'updated_at'];
const mailRow = (r) => ({ date: String(r.date), key: String(r.key), name: r.name || '', email: r.email || '', status: r.status, tries: Number(r.tries) || 0, next_at: Number(r.next_at) || 0, error: r.error || '', inbox: r.inbox === true, updated_at: Number(r.updated_at) || 0 });
const readMail = (dataDir) => docstore.readJson(dataDir, DOC(dataDir, 'daily-email-log'), []);
const writeMail = (dataDir, rows) => docstore.writeJson(dataDir, DOC(dataDir, 'daily-email-log'), rows);

async function listMail(dataDir, from) {
  const rows = pg.enabled() ? (await pg.query('SELECT * FROM sales_health_mail WHERE date >= $1', [from])).rows : readMail(dataDir).filter((r) => r.date >= from);
  return rows.map(mailRow).sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}
/** False when the row exists already. */
async function addMail(dataDir, row) {
  const r = mailRow({ ...row, updated_at: Date.now() });
  if (pg.enabled()) {
    try {
      await pg.query(`INSERT INTO sales_health_mail (${MAIL.join(', ')}) VALUES (${marks(MAIL.length)})`, MAIL.map((k) => r[k]));
      return true;
    } catch (err) {
      if (pg.isUniqueViolation(err) || /unique|duplicate/i.test(err.message)) return false;
      throw err;
    }
  }
  const all = readMail(dataDir);
  if (all.some((x) => x.date === r.date && x.key === r.key)) return false;
  writeMail(dataDir, [...all, r]);
  return true;
}
/**
 * Takes a row for sending, so that only one server handles it. Null when it is not free.
 * was: 'waiting', or 'sending' when the one who took it before never finished.
 * any: also a row whose next try is later.
 */
async function claimMail(dataDir, date, key, { now, stuckMs, any = false }) {
  for (const was of ['waiting', 'sending']) {
    const col = was === 'sending' ? 'updated_at' : 'next_at';
    const limit = was === 'sending' ? now - stuckMs : (any ? Number.MAX_SAFE_INTEGER : now);
    if (pg.enabled()) {
      const { rows } = await pg.query(`UPDATE sales_health_mail SET status = 'sending', tries = tries + 1, updated_at = $1
        WHERE date = $2 AND key = $3 AND status = $4 AND ${col} <= $5 RETURNING *`, [now, date, key, was, limit]);
      if (rows[0]) return { ...mailRow(rows[0]), was };
    } else {
      const all = readMail(dataDir);
      const r = all.find((x) => x.date === date && x.key === key);
      if (r && r.status === was && r[col] <= limit) {
        Object.assign(r, { status: 'sending', tries: r.tries + 1, updated_at: now });
        writeMail(dataDir, all);
        return { ...r, was };
      }
    }
  }
  return null;
}
async function setMail(dataDir, date, key, patch) {
  const p = { ...patch, updated_at: Date.now() };
  const cols = Object.keys(p).filter((k) => MAIL.includes(k));
  if (pg.enabled()) {
    await pg.query(`UPDATE sales_health_mail SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')} WHERE date = $1 AND key = $2`, [date, key, ...cols.map((c) => p[c])]);
    return;
  }
  const all = readMail(dataDir);
  const r = all.find((x) => x.date === date && x.key === key);
  if (r) { Object.assign(r, p); writeMail(dataDir, all); }
}
async function pruneMail(dataDir, before) {
  if (pg.enabled()) { await pg.query('DELETE FROM sales_health_mail WHERE date < $1', [before]); return; }
  writeMail(dataDir, readMail(dataDir).filter((r) => r.date >= before));
}

const getStatus = (dataDir) => docstore.readJson(dataDir, DOC(dataDir, 'status'), {}) || {};
function patchStatus(dataDir, patch) {
  const next = { ...getStatus(dataDir), ...patch };
  docstore.writeJson(dataDir, DOC(dataDir, 'status'), next);
  return next;
}

const sentOn = (dataDir, date) => {
  const d = docstore.readJson(dataDir, DOC(dataDir, 'alerts'), {}) || {};
  return d.date === date && Array.isArray(d.sent) ? d.sent : [];
};
/** Only today's keys are kept; an alert is sent at most once a day. */
function markSent(dataDir, date, key) {
  docstore.writeJson(dataDir, DOC(dataDir, 'alerts'), { date, sent: [...sentOn(dataDir, date), key] });
}

module.exports = {
  METRICS, TARGET_KEYS, STARTER_TARGETS, DEFAULT_SETTINGS,
  ensureSchema, savePeople, listPeople, setIncluded, setStartDate, saveDays, listDays, lastCallDate,
  savePipeline, listPipeline, getChances, saveChances, getAdvice, saveAdvice,
  listLinks, setLink, removeLink, targetHistory, setTarget,
  listHolidays, saveHoliday, removeHoliday, listLeave, addLeave, removeLeave,
  getSettings, saveSettings, getDailyEmail, saveDailyEmail, listMail, addMail, claimMail, setMail, pruneMail, getStatus, patchStatus, sentOn, markSent,
};
