/**
 * Tasks page — workload bar, filterable table / board, task side panel
 * (details, comments, activity), new task, exports and monthly report.
 *
 * Talks only to the existing /api/tasks endpoints. Permissions are enforced
 * server-side; the UI just avoids offering what the server would refuse.
 */

import {
  tasksList, tasksCreate, tasksUpdate, tasksDelete, tasksMonthlyReport,
  tasksAddComment, tasksActivity, tasksPeople, tasksComments,
  agentExecute, agentApprovals, agentDecide, agentRun, agentRunForTask,
  agentAccept, agentRevise,
} from './api.js';
import { renderMarkdown } from './markdown.js';
import { initMyDayView } from './my-day-view.js';
import {
  STATUS_LABEL, PRIORITY_LABEL, PENDING_REASON_LABEL, LOAD_STATES,
  isOpen, isLate, loadState, countLoad, workloadBarHtml, dueText,
  shortDate, dateTime, relativeTime, toDateInput, fromDateInput, initials,
  escapeHtml as esc, agentKey as agentKeyOf,
} from './work-ui.js';

const MANAGER_ROLES = ['admin', 'founder', 'manager'];
const DELETE_ROLES = ['admin', 'founder'];
const BOARD_COLUMNS = ['todo', 'in_progress', 'pending', 'under_review', 'completed'];
const LAYOUT_KEY = 'aculyze.tasks.layout';
const TAB_KEY = 'aculyze.tasks.tab';

const ACTIVITY_LABEL = {
  create: 'created the task',
  acknowledge: 'started work',
  progress_update: 'updated progress',
  status_change: 'changed the status',
  report_blocker: 'reported a blocker',
  add_comment: 'commented',
  chief_followup_nudge: 'asked for an update (Chief of Staff)',
  chief_followup_reassign: 'reassigned the task (Chief of Staff)',
  execution_started: 'started working on the task',
  execution_failed: 'got stuck and needs help',
  agent_tool_call: 'used a connected app',
  agent_tool_error: 'hit an error in a connected app',
  agent_tool_refused: 'tried a tool it is not allowed to use',
  agent_progress: 'reported progress',
  agent_requested_info: 'asked a question',
  agent_approval_requested: 'asked for approval',
  agent_action_approved: 'ran an approved action',
  agent_action_rejected: 'had an action rejected',
  agent_submitted: 'submitted a result for review',
  result_accepted: 'accepted the result',
  changes_requested: 'asked for changes',
  agent_notified: 'messaged a colleague',
  agent_created_followup: 'created a follow-up task',
};

/** Plain-language names for what an AI employee did, shown in live progress. */
const TOOL_LABEL = {
  'gmail.search': 'Searched Gmail',
  'gmail.get_message': 'Read an email',
  'gmail.create_draft': 'Drafted an email',
  'gmail.send_message': 'Email',
  'outlook.search_mail': 'Searched Outlook',
  'outlook.get_mail': 'Read an email',
  'outlook.create_draft': 'Drafted an email',
  'outlook.send_mail': 'Email',
  'calendar.list_events': 'Checked the calendar',
  'calendar.search_events': 'Searched the calendar',
  'calendar.create_event': 'Calendar event',
  'calendar.update_event': 'Calendar event',
  'mscalendar.list_events': 'Checked the calendar',
  'mscalendar.search_events': 'Searched the calendar',
  'drive.search_files': 'Searched Drive',
  'drive.get_file': 'Opened a Drive file',
  'docs.get_document': 'Read a document',
  'sheets.get_values': 'Read a spreadsheet',
  'onedrive.search_files': 'Searched OneDrive',
  'sharepoint.search_files': 'Searched SharePoint',
  'teams.search_messages': 'Searched Teams',
  'teams.get_messages': 'Read Teams messages',
  'teams.send_message': 'Teams message',
  'sales.getSales': 'Pulled sales',
  'sales.getSummary': 'Pulled the sales summary',
  'customers.search': 'Searched customers',
  'leads.getLeads': 'Pulled leads',
  'employees.getEmployees': 'Looked up employees',
  'lms.getSummary': 'Pulled the business summary',
  'canva.search_designs': 'Searched Canva',
  task__report_progress: 'Progress',
  task__submit_result: 'Submitted the result',
  task__request_info: 'Asked a question',
  task__notify_person: 'Messaged a colleague',
  task__create_followup: 'Created a follow-up task',
};

const AI_OUTCOME_TEXT = {
  submitted: 'Result submitted for your review. See the comments below.',
  needs_approval: 'Waiting for your approval before it continues.',
  needs_info: 'The AI employee asked a question. See the comments below.',
  failed: 'The run stopped before finishing.',
};

export function initTasksView({ toast, confirm, getUser }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-tasks');
  if (!root) return { refresh: async () => {} };

  const state = {
    tasks: [],
    people: new Map(),
    loaded: false,
    filters: { q: '', assignee: '', status: '', priority: '', load: '' },
    listeners: [],
    drawerHost: null,
    drawerWatch: null,
    layout: readLayout(),
    tab: readTab(),
    team: null, // Company tab: the manager whose team the list shows (or 'none')
    drawerTaskId: null,
    drawerOpener: null,
    aiTimer: null,
  };

  let myDay = null; // Tasks › My day, set up below

  /* ---------------- helpers ---------------- */
  const user = () => getUser() || {};
  const canManage = () => MANAGER_ROLES.includes(user().role);
  const canDelete = () => DELETE_ROLES.includes(user().role);
  const person = (id) => state.people.get(id);
  const personName = (id) => person(id)?.name || 'Unknown person';
  /** Identity colour key for an AI employee (theme-aurora.css --agent-*). */
  const agentKey = (id) => (person(id)?.kind === 'ai' ? agentKeyOf(person(id).name) : '');
  const agentAttr = (id) => (agentKey(id) ? ` data-agent="${agentKey(id)}"` : '');

  /** Tasks shows people's work only; AI employees' work is on the Chief of Staff page. */
  const peopleTasks = () => state.tasks.filter((t) => t.assigned_to_type !== 'ai');

  function readLayout() {
    try { return localStorage.getItem(LAYOUT_KEY) === 'board' ? 'board' : 'table'; } catch { return 'table'; }
  }
  function saveLayout(v) { try { localStorage.setItem(LAYOUT_KEY, v); } catch { /* private mode */ } }
  function readTab() {
    try { return localStorage.getItem(TAB_KEY) || 'day'; } catch { return 'day'; }
  }

  /**
   * A tab for each level (Tasks redesign stage 3): My day for everyone, My team for managers,
   * Company for founders and admins. Employees see My day only, without a tab bar.
   */
  const isLeader = () => ['admin', 'founder'].includes(user().role);
  function tabsFor() {
    return ['day', ...(canManage() ? ['team'] : []), ...(isLeader() ? ['company'] : [])];
  }
  function setTab(tab, focus = false) {
    const allowed = tabsFor();
    if (!allowed.includes(tab)) tab = 'day';
    state.tab = tab;
    try { localStorage.setItem(TAB_KEY, tab); } catch { /* private mode */ }
    $('tmTabs').hidden = allowed.length < 2;
    root.querySelectorAll('[data-tm-tab]').forEach((b) => {
      const on = b.dataset.tmTab === tab;
      b.hidden = !allowed.includes(b.dataset.tmTab);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    const list = tab === 'team' || tab === 'company';
    $('tmPanelDay').hidden = list;
    $('tmPanelAll').hidden = !list;
    if (list) $('tmPanelAll').setAttribute('aria-labelledby', tab === 'team' ? 'tmTabTeam' : 'tmTabCompany');
    root.querySelectorAll('[data-tm-all-only]').forEach((el) => { el.hidden = !list; });
    if (state.loaded) { fillPeopleSelects(); render(); }
  }

  /* ---------------- teams (from each person's manager, set in Admin) ---------------- */
  const humans = () => [...state.people.values()].filter((p) => p.kind === 'human');
  const teamOf = (managerId) => humans().filter((p) => p.managerId === managerId).map((p) => p.id);
  const NO_MANAGER = 'none';
  const noManager = () => humans().filter((p) => !p.managerId || !state.people.has(p.managerId)).map((p) => p.id);
  /** Whose tasks the list shows: null = everyone. */
  function scopeIds() {
    if (state.tab === 'team') return new Set(teamOf(user().id));
    if (state.tab === 'company' && state.team) return new Set(state.team === NO_MANAGER ? noManager() : teamOf(state.team));
    return null;
  }
  const scopedTasks = () => {
    const ids = scopeIds();
    return peopleTasks().filter((t) => !ids || ids.has(t.assigned_to_id));
  };
  function tally(ids, now) {
    const set = new Set(ids);
    const list = peopleTasks().filter((t) => set.has(t.assigned_to_id));
    return {
      open: list.filter(isOpen).length,
      late: list.filter((t) => isLate(t, now)).length,
      done: list.filter((t) => t.status === 'completed' && Number(t.completed_at || 0) > now - 7 * 86400000).length,
    };
  }
  const nums = (c) => `<span class="tm-team-nums"><span><b>${c.open}</b> open</span><span class="${c.late ? 'is-late' : ''}"><b>${c.late}</b> late</span><span><b>${c.done}</b> done in 7 days</span></span>`;

  function teamsHtml(now) {
    if (state.tab === 'team') {
      const ids = teamOf(user().id);
      if (!ids.length) return '<p class="work-empty">Nobody has you as their manager yet. An admin can set each person\'s manager on the Admin page.</p>';
      const cards = ids.map((id) => ({ id, name: personName(id), c: tally([id], now) }))
        .sort((a, b) => b.c.late - a.c.late || b.c.open - a.c.open || a.name.localeCompare(b.name));
      return `<ul class="tm-team-cards" aria-label="Your team">${cards.map((p) => `<li><button type="button" class="tm-team-card" data-tm-person="${esc(p.id)}" aria-pressed="${state.filters.assignee === p.id}">
        <span class="tm-team-name">${esc(p.name)}</span>${nums(p.c)}</button></li>`).join('')}</ul>`;
    }
    if (state.tab === 'company') {
      const managers = [...new Set(humans().map((p) => p.managerId).filter((id) => id && state.people.has(id)))];
      const rows = managers.map((id) => ({ key: id, name: `${personName(id)}'s team`, ids: teamOf(id) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const none = noManager();
      if (none.length) rows.push({ key: NO_MANAGER, name: 'No manager set', ids: none });
      return `<div class="sh-scroll" tabindex="0" role="region" aria-label="Teams"><table class="sh-table tm-teams-table">
        <thead><tr><th scope="col" class="is-text">Team</th><th scope="col">People</th><th scope="col">Open</th><th scope="col">Late</th><th scope="col">Done in 7 days</th></tr></thead>
        <tbody>${rows.map((r) => { const c = tally(r.ids, now); return `<tr class="${state.team === r.key ? 'is-picked' : ''}">
          <th scope="row" class="is-text"><button type="button" class="link-btn" data-tm-team="${esc(r.key)}" aria-pressed="${state.team === r.key}">${esc(r.name)}</button></th>
          <td>${r.ids.length}</td><td>${c.open}</td><td class="${c.late ? 'is-late' : 'is-zero'}">${c.late}</td><td>${c.done}</td></tr>`; }).join('')}</tbody></table></div>
        <p class="tm-team-pick">${state.team ? `Showing ${esc(rows.find((r) => r.key === state.team)?.name || 'one team')} below. <button type="button" class="link-btn" data-tm-team="">Show everyone</button>` : 'Showing everyone below. Choose a team to see only its tasks.'}</p>`;
    }
    return '';
  }

  function sortTasks(list) {
    const now = Date.now();
    const rank = (t) => (isLate(t, now) ? 0 : isOpen(t) ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b)
      || (Number(a.due_date) || Infinity) - (Number(b.due_date) || Infinity)
      || Number(b.created_at || 0) - Number(a.created_at || 0));
  }

  function filtered() {
    const f = state.filters;
    const q = f.q.trim().toLowerCase();
    const now = Date.now();
    return scopedTasks().filter((t) => {
      if (f.assignee && t.assigned_to_id !== f.assignee) return false;
      if (f.status && t.status !== f.status) return false;
      if (f.priority && t.priority !== f.priority) return false;
      if (f.load && loadState(t, now) !== f.load) return false;
      if (q) {
        const hay = `${t.title || ''} ${t.description || ''} ${t.task_code || t.id} ${personName(t.assigned_to_id)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function activeFilterCount() {
    return Object.values(state.filters).filter(Boolean).length;
  }

  /* ---------------- data ---------------- */
  async function refresh() {
    if (!getUser()) return;
    try {
      const [taskData, peopleData] = await Promise.all([
        tasksList({ limit: 1000 }),
        tasksPeople().catch(() => ({ people: [] })),
      ]);
      state.tasks = taskData.tasks || [];
      state.people = new Map((peopleData.people || []).map((p) => [p.id, p]));
      state.loaded = true;
      if (myDay) myDay.loadSales(); // Today's sales card (morning plan stage 4); never blocks the list
      setTab(state.tab); // the tabs depend on the signed-in person's role
      fillPeopleSelects();
      render();
      if ($('tmReports')?.open) loadReport();
    } catch (err) {
      $('tmSummary').textContent = 'Tasks could not be loaded. Check your connection and refresh.';
      toast(err.message || 'Tasks could not be loaded', 'error');
    }
  }

  function fillPeopleSelects() {
    const sorted = [...state.people.values()].sort((a, b) => a.name.localeCompare(b.name));
    const ids = scopeIds();
    const opts = (first, scoped = false) => `<option value="">${first}</option>`
      + sorted.filter((p) => p.kind === 'human' && (!scoped || !ids || ids.has(p.id))).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    const a = $('tmAssignee');
    if (a) {
      if (state.filters.assignee && ids && !ids.has(state.filters.assignee)) state.filters.assignee = '';
      a.innerHTML = opts('Everyone', true); // the heading says whose tasks these are
      a.value = state.filters.assignee;
    }
    const r = $('tmReportPerson');
    if (r) { const v = r.value; r.innerHTML = opts('Whole company'); r.value = v; }
  }

  /* ---------------- render ---------------- */
  function render() {
    state.listeners.forEach((fn) => { try { fn(); } catch { /* a listener's own problem */ } });
    const now = Date.now();
    const mine = scopedTasks();
    $('tmTeams').innerHTML = teamsHtml(now);
    const counts = countLoad(mine, now);
    const open = LOAD_STATES.reduce((n, s) => n + counts[s.key], 0);

    // Summary sentence: the first thing to read.
    const bits = [];
    if (counts.late) bits.push(`${counts.late} late`);
    if (counts.blocked) bits.push(`${counts.blocked} blocked`);
    const who = state.tab === 'team' ? 'Your team: '
      : state.tab === 'company' ? (state.team === NO_MANAGER ? 'People without a manager: ' : state.team ? `${personName(state.team)}'s team: ` : 'Whole company: ')
        : '';
    $('tmSummary').textContent = who + (!mine.length
      ? 'no tasks yet.'
      : open === 0
        ? 'everything is done, nothing open right now.'
        : `${open} open task${open === 1 ? '' : 's'}${bits.length ? `, ${bits.join(' and ')}` : ', all on schedule'}.`);

    $('tmBar').innerHTML = workloadBarHtml(counts);
    $('tmLegend').innerHTML = LOAD_STATES.map((s) => `
      <button type="button" class="wl-key wl-key-${s.key}" data-tm-load="${s.key}"
        aria-pressed="${state.filters.load === s.key}" ${counts[s.key] ? '' : 'disabled'}>
        <span class="wl-swatch wl-${s.key}" aria-hidden="true"></span>
        <span class="wl-key-label">${s.label}</span>
        <span class="wl-key-count">${counts[s.key]}</span>
      </button>`).join('');

    const list = sortTasks(filtered());
    const count = activeFilterCount();
    $('tmClear').hidden = count === 0;
    const hidden = ['assignee', 'status', 'priority'].filter((k) => state.filters[k]).length; // behind the Filters button on a phone
    $('tmFilterCount').hidden = !hidden;
    $('tmFilterCount').textContent = hidden;
    $('tmResultCount').textContent = count
      ? `Showing ${list.length} of ${mine.length}`
      : `${mine.length} task${mine.length === 1 ? '' : 's'}`;

    const empty = $('tmEmpty');
    if (!list.length) {
      empty.hidden = false;
      empty.innerHTML = mine.length
        ? 'No tasks match these filters. <button type="button" class="link-btn" data-tm-clear>Clear filters</button>'
        : 'No tasks yet. Use <strong>New task</strong> to assign the first one.';
    } else {
      empty.hidden = true;
    }

    const board = state.layout === 'board';
    $('tmTableWrap').hidden = board || !list.length;
    $('tmBoard').hidden = !board || !mine.length;
    root.querySelectorAll('[data-tm-layout]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tmLayout === state.layout)));

    if (board) renderBoard(filtered()); else renderTable(list);
    // On My day the heading describes your own list; on All tasks, everyone's.
    const day = myDay ? myDay.render() : '';
    if (state.tab === 'day' && day && state.loaded) $('tmSummary').textContent = day;
  }

  function assigneeHtml(t) {
    const p = person(t.assigned_to_id);
    const kind = (p?.kind || t.assigned_to_type) === 'ai' ? '<span class="tm-who-kind">AI employee</span>' : '';
    return `<span class="tm-who">
      <span class="tm-avatar tm-avatar-${(p?.kind || t.assigned_to_type) === 'ai' ? 'ai' : 'human'}"${agentAttr(t.assigned_to_id)} aria-hidden="true">${esc(initials(p?.name))}</span>
      <span class="tm-who-text"><span class="tm-who-name">${esc(personName(t.assigned_to_id))}</span>${kind}</span>
    </span>`;
  }

  function statusHtml(t) {
    const reason = t.status === 'pending' && t.pending_reason ? PENDING_REASON_LABEL[t.pending_reason] : '';
    return `<span class="tm-status tm-status-${esc(t.status)}">${esc(STATUS_LABEL[t.status] || t.status)}</span>`
      + (reason && reason !== 'Blocked' ? `<span class="tm-sub">${esc(reason)}</span>` : '');
  }

  function priorityHtml(t) {
    const p = t.priority || 'medium';
    return `<span class="tm-pri tm-pri-${esc(p)}"><span class="tm-pri-mark" aria-hidden="true"></span>${esc(PRIORITY_LABEL[p] || p)}</span>`;
  }

  function dueHtml(t) {
    const d = dueText(t);
    return `<span class="tm-due tm-due-${d.tone}">${esc(d.text)}</span>`;
  }

  function renderTable(list) {
    $('tmRows').innerHTML = list.map((t) => `
      <tr data-tm-open="${esc(t.id)}" tabindex="0" class="${isLate(t) ? 'is-late' : ''} ${isOpen(t) ? '' : 'is-closed'}">
        <td data-label="Task">
          <span class="tm-title">${esc(t.title || 'Untitled')}</span>
        </td>
        <td data-label="Assignee">${assigneeHtml(t)}</td>
        <td data-label="Priority">${priorityHtml(t)}</td>
        <td data-label="Status">${statusHtml(t)}</td>
        <td data-label="Due">${dueHtml(t)}</td>
      </tr>`).join('');
  }

  function renderBoard(list) {
    const now = Date.now();
    const recentDone = (t) => Number(t.completed_at || t.updated_at || 0) > now - 14 * 86400000;
    $('tmBoard').innerHTML = BOARD_COLUMNS.map((status) => {
      let items = sortTasks(list.filter((t) => t.status === status));
      let note = '';
      if (status === 'completed') {
        const all = items.length;
        items = items.filter(recentDone).slice(0, 20);
        if (all > items.length) note = `<p class="tm-col-note">Showing work finished in the last 14 days.</p>`;
      }
      return `<section class="tm-col" data-tm-drop="${status}" aria-label="${STATUS_LABEL[status]}">
        <header class="tm-col-head"><h3>${STATUS_LABEL[status]}</h3><span class="tm-col-count">${items.length}</span></header>
        <div class="tm-col-body">
          ${items.map((t) => `
            <article class="tm-card ${isLate(t) ? 'is-late' : ''}" draggable="true" data-tm-open="${esc(t.id)}" data-tm-drag="${esc(t.id)}" tabindex="0">
              <h4 class="tm-card-title">${esc(t.title || 'Untitled')}</h4>
              <div class="tm-card-meta">${priorityHtml(t)}${dueHtml(t)}</div>
              ${assigneeHtml(t)}
            </article>`).join('') || '<p class="tm-col-empty">Nothing here</p>'}
          ${note}
        </div>
      </section>`;
    }).join('');
  }

  /* ---------------- board drag and drop ---------------- */
  let dragId = null;
  $('tmBoard').addEventListener('dragstart', (e) => {
    const card = e.target.closest('[data-tm-drag]');
    if (!card) return;
    dragId = card.dataset.tmDrag;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    card.classList.add('is-dragging');
  });
  $('tmBoard').addEventListener('dragend', (e) => {
    e.target.closest('[data-tm-drag]')?.classList.remove('is-dragging');
    root.querySelectorAll('.tm-col.is-over').forEach((c) => c.classList.remove('is-over'));
  });
  $('tmBoard').addEventListener('dragover', (e) => {
    const col = e.target.closest('[data-tm-drop]');
    if (!col || !dragId) return;
    e.preventDefault();
    root.querySelectorAll('.tm-col.is-over').forEach((c) => c !== col && c.classList.remove('is-over'));
    col.classList.add('is-over');
  });
  $('tmBoard').addEventListener('drop', async (e) => {
    const col = e.target.closest('[data-tm-drop]');
    if (!col || !dragId) return;
    e.preventDefault();
    col.classList.remove('is-over');
    const task = state.tasks.find((t) => t.id === dragId);
    const status = col.dataset.tmDrop;
    dragId = null;
    if (!task || task.status === status) return;
    const prev = task.status;
    task.status = status; // optimistic
    render();
    try {
      const { task: saved } = await tasksUpdate(task.id, { status });
      Object.assign(task, saved);
      toast(`Moved to ${STATUS_LABEL[status]}`, 'success');
      render();
    } catch (err) {
      task.status = prev;
      render();
      toast(err.message || 'That task could not be moved', 'error');
    }
  });

  /* ---------------- side panel ---------------- */
  const drawer = $('tmDrawer');
  const scrim = $('tmScrim');
  // The page sits inside containers that break position:fixed, so the panel
  // lives directly under <body> to cover the whole window.
  document.body.append(scrim, drawer);
  // ...which means it must close itself when the user leaves the page it was opened on
  // (Tasks, or the Chief of Staff page for AI employees' work).
  function watchHost() {
    state.drawerWatch?.disconnect();
    state.drawerHost = document.querySelector('.agent-view.active') || root;
    state.drawerWatch = new MutationObserver(() => {
      if (!state.drawerHost.classList.contains('active') && !drawer.hidden) closeDrawer();
    });
    state.drawerWatch.observe(state.drawerHost, { attributes: true, attributeFilter: ['class'] });
  }

  function openDrawer(opener) {
    state.drawerOpener = opener || document.activeElement;
    watchHost();
    drawer.hidden = false;
    scrim.hidden = false;
    document.body.classList.add('work-drawer-open');
    requestAnimationFrame(() => drawer.classList.add('is-open'));
    document.addEventListener('keydown', drawerKeys);
  }

  function closeDrawer() {
    drawer.classList.remove('is-open');
    drawer.hidden = true;
    scrim.hidden = true;
    document.body.classList.remove('work-drawer-open');
    state.drawerTaskId = null;
    stopAiWatch();
    state.drawerWatch?.disconnect();
    document.removeEventListener('keydown', drawerKeys);
    state.drawerOpener?.focus?.();
  }

  function drawerKeys(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); return; }
    if (e.key !== 'Tab') return;
    const f = [...drawer.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  /** People only; an AI employee's task can still be handed to another AI employee or a person. */
  function peopleOptions(selected, withAi = false) {
    const sorted = [...state.people.values()].sort((a, b) => a.name.localeCompare(b.name));
    const opt = (p) => `<option value="${esc(p.kind)}:${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`;
    // Only people you may give tasks to (stage 4; the server checks too). The current
    // assignee stays in the list so an existing task still shows who has it.
    const me = user().id;
    const may = (p) => isLeader() || p.id === me || p.id === selected || (canManage() && p.managerId === me);
    const humans = sorted.filter((p) => p.kind === 'human' && may(p)).map(opt).join('');
    return `<option value="" disabled ${selected ? '' : 'selected'}>Choose someone</option>`
      + (withAi ? `<optgroup label="People">${humans}</optgroup><optgroup label="AI employees">${sorted.filter((p) => p.kind === 'ai').map(opt).join('')}</optgroup>` : humans);
  }

  function formHtml(t, { isNew }) {
    const manage = isNew || canManage();
    const dis = manage ? '' : 'disabled';
    const status = t.status || 'todo';
    return `
      <form class="tm-form" id="tmForm" novalidate>
        <label class="tm-field">
          <span>Title</span>
          <input name="title" type="text" maxlength="300" required value="${esc(t.title || '')}" ${dis}
            placeholder="What needs to be done">
        </label>
        <label class="tm-field">
          <span>Details</span>
          <textarea name="description" rows="4" maxlength="5000" placeholder="Context, links, what done looks like">${esc(t.description || '')}</textarea>
        </label>
        <div class="tm-field-row">
          <label class="tm-field">
            <span>Assignee</span>
            <select name="assignee" required ${dis}>${peopleOptions(t.assigned_to_id, t.assigned_to_type === 'ai')}</select>
          </label>
          <label class="tm-field">
            <span>Due date</span>
            <input name="due" type="date" value="${toDateInput(t.due_date)}" ${dis}>
          </label>
        </div>
        <div class="tm-field-row">
          <label class="tm-field">
            <span>Priority</span>
            <select name="priority" ${dis}>
              ${Object.entries(PRIORITY_LABEL).map(([k, v]) => `<option value="${k}" ${k === (t.priority || 'medium') ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
          </label>
          ${isNew ? '' : `<label class="tm-field">
            <span>Status</span>
            <select name="status">
              ${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${k === status ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
          </label>`}
        </div>
        ${isNew ? '' : `<label class="tm-field" data-tm-reason ${status === 'pending' ? '' : 'hidden'}>
          <span>What is it waiting on?</span>
          <select name="pending_reason">
            ${Object.entries(PENDING_REASON_LABEL).map(([k, v]) => `<option value="${k}" ${k === t.pending_reason ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </label>`}
        ${manage ? '' : '<p class="tm-hint">You can update the status and details of your own task. A manager can change the rest.</p>'}
        <p class="tm-form-error" id="tmFormError" role="alert" hidden></p>
        <div class="tm-form-actions">
          <button type="submit" class="utility-primary" id="tmSave">${isNew ? 'Create task' : 'Save changes'}</button>
          ${!isNew && canDelete() ? '<button type="button" class="tm-danger-link" id="tmDelete">Delete task</button>' : ''}
        </div>
      </form>`;
  }

  function openNew(opener) {
    state.drawerTaskId = null;
    $('tmDrawerTitle').textContent = 'New task';
    $('tmDrawerMeta').textContent = 'Give work to a person. Work for AI employees is on the Chief of Staff page.';
    $('tmDrawerBody').innerHTML = formHtml({}, { isNew: true });
    openDrawer(opener);
    wireForm(null);
    drawer.querySelector('[name="title"]')?.focus();
  }

  async function openTask(id, opener) {
    const t = state.tasks.find((x) => x.id === id);
    if (!t) return;
    state.drawerTaskId = id;
    $('tmDrawerTitle').textContent = t.title || 'Untitled';
    const by = t.assigned_by_id ? `Assigned by ${personName(t.assigned_by_id)}` : '';
    $('tmDrawerMeta').textContent = [t.task_code || t.id, by, t.created_at ? `created ${shortDate(t.created_at)}` : ''].filter(Boolean).join(', ');
    stopAiWatch();
    const aiRunnable = t.assigned_to_type === 'ai' && (canManage() || isRequester(t)) && !['completed', 'cancelled'].includes(t.status);
    $('tmDrawerBody').innerHTML = `
      ${aiRunnable ? `
      <section class="tm-ai"${agentAttr(t.assigned_to_id)} aria-labelledby="tmAiHead">
        <div class="tm-ai-head">
          <span class="tm-ai-badge" aria-hidden="true">AI</span>
          <h3 id="tmAiHead">${esc(personName(t.assigned_to_id))}</h3>
          <span class="tm-ai-state" id="tmAiState"></span>
        </div>
        <p class="tm-ai-note">Works with the apps you have connected. Anything it sends or creates waits for your approval.</p>
        <div id="tmAiApproval"></div>
        <div id="tmAiLive" aria-live="polite"></div>
        <div id="tmAiReview"></div>
        <div class="tm-ai-actions" id="tmAiActions">
          <button type="button" class="utility-primary" id="tmAiRun">Run with AI</button>
        </div>
      </section>` : ''}
      ${formHtml(t, { isNew: false })}
      <section class="tm-thread" aria-labelledby="tmCommentsHead">
        <h3 id="tmCommentsHead">Comments</h3>
        <ol class="tm-comments" id="tmComments"><li class="tm-loading">Loading comments…</li></ol>
        <form class="tm-comment-form" id="tmCommentForm">
          <label class="sr-only" for="tmCommentText">Add a comment</label>
          <textarea id="tmCommentText" rows="2" maxlength="2000" placeholder="Write an update or ask a question"></textarea>
          <button type="submit" class="utility-secondary">Post comment</button>
        </form>
      </section>
      <section class="tm-thread" aria-labelledby="tmActivityHead">
        <h3 id="tmActivityHead">Activity</h3>
        <ol class="tm-activity" id="tmActivity"><li class="tm-loading">Loading activity…</li></ol>
      </section>`;
    openDrawer(opener);
    wireForm(t);
    if (aiRunnable) wireAi(t);
    $('tmDrawerClose').focus();
    loadThread(t.id);
  }

  /* ---------------- AI employee runs (Phase 04.1b) ---------------- */
  function isRequester(t) {
    const me = user().id;
    return !!me && (t.assigned_by_id === me || t.initiating_user_id === me);
  }

  function stepLabel(tool) {
    return TOOL_LABEL[tool] || String(tool || '').replace(/^task__/, '').replace(/[._]/g, ' ');
  }

  function aiStepsHtml(steps) {
    if (!steps || !steps.length) return '';
    return `<ol class="tm-ai-steps">${steps.map((s) => `<li class="${s.ok ? 'is-ok' : 'is-err'}">
      <span class="tm-ai-step-ico" aria-hidden="true">${s.ok ? '✓' : '!'}</span>
      <span><strong>${esc(stepLabel(s.tool))}</strong>${s.text ? ` <span class="tm-ai-step-text">${esc(s.text)}</span>` : ''}</span></li>`).join('')}</ol>`;
  }

  function setAiState(text, tone = '') {
    const el = $('tmAiState');
    if (!el) return;
    el.textContent = text || '';
    el.className = `tm-ai-state${tone ? ` is-${tone}` : ''}`;
  }

  function setRunButton({ hidden = false, label = 'Run with AI', primary = true } = {}) {
    const btn = $('tmAiRun');
    if (!btn) return;
    btn.hidden = hidden;
    btn.disabled = false;
    btn.textContent = label;
    btn.className = primary ? 'utility-primary' : 'utility-secondary';
  }

  function renderLive(run) {
    const box = $('tmAiLive');
    if (!box) return;
    if (run.status === 'running') {
      box.innerHTML = `<div class="tm-ai-progress">
          <p class="tm-ai-phase"><span class="tm-ai-spinner" aria-hidden="true"></span>${esc(run.phase || 'Working…')}</p>
          ${aiStepsHtml(run.steps)}
        </div>`;
      return;
    }
    const msg = AI_OUTCOME_TEXT[run.outcome] || 'Run finished.';
    const err = run.outcome === 'failed' && run.error ? `<p class="tm-ai-error">${esc(run.error)}</p>` : '';
    box.innerHTML = `<p class="tm-ai-outcome is-${esc(run.outcome || 'unknown')}">${esc(msg)}</p>${err}
      ${run.steps && run.steps.length ? `<details class="tm-ai-trace"><summary>What it did (${run.steps.length} step${run.steps.length === 1 ? '' : 's'})</summary>${aiStepsHtml(run.steps)}</details>` : ''}`;
  }

  function stopAiWatch() {
    if (state.aiTimer) clearTimeout(state.aiTimer);
    state.aiTimer = null;
  }

  /** Poll a background run and render each step as it lands. */
  function watchRun(task, executionId) {
    stopAiWatch();
    setAiState('Working', 'busy');
    setRunButton({ hidden: true });
    $('tmAiReview') && ($('tmAiReview').innerHTML = '');
    const tick = async () => {
      if (state.drawerTaskId !== task.id) return stopAiWatch();
      let run = null;
      try { run = (await agentRun(executionId)).run; } catch { /* transient — retry */ }
      if (state.drawerTaskId !== task.id) return stopAiWatch();
      if (run) renderLive(run);
      if (run && run.status === 'done') {
        stopAiWatch();
        if (run.outcome === 'submitted') toast('Result ready for review', 'success');
        await afterAiRun(task);
        return;
      }
      state.aiTimer = setTimeout(tick, 1200);
    };
    tick();
  }

  /** Paint the AI panel for the task's current state. */
  async function refreshAi(task) {
    if (!$('tmAiRun')) return;
    let pending = [];
    let latest = null;
    try {
      const [a, r] = await Promise.all([agentApprovals(task.id).catch(() => null), agentRunForTask(task.id).catch(() => null)]);
      pending = (a && a.approvals) || [];
      latest = r && r.run;
    } catch { /* show defaults */ }
    if (state.drawerTaskId !== task.id) return;

    if (latest && latest.status === 'running') { watchRun(task, latest.executionId); return; }
    if (latest && !$('tmAiLive').innerHTML) renderLive(latest);

    renderApproval(task, pending[0]);
    renderReview(task);

    if (pending[0] || task.pending_reason === 'awaiting_approval') {
      setAiState('Needs your approval', 'warn');
      setRunButton({ hidden: true });
    } else if (task.status === 'under_review') {
      setAiState('Ready for review', 'ok');
      setRunButton({ label: 'Run again from scratch', primary: false });
    } else if (task.pending_reason === 'waiting_for_info') {
      setAiState('Asked a question', 'warn');
      setRunButton({ label: 'Run again' });
    } else if (task.pending_reason === 'blocked') {
      setAiState('Stopped', 'err');
      setRunButton({ label: 'Try again' });
    } else {
      setAiState('');
      setRunButton({ label: latest ? 'Run again' : 'Run with AI' });
    }
  }

  function renderReview(task) {
    const box = $('tmAiReview');
    if (!box) return;
    if (task.status !== 'under_review') { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="tm-ai-review">
        <p class="tm-ai-review-title">Is this result what you needed?</p>
        <p class="tm-ai-note">The full result is in the comments below.</p>
        <div class="tm-ai-actions">
          <button type="button" class="utility-secondary" id="tmAiChanges">Ask for changes</button>
          <button type="button" class="utility-primary" id="tmAiAccept">Accept result</button>
        </div>
        <form class="tm-ai-revise" id="tmAiReviseForm" hidden>
          <label for="tmAiFeedback">What should change?</label>
          <textarea id="tmAiFeedback" rows="3" maxlength="2000" placeholder="For example: make it shorter, only include clients, add a reply draft for the first email"></textarea>
          <div class="tm-ai-actions">
            <button type="button" class="utility-secondary" id="tmAiReviseCancel">Cancel</button>
            <button type="submit" class="utility-primary">Send and run again</button>
          </div>
        </form>
      </div>`;
    $('tmAiAccept').addEventListener('click', async () => {
      $('tmAiAccept').disabled = true;
      try {
        await agentAccept(task.id);
        toast('Result accepted. Task completed.', 'success');
        await refresh();
        closeDrawer();
      } catch (ex) {
        toast(ex.message || 'Could not accept the result', 'error');
        $('tmAiAccept').disabled = false;
      }
    });
    const form = $('tmAiReviseForm');
    $('tmAiChanges').addEventListener('click', () => { form.hidden = false; $('tmAiFeedback').focus(); });
    $('tmAiReviseCancel').addEventListener('click', () => { form.hidden = true; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const feedback = $('tmAiFeedback').value.trim();
      if (!feedback) { $('tmAiFeedback').focus(); return; }
      form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        const data = await agentRevise(task.id, feedback);
        $('tmAiLive').innerHTML = '';
        loadThread(task.id);
        watchRun(task, data.executionId);
      } catch (ex) {
        toast(ex.message || 'Could not request changes', 'error');
        form.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      }
    });
  }

  function renderApproval(task, a) {
    const slot = $('tmAiApproval');
    if (!slot) return;
    if (!a) {
      slot.innerHTML = task.pending_reason === 'awaiting_approval'
        ? '<p class="tm-ai-note">An action is waiting for approval by the person who started this run.</p>'
        : '';
      return;
    }
    const c = a.confirm || {};
    const rows = (c.preview || []).map((p) => `<dt>${esc(p.label || '')}</dt><dd>${esc(p.value || '')}</dd>`).join('');
    slot.innerHTML = `<div class="tm-ai-approval" role="group" aria-labelledby="tmAiApprTitle">
        <p class="tm-ai-appr-title" id="tmAiApprTitle">${esc(c.icon || '🔐')} ${esc(c.title || `Run ${a.tool}?`)}</p>
        ${rows ? `<dl class="tm-ai-preview">${rows}</dl>` : `<pre class="tm-ai-args">${esc(JSON.stringify(a.args, null, 2))}</pre>`}
        <label class="sr-only" for="tmAiReason">Reason for rejecting (optional)</label>
        <input id="tmAiReason" type="text" maxlength="300" placeholder="Reason if you reject (optional)">
        <div class="tm-ai-actions">
          <button type="button" class="utility-secondary" data-ai-decide="reject">Reject</button>
          <button type="button" class="utility-primary" data-ai-decide="approve">${esc(c.verb || 'Approve')}</button>
        </div>
      </div>`;
    slot.querySelectorAll('[data-ai-decide]').forEach((btn) => btn.addEventListener('click', async () => {
      const approve = btn.dataset.aiDecide === 'approve';
      slot.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        const data = await agentDecide(a.id, approve, $('tmAiReason')?.value || '');
        slot.innerHTML = '';
        toast(approve ? 'Approved. Continuing…' : 'Rejected. Continuing…', 'success');
        if (data.executionId) watchRun(task, data.executionId);
      } catch (ex) {
        toast(ex.message || 'That decision could not be saved', 'error');
        slot.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      }
    }));
  }

  async function afterAiRun(task) {
    await refresh();
    const fresh = state.tasks.find((x) => x.id === task.id);
    if (fresh) Object.assign(task, fresh);
    if (state.drawerTaskId !== task.id) return;
    const statusSel = $('tmForm')?.querySelector('[name="status"]');
    if (statusSel && fresh) statusSel.value = fresh.status;
    loadThread(task.id);
    refreshAi(task);
  }

  function wireAi(task) {
    refreshAi(task);
    $('tmAiRun')?.addEventListener('click', async () => {
      const btn = $('tmAiRun');
      btn.disabled = true;
      $('tmAiLive').innerHTML = '';
      try {
        const data = await agentExecute(task.assigned_to_id, task.id);
        watchRun(task, data.executionId);
      } catch (ex) {
        $('tmAiLive').innerHTML = `<p class="tm-ai-error">${esc(ex.message)}</p>`;
        btn.disabled = false;
      }
    });
  }

  async function loadThread(id) {
    const [c, a] = await Promise.all([
      tasksComments(id).catch(() => null),
      tasksActivity(id).catch(() => null),
    ]);
    if (state.drawerTaskId !== id) return;
    const comments = c?.comments || [];
    $('tmComments').innerHTML = c === null
      ? '<li class="tm-loading">Comments could not be loaded.</li>'
      : comments.length
        ? comments.map((m) => `<li class="tm-comment">
            <span class="tm-avatar tm-avatar-${m.author_type === 'ai' ? 'ai' : 'human'}"${m.author_type === 'ai' ? agentAttr(m.author_id) : ''} aria-hidden="true">${esc(initials(personName(m.author_id)))}</span>
            <div><p class="tm-comment-head"><strong>${esc(personName(m.author_id))}</strong> <time datetime="${new Date(Number(m.created_at)).toISOString()}" title="${esc(dateTime(m.created_at))}">${esc(relativeTime(m.created_at))}</time></p>
            <div class="tm-comment-body md">${renderMarkdown(String(m.content || '').replace(/\[task:[\w-]+\]/g, '').trim())}</div></div>
          </li>`).join('')
        : '<li class="tm-loading">No comments yet.</li>';
    const activity = (a?.activity || []).slice().sort((x, y) => Number(y.created_at) - Number(x.created_at));
    $('tmActivity').innerHTML = activity.length
      ? activity.map((ev) => `<li><strong>${esc(personName(ev.actor_id))}</strong> ${esc(ACTIVITY_LABEL[ev.action] || String(ev.action).replace(/_/g, ' '))}
          <time title="${esc(dateTime(ev.created_at))}">${esc(relativeTime(ev.created_at))}</time></li>`).join('')
      : '<li class="tm-loading">No activity recorded yet.</li>';
  }

  function wireForm(task) {
    const form = $('tmForm');
    const status = form.querySelector('[name="status"]');
    status?.addEventListener('change', () => {
      const reason = form.querySelector('[data-tm-reason]');
      if (reason) reason.hidden = status.value !== 'pending';
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('tmFormError');
      err.hidden = true;
      const fd = new FormData(form);
      const title = String(fd.get('title') || '').trim();
      const assignee = String(fd.get('assignee') || '');
      if (!task || canManage()) {
        if (!title) { showFormError('Give the task a title.'); form.querySelector('[name="title"]').focus(); return; }
        if (!assignee) { showFormError('Choose who the task is for.'); form.querySelector('[name="assignee"]').focus(); return; }
      }
      const [kind, id] = assignee.split(':');
      const save = $('tmSave');
      save.disabled = true;
      try {
        if (!task) {
          const due = fromDateInput(fd.get('due'));
          await tasksCreate({
            title,
            description: String(fd.get('description') || '').trim(),
            assignedTo: { type: kind, id },
            priority: fd.get('priority'),
            dueDate: due ? new Date(due).toISOString() : undefined,
          });
          toast('Task created', 'success');
          closeDrawer();
        } else {
          const updates = {};
          const desc = String(fd.get('description') || '');
          if (desc !== (task.description || '')) updates.description = desc;
          const st = fd.get('status');
          if (st && st !== task.status) updates.status = st;
          if (st === 'pending') {
            const r = fd.get('pending_reason');
            if (r && r !== task.pending_reason) updates.pending_reason = r;
          }
          if (canManage()) {
            if (title !== task.title) updates.title = title;
            if (id && id !== task.assigned_to_id) { updates.assigned_to_id = id; updates.assigned_to_type = kind; }
            if (fd.get('priority') !== task.priority) updates.priority = fd.get('priority');
            const due = fromDateInput(fd.get('due'));
            if (toDateInput(due) !== toDateInput(task.due_date)) updates.due_date = due;
          }
          if (!Object.keys(updates).length) { toast('No changes to save', 'info'); save.disabled = false; return; }
          const { task: saved } = await tasksUpdate(task.id, updates);
          Object.assign(task, saved);
          toast('Changes saved', 'success');
          $('tmDrawerTitle').textContent = task.title || 'Untitled';
          loadThread(task.id);
        }
        await refresh();
      } catch (ex) {
        showFormError(ex.message || 'That could not be saved.');
      } finally {
        save.disabled = false;
      }
    });

    $('tmDelete')?.addEventListener('click', async () => {
      const ok = await confirm({
        title: 'Delete this task?',
        detail: `"${task.title}" and its comments will be removed for everyone. This cannot be undone.`,
        okLabel: 'Delete task',
        cancelLabel: 'Keep task',
      });
      if (!ok) return;
      try {
        await tasksDelete(task.id);
        toast('Task deleted', 'info');
        closeDrawer();
        await refresh();
      } catch (ex) {
        showFormError(ex.message || 'The task could not be deleted.');
      }
    });

    $('tmCommentForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const box = $('tmCommentText');
      const content = box.value.trim();
      if (!content) { box.focus(); return; }
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      try {
        await tasksAddComment(task.id, content);
        box.value = '';
        loadThread(task.id);
      } catch (ex) {
        toast(ex.message || 'The comment could not be posted', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  function showFormError(msg) {
    const err = $('tmFormError');
    err.textContent = msg;
    err.hidden = false;
  }

  /* ---------------- exports ---------------- */
  function exportRows() {
    return sortTasks(filtered()).map((t) => ({
      Task: t.title,
      ID: t.task_code || t.id,
      Assignee: personName(t.assigned_to_id),
      Type: t.assigned_to_type === 'ai' ? 'AI employee' : 'Person',
      'Assigned by': personName(t.assigned_by_id),
      Priority: PRIORITY_LABEL[t.priority] || t.priority,
      Status: STATUS_LABEL[t.status] || t.status,
      Due: shortDate(t.due_date),
      Completed: shortDate(t.completed_at),
    }));
  }

  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('The spreadsheet exporter could not be downloaded. Check your connection and try again.'));
      document.head.appendChild(s);
    });
  }

  async function exportXlsx() {
    try { await loadXlsx(); } catch (err) { toast(err.message, 'error'); return; }
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(exportRows()), 'Tasks');
    window.XLSX.writeFile(wb, `tasks-${toDateInput(Date.now())}.xlsx`);
    toast('Spreadsheet downloaded', 'success');
  }

  function exportPdf() {
    const rows = exportRows();
    const w = window.open('', '_blank');
    if (!w) { toast('Allow pop-ups for this site to print the task list.', 'error'); return; }
    const cols = ['Task', 'Assignee', 'Priority', 'Status', 'Due'];
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Tasks, ${esc(shortDate(Date.now()))}</title>
      <style>body{font:13px/1.45 system-ui,sans-serif;color:#111;margin:32px}h1{font-size:20px;margin:0 0 4px}
      p{color:#555;margin:0 0 16px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #ddd}
      th{font-size:12px;color:#444}</style></head><body>
      <h1>Tasks</h1><p>${rows.length} task${rows.length === 1 ? '' : 's'}, printed ${esc(dateTime(Date.now()))}</p>
      <table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table>
      </body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  /* ---------------- monthly report ---------------- */
  async function loadReport() {
    const monthVal = $('tmReportMonth').value || toDateInput(Date.now()).slice(0, 7);
    const [year, month] = monthVal.split('-').map(Number);
    const employeeId = $('tmReportPerson').value || undefined;
    const body = $('tmReportRows');
    try {
      const { report } = await tasksMonthlyReport({ year, month, employeeId });
      const s = report?.stats;
      const label = new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      // People only, like the rest of the page: AI employees' work is on the Chief of Staff page.
      const rows = Object.entries((s && s.by_employee) || {}).filter(([key]) => !key.startsWith('ai:')).map(([key, v]) => ({ id: key.split(':').slice(1).join(':'), ...v }))
        .sort((a, b) => b.total - a.total);
      const sum = (k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
      const total = sum('total');
      if (!total) {
        $('tmReportSummary').textContent = `No tasks were created in ${label}${employeeId ? ` for ${personName(employeeId)}` : ''}.`;
        body.innerHTML = '';
        $('tmReportTable').hidden = true;
        return;
      }
      const done = sum('completed');
      $('tmReportSummary').textContent =
        `${label}: ${total} task${total === 1 ? '' : 's'} created, ${done} done (${Math.round((done / total) * 100)}%), ${sum('overdue')} late.`;
      $('tmReportTable').hidden = false;
      body.innerHTML = rows.map((r) => {
        const pct = r.total ? Math.round((r.completed / r.total) * 100) : 0;
        return `<tr>
          <td data-label="Person">${esc(personName(r.id))}</td>
          <td data-label="Assigned" class="num">${r.total}</td>
          <td data-label="Done" class="num">${r.completed}</td>
          <td data-label="Late" class="num">${r.overdue}</td>
          <td data-label="Completion"><span class="tm-rate"><span class="tm-rate-bar"><span style="width:${pct}%"></span></span><span class="num">${pct}%</span></span></td>
        </tr>`;
      }).join('');
    } catch (err) {
      $('tmReportSummary').textContent = err.status === 403
        ? 'Monthly reports are available to managers, admins and founders.'
        : 'The report could not be loaded. Try again.';
      $('tmReportTable').hidden = true;
    }
  }

  /* ---------------- wiring ---------------- */
  const setFilter = (key, value) => { state.filters[key] = value; render(); };
  let searchTimer;
  $('tmSearch').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setFilter('q', e.target.value), 120);
  });
  $('tmAssignee').addEventListener('change', (e) => setFilter('assignee', e.target.value));
  $('tmStatus').addEventListener('change', (e) => setFilter('status', e.target.value));
  $('tmPriority').addEventListener('change', (e) => setFilter('priority', e.target.value));

  $('tmFilterBtn').addEventListener('click', () => {
    const open = $('tmFilterMore').classList.toggle('is-open');
    $('tmFilterBtn').setAttribute('aria-expanded', String(open));
  });

  myDay = initMyDayView({
    getTasks: () => state.tasks,
    getUser: user,
    personName,
    openTask: (id, opener) => openTask(id, opener),
    update: tasksUpdate,
    create: tasksCreate,
    refresh,
    toast,
  });
  setTab(state.tab);
  const tabs = root.querySelector('[data-tm-tab]').parentElement;
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tm-tab]'); if (b) setTab(b.dataset.tmTab); });
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const list = tabsFor();
    const i = list.indexOf(state.tab);
    setTab(list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length], true);
  });

  function clearFilters() {
    state.filters = { q: '', assignee: '', status: '', priority: '', load: '' };
    ['tmSearch', 'tmAssignee', 'tmStatus', 'tmPriority'].forEach((id) => { $(id).value = ''; });
    render();
  }

  root.addEventListener('click', (e) => {
    const person = e.target.closest('[data-tm-person]');
    if (person) {
      const id = person.dataset.tmPerson;
      state.filters.assignee = state.filters.assignee === id ? '' : id;
      $('tmAssignee').value = state.filters.assignee;
      render();
      root.querySelector(`[data-tm-person="${CSS.escape(id)}"]`)?.focus();
      return;
    }
    const team = e.target.closest('[data-tm-team]');
    if (team) {
      const key = team.dataset.tmTeam || null;
      state.team = state.team === key ? null : key;
      state.filters.assignee = '';
      fillPeopleSelects();
      render();
      root.querySelector(`[data-tm-team="${CSS.escape(state.team || '')}"]`)?.focus();
      return;
    }
    const load = e.target.closest('[data-tm-load]');
    if (load) { setFilter('load', state.filters.load === load.dataset.tmLoad ? '' : load.dataset.tmLoad); return; }
    if (e.target.closest('[data-tm-clear]') || e.target.closest('#tmClear')) { clearFilters(); return; }
    const layout = e.target.closest('[data-tm-layout]');
    if (layout) { state.layout = layout.dataset.tmLayout; saveLayout(state.layout); render(); return; }
    const exp = e.target.closest('[data-tm-export]');
    if (exp) {
      exp.closest('details')?.removeAttribute('open');
      if (exp.dataset.tmExport === 'xlsx') exportXlsx(); else exportPdf();
      return;
    }
    if (e.target.closest('#tmNew')) { openNew(e.target.closest('#tmNew')); return; }
    const row = e.target.closest('[data-tm-open]');
    if (row && !drawer.contains(row)) openTask(row.dataset.tmOpen, row);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('[data-tm-open]');
    if (row && e.target === row) { e.preventDefault(); openTask(row.dataset.tmOpen, row); }
  });
  $('tmDrawerClose').addEventListener('click', closeDrawer);
  scrim.addEventListener('click', closeDrawer);

  $('tmReportMonth').value = toDateInput(Date.now()).slice(0, 7);
  $('tmReports').addEventListener('toggle', () => { if ($('tmReports').open) loadReport(); });
  $('tmReportMonth').addEventListener('change', loadReport);
  $('tmReportPerson').addEventListener('change', loadReport);

  // Close the export menu when clicking elsewhere.
  document.addEventListener('click', (e) => {
    const menu = $('tmExport');
    if (menu?.open && !menu.contains(e.target)) menu.removeAttribute('open');
  });

  /** A task by id, loading the list first when it is not there yet. */
  async function findTask(id) {
    if (!state.tasks.some((t) => t.id === id)) await refresh();
    return state.tasks.find((t) => t.id === id) || null;
  }

  /** Open a task by id from elsewhere (e.g. an Inbox task link). */
  async function openTaskById(id, opener) {
    if (!(await findTask(id))) { toast('That task is not available to you.', 'error'); return; }
    openTask(id, opener);
  }

  /** Show one person's tasks (used by Chief of Staff "View tasks"). */
  function showAssignee(id) {
    state.team = null;
    setTab(isLeader() ? 'company' : 'team');
    clearFilters();
    state.filters.assignee = id;
    $('tmAssignee').value = id;
    render();
  }

  return {
    refresh, openTask, openTaskById, findTask, showAssignee,
    /** For the Chief of Staff page: AI employees' tasks and who is who. */
    aiTasks: () => state.tasks.filter((t) => t.assigned_to_type === 'ai'),
    aiPeople: () => [...state.people.values()].filter((p) => p.kind === 'ai').sort((x, y) => x.name.localeCompare(y.name)),
    person,
    isLoaded: () => state.loaded,
    onChange: (fn) => { state.listeners.push(fn); },
  };
}
