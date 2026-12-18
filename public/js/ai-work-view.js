/**
 * Chief of Staff › Work for AI employees (Tasks redesign stage 1).
 * The "ask" box and AI employees' tasks moved here from the Tasks page, which now holds
 * people's work only. Managers, admins and founders only (like the whole page).
 *
 * The list is grouped by what needs a person: approval first, then results to review, then
 * work in progress, then what finished in the last 7 days. A task opens in the same task
 * panel as on Tasks (run, approve, accept the result, comments).
 */
import { agentAsk } from './api.js';
import { STATUS_LABEL, PENDING_REASON_LABEL, relativeTime, escapeHtml as esc, agentKey } from './work-ui.js';

const WEEK = 7 * 86400000;
const GROUPS = [
  { key: 'approval', label: 'Needs your approval', test: (t) => t.status === 'pending' && t.pending_reason === 'awaiting_approval' },
  { key: 'review', label: 'Ready for your review', test: (t) => t.status === 'under_review' },
  { key: 'working', label: 'To do and in progress', test: (t) => ['todo', 'in_progress', 'pending'].includes(t.status) },
  { key: 'done', label: 'Finished in the last 7 days', test: (t, now) => ['completed', 'cancelled'].includes(t.status) && Number(t.completed_at || t.updated_at || 0) > now - WEEK },
];
const SHOW_DONE = 10;

export function initAiWorkView({ tasksView, toast }) {
  const $ = (id) => document.getElementById(id);
  const list = $('awList');
  if (!list || !tasksView) return { show: () => {}, refresh: () => {} };
  const state = { only: '', loading: false };
  const name = (id) => tasksView.person(id)?.name || 'AI employee';

  function fillWho() {
    const sel = $('awAskWho');
    const ai = tasksView.aiPeople();
    const keep = sel.value;
    const chief = ai.find((p) => /chief of staff/i.test(p.name));
    sel.innerHTML = ai.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    sel.value = keep && ai.some((p) => p.id === keep) ? keep : (chief || ai[0] || {}).id || '';
  }

  function chip(t) {
    if (t.status === 'pending' && t.pending_reason) {
      const tone = t.pending_reason === 'awaiting_approval' ? 'is-warn' : 'is-err';
      return `<span class="ex-chip ${tone}">${esc(PENDING_REASON_LABEL[t.pending_reason] || STATUS_LABEL.pending)}</span>`;
    }
    const tone = { completed: 'is-ok', under_review: 'is-busy', in_progress: 'is-busy', cancelled: '' }[t.status] || '';
    return `<span class="ex-chip ${tone}">${esc(STATUS_LABEL[t.status] || t.status)}</span>`;
  }

  function rowHtml(t) {
    const key = agentKey(name(t.assigned_to_id));
    return `<li><button type="button" class="aw-row" data-aw-open="${esc(t.id)}">
      <span class="tm-avatar tm-avatar-ai" ${key ? `data-agent="${key}"` : ''} aria-hidden="true">AI</span>
      <span class="aw-row-text"><span class="aw-row-title">${esc(t.title || 'Untitled')}</span>
        <span class="aw-row-meta">${esc(name(t.assigned_to_id))} · ${esc(relativeTime(Number(t.updated_at || t.created_at)))}</span></span>
      ${chip(t)}
    </button></li>`;
  }

  function render() {
    if (!tasksView.isLoaded()) { list.innerHTML = '<p class="work-empty">Loading…</p>'; return; }
    fillWho();
    const now = Date.now();
    const all = tasksView.aiTasks()
      .filter((t) => !state.only || t.assigned_to_id === state.only)
      .sort((a, b) => Number(b.updated_at || b.created_at || 0) - Number(a.updated_at || a.created_at || 0));
    const used = new Set();
    const groups = GROUPS.map((g) => {
      const items = all.filter((t) => !used.has(t.id) && g.test(t, now));
      items.forEach((t) => used.add(t.id));
      return { ...g, items: g.key === 'done' ? items.slice(0, SHOW_DONE) : items };
    }).filter((g) => g.items.length);
    const filter = state.only
      ? `<p class="aw-filter">Showing ${esc(name(state.only))} only. <button type="button" class="link-btn" data-aw-all>Show all AI employees</button></p>`
      : '';
    list.innerHTML = filter + (groups.length
      ? groups.map((g) => `<div class="aw-group"><h4>${g.label} <span class="cs-tab-count">${g.items.length}</span></h4><ul class="aw-rows">${g.items.map(rowHtml).join('')}</ul></div>`).join('')
      : `<p class="work-empty">${state.only ? 'No open or recent work for this AI employee.' : 'No work for AI employees yet. Ask one above.'}</p>`);
  }

  tasksView.onChange(render);

  list.addEventListener('click', (e) => {
    const open = e.target.closest('[data-aw-open]');
    if (open) { tasksView.openTask(open.dataset.awOpen, open); return; }
    if (e.target.closest('[data-aw-all]')) { state.only = ''; render(); }
  });

  $('awAskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('awAskText');
    const text = input.value.trim();
    if (text.length < 3) { input.focus(); return; }
    const btn = $('awAskBtn');
    const employeeId = $('awAskWho').value || undefined;
    btn.disabled = true;
    try {
      const data = await agentAsk({ text, employeeId });
      input.value = '';
      toast(`Task created. ${name(employeeId || data.task.assigned_to_id)} is working on it.`, 'success');
      await tasksView.refresh();
      await tasksView.openTaskById(data.task.id, btn);
    } catch (ex) {
      toast(ex.message || 'Could not create the task', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  return {
    /** Called when the Chief of Staff page opens. */
    refresh: async () => { render(); await tasksView.refresh(); },
    /** One AI employee's work (Chief of Staff › People › View tasks). */
    show: (id) => {
      state.only = id || '';
      render();
      $('awSection').scrollIntoView({ block: 'start', behavior: 'smooth' });
      $('awHead').setAttribute('tabindex', '-1');
      $('awHead').focus({ preventScroll: true });
    },
  };
}
