/**
 * Sales Health service (Phase 05.3): who may see whom, the page's data, the
 * Inbox alerts and the one-minute clock.
 *
 * Privacy is decided here, not in the browser: a person outside the viewer's
 * scope only ever leaves this file as rank, name, score, calls and
 * appointments.
 */
const store = require('./store');
const sync = require('./sync');
const score = require('./score');
const { listUsers } = require('../auth/store');
const { sendMessage } = require('../inbox/store');
const { localParts, prettyDate, executiveAgent } = require('../executive/service');

const isAdmin = (u) => u.role === 'admin' || u.role === 'founder';
const isLead = (u) => isAdmin(u) || u.role === 'manager';
const onBoard = (p) => p.active && (p.included == null ? p.role === 'employee' : p.included);
const STALE_MS = 2 * 3600 * 1000;
const CATCH_UP_MIN = 120;
const BEHIND_AT = 60; // percent of the pace

/* ---------------- shared data ---------------- */

async function base(dataDir, now) {
  const [people, allLinks, targets, users] = await Promise.all([
    store.listPeople(dataDir), store.listLinks(dataDir), store.getTargets(dataDir), listUsers(dataDir),
  ]);
  const userById = new Map(users.map((u) => [String(u.id), u]));
  const links = allLinks.filter((l) => userById.has(l.user_id));
  const parts = localParts(now, sync.zone(dataDir));
  return {
    people, links, targets, users, userById,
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

const ctxOf = (b) => ({ today: b.today, hm: b.hm, settings: b.settings });
const hasActivity = (t) => t.calls + t.follow_ups_completed + t.appointments + t.proposals + t.sales > 0;

/** Every active person with totals and score for a period. */
async function evaluateAll(dataDir, b, periodKey) {
  const period = score.periodRange(periodKey, b.today);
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
    r.targets = score.effectiveTargets(b.targets.default, b.targets.byPerson.get(r.person.lms_id));
    r.evaluation = score.evaluate({ totals: r.totals, targets: r.targets, overdue: r.person.overdue, period, ctx: ctxOf(b), idle });
  }
  return { period, rows, idle };
}

/* ---------------- what leaves the server ---------------- */

function detail(b, r, period) {
  const { person, totals, evaluation } = r;
  const byDate = new Map(r.days.map((d) => [d.date, d]));
  return {
    id: person.lms_id, name: person.name,
    score: evaluation.score, status: evaluation.status, reason: evaluation.reason,
    parts: evaluation.parts, goals: evaluation.goals, totals,
    followUps: { pending: person.pending, dueToday: person.due_today, overdue: person.overdue },
    tips: score.tips({ evaluation, totals, person, targets: r.targets, period, ctx: ctxOf(b) }),
    days: score.eachDay(period.from, period.to).map((date) => {
      const d = byDate.get(date);
      return {
        date, workday: b.settings.workdays.includes(score.weekdayOf(date)),
        ...Object.fromEntries(store.METRICS.map((m) => [m, d ? d[m] : 0])),
      };
    }),
    callsTarget: r.targets.calls_day,
  };
}

function freshness(b, user) {
  const s = b.status;
  const out = { lastSuccessAt: s.lastSuccessAt || null, problem: !!s.error };
  if (isAdmin(user)) { out.error = s.error || ''; out.category = s.errorCategory || ''; }
  return out;
}

async function overview(dataDir, user, periodKey, now = Date.now()) {
  const b = await base(dataDir, now);
  const { period, rows, idle } = await evaluateAll(dataDir, b, periodKey);
  const own = b.lmsOf.get(String(user.id)) || null;
  const scope = scopeOf(b, user);
  const last = await store.lastCallDate(dataDir);
  const mine = rows.find((r) => r.person.lms_id === own);
  const out = {
    period, currency: b.status.currency || 'INR',
    freshness: freshness(b, user),
    hasData: b.people.length > 0,
    linked: !!mine,
    can: { admin: isAdmin(user), lead: isLead(user) },
    // A manager or admin who doesn't sell has no personal score to show.
    me: mine && (onBoard(mine.person) || !isLead(user)) ? detail(b, mine, period) : null,
    idle,
    noCallsSince: b.people.length && (!last || last < score.addDays(b.today, -6)) ? { last } : null,
    leaderboard: [], team: [],
  };
  if (!mine && !isLead(user)) return out; // not linked yet: no colleagues' numbers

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

/* ---------------- targets and admin ---------------- */

async function targets(dataDir, user) {
  const b = await base(dataDir, Date.now());
  const own = b.lmsOf.get(String(user.id));
  const scope = scopeOf(b, user);
  return {
    default: b.targets.default,
    currency: b.status.currency || 'INR',
    people: b.people.filter((p) => onBoard(p) && scope.has(p.lms_id) && (isAdmin(user) || p.lms_id !== own)).map((p) => {
      const t = b.targets.byPerson.get(p.lms_id);
      return { id: p.lms_id, name: p.name, ...Object.fromEntries(store.TARGET_KEYS.map((k) => [k, t ? t[k] : null])) };
    }),
  };
}

/** Managers set targets for their team, not for themselves. */
async function mayTarget(dataDir, user, key) {
  if (isAdmin(user)) return key === 'default' || (await store.listPeople(dataDir)).some((p) => p.lms_id === key);
  if (user.role !== 'manager' || key === 'default') return false;
  return teamOf(await base(dataDir, Date.now()), user).has(key);
}

async function adminPeople(dataDir) {
  const b = await base(dataDir, Date.now());
  const free = b.people.filter((p) => p.active && !b.userOf.has(p.lms_id));
  return {
    status: { ...b.status, timezone: sync.zone(dataDir) },
    settings: b.settings,
    people: b.people.filter((p) => p.active).map((p) => ({ id: p.lms_id, name: p.name, email: p.email, role: p.role, onBoard: onBoard(p) })),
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

const inWindow = (hm, at) => { const d = score.minutes(hm) - score.minutes(at); return d >= 0 && d < CATCH_UP_MIN; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Runs every minute; each alert goes to each person at most once a day. */
async function runAlerts(dataDir, now = Date.now()) {
  const settings = store.getSettings(dataDir);
  const { hm, weekday } = localParts(now, sync.zone(dataDir));
  const due = Object.keys(settings.alerts).filter((k) => settings.alerts[k].on && inWindow(hm, settings.alerts[k].time));
  if (!due.length || !settings.workdays.includes(weekday)) return [];
  const { lastSuccessAt } = store.getStatus(dataDir);
  if (!lastSuccessAt || now - lastSuccessAt > STALE_MS) return []; // never nag from old numbers

  const b = await base(dataDir, now);
  const { rows } = await evaluateAll(dataDir, b, 'today');
  const board = rows.filter((r) => onBoard(r.person));
  const last = await store.lastCallDate(dataDir);
  const quiet = !last || last < score.addDays(b.today, -6);
  const out = [];
  const messages = [];
  const add = (type, user, body) => messages.push({ key: `${type}:${user.id}`, user, body });

  for (const r of board) {
    const user = b.userOf.get(r.person.lms_id);
    if (!user || (user.pages && user.pages.health === false)) continue;
    if (due.includes('overdue') && r.person.overdue > 0) {
      add('overdue', user, `⏰ **${plural(r.person.overdue, 'follow-up is', 'follow-ups are')} overdue**${r.person.due_today ? `, and ${r.person.due_today} more due today` : ''}.\n\nPlease update them in the LMS. Overdue follow-ups lower your Sales Health score.`);
    }
    const calls = r.evaluation.goals.find((g) => g.key === 'calls');
    if (due.includes('behind') && !quiet && calls.percent != null && calls.percent < BEHIND_AT) {
      add('behind', user, `📞 **${calls.actual} of ${plural(calls.target, 'call')} logged today.** By now the plan was about ${Math.round(calls.expected)}.\n\nIf you made calls that aren't in the LMS yet, please log them.`);
    }
  }
  if (due.includes('summary')) {
    for (const lead of b.users.filter(isLead)) {
      const ids = teamOf(b, lead);
      const team = score.rank(board.filter((r) => ids.has(r.person.lms_id)), (r) => r.totals.calls);
      if (!team.length || (lead.pages && lead.pages.health === false)) continue;
      const lines = team.slice(0, 30).map((r) => `- ${r.person.name}: ${plural(r.totals.calls, 'call')}, ${r.totals.calls_connected} connected, ${plural(r.totals.appointments, 'appointment')}${r.person.overdue ? `, ${plural(r.person.overdue, 'follow-up')} overdue` : ''}`);
      const sum = (f) => team.reduce((a, r) => a + f(r), 0);
      add('summary', lead, `📊 **Team summary** (${prettyDate(b.today)})\n\n${plural(sum((r) => r.totals.calls), 'call')}, ${plural(sum((r) => r.totals.appointments), 'appointment')}, ${plural(sum((r) => r.totals.proposals), 'proposal')}.${quiet ? ' Nobody has logged a call in the LMS for 7 days or more.' : ''}\n\n${lines.join('\n')}${team.length > 30 ? `\n- and ${team.length - 30} more` : ''}\n\nOpen Sales Health for the details.`);
    }
  }

  const sent = new Set(store.sentOn(dataDir, b.today));
  const todo = messages.filter((m) => !sent.has(m.key));
  if (!todo.length) return out;
  const agent = await executiveAgent(dataDir);
  if (!agent) return out;
  for (const m of todo) {
    if (await post(agent, dataDir, m.user.id, m.body)) { store.markSent(dataDir, b.today, m.key); out.push(m.key); }
  }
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

module.exports = { isAdmin, isLead, overview, person, targets, mayTarget, adminPeople, link, runAlerts, tick, startScheduler };
