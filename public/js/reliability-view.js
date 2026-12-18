/**
 * Agent Controls › Reliability (Phase 06 stage 1d): the six measures of the manager's
 * roadmap for the last 7 or 30 days, how each connection is doing and the latest failures.
 * Everything comes from the Studio's own event log. Admins and founders only.
 * Answer accuracy comes from the test questions below the numbers (stage 1e).
 */
import { reliabilitySummary } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const icon = (n) => `<span class="material-symbols-outlined" aria-hidden="true">${n}</span>`;
const num = (n) => Number(n || 0).toLocaleString('en-IN');
const pct = (p) => `${Number(p).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const duration = (ms) => (ms == null ? '–' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} s`);
const when = (at) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const KIND = { agent: 'AI employee run', action: 'App action', ai: 'AI call', http: 'Server error', sync: 'LMS copy', email: 'Daily email', whatsapp: 'WhatsApp' };
export const AGENT_NAMES = { customer: 'Customer Executive', zara: 'Zara', sales: 'Sales Agent', research: 'Research Analyst', sdr: 'Sales Development Rep', data: 'Data Analyst', meeting: 'Meeting Prep', chief: 'Chief of Staff', executive: 'Executive Agent', deck: 'Deck Designer' };
const KIND_MANY = { agent: 'AI employee runs', action: 'app actions', ai: 'AI calls', http: 'server errors', sync: 'LMS copies', email: 'emails', whatsapp: 'WhatsApp messages' };

export function initReliabilityView(root) {
  const state = { days: 7, data: null, error: '', busy: false };

  /** Status with an icon and words, never colour alone. */
  const goal = (p, target) => (p == null ? '' : p >= target
    ? `<span class="ex-chip is-ok rel-chip">${icon('check_circle')}On target</span>`
    : `<span class="ex-chip is-warn rel-chip">${icon('warning')}Below ${target}%</span>`);

  function tile(label, value, note, chip = '') {
    return `<div class="rel-tile"><div class="rel-tile-head"><span class="rel-lab">${label}</span>${chip}</div><p class="rel-num">${value}</p><small>${note}</small></div>`;
  }

  function accuracyTile(s) {
    const a = s.accuracy;
    if (!a.of) return tile('Answer accuracy', '<span class="rel-none">Not measured yet</span>', 'No test answers were marked in this period. Add test questions below and mark the answers right or wrong.');
    const per = a.list.length > 1 ? ` ${a.list.slice(0, 3).map((r) => `${esc(AGENT_NAMES[r.agent] || r.agent)} ${pct(r.percent)}`).join(', ')}.` : '';
    return tile('Answer accuracy', pct(a.percent), `${num(a.ok)} of ${plural(a.of, 'checked answer')} ${a.ok === 1 ? 'was' : 'were'} right.${per}`, goal(a.percent, s.target));
  }

  function tilesHtml(s) {
    const t = s.tasks;
    const i = s.integrations;
    const r = s.response;
    const a = s.approvals;
    const fails = Object.entries(s.failures.byKind).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${num(n)} ${n === 1 ? (KIND[k] || k).toLowerCase() : KIND_MANY[k] || k}`).join(', ');
    return `<div class="rel-tiles">
      ${accuracyTile(s)}
      ${tile('Task success rate', t.of ? pct(t.percent) : '–', t.of ? `${num(t.ok)} of ${plural(t.of, 'AI employee run')} ended without an error. ${plural(t.completed, 'task')} completed, ${num(t.cancelled)} cancelled.` : `No AI employee runs in this period. ${plural(t.completed, 'task')} completed.`, goal(t.percent, s.target))}
      ${tile('Integration success', i.of ? pct(i.percent) : '–', i.of ? `${num(i.ok)} of ${num(i.of)} LMS copies, emails, WhatsApp messages and app actions worked.` : 'No connection was used in this period.', goal(i.percent, s.target))}
      ${tile('Failed executions', num(s.failures.count), s.failures.count ? `${fails}.` : 'Nothing failed in this period.', s.failures.count ? '' : `<span class="ex-chip is-ok rel-chip">${icon('check_circle')}None</span>`)}
      ${tile('Response time', r.ai.count ? duration(r.ai.median) : '–', r.ai.count ? `Typical AI answer. The slowest 5% took ${duration(r.ai.slow)} or more.${r.actions.count ? ` App actions: ${duration(r.actions.median)}.` : ''}${r.aiCutOff ? ` ${plural(r.aiCutOff, 'answer was', 'answers were')} cut off at the length limit.` : ''}${r.aiStopped ? ` ${plural(r.aiStopped, 'AI call was', 'AI calls were')} stopped at their time limit.` : ''}` : 'No AI answers in this period.')}
      ${tile('Approval rate', a.of ? pct(a.percent) : '–', a.of ? `${num(a.approved)} of ${plural(a.of, 'suggested action')} approved by a person.` : 'No suggested actions were decided in this period.')}
    </div>`;
  }

  function linksHtml(s) {
    if (!s.integrations.list.length) return '';
    return `<section class="rel-block"><h3>Connections</h3><ul class="rel-links">${s.integrations.list.map((l) => `<li>
      <span class="rel-link-name">${esc(l.name)}</span>
      <span class="sh-meter rel-meter" role="img" aria-label="${pct(l.percent)} worked"><span style="width:${l.percent}%"></span></span>
      <span class="rel-link-num"><strong>${pct(l.percent)}</strong> <small>${num(l.ok)} of ${num(l.of)}</small></span>
    </li>`).join('')}</ul></section>`;
  }

  function recentHtml(s) {
    const body = s.recent.length
      ? `<div class="sh-scroll" tabindex="0" role="region" aria-label="Latest failures"><table class="sh-table rel-table">
          <thead><tr><th scope="col" class="is-text">When</th><th scope="col" class="is-text">What</th><th scope="col" class="is-text">Reason</th></tr></thead>
          <tbody>${s.recent.map((f) => `<tr><td class="is-text"><span title="${esc(when(f.at))}">${esc(relativeTime(f.at))}</span></td>
            <th scope="row" class="is-text">${esc(KIND[f.kind] || f.kind)}<small>${esc(f.what || f.name)}</small><span class="rel-reason-m">${esc(f.error || 'No reason given')}</span></th>
            <td class="is-text rel-reason">${esc(f.error || 'No reason given')}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="work-empty">Nothing failed in this period.</p>';
    return `<section class="rel-block"><h3>Latest failures</h3>${body}</section>`;
  }

  function render() {
    const s = state.data;
    const periods = [[7, 'Last 7 days'], [30, 'Last 30 days']].map(([d, l]) => `<button type="button" data-rel-days="${d}" aria-pressed="${state.days === d}">${l}</button>`).join('');
    let body;
    if (state.error) body = `<p class="tm-form-error" role="alert">${esc(state.error)}</p>`;
    else if (!s) body = '<p class="work-empty">Loading…</p>';
    else {
      body = `${tilesHtml(s)}${linksHtml(s)}${recentHtml(s)}
        <p class="ex-note">From the Studio's own log of every AI call, agent run, app action, copy, email and server error. Kept for 30 days. The goal for success rates is ${s.target}%.${s.capped ? ' This period has many lines: only the latest 20,000 are counted.' : ''} Admins get an Inbox message when the same thing fails twice in a row.</p>`;
    }
    root.innerHTML = `<div class="rel-head"><div class="rel-periods" role="group" aria-label="Period">${periods}</div>
      <button type="button" class="utility-secondary" data-rel-refresh ${state.busy ? 'disabled' : ''}>${icon('refresh')}Refresh</button></div>${body}`;
  }

  async function load() {
    state.busy = true; state.error = '';
    render();
    try { state.data = (await reliabilitySummary(state.days)).summary; } catch (err) { state.error = err.message || 'The reliability numbers could not be read.'; }
    state.busy = false;
    render();
  }

  root.addEventListener('click', (e) => {
    const d = e.target.closest('[data-rel-days]');
    if (d && Number(d.dataset.relDays) !== state.days) { state.days = Number(d.dataset.relDays); state.data = null; load(); }
    if (e.target.closest('[data-rel-refresh]')) load();
  });

  return { load };
}
