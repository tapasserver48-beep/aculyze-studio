/**
 * Reliability dashboard (Phase 06 stage 1d): the six measures of the manager's roadmap,
 * worked out from the event log (./events.js) for the last 7 or 30 days.
 *
 *   Answer accuracy      correct answers / checked answers: from the test questions (part 1e)
 *   Task success rate    AI employee runs that ended without an error / all runs
 *   Integration success  successful LMS copies, emails, WhatsApp messages and app actions / all
 *   Failed executions    agent runs, app actions, AI calls and server errors that failed
 *   Response time        AI calls and app actions: median and the slowest 5%
 *   Approval rate        suggested actions people approved / approved or rejected
 */
const events = require('./events');

const TARGET = 95; // percent, the roadmap's goal for core workflows
const MAX_LINES = 20000;

const percent = (done, of) => (of ? Math.round((done / of) * 1000) / 10 : null);
function spread(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { count: 0, median: null, slow: null };
  const at = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))];
  return { count: v.length, median: at(0.5), slow: at(0.95) };
}
const share = (list) => ({ ok: list.filter((e) => e.ok).length, of: list.length, percent: percent(list.filter((e) => e.ok).length, list.length) });

/** What a connection is called on the page. */
function connectionOf(e) {
  if (e.kind === 'sync') return 'Aculyze LMS';
  if (e.kind === 'email') return 'Daily sales email (Gmail)';
  if (e.kind === 'whatsapp') return 'WhatsApp';
  const app = String(e.name).split('.')[0];
  return ({ gmail: 'Gmail', calendar: 'Google Calendar', drive: 'Google Drive', lms: 'Aculyze LMS', outlook: 'Outlook', canva: 'Canva' })[app] || app;
}

/** The AI's own time limit is not a failure of the work. */
const realFailure = (e) => !e.ok && !(e.detail && e.detail.aborted);

async function summary({ days = 7, now = Date.now() } = {}) {
  const span = days === 30 ? 30 : 7;
  const from = now - span * 86400000;
  const lines = await events.list({ from, to: now, limit: MAX_LINES });
  const of = (kind) => lines.filter((e) => e.kind === kind);

  const runs = of('agent');
  const tasks = of('task');
  const links = lines.filter((e) => ['sync', 'email', 'whatsapp', 'action'].includes(e.kind));
  const byLink = new Map();
  for (const e of links) {
    const name = connectionOf(e);
    const row = byLink.get(name) || { name, ok: 0, of: 0 };
    row.of += 1;
    if (e.ok) row.ok += 1;
    byLink.set(name, row);
  }
  const failing = lines.filter((e) => ['agent', 'action', 'ai', 'http', 'sync', 'email', 'whatsapp'].includes(e.kind) && realFailure(e));
  const failedBy = {};
  for (const e of failing) failedBy[e.kind] = (failedBy[e.kind] || 0) + 1;
  const decided = of('approval').filter((e) => e.name === 'approved' || e.name === 'rejected');
  const ai = of('ai');
  // Checks are few: read them on their own so a busy period never pushes them out.
  const checks = await events.list({ from, to: now, kind: 'check', limit: MAX_LINES });
  const byAgent = new Map();
  for (const e of checks) {
    const row = byAgent.get(e.name) || { agent: e.name, ok: 0, of: 0 };
    row.of += 1;
    if (e.ok) row.ok += 1;
    byAgent.set(e.name, row);
  }

  return {
    days: span, from, to: now, target: TARGET, lines: lines.length, capped: lines.length >= MAX_LINES,
    accuracy: { ...share(checks), list: [...byAgent.values()].map((r) => ({ ...r, percent: percent(r.ok, r.of) })).sort((a, b) => b.of - a.of) },
    tasks: {
      ...share(runs),
      completed: tasks.filter((e) => e.name === 'status completed').length,
      cancelled: tasks.filter((e) => e.name === 'status cancelled').length,
      created: tasks.filter((e) => e.name === 'created').length,
    },
    integrations: { ...share(links), list: [...byLink.values()].map((r) => ({ ...r, percent: percent(r.ok, r.of) })).sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101) || b.of - a.of) },
    failures: { count: failing.length, byKind: failedBy },
    response: {
      ai: spread(ai.filter((e) => e.ok).map((e) => e.ms)),
      actions: spread(of('action').filter((e) => e.ok).map((e) => e.ms)),
      aiFailed: ai.filter(realFailure).length, aiCutOff: ai.filter((e) => e.detail && e.detail.cutOff).length, aiStopped: ai.filter((e) => !e.ok && e.detail && e.detail.aborted).length,
    },
    approvals: { approved: decided.filter((e) => e.name === 'approved').length, of: decided.length, percent: percent(decided.filter((e) => e.name === 'approved').length, decided.length) },
    recent: failing.slice(0, 30).map((e) => ({ at: e.at, kind: e.kind, name: e.name, error: e.error, what: e.kind === 'action' || e.kind === 'sync' || e.kind === 'email' || e.kind === 'whatsapp' ? connectionOf(e) : null })),
  };
}

module.exports = { summary, TARGET, connectionOf };
