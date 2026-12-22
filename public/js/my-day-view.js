/**
 * Tasks › My day (Tasks redesign stage 2): your own open tasks by when they are due:
 * Late, Today, This week, Later, No due date; then what you finished in the last 7 days.
 * One tap to start or finish a task; the task panel still has every other status.
 * "Waiting on others" lists open tasks you gave to someone else (stage 3).
 * "Today's sales" (morning plan stage 4): your own calls, follow-ups and month from Sales Health,
 * for people linked to the LMS; it follows each LMS sync (every 15 minutes).
 */
import { PRIORITY_LABEL, STATUS_LABEL, PENDING_REASON_LABEL, escapeHtml as esc, isOpen, shortDate } from './work-ui.js';
import { healthToday, tasksTargetProgress, tasksLogTarget } from './api.js';

const SALES_EVERY = 5 * 60 * 1000; // the card asks again at most this often while it is on screen

const DAY = 86400000;
const GROUPS = [
  { key: 'late', label: 'Late' },
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'later', label: 'Later' },
  { key: 'none', label: 'No due date' },
];
const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 };
const startOf = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
const endOfDay = (ts) => startOf(ts) + DAY - 1000;

/** Which group a task is in, by its due date compared with today. */
export function dayGroup(task, now = Date.now()) {
  if (!task.due_date) return 'none';
  const due = Number(task.due_date);
  if (due < now) return 'late'; // as everywhere else: past its due time
  const days = Math.round((startOf(due) - startOf(now)) / DAY);
  if (days <= 0) return 'today';
  if (days < 7) return 'week';
  return 'later';
}

/** The due date the quick add puts on a task. */
export function quickDue(choice, now = Date.now()) {
  if (choice === 'today') return endOfDay(now);
  if (choice === 'tomorrow') return endOfDay(now + DAY);
  if (choice === 'week') { // the coming Friday, or today if it is Friday or the weekend has started
    const d = new Date(now).getDay();
    const toFriday = d <= 5 ? 5 - d : 0;
    return endOfDay(now + toFriday * DAY);
  }
  return null;
}

export function initMyDayView({ getTasks, getUser, personName, openTask, update, create, refresh, toast }) {
  const $ = (id) => document.getElementById(id);
  const list = $('mdList');
  const form = $('mdAddForm');
  if (!list || !form) return { render: () => {}, loadSales: () => {} };
  const busy = new Set();

  const mine = () => {
    const me = (getUser() || {}).id;
    return getTasks().filter((t) => t.assigned_to_type === 'human' && t.assigned_to_id === me);
  };

  function when(t, now) {
    const due = Number(t.due_date);
    if (!t.due_date) return '';
    const days = Math.round((startOf(due) - startOf(now)) / DAY);
    if (days < 0) return `${-days} day${days === -1 ? '' : 's'} late`;
    if (days === 0) return due < now ? 'Due earlier today' : 'Today';
    if (days === 1) return 'Tomorrow';
    if (days < 7) return new Date(due).toLocaleDateString(undefined, { weekday: 'long' });
    return shortDate(due);
  }

  function rowHtml(t, now, progress = null) {
    const me = (getUser() || {}).id;
    const meta = [];
    if (t.priority === 'urgent' || t.priority === 'high') meta.push(`<span class="md-pri md-pri-${t.priority}">${PRIORITY_LABEL[t.priority]}</span>`);
    const w = when(t, now);
    if (w) meta.push(`<span class="${dayGroup(t, now) === 'late' ? 'md-late' : ''}">${esc(w)}</span>`);
    if (t.status !== 'todo') {
      const label = t.status === 'pending' && t.pending_reason ? PENDING_REASON_LABEL[t.pending_reason] : STATUS_LABEL[t.status];
      meta.push(`<span class="md-status md-status-${t.status}">${esc(label || t.status)}</span>`);
    }
    if (t.assigned_by_id && t.assigned_by_id !== me) meta.push(`<span>From ${esc(personName(t.assigned_by_id))}</span>`);
    

    // Stage 2: Target display for tasks with targets
    if (t.target_count && t.assigned_to_type === 'human' && t.assigned_to_id === me && progress) {
      if (progress.target && progress.target > 0) {
        const pct = Math.min(100, Math.round((progress.achieved / progress.target) * 100));
        meta.push(`<span class="md-target">${progress.achieved} <span class="md-of">of ${progress.target}</span> ${progress.unit}</span>`);
        if (!meta.find(m => m.includes('md-status'))) {
          meta.push(`<span class="md-meter is-target" aria-hidden="true"><span style="width:${pct}%"></span></span>`);
        }
      }
    }
        // Stage 2: Target button for human assignee
    const targetBtn = t.target_count && t.assigned_to_type === 'human' && t.assigned_to_id === me
      ? `<button type="button" class="utility-secondary md-btn md-target" data-md-target="${esc(t.id)}" ${busy.has(t.id) ? 'disabled' : ''}>
           <span class="material-symbols-outlined" aria-hidden="true">add</span>
           <span class="md-target-text">+</span>
         </button>`
      : '';
    
    const b = busy.has(t.id) ? 'disabled' : '';
    const start = t.status === 'todo' ? `<button type="button" class="utility-secondary md-btn" data-md-start="${esc(t.id)}" ${b}>Start</button>` : '';
    return `<li class="md-row${dayGroup(t, now) === 'late' ? ' is-late' : ''}">
      <button type="button" class="md-title" data-md-open="${esc(t.id)}">${esc(t.title || 'Untitled')}</button>
      ${meta.length ? `<p class="md-meta">${meta.join('<span aria-hidden="true"> · </span>')}</p>` : ''}
      <div class="md-actions">${targetBtn}${start}<button type="button" class="utility-secondary md-btn md-done" data-md-done="${esc(t.id)}" ${b} aria-label="Mark “${esc(t.title || 'Untitled')}” done"><span class="material-symbols-outlined" aria-hidden="true">check</span>Done</button></div>
    </li>`;
  }

  function render() {
    const now = Date.now();
    const all = mine();
    const open = all.filter(isOpen);
    const sorted = [...open].sort((a, b) => (Number(a.due_date) || Infinity) - (Number(b.due_date) || Infinity)
      || (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2)
      || Number(a.created_at || 0) - Number(b.created_at || 0));
    const groups = GROUPS.map((g) => ({ ...g, items: sorted.filter((t) => dayGroup(t, now) === g.key) })).filter((g) => g.items.length);
    
    // Load target progress for tasks with targets
    const targetProgress = new Map();
    for (const t of sorted) {
      if (t.target_count && t.assigned_to_type === 'human' && t.assigned_to_id === (getUser() || {}).id) {
        tasksTargetProgress(t.id).then(p => targetProgress.set(t.id, p.progress)).catch(() => {});
      }
    }
    const done = all.filter((t) => t.status === 'completed' && Number(t.completed_at || 0) > now - 7 * DAY)
      .sort((a, b) => Number(b.completed_at) - Number(a.completed_at));

    const late = groups.find((g) => g.key === 'late');
    const today = groups.find((g) => g.key === 'today');
    const summary = open.length
      ? `Your list: ${open.length} open${late ? `, ${late.items.length} late` : ''}${today ? `, ${today.items.length} for today` : ''}.`
      : 'Your list is clear.';
    const body = groups.length
      ? groups.map((g) => `<section class="md-group md-group-${g.key}" aria-labelledby="mdHead-${g.key}">
          <h3 id="mdHead-${g.key}">${g.label} <span class="cs-tab-count">${g.items.length}</span></h3>
          <ul class="md-rows">${g.items.map((t) => rowHtml(t, now)).join('')}</ul></section>`).join('')
      : '<p class="work-empty">Nothing open on your list. Add a task for yourself above.</p>';
    const doneHtml = done.length
      ? `<details class="md-done-list"><summary>Done in the last 7 days <span class="cs-tab-count">${done.length}</span></summary>
          <ul class="md-rows">${done.slice(0, 30).map((t) => `<li class="md-row is-done">
            <button type="button" class="md-title" data-md-open="${esc(t.id)}">${esc(t.title || 'Untitled')}</button>
            <p class="md-meta"><span>Done ${esc(shortDate(t.completed_at))}</span></p>
            <div class="md-actions"><button type="button" class="utility-secondary md-btn" data-md-undo="${esc(t.id)}" ${busy.has(t.id) ? 'disabled' : ''}>Undo</button></div>
          </li>`).join('')}</ul></details>`
      : '';
    const me = (getUser() || {}).id;
    const given = getTasks().filter((t) => isOpen(t) && t.assigned_by_id === me && t.assigned_to_type === 'human' && t.assigned_to_id !== me)
      .sort((a, b) => (Number(a.due_date) || Infinity) - (Number(b.due_date) || Infinity));
    const givenHtml = given.length
      ? `<details class="md-done-list md-given"><summary>Waiting on others <span class="cs-tab-count">${given.length}</span></summary>
          <ul class="md-rows">${given.slice(0, 50).map((t) => {
            const late = dayGroup(t, now) === 'late';
            const bits = [esc(personName(t.assigned_to_id))];
            const w = when(t, now);
            if (w) bits.push(`<span class="${late ? 'md-late' : ''}">${esc(w)}</span>`);
            if (t.status !== 'todo') bits.push(`<span class="md-status md-status-${t.status}">${esc((t.status === 'pending' && t.pending_reason ? PENDING_REASON_LABEL[t.pending_reason] : STATUS_LABEL[t.status]) || t.status)}</span>`);
            return `<li class="md-row${late ? ' is-late' : ''}"><button type="button" class="md-title" data-md-open="${esc(t.id)}">${esc(t.title || 'Untitled')}</button>
              <p class="md-meta">${bits.join('<span aria-hidden="true"> · </span>')}</p></li>`;
          }).join('')}</ul></details>`
      : '';
    const keep = [...list.querySelectorAll('details')].filter((d) => d.open).map((d) => d.className);
    list.innerHTML = body + givenHtml + doneHtml;
    list.querySelectorAll('details').forEach((d) => { if (keep.includes(d.className)) d.open = true; });
    return summary;
  }

  async function setStatus(id, status, message, focusSel) {
    busy.add(id);
    render();
    try {
      await update(id, { status });
      await refresh();
      toast(message, 'success');
    } catch (err) {
      toast(err.message || 'That task could not be changed', 'error');
    } finally {
      busy.delete(id);
      render();
      const el = focusSel && list.querySelector(focusSel(id));
      (el || $('mdAddText')).focus();
    }
  }

  list.addEventListener('click', (e) => {
    const open = e.target.closest('[data-md-open]');
    if (open) { openTask(open.dataset.mdOpen, open); return; }
    const start = e.target.closest('[data-md-start]');
    if (start) { setStatus(start.dataset.mdStart, 'in_progress', 'Started', (id) => `[data-md-done="${id}"]`); return; }
    const done = e.target.closest('[data-md-done]');
    if (done) {
      // Focus moves to the next task's Done button, so finishing several in a row is quick.
      const all = [...list.querySelectorAll('[data-md-done]')];
      const next = all[all.indexOf(done) + 1]?.dataset.mdDone;
      setStatus(done.dataset.mdDone, 'completed', 'Done. Well done!', () => (next ? `[data-md-done="${next}"]` : null));
      return;
    }
    const undo = e.target.closest('[data-md-undo]');
    if (undo) setStatus(undo.dataset.mdUndo, 'todo', 'Back on your list', (id) => `[data-md-done="${id}"]`);
    
    // Stage 2: Target +1 button
    const targetBtn = e.target.closest('[data-md-target]');
    if (targetBtn) {
      const taskId = targetBtn.dataset.mdTarget;
      tasksLogTarget(taskId, { achieved: 1 }).then(() => {
        refresh();
        toast('Progress logged', 'success');
      }).catch(() => {
        toast('Could not log progress', 'error');
      });
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('mdAddText');
    const title = input.value.trim();
    if (!title) { input.focus(); return; }
    const me = (getUser() || {}).id;
    const btn = $('mdAddBtn');
    btn.disabled = true;
    try {
      await create({ title, assignedTo: { type: 'human', id: me }, priority: 'medium', dueDate: quickDue($('mdAddDue').value) });
      input.value = '';
      await refresh();
      toast('Added to your list', 'success');
    } catch (err) {
      toast(err.message || 'The task could not be added', 'error');
    } finally {
      btn.disabled = false;
      input.focus();
    }
  });

  /* ---------------- Today's sales (morning plan stage 4) ---------------- */
  const card = $('mdSales');
  let salesAt = 0;
  const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
  const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  function salesHtml(d) {
    const stats = [];
    if (d.calls.target) {
      const pct = Math.min(100, Math.round((d.calls.done / d.calls.target) * 100));
      stats.push(`<div class="md-stat">
        <span class="md-stat-label">Calls</span>
        <strong class="md-stat-value">${fmt(d.calls.done)} <span class="md-stat-of">of ${fmt(d.calls.target)}</span></strong>
        <span class="md-meter${pct >= 100 ? ' is-full' : ''}" aria-hidden="true"><span style="width:${pct}%"></span></span>
      </div>`);
    } else if (!d.dayOff) {
      stats.push(`<div class="md-stat"><span class="md-stat-label">Calls</span><strong class="md-stat-value">${fmt(d.calls.done)}</strong><span class="md-stat-note">logged today</span></div>`);
    }
    const f = d.followUps;
    const fuNote = [f.dueToday ? `${fmt(f.dueToday)} due today` : '', f.pending ? `${fmt(f.pending)} open` : ''].filter(Boolean).join(' · ');
    stats.push(`<div class="md-stat">
      <span class="md-stat-label">Follow-ups</span>
      ${f.overdue ? `<strong class="md-stat-value md-late">${fmt(f.overdue)} overdue</strong>` : `<strong class="md-stat-value">${f.dueToday ? `${fmt(f.dueToday)} due today` : 'Nothing due'}</strong>`}
      ${f.overdue && fuNote ? `<span class="md-stat-note">${fuNote}</span>` : (!f.overdue && f.pending ? `<span class="md-stat-note">${fmt(f.pending)} open</span>` : '')}
    </div>`);
    if (d.month) {
      const m = d.month;
      const note = m.reached ? 'Target reached. Well done!' : `${esc(m.done)} of ${esc(m.target)}${m.duePercent != null ? ` · ${m.duePercent}% expected by today` : ''}`;
      stats.push(`<div class="md-stat">
        <span class="md-stat-label">Month</span>
        <strong class="md-stat-value">${m.percent != null ? `${m.percent}%` : esc(m.done)}</strong>
        <span class="md-stat-note">${note}</span>
        ${m.perDay && !m.reached ? `<span class="md-stat-note">About ${esc(m.perDay)} a day to reach it</span>` : ''}
      </div>`);
    }
    const when = d.updatedAt ? `${d.stale ? 'Numbers from' : 'Updated'} ${time(d.updatedAt)}` : 'Not synced yet';
    return `<div class="md-sales-head">
        <h3 id="mdSalesHead">Today's sales</h3>
        <span class="md-sales-time${d.stale ? ' is-stale' : ''}">${esc(when)}</span>
      </div>
      ${d.dayOff ? '<p class="md-stat-note">A day off for you today. Your targets are paused.</p>' : ''}
      <div class="md-sales-grid">${stats.join('')}</div>
      <button type="button" class="link-btn md-sales-open" data-md-health>Open Sales Health</button>`;
  }

  /** Asks Sales Health for your numbers. Hidden for people without the page or an LMS link. */
  async function loadSales({ force = false } = {}) {
    if (!card) return;
    const user = getUser() || {};
    if (user.pages && user.pages.health === false) { card.hidden = true; return; }
    if (!force && Date.now() - salesAt < 60000) return;
    salesAt = Date.now();
    try {
      const d = await healthToday();
      if (!d || !d.linked) { card.hidden = true; return; }
      card.innerHTML = salesHtml(d);
      card.hidden = false;
    } catch {
      card.hidden = true; // Sales Health is down or not allowed: My day still works without it
    }
  }
  card?.addEventListener('click', (e) => {
    if (e.target.closest('[data-md-health]')) document.getElementById('navHealth')?.click();
  });
  // While My day is on screen, follow the LMS sync without a reload.
  setInterval(() => {
    const view = document.getElementById('view-tasks');
    if (!document.hidden && view && view.classList.contains('active') && !$('tmPanelDay').hidden) loadSales({ force: true });
  }, SALES_EVERY);

  return { render, loadSales };
}
