/**
 * Deterministic Sales Intelligence recommendations.
 *
 * This module deliberately contains no model calls and no writes. Every
 * recommendation must be traceable to rows returned by the read-only LMS API.
 */

function asDate(value) {
  const d = value ? new Date(value) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
}

function ageDays(value, now) {
  const d = asDate(value);
  if (!d) return null;
  return Math.max(0, Math.floor((now.getTime() - d.getTime()) / 86400000));
}

function recommendation({ id, kind, title, reason, action, priority = 'medium', row }) {
  return {
    id: String(id),
    kind,
    title,
    reason,
    action,
    priority,
    source: 'Aculyze LMS',
    sourceId: row && (row.id ?? row.lead_id ?? null),
    taskTitle: title,
    taskDescription: `${reason}\nSuggested action: ${action}\nSource: Aculyze LMS record ${row && (row.id ?? row.lead_id ?? 'unknown')}.`,
  };
}

/**
 * Build a short, stable list for the dashboard. The caps keep the page quiet
 * and prevent one large LMS response from becoming an unbounded task queue.
 */
function buildSalesRecommendations({ leads = [], sales = [], now = new Date(), limit = 6 } = {}) {
  const out = [];
  const hot = (leads || [])
    .filter((r) => String(r.temperature || r.temperature_label || '').toLowerCase() === 'hot')
    .slice(0, 3);
  for (const row of hot) {
    const company = row.company || row.company_name || 'this hot lead';
    const assignee = row.assigned_employee && row.assigned_employee.name
      ? ` Assigned to ${row.assigned_employee.name}.` : '';
    out.push(recommendation({
      id: `hot-lead-${row.id ?? company}`,
      kind: 'hot_lead',
      title: `Call ${company}`,
      reason: `${company} is marked hot in Aculyze LMS.${assignee}`,
      action: 'Call the lead and record the outcome.',
      priority: 'high',
      row,
    }));
  }

  const open = (sales || [])
    .map((row) => ({ row, age: ageDays(row.updated_at || row.date || row.created_at, now) }))
    .filter(({ row, age }) => String(row.status || '').toLowerCase() === 'open' && age !== null && age >= 7)
    .sort((a, b) => b.age - a.age)
    .slice(0, 3);
  for (const { row, age } of open) {
    const proposal = row.proposal_number || `#${row.id ?? 'proposal'}`;
    const customer = row.customer || 'the customer';
    out.push(recommendation({
      id: `stalled-proposal-${row.id ?? proposal}`,
      kind: 'stalled_proposal',
      title: `Follow up on ${proposal}`,
      reason: `${proposal} for ${customer} is still open and has not changed for ${age} days.`,
      action: 'Contact the customer and update the proposal status.',
      priority: age >= 14 ? 'high' : 'medium',
      row,
    }));
  }

  return out.slice(0, Math.max(0, Math.min(Number(limit) || 6, 10)));
}

module.exports = { buildSalesRecommendations, ageDays };
