/**
 * Sales Health service (Phase 05.3): who may see whom, the page's data, the
 * Inbox alerts and the one-minute clock.
 *
 * Privacy is decided here, not in the browser: a person outside the viewer's
 * scope only ever leaves this file as rank, name, score, calls and
 * appointments.
 */
const store = require('./store');
const salesModelStore = require('../salesModel/store');
const sync = require('./sync');
const score = require('./score');
const pipeline = require('./pipeline');
const advisor = require('./advisor');
const { overallWorkbook } = require('./excel');
const { reportEmail } = require('./reportEmail');
const { listUsers } = require('../auth/store');
const { sendMessage } = require('../inbox/store');
const { localParts, prettyDate, executiveAgent } = require('../executive/service');
const morning = require('./morning');

const isAdmin = (u) => u.role === 'admin' || u.role === 'founder';
const isLead = (u) => isAdmin(u) || u.role === 'manager';
const onBoard = (p) => p.active && (p.included == null ? p.role === 'employee' : p.included);
const STALE_MS = 2 * 3600 * 1000;
const CATCH_UP_MIN = 120;
const BEHIND_AT = 60; // percent of the pace

/* ---------------- shared data ---------------- */

async function base(dataDir, now) {
  const [people, allLinks, targetHistory, users, holidays, leave] = await Promise.all([
    store.listPeople(dataDir), store.listLinks(dataDir), store.targetHistory(dataDir), listUsers(dataDir), store.listHolidays(dataDir), store.listLeave(dataDir),
  ]);
  const userById = new Map(users.map((u) => [String(u.id), u]));
  const links = allLinks.filter((l) => userById.has(l.user_id));
  const parts = localParts(now, sync.zone(dataDir));
  return {
    dataDir, people, links, targetHistory, users, userById, leave,
    holidays: new Map(holidays.map((h) => [h.date, h.name])),
    byId: new Map(people.map((p) => [p.lms_id, p])),
    lmsOf: new Map(links.map((l) => [l.user_id, l.lms_id])),
    userOf: new Map(links.map((l) => [l.lms_id, userById.get(l.user_id)])),
    status: store.getStatus(dataDir),
    settings: store.getSettings(dataDir),
    today: parts.date, hm: parts.hm, weekday: parts.weekday,
  };
}

/** LMS ids of the people who report to this user, in Studio or in the LMS. */
function teamOf(b, user) {
  const own = b.lmsOf.get(String(user.id));
  const ids = new Set();
  for (const p of b.people) {
    if (p.lms_id === own) continue;
    const u = b.userOf.get(p.lms_id);
    if ((u && u.managerId && String(u.managerId) === String(user.id)) || (own && p.manager_lms_id === own)) ids.add(p.lms_id);
  }
  return ids;
}

/** Everyone whose full details this user may open. */
function scopeOf(b, user) {
  if (isAdmin(user)) return new Set(b.people.map((p) => p.lms_id));
  const ids = user.role === 'manager' ? teamOf(b, user) : new Set();
  const own = b.lmsOf.get(String(user.id));
  if (own) ids.add(own);
  return ids;
}

/** lmsId → Map(date → part of the day still worked: 0 or 0.5) */
function leaveDays(b, lmsId, from, to) {
  const out = new Map();
  for (const l of b.leave) {
    if (l.lms_id !== lmsId || l.to < from || l.from > to) continue;
    for (const d of score.eachDay(l.from > from ? l.from : from, l.to < to ? l.to : to)) out.set(d, l.half ? 0.5 : 0);
  }
  return out;
}
/** Everything the score needs to know about days; with a person, also their own days off. */
function ctxOf(b, person, period) {
  const ctx = { today: b.today, hm: b.hm, settings: b.settings, holidays: b.holidays };
  // Tips look ahead to the end of the month, so leave is read up to there.
  if (person) ctx.person = { start: person.start_date, leave: leaveDays(b, person.lms_id, period.from, score.monthEnd(period.to)) };
  return ctx;
}
const targetsFor = (b, lmsId) => (date) => score.targetsOn(b.targetHistory, store.STARTER_TARGETS, lmsId, date);
const hasActivity = (t) => t.calls + t.follow_ups_completed + t.appointments + t.proposals + t.sales > 0;

/** The dates a person may choose: what Studio holds, at most 12 months back. */
function bounds(b) {
  const { from } = sync.historyState(b.status, b.today, sync.zone(b.dataDir));
  const yearAgo = score.addDays(b.today, -365);
  return { min: from && from > yearAgo ? from : yearAgo, max: b.today };
}

/** 'month' and friends, or { from, to } chosen by a person and checked here. */
function resolvePeriod(b, period) {
  if (typeof period === 'string') return score.periodRange(period, b.today);
  const { from, to } = period;
  if (b.checked) return { key: 'custom', from, to };
  const { min, max } = bounds(b);
  const no = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
  if (from > to) no('The from-date must not be after the to-date.');
  if (to > max) no(`The to-date can be ${prettyDate(max)} at the latest.`);
  if (from < min) no(`Data is available from ${prettyDate(min)} ${min.slice(0, 4)}. Choose that day or a later one.`);
  return { key: 'custom', from, to };
}

/** Every active person with totals and score for a period. */
async function evaluateAll(dataDir, b, chosen) {
  const period = resolvePeriod(b, chosen);
  const days = new Map();
  for (const d of await store.listDays(dataDir, period.from, period.to)) {
    if (!days.has(d.lms_id)) days.set(d.lms_id, []);
    days.get(d.lms_id).push(d);
  }
  const rows = b.people.filter((p) => p.active).map((person) => {
    const mine = days.get(person.lms_id) || [];
    return { person, name: person.name, days: mine, totals: score.sumDays(mine) };
  });
  const board = rows.filter((r) => onBoard(r.person));
  const idle = !board.some((r) => hasActivity(r.totals));
  for (const r of rows) {
    const on = targetsFor(b, r.person.lms_id);
    r.on = on;
    r.period = period;
    r.targets = on(period.to);
    r.ctx = ctxOf(b, r.person, period);
    r.evaluation = score.evaluate({ totals: r.totals, targets: on, overdue: r.person.overdue, period, ctx: r.ctx, idle });
  }
  return { period, rows, idle };
}

/* ---------------- what leaves the server ---------------- */

/** Why a normal workday is not (fully) counted, or '' . Shown only to people who may open this person. */
function offReason(b, ctx, date) {
  if (!b.settings.workdays.includes(score.weekdayOf(date))) return '';
  if (b.holidays.has(date)) return b.holidays.get(date) || 'Holiday';
  if (ctx.person.start && date < ctx.person.start) return 'Before start date';
  const part = score.presence(date, ctx.person);
  return part === 1 ? '' : (part ? 'Half-day leave' : 'On leave');
}

function detail(b, r, period) {
  const { person, totals, evaluation } = r;
  const byDate = new Map(r.days.map((d) => [d.date, d]));
  return {
    id: person.lms_id, name: person.name,
    score: evaluation.score, status: evaluation.status, reason: evaluation.reason,
    parts: evaluation.parts, goals: evaluation.goals, totals,
    followUps: { pending: person.pending, dueToday: person.due_today, overdue: person.overdue },
    tips: score.tips({ evaluation, totals, person, targets: r.targets, period, ctx: r.ctx }),
    workdays: evaluation.elapsed,
    days: score.eachDay(period.from, period.to).map((date) => {
      const d = byDate.get(date);
      return {
        date, workday: score.isWorkday(date, r.ctx), off: offReason(b, r.ctx, date),
        ...Object.fromEntries(store.METRICS.map((m) => [m, d ? d[m] : 0])),
      };
    }),
    callsTarget: r.targets.calls_day,
  };
}

function freshness(b, user) {
  const s = b.status;
  const out = { lastSuccessAt: s.lastSuccessAt || null, problem: !!s.error };
  if (isAdmin(user)) { out.error = s.error || ''; out.category = s.errorCategory || ''; out.pipelineError = s.pipelineError || ''; }
  return out;
}

/** Percentages of the two steps the LMS has: call to appointment, and lead to won sale. */
const conversionOf = (t) => ({ calls: score.conversion(t.appointments, t.calls_connected), leads: score.conversion(t.sales, t.leads) });

/** Leads and open proposals of these people. Null until the first copy has arrived. */
async function pipelineOf(dataDir, b, ids, user) {
  if (!b.status.pipelineAt) return null;
  const common = await salesModelStore.listSnapshot(dataDir);
  const data = common ? {
    leads: common.leads.map((lead) => ({
      id: String(lead.source_id), owner: String(lead.owner_source_id || ''), stage: String(lead.stage || ''),
      lost: lead.lost === true, created: lead.created_on || '', updated: lead.updated_on || '',
    })),
    deals: common.opportunities.map((deal) => ({
      id: String(deal.source_id), lead_id: String(deal.lead_source_id || ''), owner: String(deal.owner_source_id || ''),
      stage: String(deal.stage || ''), status: String(deal.status || 'open'),
      value: deal.amount == null ? null : Number(deal.amount),
      company: ['open', 'hold'].includes(String(deal.status || '').toLowerCase()) ? String(deal.customer_name || '') : '',
      sent: deal.sent_on || '', created: deal.opened_on || '', updated: deal.updated_on || '',
    })),
  } : await store.listPipeline(dataDir);
  return {
    // Open proposals nobody on the leaderboard owns would otherwise just be missing.
    others: isAdmin(user) ? data.deals.filter((d) => !ids.has(d.owner) && pipeline.dealStage(d)).length : 0,
    updatedAt: b.status.pipelineAt, stale: !!b.status.pipelineError,
    ...pipeline.summary({ ...data, ids, chances: store.getChances(dataDir), today: b.today, nameOf: (id) => (b.byId.get(id) || {}).name || '' }),
  };
}

/**
 * The current month for the top of the page: health score, sales against target and, for
 * managers and admins, one row per person. Employees get only themselves. Null = nobody to show.
 */
function monthOf(b, user, { rows, idle }, ids) {
  const list = rows.filter((r) => ids.has(r.person.lms_id));
  if (!list.length) return null;
  const own = !isLead(user);
  const sales = list.map((r) => score.salesMonth({ ctx: r.ctx, days: r.days, targetOn: (d) => r.on(d).sales_value_month }));
  const company = score.salesMonth({ ctx: ctxOf(b), days: [], targetOn: () => 0 }); // the company's workdays, for a team
  const add = (key) => sum(sales, (s) => s[key]);
  const total = { target: add('target'), due: add('due'), before: add('before'), today: add('today'), ...(({ left, passed, working }) => ({ left, passed, working }))(own ? sales[0] : company) };
  const scored = list.map((r) => r.evaluation).filter((e) => e.score != null);
  const mean = (values) => { const v = values.filter((x) => x != null); return v.length ? Math.round(sum(v, (x) => x) / v.length) : null; };
  const health = mean(scored.map((e) => e.score));
  let done = 0; let plan = 0;
  const wonOn = new Map();
  for (const r of list) for (const d of r.days) wonOn.set(d.date, (wonOn.get(d.date) || 0) + d.sales_value);
  return {
    today: b.today, own,
    score: health, status: score.statusOf(health), reason: health == null ? (idle ? 'idle' : list[0].evaluation.reason) : '', scored: scored.length, people: list.length,
    parts: score.PARTS.map((p) => ({ key: p.key, label: p.label, weight: p.weight, score: mean(scored.map((e) => e.parts.find((x) => x.key === p.key).score)) })),
    sales: score.salesProgress(total), salesCount: sum(list, (r) => r.totals.sales), noTarget: sales.filter((s) => !s.target).length,
    conversion: conversionOf(score.sumDays(list.flatMap((r) => r.days))),
    days: sales[0].plan.map(({ date }, i) => {
      plan += sum(sales, (s) => s.plan[i].share);
      done += wonOn.get(date) || 0;
      return { date, plan: Math.round(plan), done: date <= b.today ? done : null };
    }),
    team: own ? [] : list.map((r, i) => ({ id: r.person.lms_id, name: r.person.name, ...score.salesProgress(sales[i]), conversion: conversionOf(r.totals) }))
      .sort((x, y) => (x.percent == null) - (y.percent == null) || y.percent - x.percent || y.achieved - x.achieved || x.name.localeCompare(y.name)),
  };
}

/** The top of the page for this viewer: this month and, once copied, leads and proposals. */
async function monthView(dataDir, b, user, current) {
  const own = b.lmsOf.get(String(user.id)) || null;
  const ids = isLead(user) ? reportTeam(b, user) : new Set([own]);
  const month = monthOf(b, user, current || await evaluateAll(dataDir, b, 'month'), ids);
  const deals = month ? await pipelineOf(dataDir, b, ids, user) : null;
  if (deals) Object.assign(month.sales, { forecast: Math.round(month.sales.achieved + deals.expected), expected: Math.round(deals.expected) });
  const revenue = month ? await revenueOf(dataDir, b, ids, month) : null;
  if (month) month.sales.probability = revenue.probability;
  return { month, pipeline: deals, revenue: isLead(user) ? revenue : null, ids, own };
}

/* ---------------- revenue per month and the chance to reach the target ---------------- */
const PROBABILITY_MONTHS = 6; // full past months with sales before the chance is shown

/**
 * Won sales per month for these people, from the daily copy (up to 12 months, this one
 * included), and the chance to reach this month's target: for each full past month, what was
 * won after the same workday is added to this month's result. Months the Studio has only part
 * of are left out, so they don't look like bad months.
 */
async function revenueOf(dataDir, b, ids, month) {
  const { min } = bounds(b);
  const thisMonth = score.monthStart(b.today);
  let from = score.monthStart(min) === min ? min : score.addDays(score.monthEnd(min), 1);
  const yearStart = score.monthStart(score.addDays(thisMonth, -320)); // 11 months back
  if (from < yearStart) from = yearStart;
  const per = new Map();
  for (const d of from < thisMonth ? await store.listDays(dataDir, from, score.addDays(thisMonth, -1)) : []) {
    if (!ids.has(d.lms_id)) continue;
    const key = d.date.slice(0, 7);
    const m = per.get(key) || { won: 0, sales: 0, days: [] };
    m.won += Number(d.sales_value) || 0;
    m.sales += Number(d.sales) || 0;
    m.days.push(d);
    per.set(key, m);
  }
  const past = [];
  for (let m = from; m < thisMonth; m = score.addDays(score.monthEnd(m), 1)) {
    const x = per.get(m.slice(0, 7)) || { won: 0, sales: 0, days: [] };
    past.push({ month: m.slice(0, 7), ...x });
  }
  // Months before the team first sold anything in the LMS say nothing about the team.
  const firstSale = past.findIndex((m) => m.won > 0);
  const sample = firstSale < 0 ? [] : past.slice(firstSale);
  const s = month.sales;
  const out = {
    months: [
      ...past.map((m) => ({ month: m.month, won: Math.round(m.won), sales: m.sales })),
      {
        month: thisMonth.slice(0, 7), won: s.achieved, current: true,
        sales: month.salesCount,
        expected: s.forecast != null ? s.expected : null,
      },
    ],
    probability: null,
    withSales: sample.filter((m) => m.won > 0).length, needs: PROBABILITY_MONTHS,
  };
  const now = out.months[out.months.length - 1];
  now.average = now.sales ? Math.round(now.won / now.sales) : null;
  const last = past.length ? out.months[out.months.length - 2] : null;
  const end = s.forecast != null ? s.forecast : null;
  out.change = last && last.won > 0 && end != null ? Math.round(((end - last.won) / last.won) * 100) : null;
  out.lastMonth = last ? last.month : null;
  if (s.target > 0 && out.withSales >= PROBABILITY_MONTHS) {
    const ctx = ctxOf(b);
    const passed = score.eachDay(thisMonth, b.today).filter((d) => score.isWorkday(d, ctx)).length;
    let reached = 0;
    for (const m of sample) {
      const work = score.eachDay(`${m.month}-01`, score.monthEnd(`${m.month}-01`)).filter((d) => score.isWorkday(d, ctx));
      const cut = passed ? work[passed - 1] : null; // past this workday counts as "still to come"
      const after = cut === undefined ? 0 : sum(m.days.filter((d) => !cut || d.date > cut), (d) => Number(d.sales_value) || 0);
      if (s.achieved + after >= s.target) reached += 1;
    }
    out.probability = { percent: Math.round((reached / sample.length) * 100), reached, of: sample.length };
  }
  return out;
}

/* ---------------- AI Sales Advisor ---------------- */
let advisorLlm = () => require('../services/ai/router').createRouterFromEnv(process.env).active;
const setAdvisorLlm = (fn) => { advisorLlm = fn; };
const writing = new Map(); // user id → the tips being written now
const REFRESH_MS = 60 * 1000;

/** What the page receives: real names back in, and who a task would go to. */
function adviceOut(a) {
  return a && { date: a.date, at: a.at, tips: a.tips.map((t) => ({ id: t.id, priority: t.priority, title: t.title, text: t.text, due: t.due, ai: t.ai, assignee: t.assigneeName || null, canTask: !!t.assignee, taskId: t.taskId || null })) };
}

async function writeAdvice(dataDir, user, now) {
  const b = await base(dataDir, now);
  const v = await monthView(dataDir, b, user, null);
  if (!v.month) return { date: b.today, at: now, tips: [] };
  const people = [...v.ids].map((id) => b.byId.get(id)).filter(Boolean).map((p) => ({ id: p.lms_id, name: p.name, overdue: p.overdue }));
  const { tips, names } = advisor.rules({ month: v.month, pipeline: v.pipeline, people, own: v.month.own, viewer: v.own || '', ctx: ctxOf(b), currency: b.status.currency || 'INR' });
  let llm = null;
  try { llm = advisorLlm(); } catch { /* no AI configured: plain sentences */ }
  const old = store.getAdvice(dataDir, user.id, b.today);
  const done = new Map(((old && old.tips) || []).filter((t) => t.taskId).map((t) => [t.id, t.taskId]));
  const written = (await advisor.reword(tips, { llm })).map((t) => {
    // Someone without a Studio account cannot get a task; then the viewer follows it up.
    const to = (t.owner && b.userOf.get(t.owner)) || user;
    return {
      id: t.id, priority: t.priority, due: t.due, ai: t.ai,
      title: advisor.named(t.title, names), text: advisor.named(t.text, names),
      assignee: to ? String(to.id) : null, assigneeName: to ? (String(to.id) === String(user.id) ? 'You' : to.name || to.email) : null,
      taskId: done.get(t.id) || null,
    };
  });
  const advice = { date: b.today, at: now, tips: written };
  store.saveAdvice(dataDir, user.id, advice);
  return advice;
}

/** Today's tips; written on the first visit of the day, or again on refresh. */
async function advice(dataDir, user, { refresh = false, now = Date.now() } = {}) {
  const today = localParts(now, sync.zone(dataDir)).date;
  const kept = store.getAdvice(dataDir, user.id, today);
  const key = String(user.id);
  if (kept && (!refresh || now - kept.at < REFRESH_MS)) return adviceOut(kept);
  if (!writing.has(key)) writing.set(key, writeAdvice(dataDir, user, now).finally(() => writing.delete(key)));
  return adviceOut(await writing.get(key));
}

/** A task from one of today's tips. The same tip never makes a second task. */
async function adviceTask(dataDir, user, tipId, now = Date.now()) {
  const today = localParts(now, sync.zone(dataDir)).date;
  const key = String(user.id);
  while (writing.has(key)) await writing.get(key).catch(() => null);
  const kept = store.getAdvice(dataDir, user.id, today);
  const tip = kept && kept.tips.find((t) => t.id === tipId);
  if (!tip) return { status: 404, error: 'This tip is no longer there. Refresh the advisor.' };
  if (!tip.assignee) return { status: 409, error: 'This person has no Studio account, so a task cannot be given to them.' };
  if (!tip.taskId) {
    const task = await require('../tasks/store').createTask(dataDir, {
      title: tip.title.slice(0, 200), description: `${tip.text}\n\nFrom the Aculyze AI Sales Advisor in Sales Health.`,
      assignedTo: { type: 'human', id: tip.assignee }, assignedBy: { type: 'human', id: String(user.id) },
      priority: tip.priority === 'high' ? 'high' : 'medium', dueDate: Date.parse(`${tip.due}T12:00:00Z`),
    });
    tip.taskId = task.id;
    store.saveAdvice(dataDir, user.id, kept);
  }
  return { ok: true, advice: adviceOut(kept) };
}

async function overview(dataDir, user, periodKey, now = Date.now()) {
  const b = await base(dataDir, now);
  const { period, rows, idle } = await evaluateAll(dataDir, b, periodKey);
  const own = b.lmsOf.get(String(user.id)) || null;
  const scope = scopeOf(b, user);
  const last = await store.lastCallDate(dataDir);
  const mine = rows.find((r) => r.person.lms_id === own);
  const out = {
    period, bounds: bounds(b), currency: b.status.currency || 'INR',
    freshness: freshness(b, user),
    hasData: b.people.length > 0,
    linked: !!mine,
    can: { admin: isAdmin(user), lead: isLead(user) },
    // A manager or admin who doesn't sell has no personal score to show.
    me: mine && (onBoard(mine.person) || !isLead(user)) ? detail(b, mine, period) : null,
    idle, month: null, pipeline: null, revenue: null,
    noCallsSince: b.people.length && (!last || last < score.addDays(b.today, -6)) ? { last } : null,
    leaderboard: [], team: [],
  };
  if (!mine && !isLead(user)) return out; // not linked yet: no colleagues' numbers

  ({ month: out.month, pipeline: out.pipeline, revenue: out.revenue } = await monthView(dataDir, b, user, period.key === 'month' ? { rows, idle } : null));

  const ranked = score.rank(rows.filter((r) => onBoard(r.person)),
    (r) => (period.key === 'today' ? (idle ? null : r.totals.calls) : r.evaluation.score));
  out.leaderboard = ranked.map((r) => ({
    id: scope.has(r.person.lms_id) ? r.person.lms_id : null, // only people you may open carry an id
    you: r.person.lms_id === own,
    rank: r.rank, name: r.person.name, score: r.evaluation.score, calls: r.totals.calls, appointments: r.totals.appointments,
  }));
  if (isLead(user)) {
    out.team = ranked.filter((r) => scope.has(r.person.lms_id) && r.person.lms_id !== own).map((r) => ({
      id: r.person.lms_id, name: r.person.name, score: r.evaluation.score, status: r.evaluation.status,
      calls: r.totals.calls, connected: r.totals.calls_connected, appointments: r.totals.appointments,
      proposals: r.totals.proposals, salesValue: r.totals.sales_value, overdue: r.person.overdue,
    }));
  }
  return out;
}

/** Null when the person does not exist or is outside the viewer's scope. */
async function person(dataDir, user, lmsId, periodKey, now = Date.now()) {
  const b = await base(dataDir, now);
  if (!scopeOf(b, user).has(String(lmsId))) return null;
  const { period, rows } = await evaluateAll(dataDir, b, periodKey);
  const r = rows.find((x) => x.person.lms_id === String(lmsId));
  return r ? { period, currency: b.status.currency || 'INR', person: detail(b, r, period) } : null;
}

/* ---------------- date reports ---------------- */

const goalOf = (e, key) => e.goals.find((g) => g.key === key);
const round1 = (n) => Math.round(n * 10) / 10;
/** Change in percent; from 0 there is no percentage, only the two numbers. */
const changeOf = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);
const followUps = (t) => ({ completed: t.follow_ups_completed, onTime: t.follow_ups_on_time, percent: t.follow_ups_completed ? Math.round((t.follow_ups_on_time / t.follow_ups_completed) * 100) : null });

/** The chosen period and, when Studio holds it, the same number of days before. */
async function withPrevious(dataDir, b, chosen) {
  const current = await evaluateAll(dataDir, b, chosen);
  const range = score.previousRange(current.period.from, current.period.to);
  const held = sync.historyState(b.status, b.today, sync.zone(dataDir)).from;
  if (!held || range.from < held) return { ...current, previous: null };
  const before = await evaluateAll(dataDir, { ...b, checked: true }, range);
  return { ...current, previous: { ...range, rows: new Map(before.rows.map((r) => [r.person.lms_id, r])), idle: before.idle } };
}

/** Points up or down. Overdue-now is left out of both sides: the earlier period has no such number. */
function scoreChange(r, old) {
  if (!old || r.evaluation.score == null || old.evaluation.score == null) return null;
  const plain = (x, period) => score.evaluate({ totals: x.totals, targets: x.on, period, ctx: x.ctx }).score;
  const a = plain(r, r.period); const c = plain(old, old.period);
  return a == null || c == null ? null : a - c;
}

const canReport = (b, user) => {
  const scope = scopeOf(b, user);
  const own = b.lmsOf.get(String(user.id));
  return b.people.filter((p) => p.active && scope.has(p.lms_id) && (onBoard(p) || (p.lms_id === own && !isLead(user))));
};

/** The same numbers by day, week or month, depending on the length. */
function breakdownOf(b, r, period) {
  const split = score.buckets(period.from, period.to);
  return {
    unit: split.unit,
    rows: split.rows.map((x) => {
      const totals = score.sumDays(r.days.filter((d) => d.date >= x.from && d.date <= x.to));
      const part = score.evaluate({ totals, targets: r.on, period: { key: 'custom', ...x }, ctx: r.ctx });
      return {
        ...x, workdays: part.elapsed, off: split.unit === 'day' ? offReason(b, r.ctx, x.from) : '',
        goals: part.goals.map((g) => ({ key: g.key, money: g.money, ideal: g.expected, actual: g.actual, percent: g.percent })),
        followUps: followUps(totals),
      };
    }).filter((x) => split.unit !== 'day' || x.workdays || x.off || x.goals.some((g) => g.actual) || x.followUps.completed),
  };
}

/** lmsId 'me' = yourself, or the first person you may open. Null = not found or not allowed. */
async function personReport(dataDir, user, lmsId, chosen, now = Date.now()) {
  const b = await base(dataDir, now);
  const people = canReport(b, user);
  const own = b.lmsOf.get(String(user.id));
  const id = lmsId === 'me' ? ((people.find((p) => p.lms_id === own) || people[0] || {}).lms_id) : String(lmsId);
  const head = { bounds: bounds(b), period: resolvePeriod(b, chosen), currency: b.status.currency || 'INR', people: people.map((p) => ({ id: p.lms_id, name: p.name })) };
  if (!id) return { ...head, report: null };
  if (!scopeOf(b, user).has(id)) return null;

  const { period, rows, previous } = await withPrevious(dataDir, b, chosen);
  const r = rows.find((x) => x.person.lms_id === id);
  if (!r) return null;
  const old = previous && previous.rows.get(id);
  const e = r.evaluation;
  return {
    ...head, period,
    previous: previous ? { from: previous.from, to: previous.to } : null,
    report: {
      id, name: r.person.name, own: id === own,
      score: e.score, status: e.status, reason: e.reason, parts: e.parts, scoreChange: scoreChange(r, old),
      workdays: e.elapsed,
      daysOff: score.eachDay(period.from, period.to).filter((d) => d <= b.today).map((date) => ({ date, reason: offReason(b, r.ctx, date) })).filter((d) => d.reason && d.reason !== 'Before start date'),
      startDate: r.person.start_date && r.person.start_date > period.from ? r.person.start_date : null,
      overdue: period.to < b.today ? null : r.person.overdue,
      goals: e.goals.map((g) => {
        const before = old ? goalOf(old.evaluation, g.key).actual : null;
        return { ...g, gap: g.expected > 0 ? round1(g.actual - g.expected) : null, before, change: before == null ? null : changeOf(g.actual, before) };
      }),
      followUps: { ...followUps(r.totals), before: old ? followUps(old.totals) : null },
      breakdown: breakdownOf(b, r, period),
    },
  };
}

const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
const DAY_OVER = '23:59'; // the daily email always measures against the full day

/** Whose numbers are in a team report. Managers: their team. Admins: everyone on the leaderboard. */
function reportTeam(b, user) {
  const own = b.lmsOf.get(String(user.id));
  return new Set(canReport(b, user).filter((p) => isAdmin(user) || p.lms_id !== own).map((p) => p.lms_id));
}

function teamTotals(team) {
  return score.GOALS.map((g) => {
    // People without a target for this number would distort the percentage.
    const measured = team.filter((r) => goalOf(r.evaluation, g.key).expected > 0);
    const ideal = sum(measured, (r) => goalOf(r.evaluation, g.key).expected);
    return {
      key: g.key, label: g.label, money: !!g.money, ideal: round1(ideal), actual: sum(team, (r) => goalOf(r.evaluation, g.key).actual),
      percent: ideal > 0 ? Math.round((sum(measured, (r) => goalOf(r.evaluation, g.key).actual) / ideal) * 100) : null,
    };
  });
}

/**
 * One day for the daily email. The score is the month up to that day: a single
 * day says little about appointments and proposals, which have monthly targets.
 */
async function dailyReport(dataDir, user, date, now = Date.now()) {
  const b = await base(dataDir, now);
  b.hm = DAY_OVER;
  const ids = reportTeam(b, user);
  const { rows } = await evaluateAll(dataDir, b, { from: date, to: date });
  const month = await evaluateAll(dataDir, { ...b, checked: true }, { from: `${date.slice(0, 8)}01`, to: date });
  const monthOf = new Map(month.rows.map((r) => [r.person.lms_id, r.evaluation]));
  const team = rows.filter((r) => ids.has(r.person.lms_id));
  const isToday = date === b.today;
  const people = team.map((r) => {
    const calls = goalOf(r.evaluation, 'calls');
    const m = monthOf.get(r.person.lms_id);
    return {
      name: r.person.name, off: offReason(b, r.ctx, date), away: score.presence(date, r.ctx.person) === 0 || !!(r.person.start_date && date < r.person.start_date),
      calls: r.totals.calls, callsTarget: round1(calls.expected || 0), callsPercent: calls.percent,
      connected: r.totals.calls_connected, appointments: r.totals.appointments, proposals: r.totals.proposals, salesValue: r.totals.sales_value,
      overdue: isToday ? r.person.overdue : null, // the LMS only tells what is overdue now
      score: m.score, status: m.status,
    };
  }).sort((x, y) => x.away - y.away || y.calls - x.calls || x.name.localeCompare(y.name));
  const { lastSuccessAt } = b.status;
  return {
    date, isToday, currency: b.status.currency || 'INR', timeZone: sync.zone(dataDir),
    dayOff: dayOffOn(b, date), idle: !team.some((r) => hasActivity(r.totals)),
    total: teamTotals(team), people, behindAt: BEHIND_AT,
    lastSuccessAt: lastSuccessAt || null, stale: isToday && (!lastSuccessAt || now - lastSuccessAt > STALE_MS),
  };
}

const leadById = async (dataDir, id) => (await listUsers(dataDir)).find((u) => String(u.id) === String(id) && isLead(u)) || null;
const whoOf = (user) => (isAdmin(user) ? 'Everyone' : 'Your team');

/** The email one receiver gets: { date, dayOff, subject, html, text }. Extra addresses get an admin's report. */
async function dailyEmail(dataDir, user, date, { link, now = Date.now() }) {
  const data = await dailyReport(dataDir, user, date, now);
  return { date, dayOff: data.dayOff, ...reportEmail(data, { who: whoOf(user), link }) };
}

/** The Excel file attached to it. */
async function dailyExcel(dataDir, user, date, now = Date.now()) {
  const { file } = await overallExcel(dataDir, user, { from: date, to: date }, now, { wholeDay: true });
  return { name: `sales-report_${date}.xlsx`, file };
}

/** Why no daily email goes out on this date, or ''. */
function dayOffOn(b, date) {
  if (b.holidays.has(date)) return b.holidays.get(date) || 'Holiday';
  return b.settings.workdays.includes(score.weekdayOf(date)) ? '' : 'Not a workday';
}

const dayOff = async (dataDir, date) => dayOffOn(await base(dataDir, Date.now()), date);

/** Managers and admins, with how many people are in their report, or why they get none. */
async function reportReceivers(dataDir, now = Date.now()) {
  const b = await base(dataDir, now);
  return {
    today: b.today, min: bounds(b).min, dayOff: dayOffOn(b, b.today), timeZone: sync.zone(dataDir), anyone: b.people.some((p) => p.active && onBoard(p)),
    list: b.users.filter(isLead).map((u) => {
      const people = reportTeam(b, u).size;
      const lmsId = b.lmsOf.get(String(u.id));
      let skip = '';
      if (u.pages && u.pages.health === false) skip = 'May not open Sales Health';
      else if (!u.email) skip = 'Has no email address';
      else if (!people) skip = isAdmin(u) ? 'Nobody is on the leaderboard' : 'Nobody reports to them';
      else if (lmsId && leaveDays(b, lmsId, b.today, b.today).get(b.today) === 0) skip = 'On leave today';
      return { id: String(u.id), name: u.name || u.email, email: u.email || '', role: u.role, everyone: isAdmin(u), people, skip };
    }),
  };
}

/** Managers: their team. Admins: everyone on the leaderboard. */
async function overallReport(dataDir, user, chosen, now = Date.now(), { breakdown = false, wholeDay = false } = {}) {
  const b = await base(dataDir, now);
  if (wholeDay) b.hm = DAY_OVER;
  const ids = reportTeam(b, user);
  const { period, rows, previous } = await withPrevious(dataDir, b, chosen);
  const team = rows.filter((r) => ids.has(r.person.lms_id));
  const past = previous ? team.map((r) => previous.rows.get(r.person.lms_id)).filter(Boolean) : null;
  return {
    period, bounds: bounds(b), currency: b.status.currency || 'INR',
    previous: previous ? { from: previous.from, to: previous.to } : null,
    total: teamTotals(team).map((g) => {
      const before = past ? sum(past, (r) => goalOf(r.evaluation, g.key).actual) : null;
      return { ...g, before, change: before == null ? null : changeOf(g.actual, before) };
    }),
    conversion: conversionOf(score.sumDays(team.flatMap((r) => r.days))),
    rows: team.map((r) => ({
      id: r.person.lms_id, name: r.person.name, workdays: r.evaluation.elapsed,
      score: r.evaluation.score, status: r.evaluation.status, reason: r.evaluation.reason,
      scoreChange: scoreChange(r, previous && previous.rows.get(r.person.lms_id)),
      goals: r.evaluation.goals.map((g) => ({ key: g.key, money: g.money, ideal: g.expected, actual: g.actual, percent: g.percent })),
      followUps: followUps(r.totals), conversion: conversionOf(r.totals),
      ...(breakdown ? { breakdown: breakdownOf(b, r, period) } : {}),
    })),
  };
}

/** The overall report as an Excel file: the same people and numbers as on the page. */
async function overallExcel(dataDir, user, chosen, now = Date.now(), { wholeDay = false } = {}) {
  const data = await overallReport(dataDir, user, chosen, now, { breakdown: true, wholeDay });
  const { lastSuccessAt } = store.getStatus(dataDir);
  const timeZone = sync.zone(dataDir);
  const updated = lastSuccessAt ? `${new Date(lastSuccessAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone })} (${timeZone})` : 'not yet';
  return {
    name: `sales-health_${data.period.from}_to_${data.period.to}.xlsx`,
    file: await overallWorkbook({ ...data, updated, who: whoOf(user), today: !wholeDay && data.period.to === data.bounds.max }),
  };
}

/* ---------------- targets and admin ---------------- */

async function targets(dataDir, user) {
  const b = await base(dataDir, Date.now());
  const own = b.lmsOf.get(String(user.id));
  const scope = scopeOf(b, user);
  const current = (list) => (list || []).filter((t) => t.from <= b.today).pop();
  const def = current(b.targetHistory.default);
  return {
    default: { ...Object.fromEntries(store.TARGET_KEYS.map((k) => [k, def && def[k] != null ? def[k] : store.STARTER_TARGETS[k]])), starter: !def },
    chances: pipeline.DEAL_STAGES.map(([key, label]) => ({ key, label, percent: store.getChances(dataDir)[key] })),
    currency: b.status.currency || 'INR',
    people: b.people.filter((p) => onBoard(p) && scope.has(p.lms_id) && (isAdmin(user) || p.lms_id !== own)).map((p) => {
      const t = current(b.targetHistory.byPerson.get(p.lms_id));
      return { id: p.lms_id, name: p.name, ...Object.fromEntries(store.TARGET_KEYS.map((k) => [k, t ? t[k] : null])) };
    }),
  };
}

/** In force from today; earlier days keep the target they had. */
async function saveTargets(dataDir, user, key, values) {
  await store.setTarget(dataDir, key, values, user.id, localParts(Date.now(), sync.zone(dataDir)).date);
  return targets(dataDir, user);
}

/** Managers set targets for their team, not for themselves. */
async function mayTarget(dataDir, user, key) {
  if (isAdmin(user)) return key === 'default' || (await store.listPeople(dataDir)).some((p) => p.lms_id === key);
  if (user.role !== 'manager' || key === 'default') return false;
  return teamOf(await base(dataDir, Date.now()), user).has(key);
}

/* ---------------- holidays and leave ---------------- */

/** For managers and admins: the holiday list, and leave of the people they manage. */
async function calendar(dataDir, user) {
  const b = await base(dataDir, Date.now());
  const own = b.lmsOf.get(String(user.id));
  const scope = scopeOf(b, user);
  const mine = b.people.filter((p) => p.active && scope.has(p.lms_id) && (isAdmin(user) || p.lms_id !== own));
  const name = new Map(mine.map((p) => [p.lms_id, p.name]));
  return {
    today: b.today,
    holidays: [...b.holidays].map(([date, n]) => ({ date, name: n })),
    people: mine.map((p) => ({ id: p.lms_id, name: p.name })),
    leave: b.leave.filter((l) => name.has(l.lms_id)).map((l) => ({ id: l.id, personId: l.lms_id, name: name.get(l.lms_id), from: l.from, to: l.to, half: l.half })),
  };
}

async function addLeave(dataDir, user, { personId, from, to, half }) {
  if (personId === 'default' || !(await mayTarget(dataDir, user, personId))) return { status: 403, error: 'You can add leave only for people in your team.' };
  const clash = (await store.listLeave(dataDir)).find((l) => l.lms_id === personId && l.from <= to && l.to >= from);
  if (clash) return { status: 409, error: `This person already has leave from ${prettyDate(clash.from)} to ${prettyDate(clash.to)}.` };
  await store.addLeave(dataDir, { lmsId: personId, from, to, half }, user.id);
  return { ok: true };
}

async function removeLeave(dataDir, user, id) {
  const l = (await store.listLeave(dataDir)).find((x) => x.id === id);
  if (!l || !(await mayTarget(dataDir, user, l.lms_id))) return { status: 404, error: 'That leave entry was not found.' };
  await store.removeLeave(dataDir, id);
  return { ok: true };
}

async function adminPeople(dataDir) {
  const b = await base(dataDir, Date.now());
  const free = b.people.filter((p) => p.active && !b.userOf.has(p.lms_id));
  return {
    status: { ...b.status, timezone: sync.zone(dataDir), history: sync.historyState(b.status, b.today, sync.zone(dataDir)) },
    settings: b.settings,
    people: b.people.filter((p) => p.active).map((p) => ({ id: p.lms_id, name: p.name, email: p.email, role: p.role, onBoard: onBoard(p), startDate: p.start_date })),
    users: b.users.map((u) => {
      const linked = b.lmsOf.get(String(u.id)) || null;
      const email = String(u.email || '').toLowerCase();
      const match = !linked && email ? free.find((p) => p.email && p.email === email) : null;
      return { id: String(u.id), name: u.name || u.email, email: u.email, role: u.role || 'employee', linkedTo: linked, suggestion: match ? match.lms_id : null };
    }),
  };
}

async function link(dataDir, admin, userId, lmsId) {
  const b = await base(dataDir, Date.now());
  if (!b.userById.has(String(userId))) return { status: 404, error: 'That Studio user does not exist.' };
  if (lmsId == null || lmsId === '') { await store.removeLink(dataDir, userId); return { ok: true }; }
  const p = b.byId.get(String(lmsId));
  if (!p || !p.active) return { status: 404, error: 'That LMS person does not exist.' };
  // A link left behind by a deleted Studio user must not block a new one.
  for (const l of await store.listLinks(dataDir)) if (l.lms_id === p.lms_id && !b.userById.has(l.user_id)) await store.removeLink(dataDir, l.user_id);
  if (!(await store.setLink(dataDir, userId, p.lms_id, admin.id))) return { status: 409, error: `${p.name} is already linked to another user.` };
  return { ok: true };
}

/* ---------------- alerts ---------------- */

async function post(agent, dataDir, userId, body) {
  try {
    return await sendMessage(dataDir, {
      from: agent.id, fromName: agent.name, to: `usr-${userId}`, toName: '',
      peerRole: agent.designation || 'Executive Agent', body: body.slice(0, 3800), generated: true,
    });
  } catch (err) {
    console.warn(`[sales-health] alert failed: ${err.message}`);
    return null;
  }
}

/** A message from the Executive Agent in someone's Inbox. False when it did not arrive. */
async function postToUser(dataDir, userId, body) {
  const agent = await executiveAgent(dataDir);
  return !!(agent && await post(agent, dataDir, userId, body));
}

const inWindow = (hm, at) => { const d = score.minutes(hm) - score.minutes(at); return d >= 0 && d < CATCH_UP_MIN; };
const fmtNum = (n) => Number(n).toLocaleString('en-IN');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const OPEN_TASK = ['todo', 'in_progress', 'pending', 'under_review'];

/**
 * One person's numbers for today: the morning plan, the team plan and the My day card.
 * r: their row of evaluateAll(..., 'today'); m: their row of evaluateAll(..., 'month').
 */
function todayNumbers(b, r, m) {
  const month = m ? score.salesProgress(score.salesMonth({ ctx: m.ctx, days: m.days, targetOn: (d) => m.on(d).sales_value_month })) : null;
  const calls = r.evaluation.goals.find((g) => g.key === 'calls');
  return {
    name: r.person.name,
    callTarget: calls && calls.target ? Math.round(calls.target * score.presence(b.today, r.ctx.person)) : null,
    callsDone: r.totals.calls,
    overdue: r.person.overdue, dueToday: r.person.due_today, pending: r.person.pending,
    month: month && month.target > 0 ? month : null,
    // Below 80% of what was expected by today, as on the Sales Health page.
    behind: !!(month && month.target > 0 && month.status && month.status !== 'on_track'),
  };
}

/**
 * The "Today's sales" card on Tasks › My day (morning plan stage 4): the caller's own numbers
 * only, never anyone else's. { linked: false } when this account has no LMS record.
 */
async function myToday(dataDir, user, now = Date.now()) {
  const b = await base(dataDir, now);
  const own = b.lmsOf.get(String(user.id));
  const person = own && b.byId.get(own);
  if (!person || !person.active) return { linked: false };
  const currency = b.status.currency || 'INR';
  const pick = async (period) => (await evaluateAll(dataDir, b, period)).rows.find((x) => x.person.lms_id === own);
  const r = await pick('today');
  const n = todayNumbers(b, r, await pick('month'));
  const off = b.holidays.has(b.today) || !b.settings.workdays.includes(b.weekday) || leaveDays(b, own, b.today, b.today).get(b.today) === 0;
  const last = b.status.lastSuccessAt || 0;
  const m = n.month;
  return {
    linked: true, date: b.today, dayOff: off,
    calls: { done: n.callsDone, target: off ? null : n.callTarget },
    followUps: { overdue: n.overdue, dueToday: n.dueToday, pending: n.pending },
    month: m ? {
      percent: m.percent, duePercent: m.duePercent, reached: !(m.gap > 0),
      done: advisor.money(m.achieved, currency), target: advisor.money(m.target, currency),
      left: m.gap > 0 ? advisor.money(m.gap, currency) : null, perDay: m.dayTarget ? advisor.money(m.dayTarget, currency) : null,
    } : null,
    updatedAt: last || null, stale: !last || now - last > STALE_MS,
  };
}

/** "Maya Iyer's team" for an LMS person: their Studio manager first, else their LMS manager. */
function managerName(b, person) {
  const u = b.userOf.get(person.lms_id);
  const boss = u && u.managerId ? b.userById.get(String(u.managerId)) : null;
  if (boss) return boss.name || boss.email;
  const lmsBoss = person.manager_lms_id ? b.byId.get(String(person.manager_lms_id)) : null;
  return lmsBoss ? lmsBoss.name : '';
}
/** Whole-company team plan: one group per manager, people without a manager last. */
function groupByManager(team) {
  const groups = new Map();
  for (const p of team) {
    const key = p.managerOf || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  return [...groups.entries()]
    .sort(([a], [z]) => (a === '') - (z === '') || a.localeCompare(z))
    .map(([name, people]) => ({ name: name ? `${name}'s team` : 'No manager', people }));
}
/**
 * A person's own open tasks due today and late (due before today), by the company's calendar.
 * Null when tasks can't be read: the plan then goes out without its tasks line.
 */
async function taskCounts(dataDir, userId, today, tz) {
  try {
    const { listTasks } = require('../tasks/store');
    const id = String(userId);
    const mine = (await listTasks(dataDir, { assignedTo: id, limit: 1000 }))
      .filter((t) => t.assigned_to_type === 'human' && String(t.assigned_to_id) === id && OPEN_TASK.includes(t.status) && t.due_date);
    const dayOf = (ms) => localParts(Number(ms), tz).date;
    return {
      dueToday: mine.filter((t) => dayOf(t.due_date) === today).length,
      late: mine.filter((t) => dayOf(t.due_date) < today).length,
    };
  } catch (err) {
    console.warn(`[sales-health] morning plan: tasks not read: ${err.message}`);
    return null;
  }
}

/** Runs every minute; each alert goes to each person at most once a day. */
async function runAlerts(dataDir, now = Date.now()) {
  const settings = store.getSettings(dataDir);
  const { hm, weekday } = localParts(now, sync.zone(dataDir));
  const due = Object.keys(settings.alerts).filter((k) => settings.alerts[k].on && inWindow(hm, settings.alerts[k].time));
  if (!due.length || !settings.workdays.includes(weekday)) return [];
  const { lastSuccessAt } = store.getStatus(dataDir);
  if (!lastSuccessAt || now - lastSuccessAt > STALE_MS) return []; // never nag from old numbers

  const b = await base(dataDir, now);
  if (b.holidays.has(b.today)) return [];
  const { rows } = await evaluateAll(dataDir, b, 'today');
  const away = (lmsId) => leaveDays(b, lmsId, b.today, b.today).get(b.today) === 0;
  const board = rows.filter((r) => onBoard(r.person));
  const last = await store.lastCallDate(dataDir);
  const quiet = !last || last < score.addDays(b.today, -6);
  const out = [];
  const messages = [];
  const add = (type, user, body) => messages.push({ key: `${type}:${user.id}`, user, body });

  // The morning plan (docs/plan-morning-plan.md): every working day, even when nothing is late.
  // Each person's numbers for today are worked out once, for their own plan and their manager's.
  const day = new Map();
  const tz = sync.zone(dataDir);
  if (due.includes('morning') || due.includes('teamMorning')) {
    const monthRows = new Map((await evaluateAll(dataDir, b, 'month')).rows.map((r) => [r.person.lms_id, r]));
    for (const r of board) day.set(r.person.lms_id, { ...todayNumbers(b, r, monthRows.get(r.person.lms_id)), away: away(r.person.lms_id) });
  }
  if (due.includes('morning')) {
    const currency = b.status.currency || 'INR';
    for (const r of board) {
      const user = b.userOf.get(r.person.lms_id);
      if (!user || (user.pages && user.pages.health === false) || away(r.person.lms_id)) continue;
      const d = day.get(r.person.lms_id);
      add('morning', user, morning.employeePlan({
        name: user.name || r.person.name, dateLabel: prettyDate(b.today), callTarget: d.callTarget, currency, month: d.month,
        followUps: { overdue: d.overdue, dueToday: d.dueToday, pending: d.pending },
        tasks: await taskCounts(dataDir, user.id, b.today, tz),
      }));
    }
  }
  if (due.includes('teamMorning')) {
    // Pre-compute task counts for everyone we'll need in the team plan
    const teamUserMap = new Map();
    for (const lead of b.users.filter(isLead)) {
      if ((lead.pages && lead.pages.health === false) || away(b.lmsOf.get(String(lead.id)))) continue;
      const whole = isAdmin(lead);
      const ids = whole ? new Set(board.map((r) => r.person.lms_id)) : teamOf(b, lead);
      for (const r of board.filter((br) => ids.has(br.person.lms_id))) {
        const user = b.userOf.get(r.person.lms_id);
        if (!teamUserMap.has(user?.id)) teamUserMap.set(user?.id, user);
      }
    }
    const taskCountsMap = new Map();
    for (const user of teamUserMap.values()) {
      if (user) {
        const tc = await taskCounts(dataDir, user.id, b.today, tz).catch(() => null);
        if (tc) taskCountsMap.set(user.id, tc);
      }
    }

    for (const lead of b.users.filter(isLead)) {
      if ((lead.pages && lead.pages.health === false) || away(b.lmsOf.get(String(lead.id)))) continue;
      const whole = isAdmin(lead);
      const ids = whole ? new Set(board.map((r) => r.person.lms_id)) : teamOf(b, lead);
      const team = board.filter((r) => ids.has(r.person.lms_id)).map((r) => {
        const p = { ...day.get(r.person.lms_id), managerOf: managerName(b, r.person) };
        const user = b.userOf.get(r.person.lms_id);
        if (user) p.tasks = taskCountsMap.get(user.id) || null;
        return p;
      }).sort((x, y) => x.name.localeCompare(y.name));
      if (!team.length) continue;
      const groups = whole ? groupByManager(team) : [{ name: null, people: team }];
      const recycled = await require('../leadFinder/recycle').countFor(dataDir, lead.id, now);
      add('team-morning', lead, morning.teamPlan({ dateLabel: prettyDate(b.today), scope: whole ? 'whole company' : 'your team', groups, recycled }));
    }
  }

  for (const r of board) {
    const user = b.userOf.get(r.person.lms_id);
    if (!user || (user.pages && user.pages.health === false) || away(r.person.lms_id)) continue;
    if (due.includes('overdue') && r.person.overdue > 0) {
      add('overdue', user, `⏰ **${plural(r.person.overdue, 'follow-up is', 'follow-ups are')} overdue**${r.person.due_today ? `, and ${r.person.due_today} more due today` : ''}.\n\nPlease update them in the LMS. Overdue follow-ups lower your Sales Health score.`);
    }
    const calls = r.evaluation.goals.find((g) => g.key === 'calls');
    if (due.includes('behind') && !quiet && calls.percent != null && calls.percent < BEHIND_AT) {
      add('behind', user, `📞 **${plural(calls.actual, 'call')} logged today. Your target is ${fmtNum(calls.target)}.** By now the plan was about ${Math.round(calls.expected)}.\n\nIf you made calls that aren't in the LMS yet, please log them.`);
    }
  }
  if (due.includes('summary')) {
    for (const lead of b.users.filter(isLead)) {
      const ids = teamOf(b, lead);
      const team = score.rank(board.filter((r) => ids.has(r.person.lms_id)), (r) => r.totals.calls);
      if (!team.length || (lead.pages && lead.pages.health === false) || away(b.lmsOf.get(String(lead.id)))) continue;
      const lines = team.slice(0, 30).map((r) => `- ${r.person.name}: ${plural(r.totals.calls, 'call')}, ${r.totals.calls_connected} connected, ${plural(r.totals.appointments, 'appointment')}${r.person.overdue ? `, ${plural(r.person.overdue, 'follow-up')} overdue` : ''}${away(r.person.lms_id) ? ' (on leave)' : ''}`);
      const sum = (f) => team.reduce((a, r) => a + f(r), 0);
      add('summary', lead, `📊 **Team summary** (${prettyDate(b.today)})\n\n${plural(sum((r) => r.totals.calls), 'call')}, ${plural(sum((r) => r.totals.appointments), 'appointment')}, ${plural(sum((r) => r.totals.proposals), 'proposal')}.${quiet ? ' Nobody has logged a call in the LMS for 7 days or more.' : ''}\n\n${lines.join('\n')}${team.length > 30 ? `\n- and ${team.length - 30} more` : ''}\n\nOpen Sales Health for the details.`);
    }
  }

  const sent = new Set(store.sentOn(dataDir, b.today));
  const todo = messages.filter((m) => !sent.has(m.key));
  if (!todo.length) return out;
  const agent = await executiveAgent(dataDir);
  if (!agent) return out;
  let noGmail = false;
  for (const m of todo) {
    if (!(await post(agent, dataDir, m.user.id, m.body))) continue;
    store.markSent(dataDir, b.today, m.key);
    out.push(m.key);
    // Morning plans also go by email (stage 3); morningMail.run() sends them.
    if (/^(morning|team-morning):/.test(m.key)) {
      const q = await require('./morningMail').queue(dataDir, { date: b.today, alertKey: m.key, user: m.user, body: m.body, now })
        .catch((err) => { console.warn(`[morning-email] not queued: ${err.message}`); return 'skipped'; });
      if (q === 'no-gmail') noGmail = true;
    }
  }
  if (noGmail) await require('./morningMail').noGmail(dataDir, b.today).catch((err) => console.warn(`[morning-email] ${err.message}`));
  return out;
}

/* ---------------- clock ---------------- */

let timer = null;
let busy = false;
async function tick(dataDir, now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    if (sync.isDue(dataDir, now)) await sync.runSync(dataDir, { now });
    await runAlerts(dataDir, now);
  } catch (err) {
    console.warn(`[sales-health] tick failed: ${err.message}`);
  }
  try { // morning plan emails (stage 3)
    await require('./morningMail').run(dataDir, now);
  } catch (err) {
    console.warn(`[morning-email] ${err.message}`);
  }
  try { // completed-tasks email (stage 4)
    await require('./tasksEmail').run(dataDir, now);
  } catch (err) {
    console.warn(`[tasks-email] ${err.message}`);
  }
  try { // a problem above must not stop the evening email
    await require('./dailyEmail').run(dataDir, now);
  } catch (err) {
    console.warn(`[daily-email] ${err.message}`);
  } finally {
    busy = false;
  }
}
function startScheduler(dataDir, { intervalMs = 60000 } = {}) {
  if (timer) return;
  timer = setInterval(() => tick(dataDir), intervalMs);
  if (timer.unref) timer.unref();
  setTimeout(() => tick(dataDir), 8000).unref?.();
}

module.exports = { isAdmin, isLead, overview, myToday, advice, adviceTask, setAdvisorLlm, person, personReport, overallReport, overallExcel, dailyReport, dailyEmail, dailyExcel, reportReceivers, leadById, dayOff, postToUser, targets, saveTargets, mayTarget, calendar, addLeave, removeLeave, adminPeople, link, runAlerts, tick, startScheduler };
