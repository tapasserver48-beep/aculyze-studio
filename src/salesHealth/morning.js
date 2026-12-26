/**
 * The morning plan (docs/plan-morning-plan.md): what each person's day looks like, sent by the
 * Executive Agent at the start of every working day, even when nothing is late.
 *
 * This file only writes the message from numbers the service has already worked out, so it
 * stays easy to test. A line with no data is left out.
 */
const { money } = require('./advisor');

const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

/**
 * @param {object} p
 * @param {string} p.name        the person's name in the Studio
 * @param {string} p.dateLabel   e.g. "Thu, 18 Dec"
 * @param {number|null} p.callTarget  calls planned for today, or null when there is no call target
 * @param {{overdue:number, dueToday:number, pending:number}} p.followUps
 * @param {object|null} p.month  score.salesProgress() for this person, or null
 * @param {{dueToday:number, late:number}|null} p.tasks  null = left out
 * @param {string} p.currency
 */
function employeePlan({ name, dateLabel, callTarget, followUps, month, tasks, currency = 'INR' }) {
  const lines = [];
  if (callTarget) lines.push(`📞 **Calls:** target ${fmt(callTarget)} today`);

  const f = followUps || {};
  const fu = [];
  if (f.overdue) fu.push(`${fmt(f.overdue)} overdue (do these first)`);
  if (f.dueToday) fu.push(`${fmt(f.dueToday)} due today`);
  if (f.pending) fu.push(`${fmt(f.pending)} open in total`);
  lines.push(`⏰ **Follow-ups:** ${fu.length ? fu.join(', ') : 'nothing due today'}`);

  if (month && month.target > 0) {
    const done = `${money(month.achieved, currency)} of ${money(month.target, currency)} done`;
    const pace = month.percent != null ? ` (${month.percent}%${month.duePercent != null ? `, ${month.duePercent}% expected by today` : ''})` : '';
    const left = month.gap > 0
      ? ` ${money(month.gap, currency)} left${month.dayTarget ? `, about ${money(month.dayTarget, currency)} a day` : ''}.`
      : ' Target reached. Well done!';
    lines.push(`🎯 **Month:** ${done}${pace}.${left}`);
  }

  if (tasks) {
    const tk = [];
    if (tasks.dueToday) tk.push(`${plural(tasks.dueToday, 'task')} due today`);
    if (tasks.late) tk.push(`${fmt(tasks.late)} late`);
    lines.push(`✅ **Tasks:** ${tk.length ? tk.join(', ') : 'nothing due today'}`);
  }

  const hello = firstName(name) ? `Good morning, ${firstName(name)}.` : 'Good morning.';
  return `☀️ **${hello} Your plan for ${dateLabel}:**\n\n${lines.map((l) => `- ${l}`).join('\n')}\n\nOpen Sales Health or Tasks › My day for the details.`;
}

const MAX_LINES = 30;
const MAX_BEHIND = 10;

/** One person's line in the team plan. */
function personLine(p) {
  const bits = [];
  if (p.callTarget) bits.push(plural(p.callTarget, 'call'));
  const fu = [];
  if (p.overdue) fu.push(`${fmt(p.overdue)} overdue`);
  if (p.dueToday) fu.push(`${fmt(p.dueToday)} due today`);
  bits.push(fu.length ? fu.join(', ') : 'no follow-ups due');
  if (p.month && p.month.percent != null) bits.push(`month ${p.month.percent}%`);
  if (p.tasks) {
    const tk = [];
    if (p.tasks.dueToday) tk.push(`${plural(p.tasks.dueToday, 'task')} due today`);
    if (p.tasks.late) tk.push(`${fmt(p.tasks.late)} late`);
    if (tk.length) bits.push(`tasks ${tk.join(', ')}`);
  }
  return `${p.name}: ${bits.join(' · ')}`;
}

/**
 * The manager's morning team plan (stage 2).
 * @param {object} p
 * @param {string} p.dateLabel
 * @param {string} p.scope   "your team" or "whole company"
 * @param {Array<{name:string|null, people:Array}>} p.groups  name null = one team, no heading.
 * @param {number} p.recycled  leads returned to the pool overnight for this manager
 *   Each person: { name, callTarget, overdue, dueToday, month: {percent, duePercent}|null, behind, away, tasks: {dueToday, late}|null }
 */
function teamPlan({ dateLabel, scope, groups, recycled = 0 }) {
  const all = groups.flatMap((g) => g.people);
  const working = all.filter((p) => !p.away);
  const sum = (f) => working.reduce((a, p) => a + (Number(f(p)) || 0), 0);
  const calls = sum((p) => p.callTarget);
  const out = [`📋 **Team plan for ${dateLabel}** (${scope}, ${plural(all.length, 'person', 'people')})`, ''];

  const totals = [];
  if (calls) totals.push(`📞 ${plural(calls, 'call')} planned`);
  totals.push(`⏰ ${plural(sum((p) => p.overdue), 'follow-up')} overdue, ${fmt(sum((p) => p.dueToday))} due today`);
  // Task totals: sum of dueToday and late across the team
  const taskDueToday = sum((p) => p.tasks ? p.tasks.dueToday : 0);
  const taskLate = sum((p) => p.tasks ? p.tasks.late : 0);
  if (taskDueToday || taskLate) {
    totals.push(`Tasks: ${taskDueToday} due today, ${taskLate} late`);
  }
  if (recycled) totals.push(`Leads: ${fmt(recycled)} returned to the pool overnight`);
  out.push(`- ${totals.join(' · ')}`);
  // Furthest behind first: their share of what was expected by today.
  const gap = (p) => (p.month.duePercent ? p.month.percent / p.month.duePercent : p.month.percent);
  const behind = working.filter((p) => p.behind && p.month).sort((x, y) => gap(x) - gap(y));
  if (behind.length) {
    const names = behind.slice(0, MAX_BEHIND).map((p) => `${p.name} (${p.month.percent}%${p.month.duePercent != null ? `, ${p.month.duePercent}% expected` : ''})`);
    out.push(`- ⚠️ **Behind on the month:** ${names.join(', ')}${behind.length > MAX_BEHIND ? `, and ${behind.length - MAX_BEHIND} more` : ''}`);
  }

  let shown = 0;
  let hidden = 0;
  for (const g of groups) {
    const people = g.people.filter((p) => !p.away);
    if (!people.length) continue;
    const room = MAX_LINES - shown;
    if (room <= 0) { hidden += people.length; continue; }
    out.push('');
    if (g.name) out.push(`**${g.name}**`);
    for (const p of people.slice(0, room)) out.push(`- ${personLine(p)}`);
    shown += Math.min(room, people.length);
    hidden += Math.max(0, people.length - room);
  }
  if (hidden) out.push(`- and ${plural(hidden, 'more person', 'more people')}`);
  const away = all.filter((p) => p.away).map((p) => p.name);
  if (away.length) out.push('', `On leave today: ${away.join(', ')}`);
  out.push('', 'Open Sales Health for the details.');
  return out.join('\n');
}

module.exports = { employeePlan, teamPlan };
