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

/** How much of a workday has passed: 0..1. Past workdays count 1, days off 0. */
function dayWeight(date, { today, hm, settings }) {
  if (!settings.workdays.includes(weekdayOf(date)) || date > today) return 0;
  if (date < today) return 1;
  const start = minutes(settings.dayStart);
  const end = minutes(settings.dayEnd);
  if (end <= start) return 1;
  return Math.min(1, Math.max(0, (minutes(hm) - start) / (end - start)));
}

const workdaysIn = (from, to, settings) => eachDay(from, to).filter((d) => settings.workdays.includes(weekdayOf(d))).length;

/** elapsed = workdays passed; monthShare = fraction of a monthly target due by now. */
function pace(from, to, ctx) {
  let elapsed = 0;
  let monthShare = 0;
  const perMonth = new Map();
  for (const d of eachDay(from, to)) {
    const w = dayWeight(d, ctx);
    if (!w) continue;
    const m = d.slice(0, 7);
    if (!perMonth.has(m)) perMonth.set(m, workdaysIn(monthStart(d), monthEnd(d), ctx.settings) || 1);
    elapsed += w;
    monthShare += w / perMonth.get(m);
  }
  return { elapsed, monthShare };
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
 * @param {boolean} o.idle nobody on the team logged anything: a logging gap, so no score.
 */
function evaluate({ totals, targets, overdue = 0, period, ctx, idle = false }) {
  const { elapsed, monthShare } = pace(period.from, period.to, ctx);
  const goals = GOALS.map((g) => {
    const target = Number(targets[g.target]) || 0;
    const expected = target * (g.per === 'day' ? elapsed : monthShare);
    const actual = totals[g.key];
    return {
      key: g.key, label: g.label, per: g.per, part: g.part, weight: g.weight, money: !!g.money, target, actual,
      expected: g.money ? Math.round(expected) : Math.round(expected * 10) / 10,
      percent: target > 0 && expected > 0 ? Math.round((actual / expected) * 100) : null,
    };
  });

  const used = goals.filter((g) => g.percent != null).map((g) => ({ part: g.part, weight: g.weight, value: Math.min(100, g.percent) }));
  // "Overdue now" says nothing about last month.
  const due = totals.follow_ups_completed + (period.key === 'last_month' ? 0 : overdue);
  if (due > 0) used.push({ part: 'discipline', weight: 30, value: Math.min(100, (totals.follow_ups_on_time / due) * 100) });

  const average = (list) => {
    const w = list.reduce((a, x) => a + x.weight, 0);
    return w ? Math.round(list.reduce((a, x) => a + x.value * x.weight, 0) / w) : null;
  };

  let reason = '';
  if (period.key === 'today') reason = 'today';
  else if (elapsed < 1) reason = 'too_early';
  else if (idle) reason = 'idle';
  else if (!used.length) reason = 'no_targets';
  const score = reason ? null : average(used);
  return {
    score, status: statusOf(score), reason, goals,
    parts: PARTS.map((p) => ({ ...p, score: reason ? null : average(used.filter((u) => u.part === p.key)) })),
    elapsed: Math.round(elapsed * 10) / 10,
  };
}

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
  if (period.key === 'last_month') return [];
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
    const left = workdaysIn(period.to, monthEnd(period.to), ctx.settings); // today included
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
  periodRange, dayWeight, pace, sumDays, effectiveTargets, evaluate, statusOf, rank, tips,
};
