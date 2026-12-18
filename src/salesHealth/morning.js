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

module.exports = { employeePlan };
