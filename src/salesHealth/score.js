/**
 * Sales Health maths (Phase 05.3). Pure functions: no storage, no clock.
 * The rules are explained in docs/plan-sales-health.md.
 *
 * Dates are 'YYYY-MM-DD' strings in the LMS's time zone.
 */
const PERIODS = ['today', '7d', 'month', 'last_month'];

const toUtc = (d) => new Date(`${d}T12:00:00Z`);
const addDays = (d, n) => new Date(toUtc(d).getTime() + n * 86400000).toISOString().slice(0, 10);
const weekdayOf = (d) => toUtc(d).getUTCDay();
const monthStart = (d) => `${d.slice(0, 7)}-01`;
const monthEnd = (d) => {
  const [y, m] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0, 12)).toISOString().slice(0, 10);
};
function eachDay(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
const minutes = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };

/** { key, from, to } — `to` is never after today. */
function periodRange(key, today) {
  if (key === 'today') return { key, from: today, to: today };
  if (key === '7d') return { key, from: addDays(today, -6), to: today };
  if (key === 'last_month') {
    const last = addDays(monthStart(today), -1);
    return { key, from: monthStart(last), to: last };
  }
  return { key: 'month', from: monthStart(today), to: today };
}

/** The same number of days just before. */
function previousRange(from, to) {
  const n = Math.round((toUtc(to) - toUtc(from)) / 86400000) + 1;
  return { from: addDays(from, -n), to: addDays(from, -1) };
}

/** Rows for a report: by day up to 31 days, by week (Monday to Sunday) up to 92, then by month. */
function buckets(from, to) {
  const n = Math.round((toUtc(to) - toUtc(from)) / 86400000) + 1;
  const unit = n <= 31 ? 'day' : (n <= 92 ? 'week' : 'month');
  const endOf = (d) => (unit === 'day' ? d : unit === 'week' ? addDays(d, (7 - weekdayOf(d)) % 7) : monthEnd(d));
  const rows = [];
  for (let a = from; a <= to; a = addDays(endOf(a), 1)) rows.push({ from: a, to: endOf(a) < to ? endOf(a) : to });
  return { unit, rows };
}

/** How much of a workday has passed: 0..1. Past workdays count 1, days off 0. */
function dayWeight(date, { today, hm, settings }) {
  if (!settings.workdays.includes(weekdayOf(date)) || date > today) return 0;
  if (date < today) return 1;
  const start = minutes(settings.dayStart);
  const end = minutes(settings.dayEnd);
  if (end <= start) return 1;
  return Math.min(1, Math.max(0, (minutes(hm) - start) / (end - start)));
}

/** A weekly workday that is not a company holiday. */
const isWorkday = (d, ctx) => ctx.settings.workdays.includes(weekdayOf(d)) && !(ctx.holidays && ctx.holidays.has(d));
/** Part of the day this person is expected to work: 0 before the start date or on leave, 0.5 on half-day leave. */
function presence(d, person) {
  if (!person) return 1;
  if (person.start && d < person.start) return 0;
  return person.leave && person.leave.has(d) ? person.leave.get(d) : 1;
}
/** What is left to work, counting every day in full. */
const daysLeft = (from, to, ctx) => eachDay(from, to).reduce((a, d) => a + (isWorkday(d, ctx) ? presence(d, ctx.person) : 0), 0);

/**
 * Walks the period once. ctx: { today, hm, settings, holidays?: Set, person?: { start, leave: Map } }.
 *   elapsed     counted days so far (leave and days before the start date left out)
 *   available   the same without this person's leave: was there a workday at all?
 *   monthShare  fraction of a fixed monthly target due by now
 *   days        [{ date, weight, monthDays }] for targets that change over time
 */
function pace(from, to, ctx) {
  const out = { elapsed: 0, available: 0, monthShare: 0, days: [] };
  const perMonth = new Map();
  for (const date of eachDay(from, to)) {
    const passed = isWorkday(date, ctx) ? dayWeight(date, ctx) : 0;
    if (!passed) continue;
    const m = date.slice(0, 7);
    if (!perMonth.has(m)) perMonth.set(m, eachDay(monthStart(date), monthEnd(date)).filter((d) => isWorkday(d, ctx)).length || 1);
    const weight = passed * presence(date, ctx.person);
    out.available += passed;
    out.elapsed += weight;
    out.monthShare += weight / perMonth.get(m);
    if (weight) out.days.push({ date, weight, monthDays: perMonth.get(m) });
  }
  return out;
}

const SUMS = ['calls', 'calls_connected', 'follow_ups_completed', 'follow_ups_on_time', 'appointments', 'demos', 'leads', 'proposals', 'sales', 'sales_value'];
function sumDays(rows) {
  const t = Object.fromEntries(SUMS.map((k) => [k, 0]));
  for (const r of rows) for (const k of SUMS) t[k] += Number(r[k]) || 0;
  return t;
}

/** Per-person values over the company default. */
function effectiveTargets(def, own) {
  const out = {};
  for (const k of Object.keys(def)) if (k !== 'starter') out[k] = own && own[k] != null ? own[k] : def[k];
  return out;
}

const latestOn = (list, date) => { let hit = null; for (const r of list || []) if (r.from <= date) hit = r; return hit; };
/**
 * The targets in force for a person on a date.
 * Before the first company default the first one is used. A person's own target
 * never reaches back: before it, the company default of that day applies.
 */
function targetsOn(history, starter, lmsId, date) {
  const def = latestOn(history.default, date) || history.default[0] || starter;
  const own = latestOn(history.byPerson.get(lmsId), date);
  return Object.fromEntries(Object.keys(starter).map((k) => {
    const base = def[k] != null ? def[k] : starter[k];
    return [k, own && own[k] != null ? own[k] : base];
  }));
}

/** The numbers that have a target. */
const GOALS = [
  { key: 'calls', label: 'Calls', target: 'calls_day', per: 'day', part: 'activity', weight: 25 },
  { key: 'calls_connected', label: 'Connected calls', target: 'connected_day', per: 'day', part: 'activity', weight: 15 },
  { key: 'appointments', label: 'Appointments', one: 'appointment', target: 'appointments_month', per: 'month', part: 'results', weight: 10 },
  { key: 'proposals', label: 'Proposals', one: 'proposal', target: 'proposals_month', per: 'month', part: 'results', weight: 10 },
  { key: 'sales_value', label: 'Sales value', target: 'sales_value_month', per: 'month', part: 'results', weight: 10, money: true },
];
const PARTS = [
  { key: 'activity', label: 'Activity', weight: 40 },
  { key: 'discipline', label: 'Follow-ups on time', weight: 30 },
  { key: 'results', label: 'Results', weight: 30 },
];

const statusOf = (score) => (score == null ? null : score >= 80 ? 'on_track' : score >= 50 ? 'watch' : 'needs_help');

/**
 * One person in one period.
 * @param {object|function} o.targets one set of targets, or (date) => the targets in force that day.
 * @param {boolean} o.idle nobody on the team logged anything: a logging gap, so no score.
 */
function evaluate({ totals, targets, overdue = 0, period, ctx, idle = false }) {
  const on = typeof targets === 'function' ? targets : () => targets;
  const { elapsed, available, days } = pace(period.from, period.to, ctx);
  const plan = days.map((d) => ({ ...d, targets: on(d.date) }));
  const latest = on(period.to);
  const goals = GOALS.map((g) => {
    const target = Number(latest[g.target]) || 0;
    let expected = 0;
    let changed = false;
    for (const d of plan) {
      const t = Number(d.targets[g.target]) || 0;
      if (t !== target) changed = true;
      expected += g.per === 'day' ? t * d.weight : (t * d.weight) / d.monthDays;
    }
    expected = Math.round(expected * 1e6) / 1e6; // adding fractions of a day must not turn 100% into 99.99%
    const actual = totals[g.key];
    return {
      key: g.key, label: g.label, per: g.per, part: g.part, weight: g.weight, money: !!g.money, target, changed, actual,
      expected: g.money ? Math.round(expected) : Math.round(expected * 10) / 10,
      percent: expected > 0 ? Math.round((actual / expected) * 100) : null,
    };
  });

  const used = goals.filter((g) => g.percent != null).map((g) => ({ part: g.part, weight: g.weight, value: Math.min(100, g.percent) }));
  // "Overdue now" says nothing about a period that has already ended.
  const due = totals.follow_ups_completed + (period.to < ctx.today ? 0 : overdue);
  if (due > 0) used.push({ part: 'discipline', weight: 30, value: Math.min(100, (totals.follow_ups_on_time / due) * 100) });

  const average = (list) => {
    const w = list.reduce((a, x) => a + x.weight, 0);
    return w ? Math.round(list.reduce((a, x) => a + x.value * x.weight, 0) / w) : null;
  };

  let reason = '';
  if (period.key === 'today') reason = 'today';
  else if (elapsed < 1) reason = available >= 1 ? 'away' : 'too_early';
  else if (idle) reason = 'idle';
  else if (!used.length) reason = 'no_targets';
  const score = reason ? null : average(used);
  return {
    score, status: statusOf(score), reason, goals,
    parts: PARTS.map((p) => ({ ...p, score: reason ? null : average(used.filter((u) => u.part === p.key)) })),
    elapsed: Math.round(elapsed * 10) / 10,
  };
}

/**
 * Won sales against the monthly target of one person, for the month of `today`.
 *   plan      what each day adds to the target; leave and days before the start date add nothing
 *   due       where the month should be at the end of today
 *   left      workdays left, today included
 * targetOn(date) is the monthly target in force that day. Days before the month's first
 * target use that first one, so a target entered halfway covers the whole month.
 */
function salesMonth({ ctx, targetOn, days }) {
  const { today } = ctx;
  const dates = eachDay(monthStart(today), monthEnd(today));
  const count = dates.filter((d) => isWorkday(d, ctx)).length || 1;
  const first = dates.map(targetOn).find((t) => t > 0) || 0;
  let seen = false;
  const plan = dates.map((date) => {
    const t = Number(targetOn(date)) || 0;
    if (t > 0) seen = true;
    const work = isWorkday(date, ctx) ? presence(date, ctx.person) : 0;
    return { date, work, share: (work * (seen ? t : first)) / count };
  });
  const sumOf = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const won = (test) => sumOf(days.filter((d) => test(d.date)), (d) => Number(d.sales_value) || 0);
  return {
    target: sumOf(plan, (d) => d.share), due: sumOf(plan.filter((d) => d.date <= today), (d) => d.share),
    before: won((d) => d < today && d >= dates[0]), today: won((d) => d === today),
    left: sumOf(plan.filter((d) => d.date >= today), (d) => d.work), passed: sumOf(plan.filter((d) => d.date < today), (d) => d.work),
    working: plan.find((d) => d.date === today).work, plan,
  };
}

/** What the page shows. Today's target is set from what was won before today, so it stays the same all day. */
function salesProgress({ target, due, before, today, left, passed, working }) {
  const achieved = before + today;
  const has = target > 0;
  const dayTarget = has && left > 0 && working > 0 ? Math.max(0, Math.round(((target - before) / left) * working)) : null;
  // 99.6% is not "100%" while there is still something to go.
  const percent = (a, b) => (b > 0 ? (a < b ? Math.min(99, Math.round((a / b) * 100)) : Math.round((a / b) * 100)) : null);
  return {
    target: Math.round(target), achieved, due: Math.round(due), gap: has ? Math.round(target - achieved) : null,
    percent: percent(achieved, target), duePercent: has ? Math.round((due / target) * 100) : null,
    status: has && passed >= 1 && due > 0 ? statusOf((achieved / due) * 100) : null,
    today, dayTarget, dayPercent: dayTarget ? percent(today, dayTarget) : null, left, dayOff: !(working > 0),
  };
}

const FEW = 10;
/** A share of a handful would jump with every single one, so under 10 there is no percentage. */
const conversion = (done, of) => ({ done, of, percent: of >= FEW ? Math.round((done / of) * 1000) / 10 : null });

/** Same value = same rank (1, 2, 2, 4). People without a value go last, unranked. */
function rank(list, valueOf) {
  const sorted = list.slice().sort((a, b) => {
    const x = valueOf(a); const y = valueOf(b);
    if (x == null || y == null) return (x == null) - (y == null) || a.name.localeCompare(b.name);
    return y - x || a.name.localeCompare(b.name);
  });
  let last; let at = 0;
  return sorted.map((p, i) => {
    const v = valueOf(p);
    if (v == null) return { ...p, rank: null };
    if (v !== last) { at = i + 1; last = v; }
    return { ...p, rank: at };
  });
}

/** Up to 3 plain next steps, most useful first. Rules only, no AI call. */
function tips({ evaluation, totals, person, targets, period, ctx }) {
  if (period.to < ctx.today) return [];
  const out = [];
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (person.overdue > 0) out.push(`${count(person.overdue, 'follow-up is', 'follow-ups are')} overdue. Clear ${person.overdue === 1 ? 'it' : 'these'} first.`);
  else if (person.due_today > 0) out.push(`${count(person.due_today, 'follow-up is', 'follow-ups are')} due today.`);

  const calls = evaluation.goals.find((g) => g.key === 'calls');
  if (calls.percent != null && calls.percent < 80) {
    out.push(period.key === 'today'
      ? `${calls.actual} of ${targets.calls_day} calls done today.`
      : `You average ${Math.round((calls.actual / Math.max(1, evaluation.elapsed)) * 10) / 10} calls a workday. The target is ${targets.calls_day}.`);
  }
  if (period.key === 'month') {
    const left = Math.floor(daysLeft(period.to, monthEnd(period.to), ctx)); // today included, days off not
    for (const g of evaluation.goals) {
      if (g.per !== 'month' || g.money || g.percent == null || g.percent >= 80 || left < 1) continue;
      const need = Math.ceil(g.target - g.actual);
      const one = GOALS.find((x) => x.key === g.key).one;
      if (need > 0) out.push(`${count(need, `more ${one}`, `more ${one}s`)} to reach this month's target, with ${count(left, 'workday', 'workdays')} left.`);
    }
  }
  if (totals.calls >= 20 && totals.calls_connected / totals.calls < 0.3) {
    out.push(`Only ${Math.round((totals.calls_connected / totals.calls) * 100)}% of calls connected. Try calling at a different time of day.`);
  }
  return out.slice(0, 3);
}

module.exports = {
  PERIODS, PARTS, GOALS, addDays, eachDay, weekdayOf, monthStart, monthEnd, minutes,
  periodRange, previousRange, buckets, dayWeight, pace, sumDays, effectiveTargets, targetsOn, isWorkday, presence, salesMonth, salesProgress, conversion, evaluate, statusOf, rank, tips,
};
