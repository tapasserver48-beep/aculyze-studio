/**
 * Home: today's work in one place.
 *
 *  Left:  my open tasks, late ones first.
 *  Right: unread messages and, where allowed, Sales Health for this month.
 *  Below: the AI employees this person may open.
 *
 * Every part loads by itself, so a slow or failing one never holds up the others.
 * What each person receives is decided by the server; this file only draws it.
 */
import { tasksList, inboxThreads, chatUnread, customerInboxUnread, healthOverview } from './api.js';
import { isOpen, isLate, dueText, relativeTime, initials, agentKey, escapeHtml as esc, STATUS_LABEL } from './work-ui.js';
import { STATUS as HEALTH_STATUS, NO_SCORE } from './sales-health-view.js';

const AI_PAGES = [
  ['zara', 'Zara', 'auto_awesome', 'Research, writing and files'],
  ['sales', 'Sales Agent', 'bar_chart', 'Questions about sales data', 'sales'],
  ['sdr', 'Sales Outreach', 'forward_to_inbox', 'Emails to new leads'],
  ['chief', 'Chief of Staff', 'account_tree', 'Plans and shares out work'],
  ['executive', 'Executive Agent', 'monitoring', 'Daily team check-ins', 'exec'],
  ['customer', 'Customer Executive', 'support_agent', 'Answers website visitors'],
  ['research', 'Research Analyst', 'travel_explore', 'Reports with sources'],
  ['data', 'Data Analyst', 'insights', 'Charts from your files'],
  ['meetings', 'Meeting Prep', 'event_note', 'Briefs before meetings'],
  ['deck', 'Deck Designer', 'slideshow', 'PowerPoint from a brief'],
];
const MANAGER_ROLES = ['admin', 'founder', 'manager'];
const MAX_TASKS = 6;
const MAX_THREADS = 4;
const REFRESH_MS = 60 * 1000;

const icon = (n) => `<span class="material-symbols-outlined" aria-hidden="true">${n}</span>`;
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** Message previews are plain text: no markdown marks, no task link tokens. */
const plain = (t) => String(t || '').replace(/\[(?:task|checkin):[^\]]+\]/g, '').replace(/[*_`#>|]+/g, '').replace(/\s+/g, ' ').trim();

const isAi = (t) => String(t.peerId).startsWith('emp-');

export function initHomeView({ getUser, openView, openTask, openPeer, openInbox }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-home');
  if (!root) return { refresh() {} };

  // null = still loading, 'error' = could not load, otherwise the data.
  let parts = { tasks: null, threads: null, channels: 0, customers: 0, health: null };
  let userId = null;
  let loadedAt = 0;
  let drawn = {};

  const may = (page) => { const p = getUser()?.pages; return !p || p[page] !== false; };
  const isManager = () => MANAGER_ROLES.includes(getUser()?.role);

  /** Redraw only when something changed, so a refresh never moves the focus. */
  function put(id, html) {
    const el = $(id);
    if (!el || drawn[id] === html) return;
    drawn[id] = html;
    el.innerHTML = html;
  }

  /* ---------------- drawing ---------------- */
  function renderHead() {
    const now = new Date();
    const h = now.getHours();
    const first = String(getUser()?.name || '').trim().split(/\s+/)[0];
    $('homeGreeting').textContent = `Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}${first ? `, ${first}` : ''}`;
    const day = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    const bits = [];
    const mine = myTasks();
    if (mine) {
      const late = mine.filter((t) => isLate(t)).length;
      if (late) bits.push(many(late, 'late task'));
      else if (mine.length) bits.push(many(mine.length, 'open task'));
    }
    const unread = unreadTotal();
    if (unread) bits.push(many(unread, 'unread message'));
    const ready = mine && Array.isArray(parts.threads);
    $('homeToday').textContent = `${day}.${bits.length ? ` You have ${bits.join(' and ')}.` : ready ? ' Nothing is waiting for you.' : ''}`;
  }

  function myTasks() {
    if (!Array.isArray(parts.tasks)) return null;
    return parts.tasks.filter((t) => t.assigned_to_id === getUser()?.id && isOpen(t))
      .sort((a, b) => (isLate(b) - isLate(a)) || (Number(a.due_date) || Infinity) - (Number(b.due_date) || Infinity));
  }
  function unreadTotal() {
    const direct = Array.isArray(parts.threads) ? parts.threads.reduce((n, t) => n + (Number(t.unread) || 0), 0) : 0;
    return direct + parts.channels;
  }

  const loading = '<div class="home-loading" role="status"><span class="sr-only">Loading</span><i></i><i></i><i></i></div>';
  const problem = (what, part) => `<p class="home-empty">${what} could not be loaded. <button type="button" class="link-btn" data-home-retry="${part}">Try again</button></p>`;

  function renderTasks() {
    const mine = myTasks();
    let html;
    if (parts.tasks === null) html = loading;
    else if (parts.tasks === 'error') html = problem('Your tasks', 'tasks');
    else if (!mine.length) html = '<p class="home-empty">You have no open tasks.</p>';
    else {
      html = `<ul class="home-rows">${mine.slice(0, MAX_TASKS).map((t) => {
        const due = dueText(t);
        return `<li><button type="button" class="home-row home-task" data-home-task="${esc(t.id)}">
          <span class="home-row-main"><strong>${esc(t.title || 'Untitled')}</strong><small>${esc(STATUS_LABEL[t.status] || t.status)}${t.priority === 'urgent' ? ', urgent' : ''}</small></span>
          <span class="tm-due tm-due-${due.tone}">${esc(due.text)}</span></button></li>`;
      }).join('')}</ul>${mine.length > MAX_TASKS ? `<p class="home-more">And ${mine.length - MAX_TASKS} more.</p>` : ''}`;
    }
    if (isManager() && Array.isArray(parts.tasks)) {
      const others = parts.tasks.filter((t) => t.assigned_to_id !== getUser()?.id && isOpen(t));
      const late = others.filter((t) => isLate(t)).length;
      if (others.length) html += `<p class="home-note ${late ? 'is-late' : ''}">${icon(late ? 'alarm' : 'groups')}<span>Everyone else: ${many(others.length, 'open task')}${late ? `, <strong>${late} late</strong>` : ''}.</span></p>`;
    }
    put('homeTasks', html);
  }

  function renderMessages() {
    const list = Array.isArray(parts.threads) ? parts.threads.filter((t) => Number(t.unread) > 0).sort((a, b) => (b.lastTs || 0) - (a.lastTs || 0)) : [];
    let html;
    if (parts.threads === null) html = loading;
    else if (parts.threads === 'error') html = problem('Messages', 'messages');
    else {
      const rows = list.slice(0, MAX_THREADS).map((t) => `<li><button type="button" class="home-row" data-home-peer="${esc(t.peerId)}">
        <span class="tm-avatar ${isAi(t) ? 'tm-avatar-ai' : ''}" ${isAi(t) ? `data-agent="${agentKey(t.peerName)}"` : ''} aria-hidden="true">${esc(initials(t.peerName))}</span>
        <span class="home-row-main"><strong>${esc(t.peerName || 'Someone')}</strong><small>${esc(plain(t.preview) || 'New message')}</small></span>
        <span class="home-row-end"><small>${esc(relativeTime(t.lastTs))}</small><b class="home-count" aria-label="${many(t.unread, 'unread message')}">${t.unread > 99 ? '99+' : t.unread}</b></span></button></li>`);
      if (parts.channels) rows.push(`<li><button type="button" class="home-row" data-home-inbox="channels"><span class="tm-avatar" aria-hidden="true">#</span><span class="home-row-main"><strong>Channels</strong><small>${many(parts.channels, 'unread message')}</small></span></button></li>`);
      if (parts.customers) rows.push(`<li><button type="button" class="home-row" data-home-inbox="customers"><span class="tm-avatar" data-agent="customer" aria-hidden="true">${icon('support_agent')}</span><span class="home-row-main"><strong>Customers</strong><small>${many(parts.customers, 'unread chat')}</small></span></button></li>`);
      html = rows.length ? `<ul class="home-rows">${rows.join('')}</ul>` : '<p class="home-empty">No unread messages.</p>';
      if (list.length > MAX_THREADS) html += `<p class="home-more">And ${list.length - MAX_THREADS} more.</p>`;
    }
    put('homeMessages', html);
  }

  const chip = (s) => (HEALTH_STATUS[s] ? `<span class="ex-chip sh-status ${HEALTH_STATUS[s][2]}">${icon(HEALTH_STATUS[s][1])}${HEALTH_STATUS[s][0]}</span>` : '');
  function renderHealth() {
    const box = $('homeHealthPanel');
    box.hidden = !may('health');
    if (box.hidden) return put('homeHealth', '');
    const d = parts.health;
    let html;
    if (d === null) html = loading;
    else if (d === 'error') html = problem('Sales Health', 'health');
    else if (!d.hasData) html = '<p class="home-empty">No activity has arrived from the LMS yet.</p>';
    else {
      html = '';
      if (d.me) {
        const me = d.me;
        html += `<div class="home-score">${me.score != null
          ? `<p><strong>${me.score}</strong><span>out of 100</span></p>${chip(me.status)}` : `<p class="home-empty">${NO_SCORE[me.reason] || 'No score yet.'}</p>`}</div>`;
        if (me.followUps?.overdue) html += `<p class="home-note is-late">${icon('alarm')}<span><strong>${many(me.followUps.overdue, 'follow-up')}</strong> overdue</span></p>`;
        else if (me.tips?.[0]) html += `<p class="home-note">${icon('lightbulb')}<span>${esc(me.tips[0])}</span></p>`;
      }
      if (d.can.lead && d.team.length) {
        const of = (s) => d.team.filter((t) => t.status === s);
        const line = (s) => (of(s).length ? `<li>${chip(s)}<span>${of(s).slice(0, 3).map((t) => esc(t.name)).join(', ')}${of(s).length > 3 ? ` and ${of(s).length - 3} more` : ''}</span></li>` : '');
        const lines = ['needs_help', 'watch', 'on_track'].map(line).join('');
        html += lines ? `<ul class="home-team">${lines}</ul>` : '<p class="home-empty">No scores for this month yet.</p>';
      }
      if (!html) html = `<p class="home-empty">${d.can.lead ? 'Nobody is on the leaderboard yet.' : 'Your account is not linked to your LMS profile yet. Ask an admin to link you.'}</p>`;
    }
    put('homeHealth', html);
  }

  function renderPeople() {
    const list = AI_PAGES.filter(([page]) => may(page));
    $('homePeoplePanel').hidden = !list.length;
    put('homePeople', list.map(([page, name, ico, about, agent]) => `<button type="button" class="home-ai" data-agent="${agent || page}" data-home-open="${page}">
      <span class="home-ai-ico">${icon(ico)}</span><span class="home-row-main"><strong>${name}</strong><small>${about}</small></span></button>`).join(''));
  }

  function render() { renderHead(); renderTasks(); renderMessages(); renderHealth(); renderPeople(); }

  /* ---------------- loading ---------------- */
  async function load(only) {
    const who = getUser()?.id;
    if (!who) return;
    const set = (patch) => { if (getUser()?.id === who) { Object.assign(parts, patch); render(); } };
    // After a failed refresh the last good numbers stay; only a first load shows the problem.
    const part = async (key, fn) => { try { set({ [key]: await fn() }); } catch { if (!parts[key] || parts[key] === 'error') set({ [key]: 'error' }); } };
    const jobs = [];
    if (!only || only === 'tasks') jobs.push(part('tasks', async () => (await tasksList({ limit: 1000 })).tasks || []));
    if (!only || only === 'messages') {
      jobs.push(part('threads', async () => (await inboxThreads()).threads || []));
      jobs.push(chatUnread().then((d) => set({ channels: Number(d.unread) || 0 })).catch(() => {}));
      if (may('customer')) jobs.push(customerInboxUnread().then((d) => set({ customers: Number(d.unread) || 0 })).catch(() => {}));
    }
    if (may('health') && (!only || only === 'health')) jobs.push(part('health', () => healthOverview('month')));
    await Promise.all(jobs);
  }

  /** Called when Home opens, and whenever the signed-in person changes. */
  function refresh() {
    const id = getUser()?.id || null;
    if (id !== userId) { // never show one person's work to the next
      userId = id;
      parts = { tasks: null, threads: null, channels: 0, customers: 0, health: null };
      drawn = {};
      loadedAt = 0;
    }
    render();
    if (!id || !root.classList.contains('active') || Date.now() - loadedAt < 3000) return;
    loadedAt = Date.now();
    load();
  }

  const onScreen = () => root.classList.contains('active') && !document.hidden;
  setInterval(() => { if (onScreen()) refresh(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (onScreen()) refresh(); });

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.homeTask) openTask(d.homeTask);
    else if (d.homePeer) openPeer(d.homePeer);
    else if (d.homeInbox) openInbox(d.homeInbox);
    else if (d.homeOpen) openView(d.homeOpen);
    else if (d.homeRetry) load(d.homeRetry);
  });

  render();
  return { refresh };
}
