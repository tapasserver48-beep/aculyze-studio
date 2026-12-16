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
  customerInboxCrm, customerInboxAddContact, customerContactUpdate, customerContactOptIn, customerContactsSearch, customerContactMerge,
  customerContactAddTag, customerContactRemoveTag, customerTagDelete, customerQuickReplySave, customerQuickReplyDelete,
  customerInboxTemplates, customerInboxSendTemplate, customerInboxAttach, dealCreate, dealMove,
} from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';
import { money, dueLabel, CURRENCIES } from './deals-view.js';

const FILTERS = [
  ['all', 'All'], ['handoff', 'Needs you'], ['unread', 'Unread'], ['waiting', 'Waiting'], ['expiring', 'Expiring'], ['unassigned', 'Unassigned'],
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

/* ---------- WhatsApp (stage D) ---------- */
const WA_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>';
const MAX_FILE = 16 * 1024 * 1024;

function isWhatsApp(c) { return !!c && c.channel === 'whatsapp'; }
/** WhatsApp's 24h window: { open, left (ms), expiring } — null for web chats. */
function windowInfo(c) {
  if (!isWhatsApp(c)) return null;
  const left = c.windowEndsAt ? c.windowEndsAt - Date.now() : -1;
  return { open: left > 0, left, expiring: left > 0 && left <= 2 * 3600e3 };
}
function fmtLeft(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
function ticksHtml(m) {
  if (!m.status) return '';
  if (m.status === 'failed') return `<span class="cmsg-tick failed" title="${esc(m.error || 'Not delivered')}">Not delivered${m.error ? `: ${esc(m.error)}` : ''}</span>`;
  const label = { sent: 'Sent', delivered: 'Delivered', read: 'Read' }[m.status] || '';
  return `<span class="cmsg-tick ${m.status}" title="${label}" aria-label="${label}">${m.status === 'sent' ? '✓' : '✓✓'}</span>`;
}
/** Photo / voice / video / file from WhatsApp. URLs are our own same-origin proxy. */
function mediaHtml(m) {
  const md = m.media;
  if (!md || !/^\/api\/customer-inbox\/messages\//.test(md.url || '')) return '';
  const url = esc(md.url);
  if (m.kind === 'image' || m.kind === 'sticker') {
    return `<a class="cmsg-media" href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${m.kind === 'sticker' ? 'Sticker' : 'Photo'}" loading="lazy"></a>`;
  }
  if (m.kind === 'audio') return `<audio class="cmsg-media" controls preload="none" src="${url}"></audio>`;
  if (m.kind === 'video') return `<video class="cmsg-media" controls preload="none" src="${url}"></video>`;
  return `<a class="cmsg-file" href="${url}" download><span class="material-symbols-outlined" aria-hidden="true">description</span>${esc(md.filename || 'Download file')}</a>`;
}

const HEX = /^#[0-9a-f]{6}$/i;
function tagChip(t, removable = false) {
  const color = HEX.test(t.color || '') ? t.color : '#64748b';
  return `<span class="cinbox-ctag" style="--tag:${color}">${esc(t.name)}${removable
    ? `<button type="button" class="cinbox-ctag-x" data-side-act="tag-remove" data-tag="${esc(t.id)}" aria-label="Remove tag ${esc(t.name)}">×</button>` : ''}</span>`;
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
    // stage C
    tagFilter: '',
    tags: [],
    crm: null, // contact panel data for the open chat
    sideOpen: false, // narrow layouts: contact panel as an overlay
    contactForm: false, // add/edit contact form open
    dealForm: null, // stage F: { pipelineId, title } while adding a deal
    contactError: '',
    duplicateId: null,
    tagFormOpen: false,
    mergeOpen: false,
    mergeResults: [],
    qrManageOpen: false,
    qrEditId: null,
    qr: { open: false, items: [], index: 0 },
    // stage D
    hasWhatsApp: false,
    tpl: { convId: null, list: null, loading: false, id: '', params: [], error: '' },
    attaching: false,
    listTimer: null,
    threadTimer: null,
    badgeTimer: null,
    loadingList: false,
  };

  root.innerHTML = `
    <div class="cinbox-toolbar" hidden>
      <div class="cinbox-filters">
        <button type="button" class="cinbox-needs" data-filter="handoff" hidden></button>
        <label class="cinbox-select cinbox-filter"><span class="sr-only">Show</span>
          <select aria-label="Which chats to show"></select></label>
      </div>
      <div class="cinbox-search">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/></svg>
        <input type="search" placeholder="Search name, email, message, tag" aria-label="Search customer chats" autocomplete="off">
      </div>
      <label class="cinbox-select cinbox-tagfilter" hidden><span class="sr-only">Filter by tag</span>
        <select aria-label="Filter by tag"></select></label>
    </div>
    <div class="cinbox-body">
      <div class="cinbox-list" aria-label="Customer conversations"></div>
      <section class="cinbox-thread" aria-label="Conversation"></section>
      <aside class="cinbox-side" aria-label="Contact details"></aside>
    </div>`;
  const $ = (s) => root.querySelector(s);
  const toolbarEl = $('.cinbox-toolbar');
  const filtersEl = $('.cinbox-filters');
  const filterSel = $('.cinbox-filter select');
  const needsEl = $('.cinbox-needs');
  // Focus workspace: the toolbar sits in the Inbox's tab row, so the chat gets the height.
  const tabsRow = document.querySelector('#view-inbox .inbox-tabs');
  if (tabsRow) tabsRow.appendChild(toolbarEl);
  const listEl = $('.cinbox-list');
  const threadEl = $('.cinbox-thread');
  const sideEl = $('.cinbox-side');
  const searchEl = toolbarEl.querySelector('.cinbox-search input');
  const tagFilterWrap = toolbarEl.querySelector('.cinbox-tagfilter');
  const tagFilterEl = toolbarEl.querySelector('.cinbox-tagfilter select');

  /* ---------- list ---------- */
  function renderFilters() {
    const keys = FILTERS.filter(([key]) => key !== 'expiring' || state.hasWhatsApp || state.filter === key);
    const opts = keys.map(([key, label]) => {
      const n = state.counts[key];
      const count = n && key !== 'closed' ? ` (${n})` : '';
      return [key, `${label}${count}`];
    });
    const sig = JSON.stringify([state.filter, opts]);
    if (filterSel.dataset.sig !== sig) { // don't disturb an open dropdown
      filterSel.dataset.sig = sig;
      filterSel.innerHTML = opts.map(([key, label]) => `<option value="${key}"${key === state.filter ? ' selected' : ''}>${esc(label)}</option>`).join('');
    }
    // The one number that matters most gets its own pill.
    const needs = Number(state.counts.handoff) || 0;
    needsEl.hidden = !needs || state.filter === 'handoff';
    needsEl.innerHTML = `<span class="cinbox-needs-dot" aria-hidden="true"></span>Needs you <strong>${needs}</strong>`;
  }

  function renderList() {
    if (!state.list.length) {
      const empty = state.q || state.tagFilter
        ? 'No chats match your search.'
        : state.filter === 'all'
          ? 'No customer chats yet. When visitors use your website chat widget or message your WhatsApp number, their conversations appear here.'
          : 'Nothing here right now.';
      listEl.innerHTML = `<p class="cinbox-empty">${esc(empty)}</p>`;
      return;
    }
    // The assistant's name only helps when chats come from more than one.
    const manyBots = new Set(state.list.map((c) => c.chatbotId)).size > 1;
    listEl.innerHTML = state.list.map((c) => {
      const name = displayName(c);
      const source = [c.contact && c.contact.company, manyBots ? c.chatbotName : ''].filter(Boolean).join(' · ');
      const chips = [];
      if (c.handoffLabel && c.status !== 'closed') chips.push(`<span class="cinbox-tag handoff" title="Handed to your team">${esc(c.handoffLabel)}</span>`);
      else if (c.waiting) chips.push('<span class="cinbox-tag waiting">Waiting</span>');
      else if (c.aiPaused && c.status !== 'closed') chips.push('<span class="cinbox-tag human" title="AI paused: your team answers">Your team answers</span>');
      const win = windowInfo(c);
      if (win && win.expiring && c.waiting && c.status !== 'closed') chips.push(`<span class="cinbox-tag expiring" title="WhatsApp's reply window closes soon">${fmtLeft(win.left)} left</span>`);
      if (c.status !== 'open') chips.push(`<span class="cinbox-tag ${c.status}">${STATUS_LABEL[c.status]}</span>`);
      return `<button type="button" class="cinbox-item${c.id === state.selectedId ? ' active' : ''}${c.unread ? ' unread' : ''}" data-id="${esc(c.id)}">
        <span class="cinbox-avatar" aria-hidden="true">${esc(initials(name))}</span>
        <span class="cinbox-item-main">
          <span class="cinbox-item-top">
            <span class="cinbox-item-name" title="${esc(name)}">${esc(name)}</span>
            <span class="cinbox-item-time">${esc(c.lastActivity ? relativeTime(c.lastActivity) : '')}</span>
          </span>
          <span class="cinbox-item-line">
            <span class="cinbox-item-preview">${esc(c.preview || 'No messages yet')}</span>
            ${c.unread ? `<span class="cinbox-unread" aria-label="${c.unread} unread">${c.unread}</span>` : ''}
          </span>
          <span class="cinbox-item-meta">
            <span class="cinbox-item-who" title="${esc([c.assignedName ? `Assigned to ${c.assignedName}` : 'Not assigned', source].filter(Boolean).join(' · '))}">${isWhatsApp(c) ? `<span class="cinbox-ch" title="WhatsApp">${WA_ICON}</span>` : ''}${esc([c.assignedName || 'Unassigned', source].filter(Boolean).join(' · '))}</span>
            ${chips.join('')}
            ${((c.contact && c.contact.tags) || []).slice(0, 2).map((t) => tagChip(t)).join('')}
          </span>
        </span>
      </button>`;
    }).join('');
  }

  function renderTagFilter() {
    const seen = new Set();
    const tags = state.tags.filter((t) => !seen.has(t.id) && seen.add(t.id));
    tagFilterWrap.hidden = !tags.length && !state.tagFilter;
    const sig = JSON.stringify([state.tagFilter, tags.map((t) => [t.id, t.name])]);
    if (tagFilterEl.dataset.sig === sig) return; // don't disturb an open dropdown
    tagFilterEl.dataset.sig = sig;
    tagFilterEl.innerHTML = '<option value="">All tags</option>' + tags.map((t) =>
      `<option value="${esc(t.id)}"${t.id === state.tagFilter ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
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
      const d = await customerInboxList({ filter: state.filter, q: state.q, tag: state.tagFilter });
      state.list = d.conversations || [];
      state.tags = d.tags || [];
      if (!!d.hasWhatsApp !== state.hasWhatsApp) { state.hasWhatsApp = !!d.hasWhatsApp; renderFilters(); }
      renderTagFilter();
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
    const media = mediaHtml(m);
    // With a file, the text is its caption (the stored text is a label like "📷 Photo").
    const text = media ? (m.media.caption ? textHtml(m.media.caption) : '') : textHtml(m.content);
    const tpl = m.kind === 'template' ? '<span class="cmsg-kind">Template</span> ' : '';
    return `<div class="cmsg ${cls}${media ? ' has-media' : ''}"><div class="cmsg-bubble">
      ${who ? `<div class="cmsg-who">${tpl}${esc(who)}</div>` : ''}${media}${text}
      <div class="cmsg-time">${esc(clock(m.at))} ${ticksHtml(m)}</div></div></div>`;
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
    document.body.classList.toggle('cinbox-thread-open', !!(c && state.mobileThread));
    if (!c) {
      threadEl.innerHTML = `<div class="cinbox-placeholder">
        <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <p>Pick a conversation to read and reply.</p></div>`;
      return;
    }
    const oldInput = threadEl.querySelector('.cinbox-input');
    const draft = keepComposer && oldInput ? oldInput.value : '';
    // A poll re-render must not steal the cursor from someone typing.
    const hadFocus = keepComposer && oldInput && document.activeElement === oldInput;
    const caret = hadFocus ? [oldInput.selectionStart, oldInput.selectionEnd] : null;
    const activeParam = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.tplParam;
    const oldBox = threadEl.querySelector('.cinbox-messages');
    const scroll = oldBox ? { top: oldBox.scrollTop, atBottom: oldBox.scrollHeight - oldBox.scrollTop - oldBox.clientHeight < 80 } : null;
    const name = displayName(c);
    const win = windowInfo(c);
    const templateOnly = !!(win && !win.open && state.mode === 'reply');
    if (templateOnly && state.tpl.convId !== c.id) loadTemplates(c.id);
    threadEl.innerHTML = `
      <header class="cinbox-thread-head">
        <button type="button" class="cinbox-back" aria-label="Back to the list">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
        </button>
        <span class="cinbox-avatar" aria-hidden="true">${esc(initials(name))}</span>
        <div class="cinbox-thread-title">
          <h2>${esc(name)}</h2>
          <p>${isWhatsApp(c) ? `<span class="cinbox-ch" title="WhatsApp">${WA_ICON}</span>` : ''}${esc([c.contact && (c.contact.phone || c.contact.email), c.chatbotName, isWhatsApp(c) ? 'WhatsApp' : 'Website chat'].filter(Boolean).join(' · '))}</p>
        </div>
        <div class="cinbox-thread-actions">
          <button type="button" class="cinbox-side-btn" data-act="side" aria-expanded="${state.sideOpen}">Contact</button>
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
        <span class="cinbox-ai-text">${esc(aiBannerText(c))}</span>
        ${win ? `<span class="cinbox-win ${win.open ? (win.expiring ? 'expiring' : 'open') : 'closed'}"
          title="${win.open ? 'WhatsApp allows free replies for 24 hours after the customer last wrote. After that only approved templates.' : 'More than 24 hours since the customer last wrote: only approved templates until they answer.'}">${WA_ICON}${win.open ? `${fmtLeft(win.left)} left to reply` : 'Templates only'}</span>` : ''}
        <button type="button" class="cinbox-link" data-act="ai">${c.aiPaused ? 'Resume AI' : 'Pause AI'}</button>
      </div>
      <div class="cinbox-messages" aria-live="polite">${state.messages.map(messageHtml).join('') || '<p class="cinbox-empty">No messages yet.</p>'}</div>
      <form class="cinbox-composer ${state.mode}">
        <div class="cinbox-compose-bar">
          <div class="cinbox-modes" role="tablist" aria-label="Reply or note">
            <button type="button" role="tab" data-mode="reply" aria-selected="${state.mode === 'reply'}" class="${state.mode === 'reply' ? 'active' : ''}">Reply</button>
            <button type="button" role="tab" data-mode="note" aria-selected="${state.mode === 'note'}" class="${state.mode === 'note' ? 'active' : ''}">Internal note</button>
          </div>
          ${state.mode === 'reply' && !templateOnly ? `<div class="cinbox-tools">
            <button type="button" class="cinbox-draft" data-act="draft"${state.drafting ? ' disabled' : ''} title="Let the AI write a reply from your website knowledge. You check it before sending."><span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span><span>${state.drafting ? 'Drafting…' : 'Draft reply'}</span></button>
            <button type="button" class="cinbox-draft" data-act="qr" title="Quick replies (or type / in the box)"><span class="material-symbols-outlined" aria-hidden="true">bolt</span><span>Quick replies</span></button>
            ${win ? `<button type="button" class="cinbox-draft" data-act="attach"${state.attaching ? ' disabled' : ''} title="Send a photo, PDF, document, video or voice note (max 16 MB)"><span class="material-symbols-outlined" aria-hidden="true">attach_file</span><span>${state.attaching ? 'Sending…' : 'Attach'}</span></button>
              <input type="file" class="cinbox-file" hidden accept="image/jpeg,image/png,application/pdf,text/plain,text/csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx,video/mp4,video/3gpp,audio/aac,audio/mp4,audio/mpeg,audio/amr,audio/ogg">` : ''}
          </div>` : ''}
        </div>
        ${state.draftSources.length && state.mode === 'reply' ? `<span class="cinbox-draft-src">Draft based on: ${state.draftSources.map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || x.url)}</a>`).join(', ')}</span>` : ''}
        ${templateOnly ? templateHtml(c) : ''}
        <div class="cinbox-qr" role="listbox" aria-label="Quick replies" hidden></div>
        <div class="cinbox-compose-row"${templateOnly ? ' hidden' : ''}>
          <textarea class="cinbox-input" rows="1" maxlength="2000" aria-label="${state.mode === 'note' ? 'Internal note' : 'Reply to the customer'}"
            placeholder="${state.mode === 'note' ? 'Write a note only your team can see…' : `Reply ${win ? 'on WhatsApp' : 'to the customer'}…${matchMedia('(pointer: coarse)').matches ? '' : '  Enter to send, Shift+Enter for a new line, / for quick replies'}`}">${esc(draft)}</textarea>
          <button type="submit" class="cinbox-send"${state.sending ? ' disabled' : ''} aria-label="${state.mode === 'note' ? 'Add note' : 'Send'}">
            <span>${state.mode === 'note' ? 'Add note' : 'Send'}</span>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/></svg>
          </button>
        </div>
      </form>`;
    const box = threadEl.querySelector('.cinbox-messages');
    // Stay where the reader is: only jump to the newest message if they were
    // already at the bottom (or this is a fresh open).
    if (!keepComposer || !scroll || scroll.atBottom) box.scrollTop = box.scrollHeight;
    else box.scrollTop = scroll.top;
    autoGrow(threadEl.querySelector('.cinbox-input'));
    if (hadFocus) {
      const input = threadEl.querySelector('.cinbox-input');
      input.focus();
      try { input.setSelectionRange(caret[0], caret[1]); } catch { /* ignore */ }
    }
    if (activeParam != null) threadEl.querySelector(`[data-tpl-param="${Number(activeParam)}"]`)?.focus();
    root.classList.toggle('show-side', !!state.sideOpen);
  }

  /** The reply box grows with its text (up to ~7 lines), then scrolls. */
  function autoGrow(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }

  /* ---------- WhatsApp templates + files ---------- */
  function templateHtml(c) {
    const t = state.tpl;
    if (t.convId !== c.id || t.loading || !t.list) return '<p class="cinbox-muted cinbox-tpl-note">Loading templates…</p>';
    if (t.error) return `<p class="cinbox-error cinbox-tpl-note" role="alert">${esc(t.error)}</p>`;
    if (!t.list.length) {
      return '<p class="cinbox-muted cinbox-tpl-note">No approved templates yet. The workspace owner can fetch them on Customer Executive › WhatsApp after creating them in Meta.</p>';
    }
    const sel = t.list.find((x) => x.id === t.id);
    return `<div class="cinbox-tpl">
      <label class="cinbox-select"><span class="sr-only">Template</span>
        <select data-tpl="pick" aria-label="Choose a template">
          <option value="">Choose a template…</option>
          ${t.list.map((x) => `<option value="${esc(x.id)}"${x.id === t.id ? ' selected' : ''}>${esc(x.name)} (${esc(x.language)})</option>`).join('')}
        </select></label>
      ${sel ? `
        ${sel.variables ? `<div class="cinbox-tpl-vars">${Array.from({ length: sel.variables }, (_, i) => `<label>{{${i + 1}}}
          <input data-tpl-param="${i}" maxlength="1000" value="${esc(t.params[i] || '')}" autocomplete="off"></label>`).join('')}</div>` : ''}
        <div class="cinbox-tpl-preview" aria-live="polite">${textHtml(renderTpl(sel.body, t.params))}</div>
        <button type="button" class="cinbox-send" data-act="tpl-send"${state.sending ? ' disabled' : ''}>Send template</button>` : ''}
    </div>`;
  }
  function renderTpl(body, params) {
    return String(body || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => params[Number(n) - 1] || m);
  }
  async function loadTemplates(convId) {
    state.tpl = { convId, list: null, loading: true, id: '', params: [], error: '' };
    try {
      const d = await customerInboxTemplates(convId);
      if (state.tpl.convId !== convId) return;
      state.tpl.list = d.templates || [];
    } catch (e) {
      if (state.tpl.convId !== convId) return;
      state.tpl.list = [];
      state.tpl.error = e.message || 'Could not load templates';
    }
    state.tpl.loading = false;
    if (state.selectedId === convId) renderThread({ keepComposer: true });
  }
  async function sendTemplate() {
    const t = state.tpl;
    const sel = t.list && t.list.find((x) => x.id === t.id);
    if (!sel || state.sending || !state.selectedId) return;
    const params = Array.from({ length: sel.variables }, (_, i) => String(t.params[i] || '').trim());
    if (params.some((p) => !p)) { toast(`Fill in all ${sel.variables} template variables`, 'error'); return; }
    state.sending = true;
    try {
      await customerInboxSendTemplate(state.selectedId, sel.id, params);
      state.tpl.id = ''; state.tpl.params = [];
      toast('Template sent', 'success');
      await loadThread();
      loadList();
    } catch (e) {
      toast(e.message || 'Could not send the template', 'error');
    } finally {
      state.sending = false;
      renderThread({ keepComposer: true });
    }
  }
  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(new Error('Could not read the file'));
      r.readAsDataURL(file);
    });
  }
  async function attachFile(file) {
    if (!file || !state.selectedId || state.attaching) return;
    if (file.size > MAX_FILE) { toast('Files can be at most 16 MB on WhatsApp', 'error'); return; }
    const id = state.selectedId;
    const input = threadEl.querySelector('.cinbox-input');
    const caption = input ? input.value.trim() : '';
    state.attaching = true;
    renderThread({ keepComposer: true });
    try {
      const data = await readBase64(file);
      await customerInboxAttach(id, { name: file.name, mime: file.type, data, caption });
      const fresh = threadEl.querySelector('.cinbox-input');
      if (fresh && caption) fresh.value = '';
      toast('File sent', 'success');
      await loadThread();
      loadList();
    } catch (e) {
      toast(e.message || 'Could not send the file', 'error');
    } finally {
      state.attaching = false;
      renderThread({ keepComposer: true });
    }
  }

  function renderSide() {
    const c = state.conversation;
    if (!c) { sideEl.innerHTML = ''; return; }
    const row = (label, value) => value ? `<div class="cinbox-field"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>` : '';
    const crm = state.crm && state.crm.convId === c.id ? state.crm : null;
    const ws = crm && crm.workspace;
    const manage = !!(ws && ws.canManage);
    const ct = crm && crm.contact;
    const close = '<button type="button" class="cinbox-side-close" data-side-act="close" aria-label="Close contact panel">×</button>';

    let contactHtml;
    if (!crm) {
      contactHtml = '<p class="cinbox-muted">Loading contact…</p>';
    } else if (!ws) {
      contactHtml = '<p class="cinbox-muted">This chatbot isn\'t in a workspace, so contacts aren\'t available.</p>';
    } else if (state.contactForm) {
      const v = ct || {};
      contactHtml = `
        <form class="cinbox-cform" data-side-form="contact">
          <label>Name<input name="name" maxlength="120" value="${esc(v.name || '')}" autocomplete="off"></label>
          <label>Email<input name="email" type="email" maxlength="200" value="${esc(v.email || '')}" autocomplete="off"></label>
          <label>Phone<input name="phone" maxlength="40" value="${esc(v.phone || '')}" autocomplete="off"></label>
          <label>Company<input name="company" maxlength="120" value="${esc(v.company || '')}" autocomplete="off"></label>
          ${ct ? `<label>Notes<textarea name="notes" rows="3" maxlength="2000">${esc(v.notes || '')}</textarea></label>` : ''}
          ${state.contactError ? `<p class="cinbox-error" role="alert">${esc(state.contactError)}${state.duplicateId && manage
            ? ` <button type="button" class="cinbox-link" data-side-act="merge-dup">Merge them</button>` : ''}</p>` : ''}
          <div class="cinbox-cform-actions">
            <button type="submit" class="cinbox-btn">${ct ? 'Save' : 'Add contact'}</button>
            <button type="button" class="cinbox-link" data-side-act="cancel">Cancel</button>
          </div>
        </form>`;
    } else if (ct) {
      contactHtml = `
        <dl>
          ${row('Name', ct.name)}
          ${ct.email ? `<div class="cinbox-field"><dt>Email</dt><dd><a href="mailto:${esc(ct.email)}">${esc(ct.email)}</a></dd></div>` : ''}
          ${row('Phone', ct.phone)}
          ${row('Company', ct.company)}
          ${ct.notes ? `<div class="cinbox-field"><dt>Notes</dt><dd class="cinbox-notes">${esc(ct.notes)}</dd></div>` : ''}
        </dl>
        <div class="cinbox-side-actions">
          <button type="button" class="cinbox-link" data-side-act="edit">Edit contact</button>
          ${manage ? '<button type="button" class="cinbox-link" data-side-act="merge">Merge a duplicate</button>' : ''}
        </div>
        ${state.mergeOpen ? `
          <div class="cinbox-merge">
            <input type="search" data-side-input="merge" placeholder="Search contacts to merge in" aria-label="Search contacts to merge" autocomplete="off">
            <ul>${state.mergeResults.filter((m) => m.id !== ct.id).map((m) => `<li><button type="button" data-side-act="merge-pick" data-id="${esc(m.id)}">
              <strong>${esc(m.name || m.email || m.phone || 'Unnamed')}</strong><span>${esc([m.email, m.phone].filter(Boolean).join(' · '))}</span></button></li>`).join('')
              || '<li class="cinbox-muted">Type a name, email or phone.</li>'}</ul>
          </div>` : ''}
        <h4>Tags</h4>
        <div class="cinbox-tags">
          ${(ct.tags || []).map((t) => tagChip(t, true)).join('')}
          ${state.tagFormOpen ? `
            <form class="cinbox-tagform" data-side-form="tag">
              <input name="tag" list="cinboxTagList" maxlength="40" placeholder="Tag name" aria-label="Tag name" autocomplete="off">
              <datalist id="cinboxTagList">${(crm.allTags || []).map((t) => `<option value="${esc(t.name)}">`).join('')}</datalist>
              <button type="submit" class="cinbox-btn">Add</button>
            </form>` : '<button type="button" class="cinbox-link" data-side-act="tag-add">+ Add tag</button>'}
        </div>
        ${ct.phone ? `<h4>WhatsApp updates</h4>
        <div class="cinbox-optin is-${esc(ct.waOptIn || 'none')}">
          <p>${ct.waOptIn === 'in' ? '✓ Agreed to get broadcasts' : ct.waOptIn === 'out' ? 'Opted out of broadcasts' : 'Not asked yet: no broadcasts'}
            ${ct.waOptInSource ? `<small>${esc(ct.waOptInSource)}${ct.waOptInAt ? ` · ${new Date(ct.waOptInAt).toLocaleDateString()}` : ''}</small>` : ''}</p>
          ${ct.waOptIn === 'in'
            ? '<button type="button" class="cinbox-link" data-side-act="optin-out">Mark as opted out</button>'
            : '<button type="button" class="cinbox-link" data-side-act="optin-in">They agreed</button>'}
        </div>` : ''}`;
    } else {
      contactHtml = `
        <p class="cinbox-muted">Anonymous visitor. Add their details if they share them in the chat.</p>
        <button type="button" class="cinbox-link" data-side-act="edit">+ Add contact</button>`;
    }

    const deals = crm && ws ? dealsHtml(crm) : '';

    const history = crm && crm.history && crm.history.length ? `
      <h3>Other chats</h3>
      <ul class="cinbox-history">${crm.history.map((h) => `<li><button type="button" data-side-act="open" data-id="${esc(h.id)}">
        <span>${esc(h.preview || 'No messages')}</span><small>${esc(STATUS_LABEL[h.status] || h.status)} · ${h.lastActivity ? relativeTime(h.lastActivity) : ''}</small></button></li>`).join('')}</ul>` : '';

    const consents = crm && crm.consents && crm.consents.length ? `
      <h3>Contact form</h3>
      <ul class="cinbox-consents">${crm.consents.map((x) => `<li>${x.consent ? 'Agreed to be contacted' : 'Left details, no consent'} · ${esc(x.chatbotName)}${x.at ? ` · ${new Date(x.at).toLocaleDateString()}` : ''}</li>`).join('')}</ul>` : '';

    const qrs = (crm && crm.quickReplies) || [];
    const qrManage = manage ? `
      <h3>Quick replies <button type="button" class="cinbox-link" data-side-act="qr-toggle">${state.qrManageOpen ? 'Done' : 'Manage'}</button></h3>
      ${state.qrManageOpen ? `
        <ul class="cinbox-qrlist">${qrs.map((q) => state.qrEditId === q.id ? qrForm(q) : `<li>
          <code>/${esc(q.shortcut)}</code><span>${esc(q.body)}</span>
          <span class="cinbox-qr-acts"><button type="button" class="cinbox-link" data-side-act="qr-edit" data-id="${esc(q.id)}">Edit</button>
          <button type="button" class="cinbox-link danger" data-side-act="qr-del" data-id="${esc(q.id)}">Delete</button></span></li>`).join('')}</ul>
        ${state.qrEditId === 'new' ? qrForm({}) : '<button type="button" class="cinbox-link" data-side-act="qr-new">+ New quick reply</button>'}
        <p class="cinbox-muted">Use {{first_name}}, {{name}}, {{company}} or {{agent}} to fill in details.</p>`
        : `<p class="cinbox-muted">${qrs.length ? `${qrs.length} saved. Type / in the reply box to use them.` : 'None yet. Save answers you send often.'}</p>`}` : '';

    sideEl.innerHTML = `
      ${close}
      <h3>Contact</h3>
      ${contactHtml}
      ${deals}
      ${history}
      ${consents}
      <h3>Conversation</h3>
      <dl>
        ${row('Channel', isWhatsApp(c) ? 'WhatsApp' : 'Website chat')}
        ${row('Chatbot', c.chatbotName)}
        ${row('Started', c.startedAt ? new Date(c.startedAt).toLocaleString() : '')}
        ${row('Last message', c.lastInboundAt ? relativeTime(c.lastInboundAt) : '')}
        ${row('Assigned to', c.assignedName || 'Nobody')}
        ${row('AI replies', c.autoReply ? `${c.aiReplies} of ${c.replyCap}` : 'Auto-reply is off')}
        ${row('Handed over', c.handoffLabel || '')}
      </dl>
      ${qrManage}`;
  }

  /** Stage F: this contact's deals, a stage picker each, and "+ Deal". */
  function dealsHtml(crm) {
    const pipes = crm.dealPipelines || [];
    if (!pipes.length) return '';
    const list = crm.deals || [];
    const ct = crm.contact;
    const f = state.dealForm;
    const pipe = f ? pipes.find((p) => p.id === f.pipelineId) || pipes[0] : null;
    const curs = pipe && !CURRENCIES.includes(pipe.currency) ? [pipe.currency, ...CURRENCIES] : CURRENCIES;
    const form = f ? `<form class="cinbox-cform cinbox-dealform" data-side-form="deal">
        <label>Deal<input name="title" maxlength="120" value="${esc(f.title)}" placeholder="e.g. Website redesign" required autocomplete="off"></label>
        <div class="cinbox-deal-row">
          <label>Value<input name="value" inputmode="decimal" placeholder="0" autocomplete="off"></label>
          <label>Currency<select name="currency">${curs.map((c) => `<option${c === pipe.currency ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        </div>
        ${pipes.length > 1 ? `<label>Pipeline<select name="pipelineId" data-side-input="deal-pipe">${pipes.map((p) => `<option value="${esc(p.id)}"${p.id === pipe.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}
        <label>Stage<select name="stageId">${pipe.stages.map((st) => `<option value="${esc(st.id)}">${esc(st.name)}</option>`).join('')}</select></label>
        <div class="cinbox-cform-actions"><button type="submit" class="cinbox-btn">Add deal</button>
        <button type="button" class="cinbox-link" data-side-act="deal-cancel">Cancel</button></div>
      </form>` : '';
    const items = list.map((d) => {
      const p = pipes.find((x) => x.id === d.pipelineId);
      const meta = [money(d.value, d.currency), d.expectedClose ? `close ${dueLabel(d.expectedClose)}` : '', pipes.length > 1 && p ? p.name : '']
        .filter(Boolean).join(' · ');
      return `<li class="cinbox-deal is-${esc(d.stageKind)}">
        <div><strong>${esc(d.title)}</strong>${meta ? `<small>${esc(meta)}</small>` : ''}</div>
        ${p ? `<select data-side-input="deal-stage" data-id="${esc(d.id)}" aria-label="Stage of ${esc(d.title)}">${p.stages.map((st) => `<option value="${esc(st.id)}"${st.id === d.stageId ? ' selected' : ''}>${esc(st.name)}</option>`).join('')}</select>` : `<small>${esc(d.stageName)}</small>`}
      </li>`;
    }).join('');
    return `
      <h3>Deals ${f ? '' : '<button type="button" class="cinbox-link" data-side-act="deal-new">+ Deal</button>'}</h3>
      ${items ? `<ul class="cinbox-deals">${items}</ul>` : f ? '' : `<p class="cinbox-muted">No deals${ct ? ' with this contact' : ' for this chat'} yet.</p>`}
      ${form}`;
  }

  function qrForm(q) {
    return `<li class="cinbox-qrform-wrap"><form class="cinbox-cform" data-side-form="qr" data-id="${esc(q.id || '')}">
      <label>Shortcut<input name="shortcut" maxlength="30" value="${esc(q.shortcut || '')}" placeholder="e.g. hours" required autocomplete="off"></label>
      <label>Message<textarea name="body" rows="3" maxlength="2000" required>${esc(q.body || '')}</textarea></label>
      <div class="cinbox-cform-actions"><button type="submit" class="cinbox-btn">Save</button>
      <button type="button" class="cinbox-link" data-side-act="qr-cancel">Cancel</button></div></form></li>`;
  }

  /** Contact panel data for the open chat. */
  async function loadCrm() {
    const id = state.selectedId;
    if (!id) return;
    try {
      const d = await customerInboxCrm(id);
      if (id !== state.selectedId) return;
      state.crm = { ...d, convId: id };
    } catch (e) {
      if (id !== state.selectedId) return;
      state.crm = { convId: id, workspace: null, contact: null, allTags: [], history: [], consents: [], quickReplies: [] };
    }
    renderSide();
  }

  /** Run a contact-panel action, then refresh panel + list. */
  async function crmAction(fn, okText) {
    try {
      await fn();
      if (okText) toast(okText, 'success');
      await loadCrm();
      loadList();
      return true;
    } catch (e) {
      toast(e.message || 'Something went wrong', 'error');
      return false;
    }
  }

  /* ---------- quick replies in the composer ---------- */
  function fillPlaceholders(text) {
    const ct = (state.crm && state.crm.contact) || {};
    const name = ct.name || (state.conversation && state.conversation.contact && state.conversation.contact.name) || '';
    const meRow = (state.assignees || []).find((p) => p.id === state.me);
    const me = meRow ? meRow.name : '';
    return String(text)
      .replace(/\{\{\s*first_name\s*\}\}/gi, name ? name.split(/\s+/)[0] : 'there')
      .replace(/\{\{\s*name\s*\}\}/gi, name || 'there')
      .replace(/\{\{\s*company\s*\}\}/gi, ct.company || '')
      .replace(/\{\{\s*agent\s*\}\}/gi, me);
  }

  /** The "/word" being typed at the caret, if any. */
  function slashQuery(input) {
    const upto = input.value.slice(0, input.selectionStart);
    const m = upto.match(/(?:^|\s)\/([a-z0-9_-]*)$/i);
    return m ? { query: m[1].toLowerCase(), start: upto.length - m[1].length - 1 } : null;
  }

  function renderPicker() {
    const box = threadEl.querySelector('.cinbox-qr');
    if (!box) return;
    const { open, items, index } = state.qr;
    box.hidden = !open;
    if (!open) { box.innerHTML = ''; return; }
    box.innerHTML = items.length
      ? items.map((q, i) => `<button type="button" role="option" class="cinbox-qr-item${i === index ? ' active' : ''}" aria-selected="${i === index}" data-qr="${esc(q.id)}">
          <code>/${esc(q.shortcut)}</code><span>${esc(q.body)}</span></button>`).join('')
      : `<p class="cinbox-muted">${(state.crm && state.crm.quickReplies || []).length ? 'No quick reply matches.' : 'No quick replies yet.'}${state.crm && state.crm.workspace && state.crm.workspace.canManage ? ' Add them in the contact panel.' : ''}</p>`;
  }

  function updatePicker(input, force = false) {
    const all = (state.crm && state.crm.quickReplies) || [];
    const sq = slashQuery(input);
    if (!sq && !force) { if (state.qr.open) { state.qr.open = false; renderPicker(); } return; }
    const q = sq ? sq.query : '';
    const items = all.filter((r) => r.shortcut.startsWith(q) || (q && r.body.toLowerCase().includes(q))).slice(0, 8);
    state.qr = { open: true, items, index: 0, start: sq ? sq.start : null };
    renderPicker();
  }

  function insertQuickReply(q) {
    const input = threadEl.querySelector('.cinbox-input');
    if (!input || !q) return;
    const text = fillPlaceholders(q.body);
    const caret = input.selectionStart;
    if (state.qr.start != null) {
      input.value = input.value.slice(0, state.qr.start) + text + input.value.slice(caret);
      const pos = state.qr.start + text.length;
      input.setSelectionRange(pos, pos);
    } else {
      input.value = input.value ? `${input.value.replace(/\s*$/, '')} ${text}` : text;
    }
    state.qr = { open: false, items: [], index: 0 };
    renderPicker();
    autoGrow(input);
    input.focus();
  }

  async function openConversation(id) {
    state.selectedId = id;
    state.draftSources = [];
    state.mobileThread = true;
    state.conversation = state.list.find((c) => c.id === id) || null;
    state.messages = [];
    state.since = 0;
    state.contactForm = false; state.contactError = ''; state.duplicateId = null;
    state.tagFormOpen = false; state.mergeOpen = false; state.mergeResults = [];
    state.qrEditId = null; state.qr = { open: false, items: [], index: 0 };
    state.dealForm = null;
    renderList();
    renderThread();
    renderSide();
    loadCrm();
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
      autoGrow(input);
      state.draftSources = [];
      await loadThread();
      loadList();
      if (!note && state.conversation && !state.conversation.aiPaused) state.conversation.aiPaused = true;
    } catch (e) {
      toast(e.message || 'Could not send', 'error');
      if (e.code === 'window_closed') await loadThread();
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
        if (input) { input.value = d.draft; autoGrow(input); input.focus(); }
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
  function setFilter(next) {
    if (!next || next === state.filter) return;
    state.filter = next;
    renderFilters();
    loadList();
  }
  filtersEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (b) setFilter(b.dataset.filter);
  });
  filterSel.addEventListener('change', () => setFilter(filterSel.value));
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
      document.body.classList.remove('cinbox-thread-open');
      return;
    }
    if (e.target.closest('[data-act="draft"]')) { draftReply(); return; }
    if (e.target.closest('[data-act="side"]')) {
      state.sideOpen = !state.sideOpen;
      root.classList.toggle('show-side', state.sideOpen);
      e.target.closest('[data-act="side"]').setAttribute('aria-expanded', String(state.sideOpen));
      return;
    }
    if (e.target.closest('[data-act="qr"]')) {
      const input = threadEl.querySelector('.cinbox-input');
      if (!input) return;
      if (state.qr.open) { state.qr.open = false; renderPicker(); return; }
      input.focus();
      updatePicker(input, true);
      return;
    }
    if (e.target.closest('[data-act="tpl-send"]')) { sendTemplate(); return; }
    if (e.target.closest('[data-act="attach"]')) { threadEl.querySelector('.cinbox-file')?.click(); return; }
    const qrItem = e.target.closest('[data-qr]');
    if (qrItem) {
      insertQuickReply(state.qr.items.find((q) => q.id === qrItem.dataset.qr));
      return;
    }
    if (e.target.closest('[data-act="ai"]') && state.conversation) {
      const pause = !state.conversation.aiPaused;
      update({ aiPaused: pause }, pause ? 'AI paused for this chat' : 'AI is answering this chat again');
    }
  });
  threadEl.addEventListener('change', (e) => {
    if (e.target.classList.contains('cinbox-file')) { attachFile(e.target.files && e.target.files[0]); e.target.value = ''; return; }
    if (e.target.dataset.tpl === 'pick') {
      state.tpl.id = e.target.value; state.tpl.params = [];
      renderThread({ keepComposer: true });
      threadEl.querySelector('[data-tpl-param="0"]')?.focus();
      return;
    }
    const sel = e.target.closest('select[data-act]');
    if (!sel) return;
    if (sel.dataset.act === 'status') update({ status: sel.value }, `Marked ${STATUS_LABEL[sel.value].toLowerCase()}`);
    if (sel.dataset.act === 'assign') update({ assignedTo: sel.value || null }, sel.value ? 'Assigned' : 'Unassigned');
  });
  threadEl.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  threadEl.addEventListener('input', (e) => {
    if (e.target.dataset.tplParam != null) {
      state.tpl.params[Number(e.target.dataset.tplParam)] = e.target.value;
      const sel = state.tpl.list && state.tpl.list.find((x) => x.id === state.tpl.id);
      const prev = threadEl.querySelector('.cinbox-tpl-preview');
      if (sel && prev) prev.innerHTML = textHtml(renderTpl(sel.body, state.tpl.params));
      return;
    }
    if (e.target.classList.contains('cinbox-input')) { autoGrow(e.target); updatePicker(e.target); }
  });
  threadEl.addEventListener('keydown', (e) => {
    if (e.target.classList.contains('cinbox-input') && state.qr.open) {
      const n = state.qr.items.length;
      if (e.key === 'ArrowDown' && n) { e.preventDefault(); state.qr.index = (state.qr.index + 1) % n; renderPicker(); return; }
      if (e.key === 'ArrowUp' && n) { e.preventDefault(); state.qr.index = (state.qr.index - 1 + n) % n; renderPicker(); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && n && !e.isComposing) {
        e.preventDefault(); insertQuickReply(state.qr.items[state.qr.index]); return;
      }
      if (e.key === 'Escape') { e.preventDefault(); state.qr.open = false; renderPicker(); return; }
    }
    if (e.target.classList.contains('cinbox-input') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  tagFilterEl.addEventListener('change', () => { state.tagFilter = tagFilterEl.value; tagFilterEl.dataset.sig = ''; loadList(); });

  /* ---------- contact panel events ---------- */
  sideEl.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-side-act]');
    if (!b) return;
    const act = b.dataset.sideAct;
    const ct = state.crm && state.crm.contact;
    if (act === 'close') { state.sideOpen = false; root.classList.remove('show-side'); return; }
    if (act === 'edit') { state.contactForm = true; state.contactError = ''; state.duplicateId = null; renderSide(); sideEl.querySelector('input[name="name"]')?.focus(); return; }
    if (act === 'cancel') { state.contactForm = false; state.contactError = ''; state.duplicateId = null; renderSide(); return; }
    if (act === 'tag-add') { state.tagFormOpen = true; renderSide(); sideEl.querySelector('.cinbox-tagform input')?.focus(); return; }
    if (act === 'tag-remove' && ct) { crmAction(() => customerContactRemoveTag(ct.id, b.dataset.tag)); return; }
    if (act === 'merge') { state.mergeOpen = !state.mergeOpen; state.mergeResults = []; renderSide(); sideEl.querySelector('[data-side-input="merge"]')?.focus(); return; }
    if ((act === 'merge-pick' || act === 'merge-dup') && ct) {
      const otherId = act === 'merge-dup' ? state.duplicateId : b.dataset.id;
      const other = state.mergeResults.find((m) => m.id === otherId);
      const label = other ? (other.name || other.email || other.phone) : 'the other contact';
      if (!confirm(`Merge ${label} into ${ct.name || ct.email || 'this contact'}? Their chats and tags move here, and the other record is removed.`)) return;
      const ok = await crmAction(() => customerContactMerge(ct.id, otherId), 'Contacts merged');
      if (ok) { state.mergeOpen = false; state.contactForm = false; state.contactError = ''; state.duplicateId = null; renderSide(); }
      return;
    }
    if (act === 'optin-in' && ct) {
      const ok = confirm(`Did ${ct.name || 'this customer'} agree to get WhatsApp updates from you?\n\nOnly mark this if they said yes (on a call, in person or in writing). WhatsApp can block numbers that message people who didn't agree.`);
      if (ok) crmAction(() => customerContactOptIn(ct.id, true, 'marked as agreed in the inbox'), 'Marked as agreed');
      return;
    }
    if (act === 'optin-out' && ct) { crmAction(() => customerContactOptIn(ct.id, false), 'Marked as opted out'); return; }
    if (act === 'open' && b.dataset.id) { openConversation(b.dataset.id); return; }
    if (act === 'deal-new') {
      const pipes = (state.crm && state.crm.dealPipelines) || [];
      const who = (ct && (ct.company || ct.name)) || '';
      state.dealForm = { pipelineId: pipes[0] ? pipes[0].id : null, title: who ? `${who} – ` : '' };
      renderSide();
      const input = sideEl.querySelector('[data-side-form="deal"] input[name="title"]');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      return;
    }
    if (act === 'deal-cancel') { state.dealForm = null; renderSide(); return; }
    if (act === 'qr-toggle') { state.qrManageOpen = !state.qrManageOpen; state.qrEditId = null; renderSide(); return; }
    if (act === 'qr-new') { state.qrEditId = 'new'; renderSide(); sideEl.querySelector('[data-side-form="qr"] input')?.focus(); return; }
    if (act === 'qr-edit') { state.qrEditId = b.dataset.id; renderSide(); return; }
    if (act === 'qr-cancel') { state.qrEditId = null; renderSide(); return; }
    if (act === 'qr-del') {
      if (!confirm('Delete this quick reply?')) return;
      crmAction(() => customerQuickReplyDelete(b.dataset.id), 'Quick reply deleted');
    }
  });
  sideEl.addEventListener('change', (e) => {
    const k = e.target.dataset.sideInput;
    if (k === 'deal-stage') {
      const sel = e.target;
      crmAction(() => dealMove(sel.dataset.id, sel.value, 0), `Moved to ${sel.options[sel.selectedIndex].text}`);
    }
    if (k === 'deal-pipe' && state.dealForm) {
      const form = e.target.closest('form');
      state.dealForm = { pipelineId: e.target.value, title: form.elements.title.value };
      renderSide();
      sideEl.querySelector('[data-side-input="deal-pipe"]')?.focus();
    }
  });
  let mergeT = null;
  sideEl.addEventListener('input', (e) => {
    if (e.target.dataset.sideInput !== 'merge') return;
    clearTimeout(mergeT);
    const q = e.target.value.trim();
    mergeT = setTimeout(async () => {
      const ws = state.crm && state.crm.workspace;
      if (!ws || !q) { state.mergeResults = []; } else {
        try { state.mergeResults = (await customerContactsSearch(ws.id, q)).contacts || []; } catch { state.mergeResults = []; }
      }
      // Re-render the list only, so the search box keeps focus.
      const ul = sideEl.querySelector('.cinbox-merge ul');
      const ctId = state.crm && state.crm.contact && state.crm.contact.id;
      if (ul) ul.innerHTML = state.mergeResults.filter((m) => m.id !== ctId).map((m) => `<li><button type="button" data-side-act="merge-pick" data-id="${esc(m.id)}">
        <strong>${esc(m.name || m.email || m.phone || 'Unnamed')}</strong><span>${esc([m.email, m.phone].filter(Boolean).join(' · '))}</span></button></li>`).join('')
        || `<li class="cinbox-muted">${q ? 'No other contacts match.' : 'Type a name, email or phone.'}</li>`;
    }, 250);
  });
  sideEl.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-side-form]');
    if (!form) return;
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form).entries());
    const kind = form.dataset.sideForm;
    const ct = state.crm && state.crm.contact;
    if (kind === 'contact') {
      try {
        let okText = 'Contact saved';
        if (!ct) {
          const r = await customerInboxAddContact(state.selectedId, fd);
          okText = r.linkedExisting ? 'Linked to an existing contact with these details' : 'Contact added';
        } else await customerContactUpdate(ct.id, fd);
        state.contactForm = false; state.contactError = ''; state.duplicateId = null;
        toast(okText, 'success');
        await loadCrm();
        loadList();
        loadThread();
      } catch (err) {
        state.contactError = err.message || 'Could not save the contact';
        state.duplicateId = (err.data && err.data.duplicateId) || null;
        renderSide();
        const fresh = sideEl.querySelector('[data-side-form="contact"]');
        if (fresh) for (const [k, v] of Object.entries(fd)) { const el = fresh.elements[k]; if (el) el.value = v; }
      }
      return;
    }
    if (kind === 'tag' && ct) {
      const name = String(fd.tag || '').trim();
      if (!name) return;
      const existing = (state.crm.allTags || []).find((t) => t.name.toLowerCase() === name.toLowerCase());
      const ok = await crmAction(() => customerContactAddTag(ct.id, existing ? { tagId: existing.id } : { name }));
      if (ok) { state.tagFormOpen = false; renderSide(); }
      return;
    }
    if (kind === 'deal') {
      const ws = state.crm && state.crm.workspace;
      if (!String(fd.title || '').trim()) { form.elements.title.focus(); return; }
      const ok = await crmAction(() => dealCreate({
        workspaceId: ws && ws.id, pipelineId: fd.pipelineId || (state.dealForm && state.dealForm.pipelineId), stageId: fd.stageId,
        title: fd.title, value: fd.value || null, currency: fd.currency, conversationId: state.selectedId, contactId: ct ? ct.id : undefined,
      }), 'Deal added');
      if (ok) { state.dealForm = null; renderSide(); }
      return;
    }
    if (kind === 'qr') {
      const ws = state.crm && state.crm.workspace;
      const id = form.dataset.id || null;
      const ok = await crmAction(() => customerQuickReplySave({ id, workspaceId: ws && ws.id, shortcut: fd.shortcut, body: fd.body }), 'Quick reply saved');
      if (ok) { state.qrEditId = null; renderSide(); }
    }
  });
  sideEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.tagFormOpen && e.target.closest('.cinbox-tagform')) { state.tagFormOpen = false; renderSide(); }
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
    /** Open one chat (e.g. from a deal in the pipeline); call after the tab is shown. */
    openChat(id) {
      if (!state.allowed || !id) return;
      openConversation(id);
    },
    /** The tab became active. */
    show() {
      if (!state.allowed) return;
      state.visible = true;
      root.hidden = false;
      toolbarEl.hidden = false;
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
      toolbarEl.hidden = true;
      document.body.classList.remove('cinbox-thread-open');
      stopTimers();
    },
    /** Signed-in user may (or may not) use the Customer page. */
    setAllowed: setAllowedInternal,
    refreshBadge,
  };
}
