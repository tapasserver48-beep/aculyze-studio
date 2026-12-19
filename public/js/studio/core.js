/**
 * Shared parts of the Studio page: saved preferences, the state of the page, Zara and Sales Agent
 * conversation caches, inbox and channel state, page elements (els), which pages exist (VIEW_META)
 * and the AI draft state. Functions that still live in aculyze-studio.js are reached through
 * forwarding stubs at the end of this file.
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { loadConversations } from '../store.js';
import { sttSupported, ttsSupported } from '../voice.js';

/** Build ERP/LMS context for Sales Agent from live plugin data. */
export function buildSalesContext({ provider, data }, question = '') {
  const parts = [
    `SALES DATA fetched live from ${provider} is provided below between <erp> tags.`,
    'Rules: (1) Answer the question using ONLY this data and quote exact figures.',
    '(2) NEVER print or repeat the raw data, the <erp> tags or the === markers — that is source data, not your answer.',
    '(3) If the answer is not contained in the data, say so plainly — never invent numbers.\n',
    '<erp>',
    String(data || '').slice(0, 10000),
    '</erp>',
  ];
  if (question) parts.push('', `Question: ${question}`, 'Answer:');
  return parts.join('\n').slice(0, 12000);
}

export const PREFS_KEY = 'aculyze.studio.prefs.v1';
export const THEME_KEY = 'aculyze.studio.theme';
export const VIEW_KEY = 'aculyze.studio.startupview';
export const THREADS_KEY = 'aculyze.studio.threads.v1';
export const CONVERSATIONS_KEY = 'aculyze.studio.conversations.v1';

export const state = {
  activeAgent: 'zara',
  activeView: 'home',
  voiceSupported: sttSupported() && ttsSupported(),
  listening: false,
  speaking: false,
  muted: false,
  conversations: loadConversations(),
  threads: loadThreads(),
  threadId: null, // set after loadThreads below
  // Conversation state: currently selected conversation in the right panel.
  // Doubles as the resume pointer — it marks which history row to highlight.
  selectedConversationId: null,
  // Live filter for the history search box (empty string = show everything).
  conversationQuery: '',
  // Lightweight conversation cache for UI (localStorage-persisted but NOT model memory)
  conversationCache: loadConversationCache(),
  attachments: [], // pending image attachments { name, type, dataUrl }
  context: '',
  abortCtrl: null,
  activeRequest: null,
  prefs: loadPrefs(),
};

// Sales Agent — completely separate state from Zara
export const SALES_CONV_KEY = 'aculyze.studio.sales-conversations.v1';
export function loadSalesConversationCache() {
  try {
    const raw = localStorage.getItem(SALES_CONV_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((c) => c && typeof c.id === 'string' && c.agent === 'sales');
  } catch { return []; }
}
export function saveSalesConversationCache() {
  try { localStorage.setItem(SALES_CONV_KEY, JSON.stringify(salesState.conversationCache)); } catch { /* quota */ }
}
export const salesState = {
  selectedConversationId: null,
  abortCtrl: null,
  activeRequest: null,
  conversationCache: loadSalesConversationCache(), // Sales conversations stored separately
};

// Inbox — human-to-human messaging workspace, separate from Zara and Sales.
// Messages live on the server (data/inbox/*.json) and are pulled in with a
// `since` cursor every few seconds; nothing here is the source of truth.
export const inboxState = {
  selectedUserId: null,
  activeRequest: null,
  users: [], // { id, name, role, status, avatar, lastMessage, updatedAt, unread }
  messages: {}, // { [peerId]: [{ id, role, content, timestamp, generated, attachments, deleted }] }
  threads: {}, // { [peerId]: { preview, lastTs, unread, readTs } } from /api/inbox/threads
  meId: null, // 'usr-<uid>' — this account's peer id
  pollTimer: null, // ms-interval for new messages
  threadTimer: null, // ms-interval for previews + unread badges
  polling: false,
  threadsBusy: false,
  // Photos/voice notes chosen but not sent yet (see renderPendingAttachments).
  pending: [],
  // Top-bar notification feed: { id, peerId, name, preview, ts, read }.
  notifications: [],
};

// Channels — Slack-style group messaging (departments + channels, SQLite).
// Separate from the 1:1 inbox above; switched with the Direct/Channels tabs.
export const chatState = {
  mode: 'direct', // 'direct' | 'channels' | 'customers'
  channels: [], // { id, name, type, unread, lastBody, lastTs, memberCount, ... }
  departments: [], // { id, name, memberCount, joined }
  selectedChannelId: null,
  messages: {}, // { [channelId]: [{ id, from, fromName, body, ts }] }
  channelDetail: null, // full channel (members) once opened
  ws: null, // WebSocket to /ws/chat
  wsReady: false,
  reconnectTries: 0,
  reconnectTimer: null,
  subscribedId: null, // channel id this socket is watching
  listTimer: null, // ms-interval for channel list refresh
  msgTimer: null, // ms-interval fallback when WS is down
  busy: false,
  loading: false,
  typing: {}, // { [channelId]: { [uid]: { name, ts } } } — live "is typing"
  readBy: {}, // { [channelId]: { [uid]: ts } } — read watermarks for ✓ ticks
  membersOpen: false, // member picker panel visible
  lastTypingSent: 0, // throttle for outgoing typing frames
  people: null, // cached directory from /api/chat/people (member picker)
  typingTimer: null, // sweeps expired "is typing" entries
};

/* Start in the most recent thread (or lazily create one in the Zara view). */
state.threadId = state.threads.length
  ? state.threads.reduce((best, t) => (t.updatedAt > best.updatedAt ? t : best), state.threads[0]).id
  : null;

export function loadPrefs() {
  try { return { enterToSend: true, webResearch: false, startupView: 'home', theme: 'dark', compact: false, animations: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; }
  catch { return { enterToSend: true, webResearch: false, startupView: 'home', theme: 'dark', compact: false, animations: true }; }
}
export function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch { /* optional */ }
}
export function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  document.body.classList.toggle('compact', !!state.prefs.compact);
  document.body.classList.toggle('no-animations', state.prefs.animations === false);
}

/* ---------- Conversation cache (localStorage, UI-only, NOT model memory) ---------- */
export function loadConversationCache() {
  try {
    const raw = localStorage.getItem(CONVERSATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Validate structure
    return parsed.filter((c) => c && typeof c.id === 'string' && c.agent === 'zara');
  } catch {
    return [];
  }
}
export function saveConversationCache() {
  try {
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(state.conversationCache));
  } catch { /* quota — ignore */ }
}

/* ---------- Zara threads (AI inbox) ---------- */
export function loadThreads() {
  let threads = null;
  try { threads = JSON.parse(localStorage.getItem(THREADS_KEY) || 'null'); } catch { threads = null; }
  if (!Array.isArray(threads)) threads = [];
  threads = threads
    .filter((t) => t && typeof t.id === 'string' && Array.isArray(t.messages))
    .map((t) => ({ id: t.id, title: t.title || '', messages: t.messages, updatedAt: t.updatedAt || Date.now(), unread: !!t.unread }));
  if (!threads.length) {
    // Migrate any pre-inbox Zara messages into a first thread.
    const legacy = loadConversations().zara || [];
    if (legacy.length) threads.push({ id: threadId(), title: legacyTitle(legacy), messages: legacy, updatedAt: Date.now(), unread: false });
  }
  return threads;
}
export function threadId() {
  return `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
export function legacyTitle(messages) {
  const first = messages.find((m) => m.role === 'user');
  return first ? titleFromText(first.content) : 'Previous conversation';
}
export function titleFromText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > 42 ? `${clean.slice(0, 42).trimEnd()}…` : clean || 'New message';
}

/** Plain text of a message — user turns can be `{content:[{type:'text',…}]}`. */
export function messageText(m) {
  const c = m && m.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    const part = c.find((p) => p && typeof p === 'object' && typeof p.text === 'string');
    return part ? part.text : '';
  }
  return '';
}

/**
 * Title derived locally from the first chat answer: first non-empty line with
 * markdown/code fencing stripped, capped at 42 chars. No extra model call and
 * no network — the answer is already in hand.
 */
export function titleFromAnswer(answer) {
  const line = String(answer || '')
    .replace(/```[\s\S]*?```/g, ' ') // fenced code blocks
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s>*+-]+/, '').replace(/[*_`~#]+/g, '').replace(/\s+/g, ' ').trim())
    .find((l) => l.length > 0);
  return line ? titleFromText(line) : '';
}

/** Placeholder titles a conversation may still be carrying. */
export function isPlaceholderTitle(title) {
  return !title || title === 'New conversation' || title === 'New sales chat';
}

/**
 * Name a conversation from its first answer, once, while it still holds a
 * placeholder title. Returns true when the title changed (caller persists and
 * re-renders). Keeps the open detail header in sync.
 */
/** True when this chat is the one open on screen. Replies are only drawn into their own chat. */
export function chatOnScreen(conv) {
  if (!els.conversationDetail || els.conversationDetail.hidden || !els.conversationMessages) return false;
  if (!conv) return true;
  const sales = conv.agent === 'sales';
  return (state.activeAgent === 'sales') === sales && (sales ? salesState : state).selectedConversationId === conv.id;
}

export function autoTitleConversation(conv) {
  if (!conv || !isPlaceholderTitle(conv.title)) return false;
  const answer = [...conv.messages].reverse().find((m) => m.role === 'assistant');
  const derived = titleFromAnswer(messageText(answer));
  if (!derived) return false;
  conv.title = derived;
  if (els.conversationTitle && chatOnScreen(conv)) {
    els.conversationTitle.textContent = derived;
  }
  return true;
}

/**
 * One-time backfill for conversations saved before auto-titling existed:
 * anything still called "New conversation" / "New sales chat" that already has
 * messages gets a real title from its first answer (or first message).
 */
export function backfillConversationTitles() {
  const apply = (list) => {
    let changed = false;
    for (const conv of list || []) {
      if (!isPlaceholderTitle(conv.title)) continue;
      const answer = conv.messages.find((m) => m.role === 'assistant' && messageText(m));
      const first = answer || conv.messages.find((m) => messageText(m));
      const derived = titleFromAnswer(messageText(first));
      if (derived) { conv.title = derived; changed = true; }
    }
    return changed;
  };
  const zara = apply(state.conversationCache);
  const sales = apply(salesState.conversationCache);
  if (zara) saveConversationCache();
  if (sales) saveSalesConversationCache();
  return zara || sales;
}
// Run once during module init — before the first list render, while every
// conversation still carries whatever title it was saved with.
backfillConversationTitles();

/* ---------- Element references ---------- */
export const els = {
  sidebar: document.getElementById('sidebar'),
  sidebarOverlay: document.getElementById('sidebarOverlay'),
  sidebarCollapse: document.getElementById('sidebarCollapse'),
  sidebarOpen: document.getElementById('sidebarOpen'),
  navHome: document.getElementById('navHome'),
  navApps: document.getElementById('navApps'),
  navStore: document.getElementById('navStore'),
  navCommand: document.getElementById('navCommand'),
  navSettings: document.getElementById('navSettings'),
  navAdmin: document.getElementById('navAdmin'),
  navTasks: document.getElementById('navTasks'),
  navChief: document.getElementById('navChief'),
  navExecutive: document.getElementById('navExecutive'),
  navAutomations: document.getElementById('navAutomations'),
  navCustomer: document.getElementById('navCustomer'),
  navResearch: document.getElementById('navResearch'),
  navSdr: document.getElementById('navSdr'),
  navData: document.getElementById('navData'),
  navMeetings: document.getElementById('navMeetings'),
  navControls: document.getElementById('navControls'),
  navDeck: document.getElementById('navDeck'),
  navInbox: document.getElementById('navInbox'),
  agentSales: document.getElementById('agentSales'),
  viewHome: document.getElementById('view-home'),
  viewSales: document.getElementById('view-sales'),
  viewZara: document.getElementById('view-zara'),
  viewApps: document.getElementById('view-apps'),
  viewStore: document.getElementById('view-store'),
  viewCommand: document.getElementById('view-command'),
  viewSettings: document.getElementById('view-settings'),
  viewInbox: document.getElementById('view-inbox'),
  viewAdmin: document.getElementById('view-admin'),
  viewTasks: document.getElementById('view-tasks'),
  viewChief: document.getElementById('view-chief'),
  viewExecutive: document.getElementById('view-executive'),
  viewAutomations: document.getElementById('view-automations'),
  viewCustomer: document.getElementById('view-customer'),
  viewResearch: document.getElementById('view-research'),
  viewSdr: document.getElementById('view-sdr'),
  viewData: document.getElementById('view-data'),
  viewMeetings: document.getElementById('view-meetings'),
  viewControls: document.getElementById('view-controls'),
  viewDeck: document.getElementById('view-deck'),
  navHealth: document.getElementById('navHealth'),
  navLeads: document.getElementById('navLeads'),
  navZara: document.getElementById('navZara'),
  viewHealth: document.getElementById('view-health'),
  viewLeads: document.getElementById('view-leads'),
  copilot: document.getElementById('copilot'),
  zaraConversations: document.getElementById('zaraConversations'),
  workspaceTitle: document.getElementById('workspaceTitle'),
  salesMessages: document.getElementById('salesMessages'),
  zaraMessages: document.getElementById('zaraMessages'),
  salesInput: document.getElementById('salesInput'),
  zaraInput: document.getElementById('zaraInput'),
  salesSend: document.getElementById('salesSend'),
  zaraSend: document.getElementById('zaraSend'),
  zaraStop: document.getElementById('zaraStop'),
  foppyWrap: document.getElementById('foppyWrap'),
  foppyPanel: document.getElementById('foppyPanel'),
  foppyClose: document.getElementById('foppyClose'),
  foppyStatus: document.getElementById('foppyStatus'),
  foppySub: document.getElementById('foppySub'),
  foppyWaveform: document.getElementById('foppyWaveform'),
  foppyVoiceBtn: document.getElementById('foppyVoiceBtn'),
  foppyMuteBtn: document.getElementById('foppyMuteBtn'),
  zaraInbox: document.getElementById('zaraInbox'),
  inboxList: document.getElementById('inboxList'),
  inboxSearch: document.getElementById('inboxSearch'),
  inboxEmpty: document.getElementById('inboxEmpty'),
  inboxDetail: document.getElementById('inboxDetail'),
  inboxEmptyDetail: document.getElementById('inboxEmptyDetail'),
  inboxDetailName: document.getElementById('inboxDetailName'),
  inboxDetailRole: document.getElementById('inboxDetailRole'),
  inboxDetailAvatar: document.getElementById('inboxDetailAvatar'),
  inboxDetailStatusDot: document.getElementById('inboxDetailStatusDot'),
  inboxDetailStatusText: document.getElementById('inboxDetailStatusText'),
  inboxMessages: document.getElementById('inboxMessages'),
  inboxInput: document.getElementById('inboxInput'),
  inboxSend: document.getElementById('inboxSend'),
  inboxBack: document.getElementById('inboxBack'),
  inboxPending: document.getElementById('inboxPending'),
  inboxFile: document.getElementById('inboxFile'),
  inboxMic: document.getElementById('inboxMic'),
  notifyBadge: document.getElementById('notifyBadge'),
  notifyPanel: document.getElementById('notifyPanel'),
  notifyList: document.getElementById('notifyList'),
  notifyClear: document.getElementById('notifyClear'),
  zaraNewMessage: document.getElementById('zaraNewMessage'),
  zaraInboxOpen: document.getElementById('zaraInboxOpen'),
  zaraAttachments: document.getElementById('zaraAttachments'),
  zaraFileInput: document.getElementById('zaraFileInput'),
  zaraAttach: document.getElementById('zaraAttach'),
  zaraDocTools: document.getElementById('zaraDocTools'),
  zaraDocMenu: document.getElementById('zaraDocMenu'),
  zaraWebToggle: document.getElementById('zaraWebToggle'),
  zaraMic: document.getElementById('zaraMic'),
  zaraStatusText: document.getElementById('zaraStatusText'),
  employeeList: document.getElementById('employeeList'),
  employeeSearch: document.getElementById('employeeSearch'),
  employeeEmpty: document.getElementById('employeeEmpty'),
  // Conversation architecture elements
  conversationList: document.getElementById('conversationList'),
  conversationEmpty: document.getElementById('conversationEmpty'),
  conversationSearch: document.getElementById('zaraConversationSearch'),
  conversationDetail: document.getElementById('conversationDetail'),
  conversationTitle: document.getElementById('conversationTitle'),
  conversationMessages: document.getElementById('conversationMessages'),
  backToListings: document.querySelector('.back-to-listings'),
  zaraInput: document.getElementById('zaraInput'),
};

/* ---------- View/agent switching ---------- */
export const VIEW_META = { home: true, inbox: true, zara: true, sales: true, apps: true, store: true, command: true, settings: true, admin: true, tasks: true, chief: true, executive: true, automations: true, customer: true, research: true, sdr: true, data: true, meetings: true, controls: true, deck: true, health: true, leads: true };

/* ==========================================================================
   AI DRAFTS A MESSAGE ON YOUR BEHALF — instruction → preview → you confirm
   ========================================================================== */
export const aiDraft = { peer: null, instruction: '', text: '', abort: null, editing: false, busy: false };

export const aiEls = {
  panel: document.getElementById('aiDraft'),
  body: document.getElementById('aiDraftBody'),
  state: document.getElementById('aiDraftState'),
  editBox: document.getElementById('aiDraftEditBox'),
  edit: document.getElementById('aiDraftEdit'),
  regen: document.getElementById('aiDraftRegen'),
  cancel: document.getElementById('aiDraftCancel'),
  send: document.getElementById('aiDraftSend'),
  close: document.getElementById('aiDraftClose'),
  btn: document.getElementById('inboxAi'),
};

/* ---------- Moved here in part 2c: the Zara and Sales Agent system prompts, the wide-screen check for
   the Zara panel, and small helpers every area uses: ids, times ("5 min ago"), pop-up messages
   (toast) and the confirm box. ---------- */
export const SYSTEM_PROMPTS = {
  sales: `You are the Sales Agent of Aculyze Studio, a business-intelligence assistant powered by Aculyze LMS. Answer sales/customer/lead/performance questions using ONLY Aculyze LMS data. Never invent revenue, customer, lead, employee, or conversion statistics. If not available in the business data, say exactly: "I don't have that information in the available Aculyze business data." Be concise, professional, helpful.`,
  zara: `You are Zara, Aculyze's AI copilot. Answer clearly and helpfully. Questions that need current facts are researched on the web separately, so in THIS reply you have no web access: never claim to have searched, never invent sources, links or facts. If the person needs up-to-date or source-backed information, answer from general knowledge with a note that it may be out of date, and suggest switching on Web (the globe button) or asking "search the web for …". Be clear about where information came from.`,
};
export const wideZaraMq = window.matchMedia('(min-width: 769px)');

/* ---------- Helper functions ---------- */
export function generateConversationId() {
  return `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
export function truncate(str, maxLen) {
  if (!str) return '';
  return str.length > maxLen ? str.slice(0, maxLen - 1) + '…' : str;
}
/* updatedAt may be an epoch number or an ISO string — normalise to millis */
export function toMillis(ts) {
  if (typeof ts === 'number') return ts;
  const t = Date.parse(ts);
  return Number.isNaN(t) ? 0 : t;
}
export function timeAgo(timestamp) {
  if (!timestamp) return 'Just now';
  const diff = Date.now() - toMillis(timestamp);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return 'Just now';
  if (diff < hour) return `${Math.floor(diff / minute)} min ago`;
  if (diff < day) return `${Math.floor(diff / hour)} hr ago`;
  const days = Math.floor(diff / day);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/* ---------- Center workspace state ---------- */
export function updateCenterWorkspace() {
  if (state.activeView !== 'zara') return;
  
  // Center shows Zara workspace, not conversation messages
  if (els.workspaceTitle) {
    if (state.selectedConversationId) {
      const conv = state.conversationCache.find((c) => c.id === state.selectedConversationId);
      els.workspaceTitle.textContent = conv ? conv.title : 'Zara Gen AI';
    } else {
      els.workspaceTitle.textContent = 'Zara Gen AI';
    }
  }
}

/* ---------- Toast notifications ---------- */
export function toast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  const root = document.getElementById('toastRoot');
  if (root) {
    root.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 300);
    }, 2600);
  }
}

/* ---------- Send Zara message ---------- */
/* ---------- Connected apps: confirm modal + chat tool steps ---------- */
export let appConfirmDone = null;

/** Promise-based confirm dialog for write actions (send email, etc.). */
export function showAppConfirm({ title, detail, preview, okLabel = 'Confirm', cancelLabel = 'Cancel' }) {
  let modal = document.getElementById('appConfirmModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'appConfirmModal';
    modal.className = 'utility-overlay';
    modal.innerHTML = `
      <section class="utility-dialog" role="dialog" aria-modal="true" aria-labelledby="appConfirmTitle">
        <header>
          <div><h2 id="appConfirmTitle">Confirm</h2></div>
          <button class="icon-btn ghost" id="appConfirmClose" type="button" aria-label="Close">×</button>
        </header>
        <div class="utility-content">
          <p id="appConfirmDetail" class="utility-status-line"></p>
          <div id="appConfirmPreview"></div>
          <div class="utility-actions">
            <button class="utility-secondary" id="appConfirmCancel" type="button">Cancel</button>
            <button class="utility-primary" id="appConfirmOk" type="button">Confirm</button>
          </div>
        </div>
      </section>`;
    document.body.appendChild(modal);
  }
  if (appConfirmDone) appConfirmDone(false); // a pending confirm loses to a new one

  modal.querySelector('#appConfirmTitle').textContent = title || 'Confirm';
  const detailEl = modal.querySelector('#appConfirmDetail');
  detailEl.textContent = detail || '';
  detailEl.hidden = !detail;

  const pv = modal.querySelector('#appConfirmPreview');
  pv.innerHTML = '';
  (preview || []).forEach((row) => {
    const el = document.createElement('div');
    el.className = 'settings-row';
    const l = document.createElement('strong');
    l.textContent = row.label;
    const v = document.createElement('span');
    v.textContent = row.value;
    v.style.whiteSpace = 'pre-wrap';
    v.style.overflowWrap = 'anywhere';
    el.append(l, v);
    pv.appendChild(el);
  });

  modal.querySelector('#appConfirmOk').textContent = okLabel;
  modal.querySelector('#appConfirmCancel').textContent = cancelLabel || 'Cancel';
  modal.hidden = false;
  setTimeout(() => modal.querySelector('#appConfirmOk').focus(), 60);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      modal.hidden = true;
      document.removeEventListener('keydown', onKey, true);
      if (appConfirmDone === finish) appConfirmDone = null;
      resolve(val);
    };
    appConfirmDone = finish;
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
    }
    document.addEventListener('keydown', onKey, true);
    modal.querySelector('#appConfirmOk').onclick = () => finish(true);
    modal.querySelector('#appConfirmCancel').onclick = () => finish(false);
    modal.querySelector('#appConfirmClose').onclick = () => finish(false);
    modal.onclick = (e) => { if (e.target === modal) finish(false); };
  });
}

/* ---------- Page objects made in aculyze-studio.js, for the files in studio/ ---------- */
export const views = {};

/* ---------- Forwarding stubs: these functions still live in aculyze-studio.js ---------- */
const hooks = {};
export function registerStudioHooks(fns) { Object.assign(hooks, fns); }
export function openAnyTask(...args) { return hooks.openAnyTask(...args); }
export function setInboxFocus(...args) { return hooks.setInboxFocus(...args); }
export function setView(...args) { return hooks.setView(...args); }
