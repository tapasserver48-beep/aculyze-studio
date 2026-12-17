/**
 * Leads, open proposals, closing chance and ageing (Phase 05.6 stage 2).
 *
 * clean*    what Studio keeps of an LMS record. Requirement notes are dropped here, and the
 *           company name is kept only while a proposal is open.
 * summary   pure: no storage, no clock.
 */
const { addDays, monthStart, conversion } = require('./score');

const LEAD_STAGES = [['requirement_collection', 'Requirement collection'], ['demo_scheduled_or_done', 'Demo'], ['validated', 'Validated']];
const DEAL_STAGES = [['being_prepared', 'Proposal being prepared'], ['sent', 'Proposal sent'], ['hold', 'On hold']];
const CHANCES = { being_prepared: 20, sent: 40, hold: 10 };
const AGES = [['0 to 7 days', 0, 7], ['8 to 30 days', 8, 30], ['31 to 60 days', 31, 60], ['Over 60 days', 61, Infinity]];
const OLD_DAYS = 30;
const COHORT_MONTHS = 3;
const ENOUGH_CLOSED = 30;

const OPEN = ['open', 'hold'];
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '');
const idOf = (v) => (v == null || v === '' ? '' : String(v));

function cleanLead(r) {
  return {
    id: idOf(r.id), owner: idOf(r.assigned_employee && r.assigned_employee.id), stage: String(r.stage || '').slice(0, 40),
    lost: r.is_lost === true, created: day(r.created_at), updated: String(r.updated_at || '').slice(0, 40),
  };
}
function cleanDeal(r) {
  const status = ['won', 'lost', 'hold'].includes(r.status) ? r.status : 'open';
  const value = Number(r.amount);
  return {
    id: idOf(r.id), lead_id: idOf(r.lead_id), owner: idOf(r.employee_id), stage: String(r.stage || '').slice(0, 40), status,
    value: r.amount != null && Number.isFinite(value) && value > 0 ? value : null,
    company: OPEN.includes(status) ? String(r.customer || '').trim().slice(0, 160) : '',
    sent: day(r.sent_at), created: day(r.created_at), updated: String(r.updated_at || '').slice(0, 40),
  };
}

/** The bar an open proposal belongs to; null when it is closed or the customer said no. */
function dealStage(d) {
  if (d.status === 'hold') return 'hold';
  if (d.status !== 'open' || d.stage === 'customer_rejected') return null;
  return d.stage === 'being_prepared' ? 'being_prepared' : 'sent';
}
const daysBetween = (a, b) => Math.max(0, Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000));
const total = (list) => list.reduce((a, d) => a + (d.value || 0), 0);

/**
 * @param {Set} ids the people whose leads and deals count
 * @param {function} nameOf owner id → name
 */
function summary({ leads, deals, ids, chances, today, nameOf }) {
  const mine = deals.filter((d) => ids.has(d.owner));
  const withDeal = new Map(deals.map((d) => [d.lead_id, d])); // one proposal per lead in the LMS, whoever owns it now
  const myLeads = leads.filter((l) => ids.has(l.owner));
  const waiting = myLeads.filter((l) => !l.lost && !withDeal.has(l.id));
  const known = new Set(LEAD_STAGES.map(([k]) => k));

  const open = mine.map((d) => ({ d, stage: dealStage(d) })).filter((x) => x.stage).map(({ d, stage }) => {
    const age = daysBetween(d.sent || d.created || today, today);
    const chance = chances[stage];
    return { id: d.id, company: d.company, owner: nameOf(d.owner), ownerId: d.owner, value: d.value, stage, chance, age, group: AGES.findIndex(([, a, b]) => age >= a && age <= b), expected: ((d.value || 0) * chance) / 100 };
  }).sort((a, b) => (b.value || 0) - (a.value || 0) || b.age - a.age);

  let from = monthStart(today);
  for (let i = 1; i < COHORT_MONTHS; i++) from = monthStart(addDays(from, -1));
  const cohort = myLeads.filter((l) => l.created >= from);
  const closed = mine.filter((d) => d.status === 'won' || d.status === 'lost');
  const old = open.filter((d) => d.age > OLD_DAYS);
  return {
    stages: [
      ...LEAD_STAGES.map(([key, label]) => ({ key, label, count: waiting.filter((l) => (known.has(l.stage) ? l.stage : LEAD_STAGES[0][0]) === key).length })),
      ...DEAL_STAGES.map(([key, label]) => { const x = open.filter((d) => d.stage === key); return { key, label, count: x.length, value: total(x) }; }),
    ],
    openLeads: waiting.length, openDeals: open.length, openValue: total(open), noValue: open.filter((d) => d.value == null).length,
    cohort: { from, ...conversion(cohort.filter((l) => (withDeal.get(l.id) || {}).status === 'won').length, cohort.length) },
    expected: Math.round(open.reduce((a, d) => a + d.expected, 0)),
    chances,
    // Real results next to the assumed chances, once there are enough of them to mean something.
    closed: closed.length >= ENOUGH_CLOSED ? { won: closed.filter((d) => d.status === 'won').length, of: closed.length } : null,
    ages: AGES.map(([label], i) => { const x = open.filter((d) => d.group === i); return { label, count: x.length, value: total(x) }; }),
    old: { days: OLD_DAYS, count: old.length, value: total(old) },
    deals: open.map(({ expected, ...d }) => d),
  };
}

module.exports = { CHANCES, DEAL_STAGES, cleanLead, cleanDeal, dealStage, summary };
