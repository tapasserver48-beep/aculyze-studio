/**
 * /api/sales-health — Sales Health page (Phase 05.3). Page permission `health`.
 *
 *   GET    /overview?period=          own health, leaderboard, team (managers and admins)
 *   GET    /me/today                  your own numbers for today (Tasks › My day card)
 *   GET    /people/:id?period=        one person in detail: yourself, your team, or anyone for admins
 *   GET    /targets                   managers: their team; admins: everyone
 *   PUT    /targets/:key              { calls_day, … } :key = LMS person id, or "default" (admins)
 *   GET    /calendar                  managers and admins: holidays, and leave of the people they manage
 *   PUT    /holidays/:date            { name } admins; DELETE removes it
 *   POST   /leave                     { personId, from, to, half } own team, or anyone for admins
 *   DELETE /leave/:id
 *   GET    /admin                     admins: sync status, settings, users and links
 *   POST   /admin/sync                sync now
 *   PUT    /admin/links/:userId       { lmsId } or { lmsId: null } to unlink
 *   PATCH  /admin/people/:id          { onBoard: true | false } or { startDate: 'YYYY-MM-DD' | null }
 *   PUT    /admin/settings            { workdays, dayStart, dayEnd, alerts }
 *   GET    /admin/daily-email         settings, who gets the report, the Gmail account and the last 14 days
 *   PUT    /admin/daily-email         { on, time, extra: [email] }
 *   POST   /admin/daily-email/connect     returns { url } of Google's page; DELETE disconnects and turns sending off
 *   POST   /admin/daily-email/test        today's report, only to the admin who asks
 *   GET    /admin/daily-email/preview?user=&date=       the email that person would get
 *   GET    /admin/daily-email/preview.xlsx?user=&date=  and its Excel file
 *
 *   GET    /report/person/:id?from=&to=   ideal and actual for one person; :id can be "me"
 *   GET    /report/overall?from=&to=      the same for a team; managers and admins
 *   GET    /report/overall.xlsx?from=&to= that report as an Excel file
 *
 *   period: today | 7d | month | last_month, or from= and to= (YYYY-MM-DD, at most 12 months back)
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const store = require('./store');
const service = require('./service');
const sync = require('./sync');
const dailyMail = require('./dailyEmail');
const gmail = require('./reportMail');
const { publicOrigin } = require('../auth/google');
const { PERIODS, minutes, addDays } = require('./score');
const execution = require('./execution');
const taskStore = require('../tasks/store');
const { listUsers } = require('../auth/store');
const { executionWorkbook } = require('./excel');
const importer = require('../salesModel/importer');
const salesModelStore = require('../salesModel/store');
const { leadFrom, opportunityFrom } = require('../salesModel/model');

const LIMITS = { calls_day: 1000, connected_day: 1000, appointments_month: 10000, proposals_month: 10000, sales_value_month: 1e12 };
const LABELS = { calls_day: 'Calls a day', connected_day: 'Connected calls a day', appointments_month: 'Appointments a month', proposals_month: 'Proposals a month', sales_value_month: 'Sales value a month' };
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

/** A real calendar date, or an error. 31 February is not a date. */
function cleanDate(v, label) {
  const s = String(v || '');
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`)) || new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) !== s) throw bad(`${label} must be a valid date.`);
  return s;
}

function cleanLeave(body) {
  const from = cleanDate(body.from, 'The first day');
  const to = body.to ? cleanDate(body.to, 'The last day') : from;
  if (to < from) throw bad('The last day must not be before the first day.');
  if (to > addDays(from, 365)) throw bad('Leave can be at most one year long.');
  const half = body.half === true;
  if (half && to !== from) throw bad('A half day must be a single date.');
  return { personId: String(body.personId || ''), from, to, half };
}

function cleanTargets(body, isDefault) {
  const out = {};
  for (const k of store.TARGET_KEYS) {
    const v = body[k];
    if (v === null || v === undefined || v === '') {
      if (isDefault) throw bad(`${LABELS[k]} is needed. Enter 0 to leave it out of the score.`);
      out[k] = null;
      continue;
    }
    const n = Number(v);
    if (typeof v === 'boolean' || !Number.isFinite(n) || n < 0 || n > LIMITS[k]) throw bad(`${LABELS[k]} must be a number from 0 to ${LIMITS[k].toLocaleString('en-IN')}.`);
    out[k] = k === 'sales_value_month' ? n : Math.round(n);
  }
  return out;
}

function cleanSettings(body) {
  const workdays = [...new Set((Array.isArray(body.workdays) ? body.workdays : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  if (!workdays.length) throw bad('Choose at least one workday.');
  const { dayStart, dayEnd } = body;
  if (!HM.test(dayStart) || !HM.test(dayEnd) || minutes(dayEnd) <= minutes(dayStart)) throw bad('The working day must end after it starts.');
  const alerts = {};
  for (const k of Object.keys(store.DEFAULT_SETTINGS.alerts)) {
    const a = (body.alerts || {})[k] || {};
    if (!HM.test(a.time)) throw bad('Enter a time for each alert.');
    alerts[k] = { on: a.on === true, time: a.time };
  }
  return { workdays, dayStart, dayEnd, alerts };
}

const MAX_EXTRA = 20;
const EMAIL = /^[^\s@<>(),;:"\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** leads: { email } of the managers and admins, who get their own report. */
function cleanDailyEmail(body, leads) {
  if (!HM.test(body.time)) throw bad('Enter the time of the email.');
  const extra = [...new Set((Array.isArray(body.extra) ? body.extra : []).map((v) => String(v || '').trim().toLowerCase()))];
  if (extra.length > MAX_EXTRA) throw bad(`You can add at most ${MAX_EXTRA} addresses.`);
  const wrong = extra.find((v) => v.length > 254 || !EMAIL.test(v));
  if (wrong !== undefined) throw bad(`"${wrong.slice(0, 80)}" is not a full email address.`);
  const lead = extra.find((v) => leads.some((l) => l.email.toLowerCase() === v));
  if (lead) throw bad(`${lead} belongs to a manager or admin, who is already in the list.`);
  return { on: body.on === true, time: body.time, extra };
}

function sendExcel(res, { name, file }) {
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  }).send(file);
}

const csvCell = (value) => {
  const s = String(value == null ? '' : value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function createSalesHealthRouter({ dataDir }) {
  const router = express.Router();
  router.use(requirePage('health'));
  const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((err) => {
    if (!err.status) console.error('[sales-health]', err.message);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong with Sales Health.' });
  });
  const periodOf = (req) => {
    const { from, to, period } = req.query;
    if (from || to) return { from: cleanDate(from, 'The from-date'), to: cleanDate(to, 'The to-date') };
    return PERIODS.includes(period) ? period : 'month';
  };
  const need = (test, message) => (req, res, next) => (test(req.user) ? next() : res.status(403).json({ error: message }));
  const adminOnly = need(service.isAdmin, 'Only an admin can do this.');

  function executionPeriod(req) {
    const today = execution.dateKey(Date.now(), sync.zone(dataDir));
    const from = req.query.from ? cleanDate(req.query.from, 'The from-date') : addDays(today, -6);
    const to = req.query.to ? cleanDate(req.query.to, 'The to-date') : today;
    if (from > to) throw bad('The from-date must not be after the to-date.');
    if (addDays(from, 90) < to) throw bad('The scorecard can cover at most 91 days.');
    return { from, to, timeZone: sync.zone(dataDir) };
  }

  async function executionScope(user) {
    const users = await listUsers(dataDir);
    const active = users.filter((u) => u.active !== false);
    if (service.isAdmin(user)) return active.map((u) => String(u.id));
    if (user.role === 'manager') {
      return active.filter((u) => String(u.id) === String(user.id) || String(u.managerId || '') === String(user.id)).map((u) => String(u.id));
    }
    return [String(user.id)];
  }

  async function executionData(user, period) {
    const allowed = new Set(await executionScope(user));
    const tasks = await taskStore.listTasks(dataDir, { limit: 100000, employeeType: 'human' });
    const summary = execution.summarizeTasks(tasks, period);
    const users = await listUsers(dataDir);
    const names = new Map(users.map((u) => [String(u.id), u.name || u.email || 'User']));
    const byPerson = new Map(summary.people.filter((p) => allowed.has(String(p.id))).map((p) => [String(p.id), p]));
    summary.people = [...allowed].map((id) => byPerson.get(id) || {
      id, assigned: 0, completed: 0, completedOnTime: 0, overdue: 0, completionRate: null, onTimeRate: null,
    }).map((p) => ({ ...p, name: names.get(String(p.id)) || 'User' }))
      .sort((a, b) => a.name.localeCompare(b.name));
    summary.totals = execution.summarizeTasks(tasks.filter((t) => allowed.has(String(t.assigned_to_id))), period).totals;
    summary.scope = { role: user.role, people: summary.people.length };
    const targetTasks = tasks.filter((t) => allowed.has(String(t.assigned_to_id)) && t.target_count && t.status !== 'cancelled');
    summary.targetProgress = await Promise.all(targetTasks.slice(0, 200).map(async (t) => ({
      taskId: t.id,
      personId: t.assigned_to_id,
      personName: names.get(String(t.assigned_to_id)) || 'User',
      title: t.title,
      ...(await taskStore.getTargetProgress(dataDir, t.id)),
    })));
    return summary;
  }

  router.get('/overview', wrap(async (req, res) => res.json(await service.overview(dataDir, req.user, periodOf(req)))));

  router.get('/execution/summary', wrap(async (req, res) => res.json(await executionData(req.user, executionPeriod(req)))));
  router.get('/execution/people/:id', wrap(async (req, res) => {
    const period = executionPeriod(req);
    const allowed = new Set(await executionScope(req.user));
    if (!allowed.has(String(req.params.id))) throw bad('You cannot view this person\'s scorecard.', 403);
    const summary = await executionData(req.user, period);
    const person = summary.people.find((p) => String(p.id) === String(req.params.id));
    if (!person) throw bad('Person not found.', 404);
    res.json({ ...summary, people: [person], days: summary.days.map((d) => d) });
  }));
  router.get('/execution/export.csv', adminOnly, wrap(async (req, res) => {
    const data = await executionData(req.user, executionPeriod(req));
    const head = ['row_type', 'date', 'person_id', 'person_name', 'assigned', 'completed', 'completed_on_time', 'completion_rate', 'on_time_rate', 'overdue'];
    const people = data.people.map((p) => ['person', '', p.id, p.name, p.assigned, p.completed, p.completedOnTime, p.completionRate, p.onTimeRate, p.overdue]);
    const days = data.days.map((d) => ['day', d.date, '', '', d.assigned, d.completed, d.completedOnTime, d.completionRate, d.onTimeRate, d.overdue]);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="sales-execution_${data.from}_to_${data.to}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.send(`\ufeff${[head, ...people, ...days].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
  }));
  router.get('/execution/export.xlsx', adminOnly, wrap(async (req, res) => {
    const data = await executionData(req.user, executionPeriod(req));
    sendExcel(res, { name: `sales-execution_${data.from}_to_${data.to}.xlsx`, file: await executionWorkbook(data) });
  }));

  router.get('/advisor', wrap(async (req, res) => res.json({ advice: await service.advice(dataDir, req.user) })));

  // Tasks › My day card (morning plan stage 4): the caller's own numbers for today, nobody else's.
  router.get('/me/today', wrap(async (req, res) => res.json(await service.myToday(dataDir, req.user))));
  router.post('/advisor/refresh', wrap(async (req, res) => res.json({ advice: await service.advice(dataDir, req.user, { refresh: true }) })));
  // One task at a time per person, so a double click cannot make two.
  const tasking = new Set();
  router.post('/advisor/tasks/:tipId', wrap(async (req, res) => {
    const key = String(req.user.id);
    if (tasking.has(key)) throw bad('A task is being created. Try again in a moment.', 409);
    tasking.add(key);
    try {
      const r = await service.adviceTask(dataDir, req.user, String(req.params.tipId).slice(0, 120));
      if (r.status) throw bad(r.error, r.status);
      res.status(201).json({ advice: r.advice });
    } finally { tasking.delete(key); }
  }));
  router.get('/people/:id', wrap(async (req, res) => {
    const out = await service.person(dataDir, req.user, req.params.id, periodOf(req));
    if (!out) throw bad('Person not found.', 404);
    res.json(out);
  }));

  router.get('/report/person/:id', wrap(async (req, res) => {
    const out = await service.personReport(dataDir, req.user, req.params.id, periodOf(req));
    if (!out) throw bad('Person not found.', 404);
    res.json(out);
  }));
  router.get('/report/overall', need(service.isLead, 'Only managers and admins can see the overall report.'), wrap(async (req, res) => {
    res.json(await service.overallReport(dataDir, req.user, periodOf(req)));
  }));
  router.get('/report/overall.xlsx', need(service.isLead, 'Only managers and admins can download the overall report.'), wrap(async (req, res) => {
    sendExcel(res, await service.overallExcel(dataDir, req.user, periodOf(req)));
  }));

  router.get('/targets', need(service.isLead, 'Only managers and admins can see targets.'), wrap(async (req, res) => {
    res.json(await service.targets(dataDir, req.user));
  }));
  router.put('/targets/:key', wrap(async (req, res) => {
    const { key } = req.params;
    if (!(await service.mayTarget(dataDir, req.user, key))) throw bad('You can set targets only for people in your team.', 403);
    res.json(await service.saveTargets(dataDir, req.user, key, cleanTargets(req.body || {}, key === 'default')));
  }));

  const leadOnly = need(service.isLead, 'Only managers and admins can see days off.');
  const calendar = async (req, res) => res.json(await service.calendar(dataDir, req.user));
  router.get('/calendar', leadOnly, wrap(calendar));
  router.put('/holidays/:date', adminOnly, wrap(async (req, res) => {
    const name = String((req.body || {}).name || '').trim().slice(0, 60);
    if (!name) throw bad('Enter a name for the holiday.');
    await store.saveHoliday(dataDir, { date: cleanDate(req.params.date, 'The holiday'), name }, req.user.id);
    return calendar(req, res);
  }));
  router.delete('/holidays/:date', adminOnly, wrap(async (req, res) => {
    await store.removeHoliday(dataDir, cleanDate(req.params.date, 'The holiday'));
    return calendar(req, res);
  }));
  router.post('/leave', leadOnly, wrap(async (req, res) => {
    const r = await service.addLeave(dataDir, req.user, cleanLeave(req.body || {}));
    if (r.error) throw bad(r.error, r.status);
    return calendar(req, res);
  }));
  router.delete('/leave/:id', leadOnly, wrap(async (req, res) => {
    const r = await service.removeLeave(dataDir, req.user, req.params.id);
    if (r.error) throw bad(r.error, r.status);
    return calendar(req, res);
  }));

  router.use('/admin', adminOnly);
  router.get('/admin', wrap(async (_req, res) => res.json(await service.adminPeople(dataDir))));
  router.post('/admin/sync', wrap(async (_req, res) => {
    const r = await sync.runSync(dataDir, { full: true });
    res.status(r.ok ? 200 : 502).json(r);
  }));
  router.post('/admin/import/preview', wrap(async (req, res) => {
    const body = req.body || {};
    res.json(importer.preview(String(body.entity || ''), body.csv, body.mapping || {}));
  }));
  router.post('/admin/import', wrap(async (req, res) => {
    const body = req.body || {};
    const entity = String(body.entity || '');
    const preview = importer.preview(entity, body.csv, body.mapping || {});
    if (preview.errors.length) throw bad('Fix the rejected rows before importing.');
    const parsed = importer.parseCsv(body.csv);
    const mapping = importer.inferMapping(entity, parsed.columns, body.mapping || {});
    const rows = parsed.rows.map((row) => Object.fromEntries(Object.entries(mapping).map(([field, column]) => [field, column ? row[column] : ''])));
    const records = rows.map((row) => entity === 'leads' ? leadFrom('csv', row) : opportunityFrom('csv', row));
    res.status(201).json({ imported: await salesModelStore.saveImported(dataDir, entity, records), entity });
  }));
  router.get('/admin/import/history', wrap(async (_req, res) => res.json({ history: await salesModelStore.importHistory(dataDir) })));
  router.put('/admin/links/:userId', wrap(async (req, res) => {
    const r = await service.link(dataDir, req.user, req.params.userId, (req.body || {}).lmsId);
    if (r.error) throw bad(r.error, r.status);
    res.json(await service.adminPeople(dataDir));
  }));
  router.patch('/admin/people/:id', wrap(async (req, res) => {
    const body = req.body || {};
    let found;
    if ('startDate' in body) found = await store.setStartDate(dataDir, req.params.id, body.startDate ? cleanDate(body.startDate, 'The start date') : null);
    else if (typeof body.onBoard === 'boolean') found = await store.setIncluded(dataDir, req.params.id, body.onBoard);
    else throw bad('onBoard must be true or false.');
    if (!found) throw bad('Person not found.', 404);
    res.json(await service.adminPeople(dataDir));
  }));
  router.put('/admin/settings', wrap(async (req, res) => {
    store.saveSettings(dataDir, cleanSettings(req.body || {}));
    res.json(await service.adminPeople(dataDir));
  }));

  router.put('/admin/chances', wrap(async (req, res) => {
    const keys = Object.keys(store.getChances(dataDir));
    const given = req.body || {};
    for (const k of keys) if (typeof given[k] !== 'number' || !(given[k] >= 0 && given[k] <= 100)) throw bad('Enter a chance from 0 to 100 for every stage.');
    store.saveChances(dataDir, Object.fromEntries(keys.map((k) => [k, Math.round(given[k])])));
    res.json(await service.targets(dataDir, req.user));
  }));

  const dailyEmail = async () => {
    const r = await service.reportReceivers(dataDir);
    const { on, time, extra } = store.getDailyEmail(dataDir);
    return {
      today: r.today, min: r.min, dayOff: r.dayOff, timeZone: r.timeZone, receivers: r.list, on, time, extra,
      gmail: gmail.connection(dataDir), next: await dailyMail.nextDate(dataDir), log: await dailyMail.log(dataDir),
    };
  };
  router.get('/admin/daily-email', wrap(async (_req, res) => res.json(await dailyEmail())));
  router.put('/admin/daily-email', wrap(async (req, res) => {
    const { list } = await service.reportReceivers(dataDir);
    const settings = cleanDailyEmail(req.body || {}, list);
    const was = store.getDailyEmail(dataDir).on;
    if (settings.on && !was && !gmail.connection(dataDir).connected) throw bad('Connect a Gmail account before you turn the email on.', 409);
    store.saveDailyEmail(dataDir, settings);
    if (was && !settings.on) await dailyMail.cancel(dataDir);
    res.json(await dailyEmail());
  }));
  router.post('/admin/daily-email/connect', wrap(async (req, res) => {
    if (!gmail.connection(dataDir).configured) throw bad('Google is not set up on this server, so Gmail cannot be connected.', 409);
    res.json({ url: gmail.startConnect(dataDir, req.user, publicOrigin(req)) });
  }));
  router.delete('/admin/daily-email/connect', wrap(async (_req, res) => {
    store.saveDailyEmail(dataDir, { ...store.getDailyEmail(dataDir), on: false });
    await dailyMail.cancel(dataDir);
    await gmail.disconnect(dataDir);
    res.json(await dailyEmail());
  }));
  router.post('/admin/daily-email/test', wrap(async (req, res) => {
    await dailyMail.sendTest(dataDir, req.user);
    res.json(await dailyEmail());
  }));
  /** The receiver and the day of a preview. The report is made as that person, never as the admin who looks. */
  const previewOf = async (req) => {
    const date = cleanDate(req.query.date, 'The date');
    const user = await service.leadById(dataDir, req.query.user);
    if (!user) throw bad('Choose a manager or admin.', 404);
    return [user, date];
  };
  router.get('/admin/daily-email/preview', wrap(async (req, res) => {
    const [user, date] = await previewOf(req);
    res.json(await service.dailyEmail(dataDir, user, date, { link: publicOrigin(req) }));
  }));
  router.get('/admin/daily-email/preview.xlsx', wrap(async (req, res) => {
    sendExcel(res, await service.dailyExcel(dataDir, ...(await previewOf(req))));
  }));

  return router;
}

/** GET /api/integrations/reportmail/callback: Google sends the admin back here. */
function reportMailCallback({ dataDir }) {
  return async (req, res) => {
    let status = 'failed';
    try { status = await gmail.finishConnect(dataDir, req.user, req.query); } catch (err) { console.warn(`[daily-email] connecting failed: ${err.message}`); }
    res.set('Cache-Control', 'no-store').redirect(302, `/?reportmail=${status}`);
  };
}

module.exports = { createSalesHealthRouter, reportMailCallback };
