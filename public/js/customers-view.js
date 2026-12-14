/**
 * Customer Inbox — the "Customers" tab of the Inbox (Phase 05.2 A).
 *
 * Website-widget chats (Customer Executive) as a shared queue: filter chips,
 * conversation list → thread → contact panel. Staff reply (the AI steps back),
 * add internal notes, assign, set open/pending/closed, pause/resume the AI.
 * Filters and the "waiting" idea are adapted from wacrm (MIT).
 *
 * Polling only (like the rest of the Inbox): the list every 8s and the open
 * thread every 3s while the tab is visible; the tab badge every 30s otherwise.
 */
import {
  customerInboxList, customerInboxMessages, customerInboxSend, customerInboxUpdate,
  customerInboxRead, customerInboxAssignees, customerInboxUnread, customerInboxDraft,
} from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const FILTERS = [
  ['all', 'All'], ['handoff', 'Needs you'], ['unread', 'Unread'], ['waiting', 'Waiting'], ['unassigned', 'Unassigned'],
  ['mine', 'Mine'], ['pending', 'Pending'], ['closed', 'Closed'],
];
const STATUS_LABEL = { open: 'Open', pending: 'Pending', closed: 'Closed' };

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function displayName(c) {
  return (c.contact && (c.contact.name || c.contact.email || c.contact.phone)) || `Visitor ${String(c.id).slice(-4)}`;
}

function textHtml(s) {
  return esc(s).replace(/\n/g, '<br>');
}

/** One line on what the AI is doing in this chat. */
function aiBannerText(c) {
  if (c.aiPaused) {
    return c.handoffLabel && c.handoffReason !== 'ai_unsure'
      ? `AI handed this chat to your team: ${c.handoffLabel.toLowerCase()}.`
      : 'AI paused: your team is answering this chat.';
  }
  if (c.handoffReason === 'ai_unsure') return "The AI didn't know one answer and flagged this chat for you. It still answers other questions.";
  return `AI is answering this chat (${c.aiReplies} of ${c.replyCap} replies). Replying yourself pauses it.`;
}

function clock(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function initCustomersView({ toast }) {
  const root = document.getElementById('customerInbox');
  const tab = document.getElementById('inboxTabCustomers');
  const badge = document.getElementById('inboxCustomersBadge');
  const noop = { show() {}, hide() {}, setAllowed() {}, refreshBadge() {} };
  if (!root || !tab) return noop;

  const state = {
    allowed: false,
    visible: false,
    filter: 'all',
    q: '',
    list: [],
    counts: {},
    me: null,
    selectedId: null,
    conversation: null,
    messages: [],
    since: 0,
    mode: 'reply', // 'reply' | 'note'
    assignees: null,
    sending: false,
    drafting: false,
    draftSources: [],
    mobileThread: false,
    listTimer: null,
    threadTimer: null,
    badgeTimer: null,
    loadingList: false,
  };

  root.innerHTML = `
    <div class="cinbox-toolbar">
      <div class="cinbox-filters" role="tablist" aria-label="Filter customer chats"></div>
      <div class="cinbox-search">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/></svg>
        <input type="search" placeholder="Search name, email, message" aria-label="Search customer chats" autocomplete="off">
      </div>
    </div>
    <div class="cinbox-body">
      <div class="cinbox-list" aria-label="Customer conversations"></div>
      <section class="cinbox-thread" aria-label="Conversation"></section>
      <aside class="cinbox-side" aria-label="Contact details"></aside>
    </div>`;
  const $ = (s) => root.querySelector(s);
  const filtersEl = $('.cinbox-filters');
  const listEl = $('.cinbox-list');
  const threadEl = $('.cinbox-thread');
  const sideEl = $('.cinbox-side');
  const searchEl = $('.cinbox-search input');

  /* ---------- list ---------- */
  function renderFilters() {
    filtersEl.innerHTML = FILTERS.map(([key, label]) => {
      const n = state.counts[key];
      const showCount = n && key !== 'all' && key !== 'closed';
      return `<button type="button" class="cinbox-chip${state.filter === key ? ' active' : ''}" role="tab" aria-selected="${state.filter === key}" data-filter="${key}">
        ${label}${showCount ? ` <span class="cinbox-chip-n">${n}</span>` : ''}</button>`;
    }).join('');
  }

  function renderList() {
    if (!state.list.length) {
      const empty = state.q
        ? 'No chats match your search.'
        : state.filter === 'all'
          ? 'No customer chats yet. When visitors use your website chat widget, their conversations appear here.'
          : 'Nothing here right now.';
      listEl.innerHTML = `<p class="cinbox-empty">${esc(empty)}</p>`;
      return;
    }
    listEl.innerHTML = state.list.map((c) => {
      const name = displayName(c);
      const chips = [];
      if (c.handoffLabel && c.status !== 'closed') chips.push(`<span class="cinbox-tag handoff" title="Handed to your team">${esc(c.handoffLabel)}</span>`);
      if (c.waiting) chips.push('<span class="cinbox-tag waiting">Waiting</span>');
      if (c.status !== 'open') chips.push(`<span class="cinbox-tag ${c.status}">${STATUS_LABEL[c.status]}</span>`);
      if (c.aiPaused && c.status !== 'closed') chips.push('<span class="cinbox-tag human">Human</span>');
      return `<button type="button" class="cinbox-item${c.id === state.selectedId ? ' active' : ''}${c.unread ? ' unread' : ''}" data-id="${esc(c.id)}">
        <span class="cinbox-avatar" aria-hidden="true">${esc(initials(name))}</span>
        <span class="cinbox-item-main">
          <span class="cinbox-item-top">
            <span class="cinbox-item-name">${esc(name)}</span>
            <span class="cinbox-item-time">${esc(c.lastActivity ? relativeTime(c.lastActivity) : '')}</span>
          </span>
          <span class="cinbox-item-preview">${esc(c.preview || 'No messages yet')}</span>
          <span class="cinbox-item-meta">
            <span class="cinbox-item-bot">${esc(c.chatbotName)}${c.assignedName ? ` · ${esc(c.assignedName)}` : ''}</span>
            ${chips.join('')}
            ${c.unread ? `<span class="cinbox-unread" aria-label="${c.unread} unread">${c.unread}</span>` : ''}
          </span>
        </span>
      </button>`;
    }).join('');
  }

  function setBadge(n) {
    if (!badge) return;
    badge.hidden = !n;
    badge.textContent = n > 99 ? '99+' : String(n || 0);
  }

  async function loadList() {
    if (!state.allowed || state.loadingList) return;
    state.loadingList = true;
    try {
      const d = await customerInboxList({ filter: state.filter, q: state.q });
      state.list = d.conversations || [];
      state.counts = d.counts || {};
      state.me = d.me;
      setBadge(d.unread || 0);
      renderFilters();
      renderList();
      // Keep the open thread's header in sync with list changes made elsewhere.
      const fresh = state.list.find((c) => c.id === state.selectedId);
      if (fresh && state.conversation) {
        const changed = ['status', 'assignedTo', 'aiPaused', 'handoffReason', 'aiReplies'].some((k) => fresh[k] !== state.conversation[k])
          || JSON.stringify(fresh.contact) !== JSON.stringify(state.conversation.contact);
        if (changed) { state.conversation = fresh; renderThread({ keepComposer: true }); renderSide(); }
      }
    } catch (e) {
      if (e.status === 403) setAllowedInternal(false);
      else listEl.innerHTML = `<p class="cinbox-empty">${esc(e.message || 'Could not load customer chats.')}</p>`;
    } finally {
      state.loadingList = false;
    }
  }

  /* ---------- thread ---------- */
  function messageHtml(m) {
    if (m.role === 'note') {
      if (m.senderId === 'system') {
        return `<div class="cmsg system"><span>${esc(m.content)} · ${esc(clock(m.at))}</span></div>`;
      }
      return `<div class="cmsg note"><div class="cmsg-bubble">
        <div class="cmsg-who">Internal note · ${esc(m.senderName || 'Team')}</div>${textHtml(m.content)}
        <div class="cmsg-time">${esc(clock(m.at))} · only your team sees this</div></div></div>`;
    }
    const cls = m.role === 'user' ? 'customer' : m.role === 'assistant' ? 'ai' : 'agent';
    const who = m.role === 'user' ? '' : m.role === 'assistant' ? 'AI assistant' : (m.senderName || 'Team');
    return `<div class="cmsg ${cls}"><div class="cmsg-bubble">
      ${who ? `<div class="cmsg-who">${esc(who)}</div>` : ''}${textHtml(m.content)}
      <div class="cmsg-time">${esc(clock(m.at))}</div></div></div>`;
  }

  function assigneeOptions(c) {
    const people = state.assignees || [];
    const opts = ['<option value="">Unassigned</option>'];
    const seen = new Set();
    for (const p of people) {
      seen.add(p.id);
      opts.push(`<option value="${esc(p.id)}"${p.id === c.assignedTo ? ' selected' : ''}>${esc(p.id === state.me ? `${p.name} (me)` : p.name)}</option>`);
    }
    if (c.assignedTo && !seen.has(c.assignedTo)) {
      opts.push(`<option value="${esc(c.assignedTo)}" selected>${esc(c.assignedName || 'Teammate')}</option>`);
    }
    return opts.join('');
  }

  function renderThread({ keepComposer = false } = {}) {
    const c = state.conversation;
    root.classList.toggle('show-thread', !!(c && state.mobileThread));
    if (!c) {
      threadEl.innerHTML = `<div class="cinbox-placeholder">
        <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <p>Pick a conversation to read and reply.</p></div>`;
      return;
    }
    const draft = keepComposer ? (threadEl.querySelector('.cinbox-input') || {}).value || '' : '';
    const name = displayName(c);
    threadEl.innerHTML = `
      <header class="cinbox-thread-head">
        <button type="button" class="cinbox-back" aria-label="Back to the list">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
        </button>
        <span class="cinbox-avatar" aria-hidden="true">${esc(initials(name))}</span>
        <div class="cinbox-thread-title">
          <h2>${esc(name)}</h2>
          <p>${esc([c.contact && (c.contact.email || c.contact.phone), c.chatbotName, 'Website chat'].filter(Boolean).join(' · '))}</p>
        </div>
        <div class="cinbox-thread-actions">
          <label class="cinbox-select"><span class="sr-only">Status</span>
            <select data-act="status" aria-label="Status">
              ${Object.entries(STATUS_LABEL).map(([v, l]) => `<option value="${v}"${v === c.status ? ' selected' : ''}>${l}</option>`).join('')}
            </select></label>
          <label class="cinbox-select"><span class="sr-only">Assigned to</span>
            <select data-act="assign" aria-label="Assigned to">${assigneeOptions(c)}</select></label>
        </div>
      </header>
      <div class="cinbox-ai ${c.aiPaused ? 'paused' : c.handoffReason ? 'flag' : 'on'}">
        <span class="cinbox-ai-dot" aria-hidden="true"></span>
        <span>${esc(aiBannerText(c))}</span>
        <button type="button" class="cinbox-link" data-act="ai">${c.aiPaused ? 'Resume AI' : 'Pause AI'}</button>
      </div>
      <div class="cinbox-messages" aria-live="polite">${state.messages.map(messageHtml).join('') || '<p class="cinbox-empty">No messages yet.</p>'}</div>
      <form class="cinbox-composer ${state.mode}">
        <div class="cinbox-modes" role="tablist" aria-label="Reply or note">
          <button type="button" role="tab" data-mode="reply" aria-selected="${state.mode === 'reply'}" class="${state.mode === 'reply' ? 'active' : ''}">Reply</button>
          <button type="button" role="tab" data-mode="note" aria-selected="${state.mode === 'note'}" class="${state.mode === 'note' ? 'active' : ''}">Internal note</button>
        </div>
        ${state.mode === 'reply' ? `<div class="cinbox-draft-row">
          <button type="button" class="cinbox-draft" data-act="draft"${state.drafting ? ' disabled' : ''}>${state.drafting ? 'Drafting…' : '✨ Draft reply'}</button>
          ${state.draftSources.length ? `<span class="cinbox-draft-src">Based on: ${state.draftSources.map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || x.url)}</a>`).join(', ')}</span>` : ''}
        </div>` : ''}
        <div class="cinbox-compose-row">
          <textarea class="cinbox-input" rows="2" maxlength="2000" aria-label="${state.mode === 'note' ? 'Internal note' : 'Reply to the customer'}"
            placeholder="${state.mode === 'note' ? 'Write a note only your team can see…' : 'Reply to the customer…  (Enter to send, Shift+Enter for a new line)'}">${esc(draft)}</textarea>
          <button type="submit" class="cinbox-send"${state.sending ? ' disabled' : ''}>${state.mode === 'note' ? 'Add note' : 'Send'}</button>
        </div>
      </form>`;
    const box = threadEl.querySelector('.cinbox-messages');
    box.scrollTop = box.scrollHeight;
  }

  function renderSide() {
    const c = state.conversation;
    if (!c) { sideEl.innerHTML = ''; return; }
    const row = (label, value) => value ? `<div class="cinbox-field"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>` : '';
    const contact = c.contact || {};
    sideEl.innerHTML = `
      <h3>Contact</h3>
      ${contact.name || contact.email || contact.phone ? `<dl>
        ${row('Name', contact.name)}
        ${contact.email ? `<div class="cinbox-field"><dt>Email</dt><dd><a href="mailto:${esc(contact.email)}">${esc(contact.email)}</a></dd></div>` : ''}
        ${row('Phone', contact.phone)}
      </dl>` : '<p class="cinbox-muted">Anonymous visitor. If they fill in the contact form, their details show here.</p>'}
      <h3>Conversation</h3>
      <dl>
        ${row('Channel', 'Website chat')}
        ${row('Chatbot', c.chatbotName)}
        ${row('Started', c.startedAt ? new Date(c.startedAt).toLocaleString() : '')}
        ${row('Last message', c.lastInboundAt ? relativeTime(c.lastInboundAt) : '')}
        ${row('Assigned to', c.assignedName || 'Nobody')}
        ${row('AI replies', c.autoReply ? `${c.aiReplies} of ${c.replyCap}` : 'Auto-reply is off')}
        ${row('Handed over', c.handoffLabel || '')}
      </dl>`;
  }

  async function openConversation(id) {
    state.selectedId = id;
    state.draftSources = [];
    state.mobileThread = true;
    state.conversation = state.list.find((c) => c.id === id) || null;
    state.messages = [];
    state.since = 0;
    renderList();
    renderThread();
    renderSide();
    await ensureAssignees();
    await loadThread(true);
    customerInboxRead(id).then(() => {
      const c = state.list.find((x) => x.id === id);
      if (c && c.unread) { c.unread = 0; renderList(); loadList(); }
    }).catch(() => {});
  }

  async function loadThread(full = false) {
    const id = state.selectedId;
    if (!id) return;
    try {
      const d = await customerInboxMessages(id, full ? 0 : state.since);
      if (id !== state.selectedId) return; // switched meanwhile
      const incoming = d.messages || [];
      const hadNew = incoming.length > 0;
      if (full) state.messages = incoming;
      else {
        const known = new Set(state.messages.map((m) => m.id));
        for (const m of incoming) if (!known.has(m.id)) state.messages.push(m);
      }
      if (state.messages.length) state.since = state.messages[state.messages.length - 1].at;
      const before = JSON.stringify(state.conversation);
      state.conversation = d.conversation || state.conversation;
      if (full || hadNew || before !== JSON.stringify(state.conversation)) {
        renderThread({ keepComposer: !full });
        renderSide();
      }
      if (hadNew && !full && incoming.some((m) => m.role === 'user')) customerInboxRead(id).catch(() => {});
    } catch (e) {
      if (e.status === 404) {
        toast('That conversation is no longer available', 'error');
        state.selectedId = null; state.conversation = null; renderThread(); renderSide();
      }
    }
  }

  async function ensureAssignees() {
    if (state.assignees) return;
    try { state.assignees = (await customerInboxAssignees()).assignees || []; } catch { state.assignees = []; }
  }

  async function send() {
    const input = threadEl.querySelector('.cinbox-input');
    const text = (input && input.value || '').trim();
    if (!text || state.sending || !state.selectedId) return;
    state.sending = true;
    const note = state.mode === 'note';
    try {
      await customerInboxSend(state.selectedId, { body: text, note });
      input.value = '';
      state.draftSources = [];
      await loadThread();
      loadList();
      if (!note && state.conversation && !state.conversation.aiPaused) state.conversation.aiPaused = true;
    } catch (e) {
      toast(e.message || 'Could not send', 'error');
    } finally {
      state.sending = false;
      const btn = threadEl.querySelector('.cinbox-send');
      if (btn) btn.disabled = false;
      threadEl.querySelector('.cinbox-input')?.focus();
    }
  }

  async function draftReply() {
    if (!state.selectedId || state.drafting) return;
    const id = state.selectedId;
    state.drafting = true;
    state.draftSources = [];
    renderThread({ keepComposer: true });
    try {
      const d = await customerInboxDraft(id);
      if (id !== state.selectedId) return;
      if (d.grounded && d.draft) {
        state.draftSources = d.sources || [];
        state.drafting = false;
        renderThread({ keepComposer: false });
        const input = threadEl.querySelector('.cinbox-input');
        if (input) { input.value = d.draft; input.focus(); }
        return;
      }
      toast(d.hint || 'No draft for this one. Please write the reply yourself.', 'info');
    } catch (e) {
      toast(e.message || 'Could not draft a reply', 'error');
    } finally {
      if (state.drafting) { state.drafting = false; renderThread({ keepComposer: true }); }
    }
  }

  async function update(patch, okText) {
    if (!state.selectedId) return;
    try {
      await customerInboxUpdate(state.selectedId, patch);
      if (okText) toast(okText, 'success');
      await loadThread();
      await loadList();
    } catch (e) {
      toast(e.message || 'Could not update the chat', 'error');
      renderThread({ keepComposer: true });
    }
  }

  /* ---------- events ---------- */
  filtersEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b || b.dataset.filter === state.filter) return;
    state.filter = b.dataset.filter;
    renderFilters();
    loadList();
  });
  let searchT = null;
  searchEl.addEventListener('input', () => {
    clearTimeout(searchT);
    searchT = setTimeout(() => { state.q = searchEl.value.trim(); loadList(); }, 250);
  });
  listEl.addEventListener('click', (e) => {
    const item = e.target.closest('.cinbox-item');
    if (item) openConversation(item.dataset.id);
  });
  threadEl.addEventListener('click', (e) => {
    const modeBtn = e.target.closest('[data-mode]');
    if (modeBtn && modeBtn.dataset.mode !== state.mode) {
      state.mode = modeBtn.dataset.mode;
      renderThread({ keepComposer: true });
      threadEl.querySelector('.cinbox-input')?.focus();
      return;
    }
    if (e.target.closest('.cinbox-back')) {
      state.mobileThread = false;
      root.classList.remove('show-thread');
      return;
    }
    if (e.target.closest('[data-act="draft"]')) { draftReply(); return; }
    if (e.target.closest('[data-act="ai"]') && state.conversation) {
      const pause = !state.conversation.aiPaused;
      update({ aiPaused: pause }, pause ? 'AI paused for this chat' : 'AI is answering this chat again');
    }
  });
  threadEl.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-act]');
    if (!sel) return;
    if (sel.dataset.act === 'status') update({ status: sel.value }, `Marked ${STATUS_LABEL[sel.value].toLowerCase()}`);
    if (sel.dataset.act === 'assign') update({ assignedTo: sel.value || null }, sel.value ? 'Assigned' : 'Unassigned');
  });
  threadEl.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  threadEl.addEventListener('keydown', (e) => {
    if (e.target.classList.contains('cinbox-input') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  /* ---------- lifecycle ---------- */
  function startTimers() {
    stopTimers();
    state.listTimer = setInterval(() => { if (!document.hidden) loadList(); }, 8000);
    state.threadTimer = setInterval(() => { if (!document.hidden && state.selectedId) loadThread(); }, 3000);
  }
  function stopTimers() {
    clearInterval(state.listTimer);
    clearInterval(state.threadTimer);
    state.listTimer = state.threadTimer = null;
  }

  function refreshBadge() {
    if (!state.allowed || state.visible) return;
    customerInboxUnread().then((d) => setBadge(d.unread || 0)).catch(() => {});
  }

  function setAllowedInternal(allowed) {
    state.allowed = !!allowed;
    tab.hidden = !state.allowed;
    clearInterval(state.badgeTimer);
    state.badgeTimer = null;
    if (!state.allowed) {
      setBadge(0);
      stopTimers();
      return;
    }
    state.badgeTimer = setInterval(() => { if (!document.hidden) refreshBadge(); }, 30000);
    refreshBadge();
  }

  return {
    /** The tab became active. */
    show() {
      if (!state.allowed) return;
      state.visible = true;
      root.hidden = false;
      renderFilters();
      if (!state.conversation) renderThread();
      loadList();
      if (state.selectedId) loadThread();
      startTimers();
    },
    /** Another tab or page took over. */
    hide() {
      state.visible = false;
      root.hidden = true;
      stopTimers();
    },
    /** Signed-in user may (or may not) use the Customer page. */
    setAllowed: setAllowedInternal,
    refreshBadge,
  };
}
