'use strict';

/**
 * Pure operational metrics for the internal sales-execution scorecard.
 * Tasks are grouped by their due date. AI and cancelled tasks are excluded.
 * "Completion rate" deliberately means completed on or before the due date,
 * divided by assigned tasks; a late completion remains visible separately.
 */

function rangeDays(from, to) {
  const out = [];
  let d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d = new Date(d.getTime() + 86400000);
  }
  return out;
}

function dateKey(value, timeZone = 'Asia/Kolkata') {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(n));
  } catch {
    return new Date(n).toISOString().slice(0, 10);
  }
}

function percent(n, d) {
  return d ? Math.round((n / d) * 100) : null;
}

function blankPerson(id) {
  return { id, assigned: 0, completed: 0, completedOnTime: 0, overdue: 0, completionRate: null, onTimeRate: null };
}

function summarizeTasks(tasks, { from, to, timeZone = 'Asia/Kolkata', now = Date.now() } = {}) {
  const days = rangeDays(from, to);
  const dayMap = new Map(days.map((date) => [date, { date, assigned: 0, completed: 0, completedOnTime: 0, overdue: 0 }]));
  const people = new Map();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || task.assigned_to_type !== 'human' || task.status === 'cancelled') continue;
    const due = dateKey(task.due_date, timeZone);
    if (!due || !dayMap.has(due)) continue;
    const id = String(task.assigned_to_id || '');
    if (!id) continue;
    const person = people.get(id) || blankPerson(id);
    const day = dayMap.get(due);
    const completed = task.status === 'completed' || Number(task.completed_at) > 0;
    const onTime = completed && Number.isFinite(Number(task.completed_at)) && Number(task.completed_at) <= Number(task.due_date);
    const openAtRangeEnd = !completed && Number(task.due_date) < Number(now);
    person.assigned += 1;
    if (completed) person.completed += 1;
    if (onTime) person.completedOnTime += 1;
    if (openAtRangeEnd) person.overdue += 1;
    day.assigned += 1;
    if (completed) day.completed += 1;
    if (onTime) day.completedOnTime += 1;
    if (openAtRangeEnd) day.overdue += 1;
    people.set(id, person);
  }
  const finish = (x) => ({
    ...x,
    completionRate: percent(x.completedOnTime, x.assigned),
    onTimeRate: percent(x.completedOnTime, x.completed),
  });
  const personRows = [...people.values()].map(finish).sort((a, b) => a.completionRate - b.completionRate || a.id.localeCompare(b.id));
  const dayRows = days.map((date) => finish(dayMap.get(date)));
  const totals = finish(dayRows.reduce((a, d) => ({
    assigned: a.assigned + d.assigned,
    completed: a.completed + d.completed,
    completedOnTime: a.completedOnTime + d.completedOnTime,
    overdue: a.overdue + d.overdue,
  }), { assigned: 0, completed: 0, completedOnTime: 0, overdue: 0 }));
  return { from, to, timeZone, totals, people: personRows, days: dayRows };
}

module.exports = { dateKey, rangeDays, summarizeTasks };
