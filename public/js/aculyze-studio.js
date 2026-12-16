/* ========================================================================
   ACULYZE STUDIO — Application logic (quiet "AI application" refinement)
   Two agents (Zara · Sales Agent) + Foppy voice presence (page-mascot port)
   Conversation architecture: single Zara conversation in right panel
   ======================================================================== */

import {
  sttSupported,
  ttsSupported,
  createListener,
  speak,
  stopSpeaking,
  isSpeaking,
  toSpokenText,
} from './voice.js';
import { streamChat, salesChat, resolveIntegrations, classifyOrchestrator, runOrchestrator, classifyResearch, researchQuestion, listIntegrations, integrationDetail, integrationConnect, integrationTest, integrationDisconnect, executeIntegration, gmailSearch, gmailGetMessage, gmailCreateDraft, gmailSendMessage, fetchStatus, fetchConfig, fetchModels, salesQuery, salesStatus, salesConnect, lmsStatus, loadEmployees as apiLoadEmployees, loadTokenUsage, authMe, authLogin, authRegister, authLogout, authSetupStatus, authSetup, adminListUsers, adminPages, adminCreateUser, adminUpdateUser, adminDeleteUser, adminGetPermissions, adminSetPermissions, inboxThreads, inboxContacts, inboxMessages, inboxSend, inboxRead, inboxDelete, chatDepartments, chatCreateDepartment, chatJoinDepartment, chatLeaveDepartment, chatChannels, chatCreateChannel, chatChannel, chatJoinChannel, chatLeaveChannel, chatMessages, chatSend, chatRead, chatPeople, chatUnread, chatAddMember, chatRemoveMember, chatFind, employeesList, employeesGet, employeesStatus, employeesProfile, employeesInitialize, employeesUpdate, employeesUpdatePermissions, employeesDelete, agentAsk, documentsCreate, documentsConvert, documentsExtract, memoryCommand, memoryContext, memoryLearn, webResearch } from './api.js';
import { renderMarkdown, enhanceCodeBlocks } from './markdown.js';
import { initHomeView } from './home-view.js';
import { initTasksView } from './tasks-view.js';
import { initChiefView } from './chief-view.js';
import { initExecutiveView } from './executive-view.js';
import { initAutomationsView } from './automations-view.js';
import { initCustomerView } from './customer-view.js';
import { initResearchView } from './research-view.js';
import { initSdrView } from './sdr-view.js';
import { initDataView } from './data-view.js';
import { initMeetingsView } from './meetings-view.js';
import { initControlsView } from './controls-view.js';
import { initDeckView } from './deck-view.js';
import { initSalesHealthView } from './sales-health-view.js';
import { initCustomersView } from './customers-view.js';
import { initMemorySettings } from './memory-view.js';
import { createMascot } from './mascot.js';
import { loadConversations, saveConversations, createConversation, autoTitleFrom, groupConversations, loadSettings, saveSettings, uid } from './store.js';
import { refreshMenu } from './shell.js';
import { agentKey } from './work-ui.js';

const SYSTEM_PROMPTS = {
  sales: `You are the Sales Agent of Aculyze Studio, a business-intelligence assistant powered by Aculyze LMS. Answer sales/customer/lead/performance questions using ONLY Aculyze LMS data. Never invent revenue, customer, lead, employee, or conversion statistics. If not available in the business data, say exactly: "I don't have that information in the available Aculyze business data." Be concise, professional, helpful.`,
  zara: `You are Zara, Aculyze's AI copilot. Answer clearly and helpfully. Questions that need current facts are researched on the web separately, so in THIS reply you have no web access: never claim to have searched, never invent sources, links or facts. If the person needs up-to-date or source-backed information, answer from general knowledge with a note that it may be out of date, and suggest switching on Web (the globe button) or asking "search the web for …". Be clear about where information came from.`,
};

/** Build ERP/LMS context for Sales Agent from live plugin data. */
function buildSalesContext({ provider, data }, question = '') {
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

const PREFS_KEY = 'aculyze.studio.prefs.v1';
const THEME_KEY = 'aculyze.studio.theme';
const VIEW_KEY = 'aculyze.studio.startupview';
const THREADS_KEY = 'aculyze.studio.threads.v1';
const CONVERSATIONS_KEY = 'aculyze.studio.conversations.v1';

const state = {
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
const SALES_CONV_KEY = 'aculyze.studio.sales-conversations.v1';
function loadSalesConversationCache() {
  try {
    const raw = localStorage.getItem(SALES_CONV_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((c) => c && typeof c.id === 'string' && c.agent === 'sales');
  } catch { return []; }
}
function saveSalesConversationCache() {
  try { localStorage.setItem(SALES_CONV_KEY, JSON.stringify(salesState.conversationCache)); } catch { /* quota */ }
}
const salesState = {
  selectedConversationId: null,
  abortCtrl: null,
  activeRequest: null,
  conversationCache: loadSalesConversationCache(), // Sales conversations stored separately
};

// Inbox — human-to-human messaging workspace, separate from Zara and Sales.
// Messages live on the server (data/inbox/*.json) and are pulled in with a
// `since` cursor every few seconds; nothing here is the source of truth.
const inboxState = {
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
const chatState = {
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

function loadPrefs() {
  try { return { enterToSend: true, webResearch: false, startupView: 'home', theme: 'dark', compact: false, animations: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; }
  catch { return { enterToSend: true, webResearch: false, startupView: 'home', theme: 'dark', compact: false, animations: true }; }
}
function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch { /* optional */ }
}
function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  document.body.classList.toggle('compact', !!state.prefs.compact);
  document.body.classList.toggle('no-animations', state.prefs.animations === false);
}

/* ---------- Conversation cache (localStorage, UI-only, NOT model memory) ---------- */
function loadConversationCache() {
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
function saveConversationCache() {
  try {
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(state.conversationCache));
  } catch { /* quota — ignore */ }
}

/* ---------- Zara threads (AI inbox) ---------- */
function loadThreads() {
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
function threadId() {
  return `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
function legacyTitle(messages) {
  const first = messages.find((m) => m.role === 'user');
  return first ? titleFromText(first.content) : 'Previous conversation';
}
function titleFromText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > 42 ? `${clean.slice(0, 42).trimEnd()}…` : clean || 'New message';
}

/** Plain text of a message — user turns can be `{content:[{type:'text',…}]}`. */
function messageText(m) {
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
function titleFromAnswer(answer) {
  const line = String(answer || '')
    .replace(/```[\s\S]*?```/g, ' ') // fenced code blocks
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s>*+-]+/, '').replace(/[*_`~#]+/g, '').replace(/\s+/g, ' ').trim())
    .find((l) => l.length > 0);
  return line ? titleFromText(line) : '';
}

/** Placeholder titles a conversation may still be carrying. */
function isPlaceholderTitle(title) {
  return !title || title === 'New conversation' || title === 'New sales chat';
}

/**
 * Name a conversation from its first answer, once, while it still holds a
 * placeholder title. Returns true when the title changed (caller persists and
 * re-renders). Keeps the open detail header in sync.
 */
/** True when this chat is the one open on screen. Replies are only drawn into their own chat. */
function chatOnScreen(conv) {
  if (!els.conversationDetail || els.conversationDetail.hidden || !els.conversationMessages) return false;
  if (!conv) return true;
  const sales = conv.agent === 'sales';
  return (state.activeAgent === 'sales') === sales && (sales ? salesState : state).selectedConversationId === conv.id;
}

function autoTitleConversation(conv) {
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
function backfillConversationTitles() {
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
const els = {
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
  navZara: document.getElementById('navZara'),
  viewHealth: document.getElementById('view-health'),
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

/* ---------- Sidebar collapse persistence (restored from app.js) ---------- */
const K_SIDEBAR = 'aculyze.sidebar';
function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', !!collapsed);
  try { localStorage.setItem(K_SIDEBAR, collapsed ? '1' : '0'); } catch { /* ignore */ }
}
function toggleSidebar() {
  const collapsed = document.body.classList.contains('sidebar-collapsed');
  setSidebarCollapsed(!collapsed);
}
// Restore collapsed state from localStorage on init
try { if (localStorage.getItem(K_SIDEBAR) === '1') { document.body.classList.add('sidebar-collapsed'); } } catch { /* ignore */ }
// Apply persisted theme + preferences on init
applyTheme(state.prefs.theme);
document.querySelector('#themeToggle')?.addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  state.prefs.theme = next;
  savePrefs();
  applyTheme(next);
});
els.sidebarCollapse?.addEventListener('click', () => (isDrawerViewport() ? closeSidebarDrawer() : toggleSidebar()));

/* Mobile drawer (<=1024px): sidebar is off-canvas, slides in over content */
const isDrawerViewport = () => window.matchMedia('(max-width: 1024px)').matches;
function openSidebarDrawer() {
  document.body.classList.add('sidebar-open');
  if (els.sidebarOverlay) {
    els.sidebarOverlay.hidden = false;
    els.sidebarOverlay.setAttribute('aria-hidden', 'false');
  }
}
function closeSidebarDrawer() {
  document.body.classList.remove('sidebar-open');
  if (els.sidebarOverlay) {
    els.sidebarOverlay.hidden = true;
    els.sidebarOverlay.setAttribute('aria-hidden', 'true');
  }
}
els.sidebarOpen?.addEventListener('click', () => {
  if (isDrawerViewport()) {
    if (document.body.classList.contains('sidebar-open')) closeSidebarDrawer();
    else openSidebarDrawer();
  } else {
    toggleSidebar();
  }
});
els.sidebarOverlay?.addEventListener('click', closeSidebarDrawer);
// Esc closes the drawer
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeSidebarDrawer();
    closeAppDrawer();
  }
});
// Choosing a nav item closes the drawer
document.querySelectorAll('.sidebar-item, .agent-item').forEach((btn) => {
  btn.addEventListener('click', () => { if (isDrawerViewport()) closeSidebarDrawer(); });
});
// Leaving the mobile viewport resets any open drawer
window.matchMedia('(max-width: 1024px)').addEventListener('change', closeSidebarDrawer);

// Keyboard shortcut: Ctrl/Cmd + B toggles sidebar
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    toggleSidebar();
  }
});

/* ---------- Zara copilot panel open/close (independent of the sidebar) ---------- */
// v2: the panel starts closed. v1 was written on every visit, so it never held a real choice.
const K_COPILOT = 'zara:copilot-collapsed:v2';
// Focus modes fold Zara away for room, without touching the saved choice:
// Inbox › Customers ('inbox-focus') and Customer Executive › Pipeline ('pipeline-focus').
let copilotAutoFolded = false;
const FOCUS_MODES = ['inbox-focus', 'pipeline-focus'];
function setInboxFocus(on) { setFocusMode('inbox-focus', on); }
function setFocusMode(cls, on) {
  const was = document.body.classList.contains(cls);
  if (was === !!on) return;
  document.body.classList.toggle(cls, !!on);
  if (FOCUS_MODES.some((c) => document.body.classList.contains(c))) {
    if (!els.copilot || els.copilot.classList.contains('collapsed')) return;
    els.copilot.classList.add('collapsed');
    document.body.classList.add('copilot-collapsed');
    copilotAutoFolded = true;
  } else if (copilotAutoFolded) {
    els.copilot?.classList.remove('collapsed');
    document.body.classList.remove('copilot-collapsed');
    copilotAutoFolded = false;
  }
}
function setCopilotCollapsed(collapsed) {
  const c = !!collapsed;
  copilotAutoFolded = false; // the person chose: leave it as they set it
  els.copilot?.classList.toggle('collapsed', c);
  document.body.classList.toggle('copilot-collapsed', c);
  try { localStorage.setItem(K_COPILOT, c ? '1' : '0'); } catch { /* ignore */ }
}
function openCopilot() {
  setCopilotCollapsed(false);
  // Expanding must decide what is on screen. This used to toggle only the CSS
  // class, so the panel opened on whatever stale state the last setView() left
  // behind — often both sections hidden (a blank panel), or the detail view.
  // Conversation history is the landing view; the open one stays highlighted.
  showConversationList();
}
function closeCopilot() { setCopilotCollapsed(true); }

// Zara's panel: closed until asked for, then as the person left it. On tablet and
// phone it is always an overlay that starts closed.
const compactMq = window.matchMedia('(max-width: 1024px)');
const wideZaraMq = window.matchMedia('(min-width: 769px)');
// Pages whose conversations live in this panel: it opens with them, without changing the saved choice.
const PANEL_VIEWS = ['zara', 'sales'];
function panelForView(view) {
  if (FOCUS_MODES.some((c) => document.body.classList.contains(c))) return;
  let open = false;
  try { open = localStorage.getItem(K_COPILOT) === '0'; } catch { /* closed */ }
  // On a small screen the panel covers the page, so only Zara's own page opens it.
  open = compactMq.matches ? view === 'zara' : open || PANEL_VIEWS.includes(view);
  els.copilot?.classList.toggle('collapsed', !open);
  document.body.classList.toggle('copilot-collapsed', !open);
}
panelForView('home');

// The existing controls: close in the panel header, reopen on the collapsed rail.
document.getElementById('copilotCollapse')?.addEventListener('click', closeCopilot);
document.getElementById('copilotExpand')?.addEventListener('click', openCopilot);

// Render the history once at boot. setView() is only ever reached from a nav
// click, so without this the panel would sit on the static markup — showing
// "No conversations yet" even when localStorage holds a full history.
showConversationList();

// History search: filter as you type. The input previously had no handler at
// all — it rendered in the panel and did nothing. Both agents share this one
// input, so showConversationList() dispatches to the right cache for them.
els.conversationSearch?.addEventListener('input', () => {
  state.conversationQuery = els.conversationSearch.value || '';
  if (wideZara()) renderConversationList(); // the open chat stays as it is
  else showConversationList();
});

// Crossing into a compact viewport turns the panel into a hidden overlay.
// Visual only — the persisted open/closed choice is left untouched.
compactMq.addEventListener?.('change', (e) => {
  if (e.matches && state.activeView !== 'zara') els.copilot?.classList.add('collapsed');
});

// Sidebar navigation - view switching
els.navHome?.addEventListener('click', () => setView('home'));
els.navInbox?.addEventListener('click', () => setView('inbox'));
els.agentSales?.addEventListener('click', () => setView('sales'));
els.navApps?.addEventListener('click', () => {
  setView('apps');
});
els.navStore?.addEventListener('click', () => setView('store'));
els.navCommand?.addEventListener('click', () => setView('command'));
els.navSettings?.addEventListener('click', () => {
  openSettings('account');
});
els.navAdmin?.addEventListener('click', () => setView('admin'));
els.navTasks?.addEventListener('click', () => setView('tasks'));
els.navChief?.addEventListener('click', () => setView('chief'));
els.navExecutive?.addEventListener('click', () => setView('executive'));
els.navCustomer?.addEventListener('click', () => setView('customer'));
els.navResearch?.addEventListener('click', () => setView('research'));
els.navSdr?.addEventListener('click', () => setView('sdr'));
els.navData?.addEventListener('click', () => setView('data'));
els.navMeetings?.addEventListener('click', () => setView('meetings'));
els.navControls?.addEventListener('click', () => setView('controls'));
els.navDeck?.addEventListener('click', () => setView('deck'));
els.navHealth?.addEventListener('click', () => setView('health'));
els.navZara?.addEventListener('click', () => setView('zara'));
els.navAutomations?.addEventListener('click', () => setView('automations'));

/* ---------- Aculyze Store — contact / free-trial dialog ---------- */
const storeContactOverlay = document.getElementById('storeContactOverlay');
const storeContactContext = document.getElementById('storeContactContext');
const storeContactMail = document.getElementById('storeContactMail');

function openStoreContact(app, reason) {
  if (!storeContactOverlay) return;
  if (storeContactContext) {
    storeContactContext.textContent = reason
      ? `${reason} — ${app}. Our team replies within one business day.`
      : `Questions about ${app}? Our team replies within one business day.`;
  }
  if (storeContactMail) {
    const subject = reason ? `${app} — ${reason}` : `Aculyze Store — ${app}`;
    storeContactMail.href = `mailto:admin@aculyze.in?subject=${encodeURIComponent(subject)}`;
  }
  storeContactOverlay.hidden = false;
}

function closeStoreContact() {
  if (storeContactOverlay) storeContactOverlay.hidden = true;
}

document.querySelectorAll('[data-contact-app]').forEach((btn) => {
  btn.addEventListener('click', () => {
    openStoreContact(
      btn.getAttribute('data-contact-app') || 'Aculyze Store',
      btn.getAttribute('data-contact-reason') || ''
    );
  });
});
document.getElementById('storeContactClose')?.addEventListener('click', closeStoreContact);
document.getElementById('storeContactDone')?.addEventListener('click', closeStoreContact);
storeContactOverlay?.addEventListener('click', (e) => {
  if (e.target === storeContactOverlay) closeStoreContact();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && storeContactOverlay && !storeContactOverlay.hidden) closeStoreContact();
});

/* ============================================================
   COMMAND CENTRE — plan selection, daily tasks, report mail,
   employee plans and real token usage.

   Everything the page edits is persisted on this device under
   the `cc.*` localStorage keys (report recipient, tasks, plan,
   per-employee plans). Server-backed data — token usage and the
   employee list — is fetched fresh each time the page opens.
   ============================================================ */
const ccStore = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(`cc.${key}`);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`cc.${key}`, JSON.stringify(value));
    } catch { /* private mode / quota — page still works in-session */ }
  },
};

const ccEls = {
  refresh: document.getElementById('ccRefresh'),
  reportTo: document.getElementById('ccReportTo'),
  reportSave: document.getElementById('ccReportSave'),
  reportHint: document.getElementById('ccReportHint'),
  taskForm: document.getElementById('ccTaskForm'),
  taskInput: document.getElementById('ccTaskInput'),
  tasks: document.getElementById('ccTasks'),
  tasksEmpty: document.getElementById('ccTasksEmpty'),
  salesTokens: document.getElementById('ccSalesTokens'),
  salesCalls: document.getElementById('ccSalesCalls'),
  salesSplit: document.getElementById('ccSalesSplit'),
  zaraTokens: document.getElementById('ccZaraTokens'),
  zaraCalls: document.getElementById('ccZaraCalls'),
  totalTokens: document.getElementById('ccTotalTokens'),
  resetIn: document.getElementById('ccResetIn'),
  zaraPlanName: document.getElementById('ccZaraPlanName'),
  zaraPlanLimit: document.getElementById('ccZaraPlanLimit'),
  empBody: document.getElementById('ccEmpBody'),
  planFree: document.getElementById('ccPlanFree'),
  planAgents: document.getElementById('ccPlanAgents'),
};

function ccDayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 1234 → "1.2K", 4820000 → "4.8M" */
function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e5 ? 0 : 1)}K`;
  return String(v);
}

/* ---- Plan selection (no billing yet — selection only) ---- */
function ccApplyPlan(plan) {
  const isFree = plan !== 'agents';
  ccEls.planFree?.classList.toggle('selected', isFree);
  ccEls.planAgents?.classList.toggle('selected', !isFree);
  document.querySelectorAll('.cc-plan-btn').forEach((btn) => {
    const active = (btn.getAttribute('data-plan-select') === (isFree ? 'free' : 'agents'));
    btn.textContent = active ? 'Selected' : 'Select plan';
    btn.classList.toggle('primary', active);
  });
  if (ccEls.zaraPlanName) ccEls.zaraPlanName.textContent = isFree ? 'Free' : 'Agents';
  if (ccEls.zaraPlanLimit) {
    ccEls.zaraPlanLimit.textContent = isFree
      ? '200K tokens per user · per day'
      : 'Unlimited tokens · Maintenance + Coding agents';
  }
}

document.querySelectorAll('[data-plan-select]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const plan = btn.getAttribute('data-plan-select') === 'agents' ? 'agents' : 'free';
    ccStore.set('plan', plan);
    ccApplyPlan(plan);
    toast(plan === 'agents'
      ? 'Plan set to Agents — unlimited tokens (billing comes later)'
      : 'Plan set to Free — 200K tokens per user per day', 'info');
  });
});

/* ---- Daily sales report recipient ---- */
function ccSaveReportEmail() {
  const input = ccEls.reportTo;
  const hint = ccEls.reportHint;
  if (!input) return;
  const value = input.value.trim();
  if (!value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    if (hint) hint.textContent = 'Enter a valid email address — e.g. reports@aculyze.in';
    input.focus();
    return;
  }
  ccStore.set('reportTo', value);
  if (hint) hint.textContent = `Saved — daily sales reports go to ${value}`;
  toast(`Daily sales report recipient: ${value}`, 'info');
}
ccEls.reportSave?.addEventListener('click', ccSaveReportEmail);
ccEls.reportTo?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); ccSaveReportEmail(); }
});

/* ---- Daily tasks (a fresh list for every calendar day) ---- */
function ccRenderTasks() {
  const list = ccStore.get(`tasks.${ccDayKey()}`, []);
  if (!ccEls.tasks) return;
  ccEls.tasks.innerHTML = '';
  list.forEach((task, index) => {
    const li = document.createElement('li');
    li.className = `cc-task${task.done ? ' done' : ''}`;

    const check = document.createElement('button');
    check.type = 'button';
    check.className = `cc-task-check${task.done ? ' on' : ''}`;
    check.setAttribute('aria-pressed', String(!!task.done));
    check.setAttribute('aria-label', task.done ? 'Mark as not done' : 'Mark as done');
    check.innerHTML = `<span class="material-symbols-outlined">${task.done ? 'check_circle' : 'check_circle_outline'}</span>`;
    check.addEventListener('click', () => {
      const tasks = ccStore.get(`tasks.${ccDayKey()}`, []);
      if (tasks[index]) tasks[index].done = !tasks[index].done;
      ccStore.set(`tasks.${ccDayKey()}`, tasks);
      ccRenderTasks();
    });

    const text = document.createElement('span');
    text.className = 'cc-task-text';
    text.textContent = task.text || '';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'cc-task-del';
    del.setAttribute('aria-label', 'Delete task');
    del.textContent = '×';
    del.addEventListener('click', () => {
      const tasks = ccStore.get(`tasks.${ccDayKey()}`, []);
      tasks.splice(index, 1);
      ccStore.set(`tasks.${ccDayKey()}`, tasks);
      ccRenderTasks();
    });

    li.append(check, text, del);
    ccEls.tasks.appendChild(li);
  });
  if (ccEls.tasksEmpty) ccEls.tasksEmpty.hidden = list.length > 0;
}

ccEls.taskForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = ccEls.taskInput;
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const key = `tasks.${ccDayKey()}`;
  const tasks = ccStore.get(key, []);
  tasks.push({ text, done: false, at: Date.now() });
  ccStore.set(key, tasks);
  input.value = '';
  ccRenderTasks();
  input.focus();
});

/* ---- Employees — plan details (roster from Aculyze LMS) ---- */
async function ccRenderEmployees() {
  const body = ccEls.empBody;
  if (!body) return;
  const noteRow = (msg) => {
    body.innerHTML = '';
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.className = 'cc-table-note';
    td.textContent = msg;
    tr.appendChild(td);
    body.appendChild(tr);
  };

  try {
    const data = await apiLoadEmployees();
    const list = (data && data.employees) || [];
    if (!list.length) {
      noteRow('No employees returned by Aculyze LMS yet.');
      return;
    }
    const plans = ccStore.get('empPlans', {});
    body.innerHTML = '';
    for (const emp of list) {
      const id = String(emp.id || emp.email || emp.name || `emp-${body.childElementCount}`);
      const plan = plans[id] === 'agents' ? 'agents' : 'free';

      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      const strong = document.createElement('strong');
      strong.textContent = emp.name || emp.email || 'Employee';
      tdName.appendChild(strong);
      if (emp.email) {
        const small = document.createElement('br');
        tdName.appendChild(small);
        const mail = document.createElement('span');
        mail.className = 'cc-hint';
        mail.textContent = emp.email;
        tdName.appendChild(mail);
      }

      const tdRole = document.createElement('td');
      tdRole.textContent = emp.role || '—';

      const tdPlan = document.createElement('td');
      const select = document.createElement('select');
      select.className = 'cc-plan-select';
      select.setAttribute('aria-label', `Plan for ${emp.name || 'employee'}`);
      for (const [value, label] of [['free', 'Free'], ['agents', 'Agents']]) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        if (value === plan) opt.selected = true;
        select.appendChild(opt);
      }

      const tdLimit = document.createElement('td');
      tdLimit.textContent = plan === 'free' ? '200K / day' : 'Unlimited';

      select.addEventListener('change', () => {
        const all = ccStore.get('empPlans', {});
        all[id] = select.value;
        ccStore.set('empPlans', all);
        tdLimit.textContent = select.value === 'free' ? '200K / day' : 'Unlimited';
        toast(`${emp.name || 'Employee'} → ${select.value === 'free' ? 'Free' : 'Agents'} plan`, 'info');
      });

      tdPlan.appendChild(select);
      tr.append(tdName, tdRole, tdPlan, tdLimit);
      body.appendChild(tr);
    }
  } catch (err) {
    noteRow(err && err.message ? err.message : 'Could not load employees.');
  }
}

/* ---- Token usage (server-side accounting, data/ai-usage.json) ---- */
async function ccRefreshUsage() {
  try {
    const u = await loadTokenUsage();
    const share = u.total && u.total.tokens
      ? `${Math.round((u.sales.tokens / u.total.tokens) * 100)}%`
      : '0%';
    if (ccEls.salesTokens) ccEls.salesTokens.textContent = fmtTokens(u.sales.tokens);
    if (ccEls.salesCalls) ccEls.salesCalls.textContent = String(u.sales.calls);
    if (ccEls.salesSplit) ccEls.salesSplit.textContent = share;
    if (ccEls.zaraTokens) ccEls.zaraTokens.textContent = fmtTokens(u.zara.tokens);
    if (ccEls.zaraCalls) ccEls.zaraCalls.textContent = String(u.zara.calls);
    if (ccEls.totalTokens) ccEls.totalTokens.textContent = fmtTokens(u.total.tokens);
  } catch {
    for (const el of [ccEls.salesTokens, ccEls.salesCalls, ccEls.salesSplit,
      ccEls.zaraTokens, ccEls.zaraCalls, ccEls.totalTokens]) {
      if (el) el.textContent = '—';
    }
  }
}

/* ---- "Plan expires in" — counts down to the daily quota reset ---- */
function ccTickReset() {
  const el = ccEls.resetIn;
  if (!el || state.activeView !== 'command') return;
  const now = new Date();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  let s = Math.max(0, Math.floor((midnight.getTime() - now.getTime()) / 1000));
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const pad = (n) => String(n).padStart(2, '0');
  el.textContent = `${h}h ${pad(m)}m ${pad(s)}s`;
}
setInterval(ccTickReset, 1000);

/* ---- Open/refresh the whole page ---- */
function refreshCommandCentre() {
  ccApplyPlan(ccStore.get('plan', 'free'));
  const report = ccStore.get('reportTo', '');
  if (ccEls.reportTo && report) {
    ccEls.reportTo.value = report;
    if (ccEls.reportHint) ccEls.reportHint.textContent = `Saved — daily sales reports go to ${report}`;
  }
  ccRenderTasks();
  ccRenderEmployees();
  ccRefreshUsage();
  ccTickReset();
}
ccEls.refresh?.addEventListener('click', () => {
  refreshCommandCentre();
  toast('Command Centre refreshed', 'info');
});

/* ---------- View/agent switching ---------- */
const VIEW_META = { home: true, inbox: true, zara: true, sales: true, apps: true, store: true, command: true, settings: true, admin: true, tasks: true, chief: true, executive: true, automations: true, customer: true, research: true, sdr: true, data: true, meetings: true, controls: true, deck: true, health: true };
function switchAgent(agent) {
  if (agent !== 'sales' && agent !== 'zara') return;
  setView(agent);
}
function setView(view) {
  // Permission choke point: any entry (sidebar, copilot menu, home cards)
  // lands here, so a denied page can never open. `home` is exempt — it is
  // the shell's landing view and must always be reachable. No map → allow
  // (signed out or an old session shape — the server still enforces its gates).
  const pages = authState.user && authState.user.pages;
  if (view !== 'home' && pages && VIEW_META[view] && pages[view] === false) {
    if (state.activeView !== view) toast('You do not have access to this page', 'error');
    if (state.activeView !== 'home') setView('home'); // home is exempt → no loop
    return;
  }
  const next = VIEW_META[view] ? view : 'home';

  // Clear the ACTIVE AGENT when leaving an agent view.
  // `selectedConversationId` is deliberately KEPT now: since nothing auto-opens
  // the detail panel any more (see showConversationList), it is no longer a
  // "which conversation is open" flag but a resume pointer — it marks the row
  // to highlight so returning to the history costs one click to jump back in.
  if (state.activeView !== next) {
    if (next === 'zara') {
      state.activeAgent = 'zara';
    } else if (next === 'sales') {
      state.activeAgent = 'sales';
    } else {
      state.activeAgent = null;
    }
  }

  state.activeView = next;

  // Keep sidebar active highlight in sync with the current view
  document.body.dataset.view = next; // the aurora image shows on Home only
  const navMap = { zara: els.navZara, home: els.navHome, inbox: els.navInbox, sales: els.agentSales, apps: els.navApps, store: els.navStore, command: els.navCommand, settings: els.navSettings, admin: els.navAdmin, tasks: els.navTasks, chief: els.navChief, executive: els.navExecutive, automations: els.navAutomations, customer: els.navCustomer, research: els.navResearch, sdr: els.navSdr, data: els.navData, meetings: els.navMeetings, controls: els.navControls, deck: els.navDeck, health: els.navHealth };
  Object.entries(navMap).forEach(([key, el]) => {
    if (!el) return;
    const isActive = key === next;
    el.classList.toggle('active', isActive);
    if (isActive) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });

  els.viewHome.classList.toggle('active', next === 'home');
  if (next === 'home' && typeof homeView !== 'undefined' && homeView) homeView.refresh();
  els.viewZara.classList.toggle('active', next === 'zara');
  els.viewSales.classList.toggle('active', next === 'sales');
  els.viewApps.classList.toggle('active', next === 'apps');
  els.viewStore.classList.toggle('active', next === 'store');
  els.viewCommand.classList.toggle('active', next === 'command');
  els.viewSettings.classList.toggle('active', next === 'settings');
  els.viewInbox.classList.toggle('active', next === 'inbox');
  if (typeof customersView !== 'undefined' && customersView) {
    if (next === 'inbox' && chatState.mode === 'customers') customersView.show();
    else customersView.hide();
    setInboxFocus(next === 'inbox' && chatState.mode === 'customers');
  }
  if (typeof customerView !== 'undefined' && customerView) setFocusMode('pipeline-focus', next === 'customer' && customerView.isPipeline());
  els.viewAdmin?.classList.toggle('active', next === 'admin');
  els.viewTasks?.classList.toggle('active', next === 'tasks');
  els.viewChief?.classList.toggle('active', next === 'chief');
  if (next === 'chief' && typeof chiefOnOpen === 'function') chiefOnOpen();
  els.viewExecutive?.classList.toggle('active', next === 'executive');
  if (next === 'executive' && typeof executiveView !== 'undefined' && executiveView) executiveView.onOpen();
  els.viewAutomations?.classList.toggle('active', next === 'automations');
  if (next === 'automations' && typeof automationsView !== 'undefined' && automationsView) automationsView.onOpen();
  els.viewCustomer?.classList.toggle('active', next === 'customer');
  if (next === 'customer' && typeof customerView !== 'undefined' && customerView) customerView.onOpen();
  els.viewResearch?.classList.toggle('active', next === 'research');
  if (next === 'research' && typeof researchView !== 'undefined' && researchView) researchView.onOpen();
  els.viewSdr?.classList.toggle('active', next === 'sdr');
  if (next === 'sdr' && typeof sdrView !== 'undefined' && sdrView) sdrView.onOpen();
  els.viewData?.classList.toggle('active', next === 'data');
  if (next === 'data' && typeof dataView !== 'undefined' && dataView) dataView.onOpen();
  els.viewMeetings?.classList.toggle('active', next === 'meetings');
  if (next === 'meetings' && typeof meetingsView !== 'undefined' && meetingsView) meetingsView.onOpen();
  els.viewControls?.classList.toggle('active', next === 'controls');
  if (typeof controlsView !== 'undefined' && controlsView) { if (next === 'controls') controlsView.onOpen(); else controlsView.onClose(); }
  els.viewHealth?.classList.toggle('active', next === 'health');
  if (next === 'health' && typeof salesHealthView !== 'undefined' && salesHealthView) salesHealthView.onOpen();
  els.viewDeck?.classList.toggle('active', next === 'deck');
  if (next === 'deck' && typeof deckView !== 'undefined' && deckView) deckView.onOpen();

  panelForView(next);
  refreshMenu();
  if (next !== 'sales' && els.zaraInput) { // away from Sales, the panel talks to Zara
    els.zaraInput.placeholder = 'Message Zara…';
    els.zaraInput.setAttribute('aria-label', 'Message Zara');
    document.getElementById('copilotAgent').textContent = 'Zara';
    document.getElementById('copilotSubtitle').textContent = 'Research · General AI';
  }

  // --- Zara view ---
  if (next === 'zara') {
    // Land on the history, never on the last-open conversation. The detail
    // panel is reached only by an explicit row click or New chat — auto-opening
    // it here is what forced a back-button round trip before the list appeared.
    showConversationList();
    // Update right panel header for Zara
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Zara Gen AI';
    }
    // Reset composer placeholder for Zara
    if (els.zaraInput) els.zaraInput.placeholder = 'Message Zara…';
    if (els.zaraInput) els.zaraInput.setAttribute('aria-label', 'Message Zara');
  }
  // --- Sales view ---
  else if (next === 'sales') {
    // Show Sales conversation panel on right (reuse same DOM elements).
    // showConversationList() dispatches on activeAgent, so this renders the
    // Sales cache into the same container — and again lands on the history.
    showConversationList();
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Sales Agent';
    }
    // Update right panel header for Sales
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Sales Agent';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Business Intelligence';
    // Sales-specific composer placeholder
    if (els.zaraInput) els.zaraInput.placeholder = 'Ask Sales Agent…';
    if (els.zaraInput) els.zaraInput.setAttribute('aria-label', 'Message Sales Agent');
    // Load live sales dashboard data
    loadSalesDashboard();
    // The list was rendered above and stays on screen. The last-open Sales
    // conversation is deliberately NOT auto-opened here any more — that hid the
    // list again and forced a back-button detour (same as the Zara panel).
  }
  // --- Apps view ---
  else if (next === 'apps') {
    // The right panel is a persistent column: it always shows the conversation
    // history rather than collapsing to just a header. Hiding BOTH sections
    // here is what produced the blank panel (header + "Ready" and nothing
    // else) whenever it was opened from a non-chat view.
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Apps';
    }
    refreshApps();
  }
  // --- Settings view ---
  else if (next === 'settings') {
    // The right panel is a persistent column: it always shows the conversation
    // history rather than collapsing to just a header. Hiding BOTH sections
    // here is what produced the blank panel (header + "Ready" and nothing
    // else) whenever it was opened from a non-chat view.
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Settings';
    }
  }
  // --- Inbox view ---
  else if (next === 'inbox') {
    // The right panel is a persistent column: it always shows the conversation
    // history rather than collapsing to just a header. Hiding BOTH sections
    // here is what produced the blank panel (header + "Ready" and nothing
    // else) whenever it was opened from a non-chat view.
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Inbox';
    }
    refreshInbox();
  }
  // --- Store view ---
  else if (next === 'store') {
    // The right panel is a persistent column: it always shows the conversation
    // history rather than collapsing to just a header. Hiding BOTH sections
    // here is what produced the blank panel (header + "Ready" and nothing
    // else) whenever it was opened from a non-chat view.
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Store';
    }
  }
  // --- Command Centre view ---
  else if (next === 'command') {
    // The right panel is a persistent column: it always shows the conversation
    // history rather than collapsing to just a header. Hiding BOTH sections
    // here is what produced the blank panel (header + "Ready" and nothing
    // else) whenever it was opened from a non-chat view.
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Command Centre';
    }
    refreshCommandCentre();
  }
  // --- Admin view ---
  else if (next === 'admin') {
    // The right panel is a persistent column: it always shows the conversation
    // history rather than collapsing to just a header. Hiding BOTH sections
    // here is what produced the blank panel (header + "Ready" and nothing
    // else) whenever it was opened from a non-chat view.
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Admin';
    }
    adminOpen();
  }
  // --- Task Manager view ---
  else if (next === 'tasks') {
    // The right panel is a persistent column: it always shows the conversation
    // history rather than collapsing to just a header. Hiding BOTH sections
    // here is what produced the blank panel (header + "Ready" and nothing
    // else) whenever it was opened from a non-chat view.
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Tasks';
    }
    refreshTasks();
  }
  // --- Chief of Staff view ---
  else if (next === 'chief') {
    showConversationList();
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Chief of Staff';
  }
  // --- Executive Agent view ---
  else if (next === 'executive') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Executive Agent';
  }
  // --- Automations view ---
  else if (next === 'automations') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Automations';
  }
  // --- Customer Executive view ---
  else if (next === 'customer') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Customer Executive';
  }
  // --- Research Analyst view ---
  else if (next === 'research') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Research Analyst';
  }
  // --- Sales Outreach (SDR) view ---
  else if (next === 'sdr') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Sales Outreach';
  }
  // --- Data Analyst view ---
  else if (next === 'data') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Data Analyst';
  }
  // --- Meeting Prep view ---
  else if (next === 'meetings') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Meeting Prep';
  }
  // --- Agent Controls view ---
  else if (next === 'controls') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Agent Controls';
  }
  // --- Deck Designer view ---
  else if (next === 'health') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Sales Health';
  }
  else if (next === 'deck') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Deck Designer';
  }
  // --- Home view ---
  else {
    // Reset right panel header for Home
    const copilotAgent = document.getElementById('copilotAgent');
    const copilotSubtitle = document.getElementById('copilotSubtitle');
    if (copilotAgent) copilotAgent.textContent = 'Zara';
    if (copilotSubtitle) copilotSubtitle.textContent = 'Research · General AI';
    // Home also keeps the history visible (see the note in the other branches)
    showConversationList();
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Home';
    }
  }
}

/* ---------- Conversation list rendering ---------- */
function renderConversationList() {
  if (!els.conversationList) return;
  // Build list from conversationCache
  const cache = state.conversationCache;
  // NOTE: this wipes the container, which DETACHES #conversationEmpty — it
  // lives inside it in the markup. Keep the node and re-attach it (setListEmpty)
  // rather than discarding it: every other call site holds a reference to it,
  // and writing style.display to a detached node is a silent no-op. That is why
  // "No conversations yet" could never actually render.
  els.conversationList.innerHTML = '';

  if (!cache || cache.length === 0) {
    setListEmpty('No chats yet. Choose New to start one.');
    return;
  }

  const query = String(state.conversationQuery || '').trim();
  // Pinned conversations first, then most recently updated. The filter runs
  // before the sort so matches keep that order.
  const sorted = cache
    .filter((c) => conversationMatches(c, query.toLowerCase()))
    .sort((a, b) => {
      const pin = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pin) return pin;
      return toMillis(b.updatedAt) - toMillis(a.updatedAt);
    });

  if (!sorted.length) {
    setListEmpty(`No conversations match "${query}".`);
    return;
  }

  if (els.conversationEmpty) els.conversationEmpty.style.display = 'none';

  const ul = document.createElement('ul');
  ul.className = 'conversation-row-list';

  for (const conv of sorted) {
    const li = document.createElement('li');
    // The open conversation stays marked so reopening the panel to the list
    // still shows where you were — resuming costs one click.
    const isOpen = conv.id === state.selectedConversationId;
    li.className = 'conversation-row has-actions' + (isOpen ? ' active' : '');
    if (isOpen) li.setAttribute('aria-current', 'true');
    li.dataset.conversationId = conv.id;
    li.innerHTML = `
      <button type="button" class="conversation-details">
        <span class="conversation-title">${esc(conv.title || 'New conversation')}</span>
        ${conv.lastMessage ? `<span class="conversation-preview">${esc(plainPreview(conv.lastMessage))}</span>` : ''}
      </button>
      <div class="conversation-meta">
        ${conv.pinned ? '<span class="material-symbols-outlined row-pin-ico" title="Pinned">push_pin</span>' : ''}
        <span class="conversation-time">${timeAgo(conv.updatedAt)}</span>
      </div>
      <div class="conversation-row-actions">
        <button class="row-act" data-act="pin" type="button" aria-label="${conv.pinned ? 'Unpin' : 'Pin'} conversation" title="${conv.pinned ? 'Unpin' : 'Pin'}">
          <span class="material-symbols-outlined"${conv.pinned ? ' data-on="1"' : ''}>push_pin</span>
        </button>
        <button class="row-act danger" data-act="delete" type="button" aria-label="Delete conversation" title="Delete">
          <span class="material-symbols-outlined">delete</span>
        </button>
      </div>
    `;
    li.querySelector('[data-act="pin"]').addEventListener('click', (e) => {
      e.stopPropagation();
      togglePinConversation(conv.id);
    });
    li.querySelector('[data-act="delete"]').addEventListener('click', (e) => {
      e.stopPropagation();
      deleteConversation(conv.id);
    });
    li.addEventListener('click', () => selectConversation(conv.id));
    ul.appendChild(li);
  }
  
  els.conversationList.appendChild(ul);
}

/**
 * Show the conversation HISTORY (search + list) and hide the detail panel.
 *
 * The single source of truth for "the panel is showing the list" — this block
 * used to be copy-pasted at nine call sites, which is exactly how the panel
 * grew three different landing states: a blank one (both sections hidden), the
 * detail view, and the list. Dispatches on the active agent because Zara and
 * Sales keep separate caches behind the same DOM.
 */
function showConversationList() {
  if (els.conversationDetail) els.conversationDetail.hidden = true;
  if (els.zaraConversations) els.zaraConversations.hidden = false;
  if (state.activeAgent === 'sales') { renderSalesConversationList(); return; }
  renderConversationList();
  if (!wideZara()) return;
  // Zara's own page has room for the list and the chat next to each other.
  if (state.conversationCache.some((c) => c.id === state.selectedConversationId)) showConversationDetail(state.selectedConversationId);
  else showNewChat({ focus: false });
}

/** True when the Zara page shows its list and the open chat side by side. */
function wideZara() { return state.activeView === 'zara' && wideZaraMq.matches; }
wideZaraMq.addEventListener?.('change', (e) => {
  if (state.activeView !== 'zara') return;
  if (!e.matches && state.selectedConversationId) els.zaraConversations.hidden = true; // keep the open chat
  else showConversationList();
});

/** An empty chat with something to start from. It is saved once the first message is sent. */
function chatStartHtml(agent) {
  const starters = {
    zara: ['Write a polite reminder for a late payment', 'Explain this month\'s GST changes in simple words', 'Plan a half-day team meeting', 'Compare two suppliers for me'],
    sales: ['What was our best month this year?', 'Who sold the most this month?', 'Which open leads are hot?'],
  };
  return `<div class="chat-start conversation-empty">
    <h3>${agent === 'sales' ? 'Ask about your sales' : 'How can I help?'}</h3>
    <p>${agent === 'sales' ? 'Answers come from the Aculyze LMS.' : 'Ask a question, attach a file, or turn on Web for answers with sources.'}</p>
    <div class="chat-starters">${starters[agent].map((s) => `<button type="button" data-starter="${esc(s)}">${esc(s)}</button>`).join('')}</div>
  </div>`;
}

function showNewChat({ focus = true } = {}) {
  if (!els.conversationDetail) return;
  const sales = state.activeAgent === 'sales';
  if (sales) salesState.selectedConversationId = null; else state.selectedConversationId = null;
  if (sales) renderSalesConversationList(); else renderConversationList();
  els.zaraConversations.hidden = !wideZara();
  els.conversationDetail.hidden = false;
  els.conversationTitle.textContent = 'New chat';
  setChatTime(null);
  els.conversationMessages.innerHTML = chatStartHtml(sales ? 'sales' : 'zara');
  if (els.backToListings) els.backToListings.onclick = showConversationList;
  if (focus) els.zaraInput?.focus();
}

function setChatTime(ts) {
  const el = document.getElementById('conversationLastUpdated');
  if (el) el.textContent = ts ? timeAgo(ts) : '';
}

els.conversationMessages?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-starter]');
  if (!b || !els.zaraInput) return;
  els.zaraInput.value = b.dataset.starter; // filled in, not sent: the person can finish it first
  els.zaraInput.dispatchEvent(new Event('input', { bubbles: true }));
  els.zaraInput.focus();
});

/** One readable line from a stored answer: no markdown signs. */
function plainPreview(text) {
  return truncate(String(text || '').replace(/```|\*\*|__|[`|]/g, '').replace(/^\s*(#+|>|[-*])\s+/gm, '').replace(/\s+/g, ' ').trim(), 60);
}

/**
 * The history's empty message — one node, re-used for both "nothing stored"
 * and "nothing matches the search". #conversationEmpty lives INSIDE the list
 * container, so showing it always means re-attaching it: see the note in
 * renderConversationList() for why a detached node silently swallowed this.
 */
function setListEmpty(text) {
  if (!els.conversationEmpty || !els.conversationList) return;
  els.conversationEmpty.textContent = text;
  els.conversationEmpty.style.display = '';
  els.conversationList.appendChild(els.conversationEmpty);
}

/** Case-insensitive match against a conversation's title and last message. */
function conversationMatches(conv, q) {
  if (!q) return true;
  return `${conv.title || ''} ${conv.lastMessage || ''}`.toLowerCase().includes(q);
}

/* ---------- Pin / delete conversation ---------- */
function togglePinConversation(id) {
  const conv = state.conversationCache.find((c) => c.id === id);
  if (!conv) return;
  conv.pinned = !conv.pinned;
  saveConversationCache();
  renderConversationList();
  toast(conv.pinned ? 'Pinned to top' : 'Unpinned');
}

async function deleteConversation(id) {
  const conv = state.conversationCache.find((c) => c.id === id);
  if (!conv) return;
  const ok = await showAppConfirm({
    title: 'Delete conversation',
    detail: `Delete "${conv.title || 'this conversation'}"? This cannot be undone.`,
    okLabel: 'Delete',
    cancelLabel: 'Cancel',
  });
  if (!ok) return;
  state.conversationCache = state.conversationCache.filter((c) => c.id !== id);
  const wasOpen = state.selectedConversationId === id;
  // If the deleted conversation is the one showing, drop it: the detail panel
  // must not keep rendering something that no longer exists.
  if (wasOpen) {
    state.selectedConversationId = null;
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Zara Gen AI';
  }
  saveConversationCache();
  if (wasOpen) showConversationList(); // closes the detail and re-renders
  else renderConversationList(); // some other conversation's detail stays open
  toast('Conversation deleted');
}

/* ---------- Show conversation detail ---------- */
/** Render one stored message body.
 *  content may be a plain string OR an array of content parts (text + image_url)
 *  when the message carried image attachments — renderMarkdown() only takes strings. */
function renderMessageBody(msg) {
  const content = msg && msg.content;
  const atts = Array.isArray(msg && msg.attachments) ? msg.attachments : [];
  const fileChips = atts.filter((a) => a && a.kind === 'file').map(fileChipHtml).join('');
  const docCard = (msg && msg.file ? docCardHtml(msg.file) : '') + (msg && msg.memoryNote ? memoryNoteHtml(msg.memoryNote) : '');
  if (Array.isArray(content)) {
    let html = '';
    for (const part of content) {
      if (!part) continue;
      if (part.type === 'image_url' && part.image_url && part.image_url.url) {
        html += `<img class="msg-att" src="${part.image_url.url}" alt="Attached image">`;
      } else if (part.type === 'text' && part.text) {
        html += `<div class="msg-content">${renderMarkdown(String(part.text))}</div>`;
      }
    }
    return (html + fileChips + docCard) || '<div class="msg-content"></div>';
  }
  const text = content ? String(content) : '';
  const research = msg && msg.research;
  const textHtml = text ? `<div class="msg-content">${research ? linkCitations(renderMarkdown(text), research) : renderMarkdown(text)}</div>${research ? researchSourcesHtml(research) : ''}` : '';
  const attHtml = atts
    .map((a) => (a && a.kind !== 'file' && a.dataUrl ? `<img class="msg-att" src="${a.dataUrl}" alt="Attached image">` : ''))
    .join('');
  return (textHtml + attHtml + fileChips + docCard) || '<div class="msg-content"></div>';
}

/* ---------- Zara documents: PDF / DOCX / PPTX ---------- */
const DOC_LABEL = { pdf: 'PDF document', docx: 'Word document', pptx: 'PowerPoint presentation' };
const DOC_BADGE = { pdf: 'PDF', docx: 'DOC', pptx: 'PPT', txt: 'TXT', md: 'MD', csv: 'CSV', html: 'HTM' };
// Generated files too big for localStorage stay here for this page session.
const docFileMemory = new Map();
const DOC_PERSIST_MAX_CHARS = 700_000; // ~500 KB file

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fileExt(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}
function formatBytes(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function docBadgeHtml(ext) {
  const key = ext === 'markdown' ? 'md' : ext === 'htm' ? 'html' : ext;
  return `<span class="doc-badge doc-${escHtml(key)}">${escHtml(DOC_BADGE[key] || (key || 'FILE').toUpperCase().slice(0, 4))}</span>`;
}
function fileChipHtml(a) {
  return `<div class="msg-file-chip">${docBadgeHtml(fileExt(a.name))}<span>${escHtml(a.name)}</span></div>`;
}
function docCardHtml(f) {
  return `<div class="doc-card">
    ${docBadgeHtml(f.format)}
    <div class="doc-card-meta"><strong>${escHtml(f.name)}</strong><small>${escHtml(DOC_LABEL[f.format] || 'File')}${f.size ? ' · ' + formatBytes(f.size) : ''}</small></div>
    <button type="button" class="doc-card-dl" data-doc-download="${escHtml(f.id)}">Download</button>
  </div>`;
}

function downloadDataUrl(dataUrl, name) {
  const [head, b64] = String(dataUrl).split(',');
  const mime = (head.match(/^data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name || 'document';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** API result → file record stored on the assistant message. */
function fileFromResult(r) {
  const id = uid();
  const dataUrl = `data:${r.mime};base64,${r.data}`;
  docFileMemory.set(id, dataUrl);
  const file = { id, name: r.filename, format: r.format, size: r.size, title: r.title };
  if (dataUrl.length <= DOC_PERSIST_MAX_CHARS) file.dataUrl = dataUrl;
  return file;
}

function downloadStoredFile(file) {
  const dataUrl = (file && (file.dataUrl || docFileMemory.get(file.id))) || null;
  if (!dataUrl) {
    toast('This file is no longer saved in the browser. Ask Zara to create it again.', 'error');
    return;
  }
  downloadDataUrl(dataUrl, file.name);
}

const DOC_FORMATS = [
  ['pptx', /\b(pptx?|power\s?points?|slides?|slide\s?decks?|decks?|presentations?)\b/i],
  ['docx', /\b(docx?|docs|word\s+(?:docs?|documents?|files?)|ms\s+word|word)\b/i],
  ['pdf', /\bpdfs?\b/i],
];
const DOC_TARGET_RE = /\b(?:to|into|as|in)\s+(?:an?\s+|the\s+)?(pdfs?|docx?|docs|word|ms\s+word|pptx?|power\s?points?|slides?|slide\s?decks?|decks?|presentations?)\b/i;
const DOC_VERB_RE = /\b(create|make|generate|build|write|prepare|draft|design|produce|convert|turn|export|save|download|change|transform|give|need|want|send)\b/i;
const DOC_CONVERT_RE = /\b(convert|turn|export|save|download|change|transform)\b/i;
const DOC_QUESTION_RE = /^(how|what|why|when|where|which|who|is|are|does|explain)\b/i;
const DOC_PREV_RE = /\b(above|previous|last|that|this)\b[\s\w]{0,20}\b(answer|response|reply|message|output|content|text|chat|conversation|summary|explanation|plan)\b|\b(make|turn|convert|export|save|change|put)\s+(this|that|it|the above)\b/i;
// Explicit memory commands go to /api/memory/command (it decides for sure).
const MEMORY_COMMAND_RE = /^\s*(please\s+)?(zara,?\s+)?(remember|forget|note that|keep in mind|don'?t forget|what (do|did) you (remember|know) about me|what('s| is) in your memory|show (me )?(my|your) memor)/i;

/** Small "Memory updated" note under a reply, linking to Settings → Memory. */
function memoryNoteHtml(note) {
  return note ? `<button type="button" class="mem-note" data-open-memory><span class="material-symbols-outlined" aria-hidden="true">psychology</span>${escHtml(note)}</button>` : '';
}

const DOC_FILE_EXTS = ['pdf', 'docx', 'pptx', 'txt', 'md', 'markdown', 'csv', 'html', 'htm'];

function docFormatOf(word) {
  const w = String(word || '').toLowerCase();
  for (const [fmt, re] of DOC_FORMATS) if (re.test(w)) return fmt;
  return null;
}

/**
 * Decide whether a Zara message asks for a document file.
 * → null, or { mode: 'create' | 'convertFile' | 'convertText' | 'convertPrev', format, ... }
 */
function detectDocumentRequest(text, attachments, conv) {
  const t = String(text || '').trim();
  const firstLine = t.split('\n')[0];
  const files = (attachments || []).filter((a) => a.kind === 'file');
  const head = firstLine.slice(0, 300);

  // Target format: "... to/as/into <format>" wins, else the first format named
  // that isn't just the attached file's own type.
  let format = null;
  const target = head.match(DOC_TARGET_RE);
  if (target) format = docFormatOf(target[1]);
  if (!format) {
    const fileExts = files.map((f) => fileExt(f.name));
    const named = DOC_FORMATS
      .map(([fmt, re]) => ({ fmt, at: head.search(re) }))
      .filter((x) => x.at >= 0 && !fileExts.includes(x.fmt))
      .sort((a, b) => a.at - b.at);
    if (named.length) format = named[0].fmt;
  }
  if (!format) return null;
  // "word" alone is too common ("in a word", "word count") — only when asked to make one.
  if (format === 'docx' && !/\b(docx?|docs|word\s+(docs?|documents?|files?)|ms\s+word|(to|into|as|in)\s+(a\s+)?word)\b/i.test(head)) return null;
  if (DOC_QUESTION_RE.test(head) && !files.length) return null;
  if (!DOC_VERB_RE.test(head) && !files.length) return null;

  if (files.length) {
    const asIs = DOC_CONVERT_RE.test(head) || head.split(/\s+/).length <= 3;
    return { mode: asIs ? 'convertFile' : 'createFromFile', format, file: files[0] };
  }

  // Inline text after a colon or on the following lines: convert that text as-is.
  const colon = t.indexOf(':');
  const inline = t.includes('\n') ? t.slice(t.indexOf('\n') + 1).trim()
    : colon > 0 && colon < 120 ? t.slice(colon + 1).trim() : '';
  if (inline.length >= 40 && DOC_CONVERT_RE.test(head)) return { mode: 'convertText', format, text: inline };

  const prev = conv ? [...conv.messages].reverse().find((m) => m.role === 'assistant' && !m.file && messagePlainText(m).trim()) : null;
  if (prev && DOC_PREV_RE.test(head)) return { mode: 'convertPrev', format, markdown: messagePlainText(prev) };

  return { mode: 'create', format };
}

/** Run a detected document request and add Zara's reply with the file card. */
async function runDocumentJob(job, conv, text) {
  const label = DOC_LABEL[job.format];
  const signal = state.abortCtrl?.signal;
  const history = conv ? conv.messages.slice(0, -1).slice(-8).map((m) => ({ role: m.role, content: messagePlainText(m) })) : [];
  const titleHint = conv && conv.title && conv.title !== 'New conversation' ? conv.title : undefined;
  let r;
  if (job.mode === 'convertFile' && fileExt(job.file.name) === job.format) {
    const other = job.format === 'pdf' ? 'Word or PowerPoint' : job.format === 'docx' ? 'PDF or PowerPoint' : 'PDF or Word';
    appendZaraReply(conv, { role: 'assistant', content: `**${job.file.name}** is already a ${DOC_BADGE[job.format]} file. I can convert it to ${other}, or summarise it for you.` });
    return;
  }
  try {
    if (job.mode === 'convertFile') {
      setThinking(`Converting ${job.file.name} to ${job.format.toUpperCase()}…`);
      r = await documentsConvert({ format: job.format, file: { name: job.file.name, dataUrl: job.file.dataUrl }, signal });
    } else if (job.mode === 'createFromFile') {
      setThinking(`Reading ${job.file.name}…`);
      const ex = await documentsExtract({ name: job.file.name, dataUrl: job.file.dataUrl });
      setThinking(`Writing your ${label}…`);
      r = await documentsCreate({ format: job.format, prompt: text, history, sourceText: ex.markdown, signal });
    } else if (job.mode === 'convertText') {
      setThinking(`Making your ${label}…`);
      r = await documentsConvert({ format: job.format, text: job.text, title: titleHint, signal });
    } else if (job.mode === 'convertPrev' && job.format !== 'pptx') {
      setThinking(`Making your ${label}…`);
      r = await documentsConvert({ format: job.format, markdown: job.markdown, title: titleHint || 'Zara answer', signal });
    } else if (job.mode === 'convertPrev') {
      setThinking('Turning it into slides…');
      r = await documentsCreate({ format: 'pptx', prompt: 'Turn the source material into a presentation.', sourceText: job.markdown, signal });
    } else {
      setThinking(`Writing your ${label}…`);
      r = await documentsCreate({ format: job.format, prompt: text, history, signal });
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    const reason = String(err.message || 'something went wrong').replace(/\.\s*$/, '');
    const reply = `I couldn't create the ${label}: ${reason}.`;
    appendZaraReply(conv, { role: 'assistant', content: reply });
    toast(err.message || 'Document failed', 'error');
    return;
  }
  const file = fileFromResult(r);
  appendZaraReply(conv, { role: 'assistant', content: `Here is your ${label}: **${r.title}**.`, file });
  toast(`${DOC_BADGE[r.format]} ready: ${r.filename}`);
}

/**
 * After a Zara answer: ask the server to learn lasting facts. When something
 * changed, put a "Memory updated" note under that answer.
 */
function learnFromTurn(conv, userText, assistantText) {
  if (!userText || userText.split(/\s+/).length < 4) return; // the server filters too
  // Called just before the reply is pushed, so the reply's index is the current length.
  const idx = conv ? conv.messages.length : -1;
  memoryLearn(userText, assistantText).then((r) => {
    if (!r || !r.changed) return;
    const first = (r.added && r.added[0]) || (r.updated && r.updated[0]);
    const note = first ? `Remembered: ${first.text}` : 'Memory updated';
    if (conv && conv.messages[idx] && conv.messages[idx].role === 'assistant') {
      conv.messages[idx].memoryNote = note;
      saveConversationCache();
    }
    if (!chatOnScreen(conv)) return;
    const bubble = els.conversationMessages?.querySelector(`.msg.agent[data-idx="${idx}"] .msg-body`);
    if (bubble && !bubble.querySelector('.mem-note')) bubble.insertAdjacentHTML('beforeend', memoryNoteHtml(note));
  }).catch(() => { /* learning is best effort */ });
}

/* ---------- Web research in the Zara panel (Phase 04.4 Stage C) ---------- */
// Kept in sync with NEEDS_WEB in src/research/deepResearch.js.
const NEEDS_WEB_RE = new RegExp([
  '\\b(search|look ?up|google|browse|find online|on the (web|internet)|web search)\\b',
  '\\b(latest|current(ly)?|today|tonight|yesterday|this (week|month|year)|right now|recent(ly)?|up ?to ?date|news|breaking|trend(ing|s)?)\\b',
  '\\b(weather|forecast|score|fixture|result|stock price|share price|market cap|exchange rate)\\b',
  '\\b(price|pricing|cost|cheapest|how much (is|are|does|do)|release date|released?|launch(ed|ing)?|availab)\\b',
  '\\b(who (is|was|are|were|won|owns|runs|founded)|where (is|are|was|can)|when (is|was|did|does|will)|how (many|much|old|tall|far|big))\\b',
  '\\b(ceo|founder|co-?founder|headquarter|revenue|valuation|net worth|funding|population|capital of|located|address|phone number|contact details|website of|reviews?|rating|ratings)\\b',
  '\\b(compare|comparison|versus|\\bvs\\b|alternatives? to|competitors?|best .* (for|in|under|to)|top \\d+)\\b',
  '\\b20(2[5-9]|3\\d)\\b',
].join('|'), 'i');
/** Time-sensitive or explicitly "search" questions (the server has the same rule). */
function needsWebResearch(text) {
  const t = String(text || '');
  return t.length >= 8 && NEEDS_WEB_RE.test(t);
}

/** Numbered sources under a researched answer; [n] in the text links to them. */
function researchSourcesHtml(research) {
  const src = (research && research.sources) || [];
  if (!src.length) return '';
  const items = src.map((s) => `<li><span class="rs-n">${s.n}</span><a href="${escHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escHtml(s.title || s.site)}</a><span class="rs-site">${escHtml(s.site || '')}</span></li>`).join('');
  const meta = research.pagesRead ? `Searched ${research.queries ? research.queries.length : 1} ${research.queries && research.queries.length === 1 ? 'query' : 'queries'}, read ${research.pagesRead} page${research.pagesRead === 1 ? '' : 's'}` : 'Web sources';
  return `<details class="research-sources" open><summary>${escHtml(meta)}</summary><ol>${items}</ol></details>`;
}
function linkCitations(html, research) {
  const src = (research && research.sources) || [];
  if (!src.length) return html;
  return html.replace(/\[(\d{1,2})\]/g, (m, n) => {
    const s = src[Number(n) - 1];
    return s ? `<a class="cite" href="${escHtml(s.url)}" target="_blank" rel="noopener noreferrer" title="${escHtml(s.title || s.site)}">${n}</a>` : m;
  });
}

/**
 * Research the web and stream the answer into the conversation.
 * @returns {Promise<true|'stopped'|string>} true when answered, 'stopped', or the failure reason
 */
async function runWebResearch(conv, text) {
  const trail = document.createElement('div');
  trail.className = 'research-trail';
  trail.innerHTML = '<div class="rt-head"><span class="material-symbols-outlined" aria-hidden="true">travel_explore</span><span class="rt-title">Researching the web</span></div><ul class="rt-steps" aria-live="polite"></ul>';
  removeThinking();
  const visible = chatOnScreen(conv);
  if (visible) { els.conversationMessages.appendChild(trail); els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight; }
  const steps = trail.querySelector('.rt-steps');
  const addStep = (t, cls = '') => {
    const li = document.createElement('li');
    li.className = cls;
    li.textContent = t;
    steps.appendChild(li);
    if (trail.isConnected) els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  };
  let bubble = null;
  const history = conv ? conv.messages.slice(0, -1).slice(-6).map((m) => ({ role: m.role, content: messagePlainText(m) })) : [];
  try {
    const r = await webResearch(text, {
      history,
      signal: state.abortCtrl && state.abortCtrl.signal,
      onProgress: (p) => {
        if (p.stage === 'plan') addStep('Planning the search', 'is-plan');
        else if (p.stage === 'search') addStep(p.query ? `Searching “${p.query}”` : p.text, 'is-search');
        else if (p.stage === 'read') addStep(p.text, 'is-read');
        else if (p.stage === 'write') addStep(p.text, 'is-write');
      },
      onToken: (full) => {
        if (!chatOnScreen(conv)) return;
        removeThinking();
        if (!bubble || !bubble.isConnected) {
          bubble = document.createElement('div');
          bubble.className = 'msg agent streaming';
          bubble.innerHTML = '<div class="msg-body"><div class="msg-content"></div></div>';
          els.conversationMessages.appendChild(bubble);
        }
        bubble.querySelector('.msg-content').innerHTML = renderMarkdown(full);
        els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
      },
    });
    trail.classList.add('is-done');
    trail.querySelector('.rt-title').textContent = `Researched the web · ${Math.max(1, Math.round((r.tookMs || 0) / 1000))}s`;
    if (bubble) bubble.remove();
    const research = { queries: r.queries, sources: r.sources, pagesRead: r.pagesRead, grounded: r.grounded };
    learnFromTurn(conv, text, r.answer); // before the push: it uses the reply's future index
    appendZaraReply(conv, { role: 'assistant', content: r.answer, research, sources: (r.sources || []).map((s) => ({ title: s.title, url: s.url })) });
    return true;
  } catch (err) {
    if (bubble) bubble.remove();
    if (state.abortCtrl && state.abortCtrl.signal.aborted) { trail.classList.add('is-done'); addStep('Stopped', 'is-error'); toast('Message stopped'); return 'stopped'; }
    trail.classList.add('is-done', 'is-failed');
    trail.querySelector('.rt-title').textContent = 'Web research failed';
    addStep(err.message || 'Unknown error', 'is-error');
    showThinking('Answering without the web…');
    return err.message || 'unknown error';
  }
}

/** Save an assistant message and show it in the open conversation. */
function appendZaraReply(conv, message) {
  removeThinking();
  if (conv) {
    conv.messages.push(message);
    conv.updatedAt = Date.now();
    // A new chat that made a file is named after the document, not "Here is your…".
    if (message.file && message.file.title && isPlaceholderTitle(conv.title)) {
      conv.title = message.file.title;
      if (els.conversationTitle && chatOnScreen(conv)) els.conversationTitle.textContent = conv.title;
    }
    autoTitleConversation(conv);
    saveConversationCache();
    renderConversationList();
  }
  if (chatOnScreen(conv)) {
    const bubble = document.createElement('div');
    bubble.className = 'msg agent';
    bubble.innerHTML = `<div class="msg-body">${renderMessageBody(message)}</div>`;
    els.conversationMessages.appendChild(bubble);
    if (conv) attachAnswerActions(bubble, conv.messages.length - 1);
    els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

/** Answer action: turn one answer into a file and download it straight away. */
async function exportAnswer(msg, format, title) {
  const text = messagePlainText(msg);
  if (!text.trim()) { toast('Nothing to export', 'error'); return; }
  toast(`Making ${DOC_BADGE[format]}…`);
  try {
    const r = format === 'pptx'
      ? await documentsCreate({ format, prompt: 'Turn the source material into a presentation.', sourceText: text })
      : await documentsConvert({ format, markdown: text, title: title || 'Zara answer' });
    downloadDataUrl(`data:${r.mime};base64,${r.data}`, r.filename);
    toast(`Downloaded ${r.filename}`);
  } catch (err) {
    toast(err.message || 'Export failed', 'error');
  }
}

/* ---------- Answer actions: copy / share / regenerate ---------- */
const ANSWER_ICONS = {
  copy: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"/></svg>',
  share: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v14"/></svg>',
  regenerate: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  download: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 11v6"/><path d="m9 14 3 3 3-3"/></svg>',
};

/** Copy / Share on every answer; Regenerate only on the latest one. */
function answerActionsHtml(isLatest) {
  const btn = (act, label) => `<button type="button" class="msg-action" data-msg-act="${act}" aria-label="${label}" title="${label}">${ANSWER_ICONS[act]}</button>`;
  const exportMenu = `<span class="msg-export"><button type="button" class="msg-action" data-msg-act="export" aria-haspopup="menu" aria-label="Download as file" title="Download as PDF, Word or PowerPoint">${ANSWER_ICONS.download}</button><span class="msg-export-menu" role="menu" hidden><button type="button" role="menuitem" data-export-fmt="pdf">PDF</button><button type="button" role="menuitem" data-export-fmt="docx">Word</button><button type="button" role="menuitem" data-export-fmt="pptx">PowerPoint</button></span></span>`;
  return `<div class="msg-actions" role="group" aria-label="Answer actions">${btn('copy', 'Copy')}${btn('share', 'Share')}${exportMenu}${isLatest ? btn('regenerate', 'Regenerate') : ''}</div>`;
}

/** Plain text of a stored message (content may be a string or text/image parts). */
function messagePlainText(msg) {
  const c = msg && msg.content;
  if (Array.isArray(c)) return c.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n\n');
  return c ? String(c) : '';
}

/** Conversation currently open in the detail panel (Zara or Sales). */
function activeChatContext() {
  const sales = state.activeAgent === 'sales';
  const cache = sales ? salesState.conversationCache : state.conversationCache;
  const id = sales ? salesState.selectedConversationId : state.selectedConversationId;
  const busy = sales ? !!salesState.activeRequest : !!(state.activeRequest || state.abortCtrl);
  return { sales, conv: cache.find((c) => c.id === id) || null, busy };
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/** Put the action bar on a finished answer; only the newest keeps Regenerate. */
function attachAnswerActions(bubble, index) {
  if (!bubble || index < 0) return;
  bubble.dataset.idx = String(index);
  bubble.querySelector('.msg-actions')?.remove();
  els.conversationMessages?.querySelectorAll('[data-msg-act="regenerate"]').forEach((b) => b.remove());
  bubble.insertAdjacentHTML('beforeend', answerActionsHtml(true));
}

els.conversationMessages?.addEventListener('click', async (e) => {
  // "Remembered: …" note → Settings → Memory
  if (e.target.closest('[data-open-memory]')) { openSettings('memory'); return; }
  // Generated document: Download button on the file card
  const dl = e.target.closest('[data-doc-download]');
  if (dl) {
    const { conv } = activeChatContext();
    const id = dl.dataset.docDownload;
    const msg = conv && conv.messages.find((m) => m.file && m.file.id === id);
    if (msg) downloadStoredFile(msg.file);
    return;
  }
  // Export menu: PDF / Word / PowerPoint of this answer
  const exp = e.target.closest('[data-export-fmt]');
  if (exp) {
    const bubble = exp.closest('.msg');
    const idx = Number(bubble && bubble.dataset.idx);
    const { conv, sales } = activeChatContext();
    const msg = conv && Number.isInteger(idx) ? conv.messages[idx] : null;
    exp.closest('.msg-export-menu').hidden = true;
    if (msg) exportAnswer(msg, exp.dataset.exportFmt, (conv && conv.title) || (sales ? 'Sales Agent answer' : 'Zara answer'));
    return;
  }
  const btn = e.target.closest('[data-msg-act]');
  if (!btn) return;
  if (btn.dataset.msgAct === 'export') {
    const menu = btn.parentElement.querySelector('.msg-export-menu');
    const open = menu.hidden;
    els.conversationMessages.querySelectorAll('.msg-export-menu').forEach((m) => { m.hidden = true; });
    menu.hidden = !open;
    return;
  }
  const bubble = btn.closest('.msg');
  const idx = Number(bubble && bubble.dataset.idx);
  const { sales, conv, busy } = activeChatContext();
  const msg = conv && Number.isInteger(idx) ? conv.messages[idx] : null;
  if (!msg) return;
  const text = messagePlainText(msg);
  const act = btn.dataset.msgAct;

  if (act === 'copy') {
    if (await copyText(text)) {
      btn.innerHTML = ANSWER_ICONS.check;
      btn.classList.add('is-done');
      setTimeout(() => { btn.innerHTML = ANSWER_ICONS.copy; btn.classList.remove('is-done'); }, 1500);
      toast('Copied');
    } else {
      toast('Could not copy. Select the text and copy it manually.', 'error');
    }
    return;
  }

  if (act === 'share') {
    const title = (conv && conv.title) || (sales ? 'Sales Agent answer' : 'Zara answer');
    if (navigator.share) {
      try { await navigator.share({ title, text }); } catch (err) { if (err && err.name !== 'AbortError') toast('Could not open sharing', 'error'); }
      return;
    }
    if (await copyText(text)) toast('Copied. Paste it anywhere to share.');
    else toast('Sharing is not available in this browser', 'error');
    return;
  }

  if (act === 'regenerate') {
    if (busy) { toast('Wait for the current answer to finish'); return; }
    if (idx !== conv.messages.length - 1) return;
    let u = idx - 1;
    while (u >= 0 && conv.messages[u].role !== 'user') u -= 1;
    if (u < 0) return;
    const userMsg = conv.messages[u];
    // Drop the question and its answer; sending re-adds the question.
    conv.messages.splice(u);
    conv.updatedAt = Date.now();
    if (sales) {
      saveSalesConversationCache();
      showSalesConversationDetail(conv.id);
    } else {
      saveConversationCache();
      showConversationDetail(conv.id);
      state.attachments = Array.isArray(userMsg.attachments) ? userMsg.attachments.filter((a) => a && a.dataUrl).slice(0, 4) : [];
    }
    if (els.zaraInput) els.zaraInput.value = messagePlainText(userMsg);
    if (sales) sendSalesMessage(); else sendZaraMessage();
  }
});

function showConversationDetail(conversationId) {
  if (!els.conversationDetail) return;
  
  // Show the conversation; the list stays next to it on Zara's own page
  els.zaraConversations.hidden = !wideZara();
  els.conversationDetail.hidden = false;
  
  // Find the conversation in cache
  const conv = state.conversationCache.find((c) => c.id === conversationId);
  if (!conv) return;
  
  // Update title
  if (els.conversationTitle) {
    els.conversationTitle.textContent = conv.title || 'New conversation';
  }
  setChatTime(conv.updatedAt);
  
  // Update last updated
  if (els.conversationMessages) {
    els.conversationMessages.innerHTML = '';
    if (conv.messages && conv.messages.length > 0) {
      // Render messages
      const messagesEl = document.createElement('div');
      messagesEl.className = 'conversation-message-list';
      const lastAnswer = conv.messages.map((m) => m.role).lastIndexOf('assistant');
      conv.messages.forEach((msg, i) => {
        const msgEl = document.createElement('div');
        msgEl.className = `msg ${msg.role === 'assistant' ? 'agent' : msg.role}`;
        if (msg.role === 'assistant') msgEl.dataset.idx = String(i);
        msgEl.innerHTML = `
          <div class="msg-body">
            ${renderMessageBody(msg)}
          </div>
          ${msg.role === 'assistant' ? answerActionsHtml(i === lastAnswer && i === conv.messages.length - 1) : ''}
        `;
        messagesEl.appendChild(msgEl);
      });
      els.conversationMessages.appendChild(messagesEl);
    } else els.conversationMessages.innerHTML = chatStartHtml('zara');
    if (state.replyConv === conv) showThinking('Thinking…'); // its reply is still being written
  }
  
  // Update back button
  if (els.backToListings) {
    els.backToListings.onclick = () => {
      // Explicitly leaving the conversation, so the resume pointer goes too.
      state.selectedConversationId = null;
      showConversationList();
      if (els.workspaceTitle) els.workspaceTitle.textContent = 'Zara Gen AI';
    };
  }
  
  // Scroll to bottom
  if (els.conversationMessages) {
    els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

/* ---------- Select conversation ---------- */
function selectConversation(conversationId) {
  // Toggle-close only applies when that conversation's DETAIL is actually on
  // screen. Reopening the panel lands on the history with the open row
  // highlighted — treating that highlight as "already open" here would force
  // two clicks to resume instead of one.
  const detailOpen = !!els.conversationDetail && !els.conversationDetail.hidden;
  if (detailOpen && conversationId === state.selectedConversationId) {
    if (wideZara()) return; // already open next to the list
    // Deselect
    state.selectedConversationId = null;
    showConversationList();
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Zara Gen AI';
    }
    return;
  }
  
  // Select conversation
  state.selectedConversationId = conversationId;
  
  // Update cache: mark as recent
  const cache = state.conversationCache;
  const conv = cache.find((c) => c.id === conversationId);
  if (conv) {
    conv.accessedAt = Date.now();
    saveConversationCache();
  }
  
  renderConversationList();
  showConversationDetail(conversationId);
  
  // Center workspace title
  if (els.workspaceTitle) {
    els.workspaceTitle.textContent = 'Zara Gen AI';
  }
}

/* ---------- New conversation ---------- */
function newConversation() {
  // Create new conversation object
  const conv = {
    id: generateConversationId(),
    agent: 'zara',
    title: 'New conversation',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
  };
  
  // Add to cache
  state.conversationCache.unshift(conv);
  saveConversationCache();
  renderConversationList();
  
  // Select the new conversation
  selectConversation(conv.id);
  
  // Focus the composer
  if (els.zaraInput) {
    els.zaraInput.focus();
  }
  
}

/* ---------- Helper functions ---------- */
function generateConversationId() {
  return `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
function truncate(str, maxLen) {
  if (!str) return '';
  return str.length > maxLen ? str.slice(0, maxLen - 1) + '…' : str;
}
/* updatedAt may be an epoch number or an ISO string — normalise to millis */
function toMillis(ts) {
  if (typeof ts === 'number') return ts;
  const t = Date.parse(ts);
  return Number.isNaN(t) ? 0 : t;
}
function timeAgo(timestamp) {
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
function updateCenterWorkspace() {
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
function toast(msg, type = 'info') {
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

/* ---------- Zara composer — auto-grow textarea ---------- */
function autoGrowTextarea() {
  if (!els.zaraInput) return;
  els.zaraInput.style.height = 'auto';
  els.zaraInput.style.height = Math.min(els.zaraInput.scrollHeight, 220) + 'px';
}

/** Send is enabled when there is text OR a pending image, and nothing is in flight. */
function syncSendButton() {
  if (!els.zaraSend) return;
  if (state.abortCtrl || state.activeRequest) { els.zaraSend.disabled = true; return; }
  const hasText = !!els.zaraInput?.value.trim();
  const hasAtt = !!(state.attachments && state.attachments.length);
  const hasImages = hasAtt && state.attachments.some(a => a.dataUrl && a.dataUrl.startsWith('data:image/'));

  // Images require a vision model. Disable send if we have images but no vision.
  if (hasImages && !state.vision?.available) {
    els.zaraSend.disabled = true;
    els.zaraSend.title = 'Images need a vision model (currently unavailable)';
    return;
  }

  els.zaraSend.disabled = !(hasText || hasAtt);
  if (els.zaraSend.title) els.zaraSend.title = '';
}

/* ---------- Send Zara message ---------- */
/* ---------- Connected apps: confirm modal + chat tool steps ---------- */
let appConfirmDone = null;

/** Promise-based confirm dialog for write actions (send email, etc.). */
function showAppConfirm({ title, detail, preview, okLabel = 'Confirm', cancelLabel = 'Cancel' }) {
  let modal = document.getElementById('appConfirmModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'appConfirmModal';
    modal.className = 'utility-overlay';
    modal.innerHTML = `
      <section class="utility-dialog" role="dialog" aria-modal="true" aria-labelledby="appConfirmTitle">
        <header>
          <div><small>Aculyze AI Studio</small><h2 id="appConfirmTitle">Confirm</h2></div>
          <button class="icon-btn ghost" id="appConfirmClose" type="button" aria-label="Close">×</button>
        </header>
        <div class="utility-content">
          <p id="appConfirmDetail" class="utility-status-line"></p>
          <div id="appConfirmPreview"></div>
          <div class="utility-actions" style="flex-direction: row; gap: 8px; margin-top: 10px;">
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

/** Render a tool step ("✓ Found 5 emails") in the open conversation. */
function addToolStep(text) {
  if (!chatOnScreen(state.replyConv)) return;
  const empty = els.conversationMessages.querySelector('.conversation-empty');
  if (empty) empty.remove();
  const el = document.createElement('div');
  el.className = 'tool-step';
  el.textContent = text;
  els.conversationMessages.appendChild(el);
  els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
}

/* ---------- Live "thinking / fetching" indicator shown while awaiting a reply ----------
   One request at a time, so a single module-level bubble is enough. */
let thinkingEl = null;
let thinkingTimer = null;
let thinkingReasonAcc = '';

function showThinking(label = 'Thinking') {
  removeThinking();
  if (!chatOnScreen(state.replyConv)) return;
  const empty = els.conversationMessages.querySelector('.conversation-empty');
  if (empty) empty.remove();
  thinkingEl = document.createElement('div');
  thinkingEl.className = 'msg agent thinking';
  thinkingEl.innerHTML = `
    <div class="msg-body">
      <div class="thinking-row">
        <span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="thinking-text">${label}</span>
        <span class="thinking-elapsed">0s</span>
      </div>
      <div class="thinking-reason" hidden></div>
    </div>`;
  els.conversationMessages.appendChild(thinkingEl);
  const startedAt = Date.now();
  thinkingTimer = setInterval(() => {
    if (!thinkingEl) return;
    const el = thinkingEl.querySelector('.thinking-elapsed');
    if (el) el.textContent = `${Math.round((Date.now() - startedAt) / 1000)}s`;
  }, 1000);
  els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
}

/** Update the label, and/or append a chunk of live reasoning text. */
function setThinking(label, reason) {
  if (!thinkingEl) return;
  if (label != null) {
    const t = thinkingEl.querySelector('.thinking-text');
    if (t) t.textContent = label;
  }
  if (reason != null) {
    thinkingReasonAcc += reason;
    const r = thinkingEl.querySelector('.thinking-reason');
    if (r) {
      r.hidden = false;
      // keep only the tail so a long CoT never balloons the bubble
      r.textContent = thinkingReasonAcc.length > 700
        ? '…' + thinkingReasonAcc.slice(-700)
        : thinkingReasonAcc;
    }
    if (els.conversationMessages) els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

function removeThinking() {
  if (thinkingTimer) { clearInterval(thinkingTimer); thinkingTimer = null; }
  if (thinkingEl) { thinkingEl.remove(); thinkingEl = null; }
  thinkingReasonAcc = '';
}

/**
 * Build user message content with optional image attachments.
 * Attachments limited to 4 images max.
 */
function buildUserContent(text, attachments = []) {
  // Document attachments are read separately; only images become content parts.
  if (!attachments || !attachments.some((a) => a && a.kind !== 'file' && String(a.dataUrl || '').startsWith('data:image/'))) {
    return { role: 'user', content: text || '' };
  }

  const parts = [];

  // Add text first if present
  if (text && text.trim()) {
    parts.push({ type: 'text', text: text.trim() });
  }

  // Add up to 4 image attachments
  const imageAttachments = attachments.slice(0, 4).filter(a => a.dataUrl && a.dataUrl.startsWith('data:image/'));
  for (const att of imageAttachments) {
    parts.push({
      type: 'image_url',
      image_url: { url: att.dataUrl },
    });
  }

  // If only images, provide a default text
  if (parts.length === 0 || (parts.length === imageAttachments.length && !text.trim())) {
    parts.push({ type: 'text', text: 'Image attachment' });
  }

  return { role: 'user', content: parts };
}

async function sendZaraMessage() {
  if (!els.zaraInput) return;
  const text = els.zaraInput.value.trim();
  const hasAtt = state.attachments && state.attachments.length > 0;
  if (state.activeRequest || state.abortCtrl) return; // a reply is already in flight
  if (!text && !hasAtt) return;
  state.activeRequest = true;

  // One outer try/catch/finally for the WHOLE send so the composer always
  // recovers (button, stop control, thinking bubble) even if setup throws.
  let conv = null; // hoisted: the catch below needs it
  try {
  els.zaraInput.value = '';
  els.zaraInput.style.height = 'auto';
  if (els.zaraSend) els.zaraSend.disabled = true;
  if (els.zaraStop) els.zaraStop.hidden = false;

  const convId = state.selectedConversationId || null;
  if (!convId) {
    // Auto-create a conversation if none selected
    newConversation();
  }

  const finalConvId = state.selectedConversationId;
  conv = state.conversationCache.find((c) => c.id === finalConvId);

  // Add user message to cache
  if (conv) {
    const userContent = buildUserContent(text, state.attachments);
    conv.messages.push({
      role: 'user',
      content: userContent.content,
      // Documents keep only their name in history (their bytes would fill localStorage).
      attachments: state.attachments.slice(0, 4).map((a) => (a.kind === 'file' ? { kind: 'file', name: a.name, type: a.type } : a)),
    });
    conv.updatedAt = Date.now();
    saveConversationCache();
    renderConversationList();
  }

  // Show in conversation detail if open
  if (els.conversationDetail && !els.conversationDetail.hidden) {
    const msgEl = document.createElement('div');
    msgEl.className = 'msg user';
    msgEl.innerHTML = `<div class="msg-body">${renderMessageBody({ content: text, attachments: state.attachments })}</div>`;
    if (els.conversationMessages) {
      const empty = els.conversationMessages.querySelector('.conversation-empty');
      if (empty) empty.remove();
      els.conversationMessages.appendChild(msgEl);
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  }

  state.replyConv = conv;
  // Live status: show a "thinking" bubble right away so the wait is visible
  showThinking('Thinking…');

  // ---- Memory commands: "remember that …", "forget …", "what do you remember about me?"
  if (MEMORY_COMMAND_RE.test(text) && !(state.attachments || []).length) {
    try {
      const mc = await memoryCommand(text);
      if (mc && mc.handled) {
        // Name a new chat after the request, not after "Got it. I'll remember…".
        if (conv && isPlaceholderTitle(conv.title)) {
          conv.title = truncate(text, 48);
          if (els.conversationTitle && chatOnScreen(conv)) els.conversationTitle.textContent = conv.title;
        }
        appendZaraReply(conv, { role: 'assistant', content: mc.reply, memoryNote: mc.changed ? 'Memory updated' : '' });
        return; // finally{} restores the composer
      }
    } catch { /* not handled: answer normally */ }
  }
  // What Zara remembers about this person, fetched alongside the rest of the setup.
  const memoryPromise = memoryContext(text).then((r) => (r && r.context) || '').catch(() => '');

  // ---- Documents: "create a PDF / Word doc / PowerPoint", "convert this to PDF",
  //      or an attached .docx/.pptx/.txt to convert. Handled without the chat stream.
  const docJob = detectDocumentRequest(text, state.attachments, conv);
  if (docJob) {
    state.abortCtrl = new AbortController();
    await runDocumentJob(docJob, conv, text);
    clearAttachments();
    return; // finally{} restores the composer
  }

  // Attached documents (not images) on a normal question: read them so Zara can answer about them.
  let fileContext = null;
  const docAtts = state.attachments.filter((a) => a.kind === 'file' && a.dataUrl);
  if (docAtts.length) {
    setThinking(`Reading ${docAtts.map((a) => a.name).join(', ')}…`);
    const parts = [];
    for (const a of docAtts) {
      try {
        const ex = await documentsExtract({ name: a.name, dataUrl: a.dataUrl });
        const full = String(ex.markdown);
        const LIMIT = 40000;
        const cut = full.length > LIMIT;
        parts.push(`=== ${a.name}${ex.pages ? ` (${ex.pages} pages)` : ''} ===\n${full.slice(0, LIMIT)}${cut ? `\n[… file cut here: only the first ${Math.round((LIMIT / full.length) * 100)}% was included. Say so if the answer may be in the rest.]` : ''}`);
        addToolStep(`Read ${a.name}${ex.pages ? ` · ${ex.pages} pages` : ''}${cut ? ' (first part)' : ''}`);
      } catch (err) {
        addToolStep(`Could not read ${a.name}: ${err.message}`);
      }
    }
    if (parts.length) fileContext = `The user attached these files. Use their content to answer:\n\n${parts.join('\n\n')}`;
  }

  // ---- Connected apps (Gmail, Calendar, LMS…): plan tools, run reads,
  //      confirm writes (§10–§12). Never silent — write actions need approval.
  let integrationSystem = null;   // prepended as ephemeral system message
  let integrationSources = [];
  // appsState loads lazily (only when the Apps page opens) — fetch once here
  // if we've never seen it, so a fresh session still gets app-aware answers.
  if (!appsState.apps.length) {
    try { await refreshApps(); } catch { /* non-fatal: answer without app context */ }
  }
  if (appsState.apps.some((a) => a.status === 'connected')) {
    setThinking('Checking connected apps…');
    try {
      const r = await resolveIntegrations(text);
      if (r.confirm) {
        const ok = await showAppConfirm({
          title: r.confirm.title,
          detail: r.confirm.detail,
          preview: r.confirm.preview,
          okLabel: r.confirm.verb || 'Confirm',
          cancelLabel: 'Cancel',
        });
        if (!ok) {
          addToolStep('Action cancelled — nothing was sent');
          toast('Action cancelled');
          integrationSystem =
            'The user CANCELLED the action they were asked to confirm. Tell them briefly that nothing was sent or created. Do not perform the action.';
        } else {
          addToolStep(`${r.confirm.icon} ${r.confirm.appName} — ${r.confirm.verb}…`);
          try {
            const ex = await executeIntegration({ tool: r.confirm.tool, args: r.confirm.args, confirm: true });
            if (ex.step) addToolStep(ex.step.text);
            if (ex.context) integrationSystem = ex.context;
            if (ex.sources) integrationSources = ex.sources;
            toast(`${r.confirm.icon} ${ex.summary || 'Done'}`);
          } catch (execErr) {
            addToolStep(`✗ ${execErr.message || 'Action failed'}`);
            toast(execErr.message || 'Action failed', 'error');
            integrationSystem = `The action FAILED: ${execErr.message}. Tell the user briefly and do not claim the action succeeded.`;
          }
        }
      } else if (r.notice) {
        addToolStep(r.notice);
        toast(r.notice);
        integrationSystem = `NOTE FOR THE ANSWER: ${r.notice} If it matters to the user's request, mention it naturally in your reply.`;
      } else if (r.context) {
        (r.steps || []).forEach((s) => addToolStep(s.text));
        integrationSystem = r.context;
        integrationSources = r.sources || [];
      }
    } catch (err) {
      // Non-fatal: answer without app context
      addToolStep(err.message || 'Connected apps unavailable');
    }
  }

  // ---- Web research: the Web toggle is on, or the question needs fresh facts.
  //      Not when a connected app or an attached file already answers it.
  let webNote = null;
  const hasImages = (state.attachments || []).some((a) => a.kind !== 'file');
  if (!integrationSystem && !fileContext && !hasImages && (state.prefs.webResearch || needsWebResearch(text))) {
    state.abortCtrl = new AbortController();
    const done = await runWebResearch(conv, text);
    if (done === true) { clearAttachments(); return; } // finally{} restores the composer
    if (done === 'stopped') return;
    webNote = `NOTE: A web search was attempted for this message but failed (${done}). Answer from general knowledge, say clearly that you could not check the web just now, and do not claim to have searched or cite sources.`;
  }

  // Build user message content including image attachments
  const userMessageContent = buildUserContent(text, state.attachments);

  // Stream response from API
  setThinking('Thinking…');
  state.abortCtrl = new AbortController();
  let acc = '';
    // Build messages with proper image serialization
    const memoryText = await memoryPromise;
    const chatMessages = [
      { role: 'system', content: SYSTEM_PROMPTS.zara },
      ...(memoryText ? [{ role: 'system', content: memoryText }] : []),
      ...(webNote ? [{ role: 'system', content: webNote }] : []),
      ...(integrationSystem ? [{ role: 'system', content: integrationSystem }] : []),
      ...(fileContext ? [{ role: 'system', content: fileContext }] : []),
    ];

    // Add history with proper content format
    if (conv) {
      for (const m of conv.messages.slice(-12)) {
        if (m.attachments && m.attachments.length > 0) {
          // Convert stored content back to proper format with image parts
          const content = m.content;
          chatMessages.push({
            role: m.role,
            content: Array.isArray(content) ? content : content,
          });
        } else {
          chatMessages.push({ role: m.role, content: m.content });
        }
      }
    }

    chatMessages.push(userMessageContent);

    const res = await streamChat({
      messages: chatMessages,
      signal: state.abortCtrl.signal,
      onReasoning: (chunk) => {
        // Surface the model's real reasoning stream while it thinks
        setThinking('Thinking…', chunk);
      },
      onToken: (tok, full) => {
        acc = full;
        removeThinking(); // first token: the answer has started
        if (chatOnScreen(conv)) {
          // Update or create assistant bubble
          let bubble = els.conversationMessages?.querySelector('.msg.agent.streaming');
          if (!bubble) {
            bubble = document.createElement('div');
            bubble.className = 'msg agent streaming';
            bubble.innerHTML = '<div class="msg-body"><div class="msg-content"></div></div>';
            if (els.conversationMessages) els.conversationMessages.appendChild(bubble);
          }
          const contentDiv = bubble.querySelector('.msg-content');
          if (contentDiv) contentDiv.innerHTML = renderMarkdown(acc);
          els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
        }
      },
    });
    const finalText = res.content || acc || '(no response)';

    // Learn lasting facts from this turn in the background (never blocks the reply).
    learnFromTurn(conv, text, finalText);

    // Save assistant message to cache
    if (conv) {
      const srcs = [...(res.sources || []), ...integrationSources];
      conv.messages.push({ role: 'assistant', content: finalText, sources: srcs });
      conv.updatedAt = Date.now();
      autoTitleConversation(conv); // first answer names the conversation
      saveConversationCache();
      renderConversationList();
    }

    // Clear attachments after successful send
    clearAttachments();

    // Final render in detail panel
    if (chatOnScreen(conv)) {
      let bubble = els.conversationMessages?.querySelector('.msg.agent.streaming');
      if (bubble) {
        bubble.classList.remove('streaming');
        const contentDiv = bubble.querySelector('.msg-content');
        if (contentDiv) contentDiv.innerHTML = renderMarkdown(finalText);
        if (conv) attachAnswerActions(bubble, conv.messages.length - 1);
      } else if (conv) showConversationDetail(conv.id); // opened again just as the reply ended
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  } catch (err) {
    if (state.abortCtrl?.signal.aborted) {
      toast('Message stopped');
    } else {
      toast('Error: ' + (err?.message || 'Something went wrong'), 'error');
      if (conv) conv.messages.pop(); // remove the unanswered user turn
      // Clear attachments even on error
      clearAttachments();
    }
  } finally {
    removeThinking();
    state.abortCtrl = null;
    state.activeRequest = null;
    state.replyConv = null;
    syncSendButton();
    if (els.zaraStop) els.zaraStop.hidden = true;
    autoGrowTextarea();
  }
}

/** Clear pending attachments after sending */
function clearAttachments() {
  if (state.attachments && state.attachments.length > 0) {
    state.attachments = [];
    if (els.zaraAttachments) els.zaraAttachments.hidden = true;
  }
}

/* ---------- Stop Zara ---------- */
function stopZara() {
  if (state.abortCtrl) {
    state.abortCtrl.abort();
  }
  if (els.zaraStop) els.zaraStop.hidden = true;
  syncSendButton();
}

/* ---------- Composer event listeners (dispatch by active agent) ---------- */
els.zaraSend?.addEventListener('click', () => {
  if (state.activeAgent === 'sales') {
    sendSalesMessage();
  } else {
    sendZaraMessage();
  }
});
els.zaraStop?.addEventListener('click', () => {
  if (state.activeAgent === 'sales') {
    stopSales();
  } else {
    stopZara();
  }
});

els.zaraInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (state.activeAgent === 'sales') {
      sendSalesMessage();
    } else {
      sendZaraMessage();
    }
  }
  autoGrowTextarea();
});

els.zaraInput?.addEventListener('input', () => {
  autoGrowTextarea();
  syncSendButton();
});

/* ---------- File attachment (shared by picker, paste and drag-drop) ---------- */
const MAX_ATTACHMENTS = 4;

/** Add a chip to the composer for one already-decoded image. */
function appendAttachmentChip(att) {
  state.attachments.push(att);
  if (!els.zaraAttachments) return;
  els.zaraAttachments.hidden = false;
  const chip = document.createElement('div');
  chip.className = att.kind === 'file' ? 'chip-image chip-file' : 'chip-image';
  chip.innerHTML = att.kind === 'file'
    ? `${docBadgeHtml(fileExt(att.name))}<small></small><button class="chip-del" type="button" aria-label="Remove attachment">&times;</button>`
    : `<img src="${att.dataUrl}" alt=""><small></small><button class="chip-del" type="button" aria-label="Remove attachment">&times;</button>`;
  chip.querySelector('small').textContent = att.name;
  chip.querySelector('.chip-del')?.addEventListener('click', () => {
    state.attachments = state.attachments.filter((a) => a !== att);
    chip.remove();
    if (state.attachments.length === 0) els.zaraAttachments.hidden = true;
    syncSendButton();
  });
  els.zaraAttachments.appendChild(chip);
}

/** Read a list of File objects, keeping images only (max 4 per message). */
function addImageFiles(files) {
  const all = Array.from(files || []).filter(Boolean);
  const images = all.filter((f) => f.type.startsWith('image/'));
  let added = addDocumentFiles(all.filter((f) => !f.type.startsWith('image/')));
  if (!images.length) return added;
  for (const file of images) {
    if (state.attachments.length >= MAX_ATTACHMENTS) {
      toast(`Up to ${MAX_ATTACHMENTS} images per message`, 'error');
      break;
    }
    added++;
    const reader = new FileReader();
    reader.onload = (ev) => {
      appendAttachmentChip({ name: file.name || 'image', type: file.type, dataUrl: ev.target.result });
      syncSendButton(); // an image alone is enough to allow sending
    };
    reader.onerror = () => toast(`Could not read ${file.name}`, 'error');
    reader.readAsDataURL(file);
  }
  return added;
}

/** Documents (.docx/.pptx/.txt/.md/.csv/.html) to read or convert. */
const MAX_DOC_BYTES = 15 * 1024 * 1024;
function addDocumentFiles(files) {
  let added = 0;
  for (const file of files) {
    const ext = fileExt(file.name);
    if (!DOC_FILE_EXTS.includes(ext)) {
      toast(`Can't attach .${ext || '?'} files. Use PDF, Word, PowerPoint, text, Markdown or CSV.`, 'error');
      continue;
    }
    if (file.size > MAX_DOC_BYTES) { toast(`${file.name} is larger than 15 MB`, 'error'); continue; }
    if (state.attachments.length >= MAX_ATTACHMENTS) { toast(`Up to ${MAX_ATTACHMENTS} attachments per message`, 'error'); break; }
    added++;
    const reader = new FileReader();
    reader.onload = (ev) => {
      appendAttachmentChip({ kind: 'file', name: file.name, type: file.type || ext, dataUrl: ev.target.result });
      // "Convert a file…" prefilled "Convert to PDF": a PDF goes to Word instead.
      if (ext === 'pdf' && els.zaraInput && els.zaraInput.value.trim() === 'Convert to PDF') els.zaraInput.value = 'Convert to Word';
      syncSendButton();
    };
    reader.onerror = () => toast(`Could not read ${file.name}`, 'error');
    reader.readAsDataURL(file);
  }
  return added;
}

els.zaraAttach?.addEventListener('click', () => {
  els.zaraFileInput?.click();
});

/* Create menu in the composer: prefill a document request or pick a file to convert */
els.zaraDocTools?.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = els.zaraDocMenu.hidden;
  els.zaraDocMenu.hidden = !open;
  els.zaraDocTools.setAttribute('aria-expanded', String(open));
});
els.zaraDocMenu?.addEventListener('click', (e) => {
  const item = e.target.closest('button');
  if (!item) return;
  els.zaraDocMenu.hidden = true;
  els.zaraDocTools.setAttribute('aria-expanded', 'false');
  if (item.dataset.docAttach) {
    if (els.zaraInput && !els.zaraInput.value.trim()) els.zaraInput.value = 'Convert to PDF';
    els.zaraFileInput?.click();
    return;
  }
  if (els.zaraInput) {
    els.zaraInput.value = item.dataset.docPrefill || '';
    els.zaraInput.focus();
    els.zaraInput.setSelectionRange(els.zaraInput.value.length, els.zaraInput.value.length);
    autoGrowTextarea();
    syncSendButton();
  }
});
document.addEventListener('click', (e) => {
  if (els.zaraDocMenu && !els.zaraDocMenu.hidden && !e.target.closest('.doc-tools')) {
    els.zaraDocMenu.hidden = true;
    els.zaraDocTools?.setAttribute('aria-expanded', 'false');
  }
  if (!e.target.closest('.msg-export')) {
    document.querySelectorAll('.msg-export-menu').forEach((m) => { m.hidden = true; });
  }
});

els.zaraFileInput?.addEventListener('change', (e) => {
  addImageFiles(e.target.files);
  e.target.value = '';
});

/* Paste an image from the clipboard straight into the composer */
els.zaraInput?.addEventListener('paste', (e) => {
  const dt = e.clipboardData;
  if (!dt) return;
  // Screenshots usually land in .files; some browsers only expose .items
  let files = Array.from(dt.files || []);
  if (!files.length && dt.items) {
    files = Array.from(dt.items)
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter(Boolean);
  }
  if (!files.length) return; // plain text — let the browser handle it
  const added = addImageFiles(files);
  if (added) {
    e.preventDefault();
    toast(added === 1 ? 'Image pasted' : `${added} images pasted`);
  }
});

/* Drag & drop images onto the chat panel / composer.
   The composer lives INSIDE the detail panel, so every handler stops
   propagation — otherwise one drop would bubble and attach each image twice. */
function wireImageDrop(el) {
  if (!el) return;
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');

  el.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth++;
    el.classList.add('drag-over');
  });
  el.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  });
  // dragleave may report no `types` in some browsers — don't gate on it
  el.addEventListener('dragleave', (e) => {
    e.stopPropagation();
    depth = Math.max(0, depth - 1);
    if (!depth) el.classList.remove('drag-over');
  });
  el.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    el.classList.remove('drag-over');
    const added = addImageFiles(e.dataTransfer.files);
    if (added) toast(added === 1 ? 'File attached' : `${added} files attached`);
    else toast('Drop images, or .docx, .pptx, .txt, .md or .csv files', 'error');
  });
}
wireImageDrop(document.querySelector('.composer.zara-composer'));
wireImageDrop(els.conversationDetail);

/* ---------- Web research toggle ---------- */
els.zaraWebToggle?.addEventListener('click', (e) => {
  const pressed = els.zaraWebToggle.getAttribute('aria-pressed') === 'true';
  els.zaraWebToggle.setAttribute('aria-pressed', String(!pressed));
  els.zaraWebToggle.classList.toggle('active', !pressed);
  state.prefs.webResearch = !pressed;
  savePrefs();
  toast('Web research ' + (!pressed ? 'on' : 'off'));
});

/* ---------- Mic / voice ---------- */
els.zaraMic?.addEventListener('click', (e) => {
  const pressed = els.zaraMic.getAttribute('aria-pressed') === 'true';
  els.zaraMic.setAttribute('aria-pressed', String(!pressed));
  els.zaraMic.classList.toggle('listening', !pressed);
  toast(!pressed ? 'Listening...' : 'Microphone off');
});

/* ========================================================================
   SALES AGENT — completely separate state from Zara
   Uses the same right-panel DOM elements but with isolated Sales state.
   ======================================================================== */

/* ---------- Sales conversation list rendering ---------- */
function renderSalesConversationList() {
  if (!els.conversationList) return;
  const cache = salesState.conversationCache;
  // Same detach/re-attach contract as renderConversationList() — see there.
  els.conversationList.innerHTML = '';

  if (!cache || cache.length === 0) {
    setListEmpty('No chats yet. Choose New to start one.');
    return;
  }

  const query = String(state.conversationQuery || '').trim().toLowerCase();
  const rows = cache.filter((c) => conversationMatches(c, query));
  if (!rows.length) {
    setListEmpty(`No conversations match "${state.conversationQuery.trim()}".`);
    return;
  }

  if (els.conversationEmpty) els.conversationEmpty.style.display = 'none';

  const ul = document.createElement('ul');
  ul.className = 'conversation-row-list';

  for (const conv of rows) {
    const li = document.createElement('li');
    const isOpen = conv.id === salesState.selectedConversationId;
    li.className = 'conversation-row' + (isOpen ? ' active' : '');
    if (isOpen) li.setAttribute('aria-current', 'true');
    li.dataset.conversationId = conv.id;
    li.dataset.agent = conv.agent || 'sales';
    li.innerHTML = `
      <button type="button" class="conversation-details">
        <span class="conversation-title">${esc(conv.title || 'New sales chat')}</span>
        ${conv.lastMessage ? `<span class="conversation-preview">${esc(plainPreview(conv.lastMessage))}</span>` : ''}
      </button>
      <div class="conversation-meta">
        <span class="conversation-time">${timeAgo(conv.updatedAt)}</span>
      </div>
    `;
    li.addEventListener('click', () => selectSalesConversation(conv.id));
    ul.appendChild(li);
  }

  els.conversationList.appendChild(ul);
}

/* ---------- Show Sales conversation detail ---------- */
function showSalesConversationDetail(conversationId) {
  if (!els.conversationDetail) return;

  els.zaraConversations.hidden = true;
  els.conversationDetail.hidden = false;

  const conv = salesState.conversationCache.find((c) => c.id === conversationId);
  if (!conv) return;

  if (els.conversationTitle) {
    els.conversationTitle.textContent = conv.title || 'Sales conversation';
  }
  setChatTime(conv.updatedAt);


  if (els.conversationMessages) {
    els.conversationMessages.innerHTML = '';
    if (conv.messages && conv.messages.length > 0) {
      const messagesEl = document.createElement('div');
      messagesEl.className = 'conversation-message-list';
      const lastAnswer = conv.messages.map((m) => m.role).lastIndexOf('assistant');
      conv.messages.forEach((msg, i) => {
        const msgEl = document.createElement('div');
        msgEl.className = `msg ${msg.role === 'assistant' ? 'agent' : msg.role}`;
        if (msg.role === 'assistant') msgEl.dataset.idx = String(i);
        msgEl.innerHTML = `
          <div class="msg-body">
            ${renderMessageBody(msg)}
          </div>
          ${msg.role === 'assistant' ? answerActionsHtml(i === lastAnswer && i === conv.messages.length - 1) : ''}
        `;
        messagesEl.appendChild(msgEl);
      });
      els.conversationMessages.appendChild(messagesEl);
    } else els.conversationMessages.innerHTML = chatStartHtml('sales');
    if (state.replyConv === conv) showThinking('Thinking…');
  }

  if (els.backToListings) {
    els.backToListings.onclick = () => {
      salesState.selectedConversationId = null;
      showConversationList(); // activeAgent is 'sales' here → Sales cache
      if (els.workspaceTitle) els.workspaceTitle.textContent = 'Sales Agent';
    };
  }

  if (els.conversationMessages) {
    els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
  }
}

/* ---------- Select Sales conversation ---------- */
function selectSalesConversation(conversationId) {
  // Same toggle rule as selectConversation(): only close when the detail is
  // really on screen, so the highlighted row on a reopened panel opens in one
  // click rather than deselecting first.
  const detailOpen = !!els.conversationDetail && !els.conversationDetail.hidden;
  if (detailOpen && conversationId === salesState.selectedConversationId) {
    salesState.selectedConversationId = null;
    showConversationList();
    if (els.workspaceTitle) {
      els.workspaceTitle.textContent = 'Sales Agent';
    }
    return;
  }

  salesState.selectedConversationId = conversationId;

  const cache = salesState.conversationCache;
  const conv = cache.find((c) => c.id === conversationId);
  if (conv) {
    conv.accessedAt = Date.now();
    saveSalesConversationCache();
  }

  renderSalesConversationList();
  showSalesConversationDetail(conversationId);

  if (els.workspaceTitle) {
    els.workspaceTitle.textContent = 'Sales Agent';
  }
}

/* ---------- New Sales conversation ---------- */
function newSalesConversation() {
  const conv = {
    id: generateConversationId(),
    agent: 'sales',
    title: 'New sales chat',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
  };

  salesState.conversationCache.unshift(conv);
  saveSalesConversationCache();
  renderSalesConversationList();
  selectSalesConversation(conv.id);

  if (els.zaraInput) {
    els.zaraInput.focus();
  }

  toast('New sales conversation started');
}

/* ---------- Send Sales message ---------- */
async function sendSalesMessage() {
  if (!els.zaraInput) return;
  const text = els.zaraInput.value.trim();
  if (!text || salesState.activeRequest) return;
  salesState.activeRequest = true;

  els.zaraInput.value = '';
  els.zaraInput.style.height = 'auto';
  if (els.zaraSend) els.zaraSend.disabled = true;
  if (els.zaraStop) els.zaraStop.hidden = false;

  if (!salesState.selectedConversationId) {
    newSalesConversation();
  }

  const finalConvId = salesState.selectedConversationId;
  const conv = salesState.conversationCache.find((c) => c.id === finalConvId);

  if (conv) {
    conv.messages.push({ role: 'user', content: text });
    conv.updatedAt = Date.now();
    saveSalesConversationCache();
    renderSalesConversationList();
  }

  if (els.conversationDetail && !els.conversationDetail.hidden) {
    const msgEl = document.createElement('div');
    msgEl.className = 'msg user';
    msgEl.innerHTML = `<div class="msg-body"><div class="msg-content">${renderMarkdown(text)}</div></div>`;
    if (els.conversationMessages) {
      const empty = els.conversationMessages.querySelector('.conversation-empty');
      if (empty) empty.remove();
      els.conversationMessages.appendChild(msgEl);
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  }

  salesState.abortCtrl = new AbortController();
  state.replyConv = conv;
  let acc = '';

  showThinking('Thinking…');

  try {
    // Use Sales Agent dedicated chat endpoint — backend fetches live LMS data,
    // extracts structured facts, and answers from real data only.
    const res = await salesChat({
      messages: [
        ...(conv ? conv.messages.slice(-12).map((m) => ({ role: m.role, content: m.content })) : []).filter(Boolean),
        { role: 'user', content: text },
      ],
      signal: salesState.abortCtrl.signal,
      onToken: (tok, full) => {
        acc = full;
        removeThinking();
        if (chatOnScreen(conv)) {
          let bubble = els.conversationMessages?.querySelector('.msg.agent.streaming');
          if (!bubble) {
            bubble = document.createElement('div');
            bubble.className = 'msg agent streaming';
            bubble.innerHTML = '<div class="msg-body"><div class="msg-content"></div></div>';
            if (els.conversationMessages) els.conversationMessages.appendChild(bubble);
          }
          const contentDiv = bubble.querySelector('.msg-content');
          if (contentDiv) contentDiv.innerHTML = renderMarkdown(acc);
          els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
        }
      },
    });

    const finalText = res.content || acc || '(no response)';

    if (conv) {
      conv.messages.push({ role: 'assistant', content: finalText, sources: res.sources || [] });
      conv.updatedAt = Date.now();
      autoTitleConversation(conv); // first answer names the conversation
      saveSalesConversationCache();
      renderSalesConversationList();
    }

    if (chatOnScreen(conv)) {
      let bubble = els.conversationMessages?.querySelector('.msg.agent.streaming');
      if (bubble) {
        bubble.classList.remove('streaming');
        const contentDiv = bubble.querySelector('.msg-content');
        if (contentDiv) contentDiv.innerHTML = renderMarkdown(finalText);
        if (conv) attachAnswerActions(bubble, conv.messages.length - 1);
      } else if (conv) showSalesConversationDetail(conv.id); // opened again just as the reply ended
      els.conversationMessages.scrollTop = els.conversationMessages.scrollHeight;
    }
  } catch (err) {
    if (salesState.abortCtrl?.signal.aborted) {
      toast('Message stopped');
    } else {
      toast('Error: ' + (err?.message || 'Something went wrong'), 'error');
      if (conv) conv.messages.pop();
    }
  } finally {
    removeThinking();
    salesState.abortCtrl = null;
    salesState.activeRequest = null;
    state.replyConv = null;
    if (els.zaraSend) els.zaraSend.disabled = !els.zaraInput.value.trim();
    if (els.zaraStop) els.zaraStop.hidden = true;
    autoGrowTextarea();
  }
}

/* ---------- Stop Sales ---------- */
function stopSales() {
  if (salesState.abortCtrl) {
    salesState.abortCtrl.abort();
  }
  if (els.zaraStop) els.zaraStop.hidden = true;
  if (els.zaraSend) els.zaraSend.disabled = !els.zaraInput.value.trim();
}

/* ---------- Inbox rendering ----------
   Uses the existing conversation-row classes (.inbox-who / .inbox-copy / .inbox-meta)
   so each row shows avatar, name, online status, last message, time and unread count. */
function renderInboxList() {
  if (!els.inboxList) return;
  if (chatState.mode === 'channels') { renderChannelList(); return; }
  const users = inboxState.users;
  els.inboxList.innerHTML = '';

  if (!users || users.length === 0) {
    if (els.inboxEmpty) els.inboxEmpty.style.display = '';
    return;
  }

  if (els.inboxEmpty) els.inboxEmpty.style.display = 'none';

  for (const user of users) {
    const initial = String(user.avatar || user.name || '?').trim().charAt(0).toUpperCase() || '?';

    const li = document.createElement('li');
    li.className = 'inbox-row';
    li.dataset.userId = user.id;
    li.tabIndex = 0;
    if (inboxState.selectedUserId === user.id) li.classList.add('active');

    const who = document.createElement('span');
    who.className = 'inbox-who';
    who.textContent = initial;
    const agentKey = agentKeyOf(user);
    if (agentKey) who.dataset.agent = agentKey;

    const copy = document.createElement('span');
    copy.className = 'inbox-copy';

    const nameRow = document.createElement('span');
    nameRow.className = 'inbox-name-row';
    const name = document.createElement('strong');
    name.className = 'inbox-name';
    name.textContent = user.name || 'Unknown';
    nameRow.append(name);
    if (agentKey) {
      const tag = document.createElement('span');
      tag.className = 'inbox-chan-tag';
      tag.textContent = 'AI';
      nameRow.append(tag);
    }

    const preview = document.createElement('small');
    preview.className = 'inbox-preview';
    // Previews are plain text: drop markdown marks and task/report link tokens.
    preview.textContent = String(user.lastMessage || '')
      .replace(/\[(?:task|checkin):[^\]]+\]/g, '')
      .replace(/[*_`#>|]+/g, '')
      .replace(/\s+/g, ' ')
      .trim() || 'No messages yet';

    copy.append(nameRow, preview);

    const side = document.createElement('span');
    side.className = 'inbox-side';
    const time = document.createElement('span');
    time.className = 'inbox-meta';
    time.textContent = user.updatedAt ? timeAgo(user.updatedAt) : '';
    side.appendChild(time);

    if (Number(user.unread) > 0) {
      const unread = document.createElement('span');
      unread.className = 'inbox-unread';
      unread.textContent = String(user.unread);
      unread.setAttribute('aria-label', `${user.unread} unread`);
      side.appendChild(unread);
    }

    li.append(who, copy, side);
    li.addEventListener('click', () => selectInboxUser(user.id));
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectInboxUser(user.id);
      }
    });
    els.inboxList.appendChild(li);
  }
  filterInboxRows(); // a new message must not undo the search
}

/* ---------- Load inbox contacts: registered local accounts only ----------
 * The Inbox page lists people who can actually sign in and reply — LMS
 * employees were removed from this view (Phase 1); Command Centre still
 * shows the full LMS roster. */
async function loadInboxUsers() {
  const [threadsRes, contactsRes] = await Promise.allSettled([
    inboxThreads(),
    inboxContacts(),
  ]);

  const contacts = contactsRes.status === 'fulfilled' ? (contactsRes.value.contacts || []) : [];
  const threads = threadsRes.status === 'fulfilled' ? (threadsRes.value.threads || []) : [];

  if (threadsRes.status === 'fulfilled' && threadsRes.value.me) {
    inboxState.meId = threadsRes.value.me;
  }
  const threadMap = {};
  for (const t of threads) threadMap[t.peerId] = t;
  inboxState.threads = threadMap;

  // Local accounts only — they can actually reply.
  const merged = [];
  const seen = new Set();
  const push = (u) => {
    if (!u || !u.id || seen.has(u.id)) return;
    seen.add(u.id);
    merged.push(u);
  };

  for (const c of contacts) {
    push({ id: c.id, name: c.name || 'Member', role: c.role || 'Local account', kind: 'account', status: 'offline', employee_code: c.employee_code || '' });
  }

  for (const u of merged) {
    const t = threadMap[u.id];
    if (!t) continue;
    u.lastMessage = t.preview || '';
    u.updatedAt = t.lastTs || 0;
    u.unread = t.unread || 0;
    // Only adopt a real stored name — a thread whose peerName is just the
    // peer id is an unknown name, not a better one than the contact list.
    if (t.peerName && t.peerName !== t.peerId && u.kind !== 'account') u.name = t.peerName;
  }

  // Someone wrote to us but isn't in the contact source yet. LMS peers
  // (`emp-*`) stay out of this page — they belong to Command Centre.
  for (const t of threads) {
    if (seen.has(t.peerId)) continue;
    if (String(t.peerId).startsWith('emp-')) continue;
    push({
      id: t.peerId,
      name: t.peerName || t.peerId,
      role: t.peerRole || (String(t.peerId).startsWith('usr-') ? 'Local account' : 'Contact'),
      kind: String(t.peerId).startsWith('usr-') ? 'account' : 'contact',
      status: 'offline',
      lastMessage: t.preview || '',
      updatedAt: t.lastTs || 0,
      unread: t.unread || 0,
    });
  }

  merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  inboxState.users = merged;
  renderInboxList();
}

/* ---------- Show inbox user detail (header + rendered history) ---------- */
function showInboxUserDetail(userId) {
  if (!els.inboxDetail) return;

  els.inboxDetail.hidden = false;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = 'none';

  const user = inboxState.users.find((u) => u.id === userId);
  if (!user) return;

  if (els.inboxDetailName) els.inboxDetailName.textContent = user.name;
  if (els.inboxDetailRole) { // the role of an AI employee is usually its name again
    const role = user.role === 'Human employee' ? 'Team member' : user.role;
    els.inboxDetailRole.textContent = role && role !== user.name ? role : '';
  }
  if (els.inboxDetailAvatar) {
    els.inboxDetailAvatar.textContent = user.avatar || user.name.charAt(0).toUpperCase();
    const agentKey = agentKeyOf(user);
    if (agentKey) els.inboxDetailAvatar.dataset.agent = agentKey; else delete els.inboxDetailAvatar.dataset.agent;
    if (els.inboxMessages) { if (agentKey) els.inboxMessages.dataset.agent = agentKey; else delete els.inboxMessages.dataset.agent; }
  }
  if (els.inboxDetailStatusDot && els.inboxDetailStatusText) {
    const isAi = String(user.id || '').startsWith('emp-ai-');
    const isOnline = isAi || user.status === 'online';
    els.inboxDetailStatusDot.parentElement.hidden = !isOnline; // nobody reports being online, so "Offline" would say nothing
    els.inboxDetailStatusDot.className = `status-dot ${isOnline ? 'online' : 'offline'}`;
    els.inboxDetailStatusText.textContent = isAi ? 'AI employee, always available' : (isOnline ? 'Online' : 'Offline');
  }

  renderInboxMessages(userId);
}

/** Rebuild the message list for one peer from the local (server-backed) cache. */
function renderInboxMessages(userId) {
  if (!els.inboxMessages) return;
  if (inboxState.selectedUserId !== userId) return;
  // 1:1 threads get the WhatsApp-style bubbles (time inside, tails, grouping);
  // the channels renderer drops this class and keeps its original layout.
  els.inboxMessages.classList.add('dm-thread');

  const messages = inboxState.messages[userId] || [];
  els.inboxMessages.innerHTML = '';

  if (!messages.length) {
    const empty = document.createElement('div');
    empty.className = 'inbox-thread-empty';
    empty.textContent = 'No messages yet. Say hello.';
    els.inboxMessages.appendChild(empty);
    return;
  }

  // Group messages by sender AND day so a run of one person's messages reads
  // as a single block: tight gaps, one visible timestamp, WhatsApp-style
  // corner radii (first bubble of a run keeps its top corner, the last one
  // gets the tail).
  let lastDate = messages.length ? new Date(messages[0].timestamp).toLocaleDateString() : null;
  let lastSender = null;

  stopActiveVoice(); // a re-render tears the old <audio> elements down

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const msgDate = new Date(msg.timestamp);
    const dateStr = msgDate.toLocaleDateString();
    const role = msg.role === 'assistant' ? 'agent' : 'user';

    if (dateStr !== lastDate && i > 0) {
      const dateDiv = document.createElement('div');
      dateDiv.className = 'msg-date';
      dateDiv.textContent = dateStr;
      els.inboxMessages.appendChild(dateDiv);
      lastDate = dateStr;
      lastSender = null; // a new day restarts the run
    }

    const next = messages[i + 1];
    const nextRole = next ? (next.role === 'assistant' ? 'agent' : 'user') : null;
    const nextDay = next ? new Date(next.timestamp).toLocaleDateString() : null;
    const runStart = lastSender !== role;
    const runEnd = !next || nextRole !== role || nextDay !== dateStr;

    const msgEl = document.createElement('div');
    const isGenerated = !!msg.generated;
    const atts = Array.isArray(msg.attachments) ? msg.attachments : [];
    const deleted = !!msg.deleted;
    const hasImage = atts.some((a) => a && a.kind === 'image');
    msgEl.className = `msg ${role}`
      + (isGenerated && !deleted ? ' generated' : '')
      + (runStart ? ' msg-first' : ' msg-grouped')
      + (runEnd ? ' msg-last' : '')
      + (deleted ? ' deleted' : '');
    msgEl.dataset.timestamp = msg.timestamp;
    if (msg.id) msgEl.dataset.messageId = msg.id;

    const timeStr = msgDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const mediaHtml = deleted ? '' : renderAttachmentHtml(atts);
    // [task:<id>] tokens posted by AI employees become an "Open task" button.
    const textHtml = deleted || !msg.content ? '' : renderMarkdown(msg.content)
      .replace(/\[task:([\w-]{4,64})\]/g, '<button type="button" class="msg-task-link" data-open-task="$1">Open task</button>')
      .replace(/\[checkin:([\w-]{4,64}):(\d{4}-\d{2}-\d{2})\]/g, (m, cid, day) => (['founder', 'admin', 'manager'].includes(authState.user && authState.user.role)
        ? `<span class="msg-report-links"><button type="button" class="msg-task-link" data-open-checkin="${cid}" data-day="${day}">Open report</button><button type="button" class="msg-task-link" data-xlsx-checkin="${cid}" data-day="${day}">Download Excel</button></span>`
        : ''));
    const aiThread = String(userId || '').startsWith('emp-ai-');
    const canMakeTask = aiThread && role === 'user' && !deleted && !!msg.content && msg.content.trim().length >= 3;
    const inner = deleted
      ? `<div class="msg-content msg-deleted"><svg class="tomb-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg><span>Message deleted</span></div>`
      : `<div class="msg-content">${mediaHtml}${textHtml ? `<div class="msg-text">${textHtml}</div>` : ''}</div>`;

    // The ⋯ button is a sibling of the bubble, not a child: inside .msg-body
    // its 44px row inflated every bubble (the "misaligned" look). The CSS
    // places it in the gutter beside the bubble via flex `order`.
    // Inline SVG (not the Material ligature) so it renders even if the
    // icon webfont never loads.
    msgEl.innerHTML = `
      <div class="msg-body${atts.length ? ' has-media' : ''}${deleted ? ' deleted' : ''}">
        ${isGenerated && !deleted && !aiThread ? '<span class="msg-ai-tag">AI drafted</span>' : ''}
        ${inner}
        ${!deleted ? `<span class="msg-time">${timeStr}</span>` : ''}
        ${canMakeTask ? '<button type="button" class="msg-make-task" data-make-task title="Create a task from this message and start working on it">Make this a task</button>' : ''}
      </div>
      <button class="msg-act" type="button" aria-label="Message options" title="Message options" aria-haspopup="menu">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
      </button>
    `;
    msgEl._attachments = atts;
    msgEl._message = msg;
    els.inboxMessages.appendChild(msgEl);
    wireAudioPlayers(msgEl, atts);
    wireMessageActions(msgEl, msg);
    lastSender = role;
  }

  // "Typing…" while an AI employee is composing its chat reply.
  const typing = inboxState.aiTyping;
  if (typing && typing.peer === userId) {
    const replied = messages.some((m) => m.role === 'assistant' && (m.timestamp || 0) >= typing.since);
    if (replied || Date.now() - typing.since > 25000) {
      inboxState.aiTyping = null;
    } else {
      // Re-check when the wait runs out, so the dots never linger if no reply comes.
      clearTimeout(inboxState.aiTypingTimer);
      inboxState.aiTypingTimer = setTimeout(() => renderInboxMessages(userId), 25000 - (Date.now() - typing.since) + 50);
      const t = document.createElement('div');
      t.className = 'msg agent msg-first msg-last msg-typing';
      t.innerHTML = '<div class="msg-body"><div class="msg-content"><span class="chat-typing-dots" aria-label="Typing"><i></i><i></i><i></i></span></div></div>';
      els.inboxMessages.appendChild(t);
    }
  }
  els.inboxMessages.scrollTop = els.inboxMessages.scrollHeight;

  // A lazy photo resolves after the scroll above and grows the list, which
  // left the thread parked above the newest messages (hidden behind the
  // composer). Re-pin to the bottom once each pending image has a size.
  els.inboxMessages.querySelectorAll('.msg-img').forEach((img) => {
    if (img.complete) return;
    img.addEventListener('load', () => {
      if (inboxState.selectedUserId === userId) {
        els.inboxMessages.scrollTop = els.inboxMessages.scrollHeight;
      }
    }, { once: true });
  });
}

/* ---------- Message attachments: photos + voice notes ---------- */

/** Conversation-list preview for an attachment-only send — mirrors the
 *  server's previewOf() so the row and the thread agree. */
function attachmentPreview(attachments) {
  const atts = attachments || [];
  if (atts.some((a) => a && a.kind === 'image')) return 'Photo';
  if (atts.length) return 'Voice message';
  return '';
}

function fmtClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** HTML for a message's attachments. Audio keeps only an index here — the
 *  data URL is handed to the <audio> element in wireAudioPlayers() instead of
 *  being re-parsed out of a megabyte-scale attribute. */
function renderAttachmentHtml(attachments) {
  return (attachments || []).map((a, i) => {
    if (!a || !a.data) return '';
    if (a.kind === 'image') {
      return `<img class="msg-img" src="${a.data}" alt="${a.name ? esc(a.name) : 'Photo'}" loading="lazy" decoding="async">`;
    }
    if (a.kind !== 'audio') return '';
    const durSec = Number(a.dur) || 0;
    // Inline SVG icons instead of Material ligature text: a ligature renders
    // as the literal word ("play"/"pause") whenever the icon webfont is slow
    // or blocked. The .playing class on .msg-audio swaps which SVG shows.
    return `
      <div class="msg-audio" data-att="${i}">
        <button class="audio-play" type="button" aria-label="Play voice message">
          <svg class="ico-play" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z"/></svg>
          <svg class="ico-pause" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>
        </button>
        <div class="audio-track" role="slider" tabindex="0" aria-label="Seek voice message"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="audio-fill"></div>
        </div>
        <span class="audio-time">${fmtClock(durSec)}</span>
      </div>`;
  }).join('');
}

/** Only one voice note plays at a time (and a re-render stops it). */
let activeVoice = null;

function stopActiveVoice() {
  if (!activeVoice) return;
  try { activeVoice.audio.pause(); } catch { /* already gone */ }
  activeVoice = null;
}

function wireAudioPlayers(root, attachments) {
  const atts = attachments || root._attachments || [];
  root.querySelectorAll('.msg-audio').forEach((wrap) => {
    const a = atts[Number(wrap.dataset.att) || 0];
    if (!a || !a.data || a.kind !== 'audio') return;

    const btn = wrap.querySelector('.audio-play');
    const track = wrap.querySelector('.audio-track');
    const fill = wrap.querySelector('.audio-fill');
    const timeEl = wrap.querySelector('.audio-time');
    const durSec = Number(a.dur) || 0;

    // `audio/webm;codecs=opus` would break the data URL's own parameter
    // parsing — the stored blob type is already parameter-free.
    const audio = new Audio(a.data);
    audio.preload = 'metadata';

    const total = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durSec);
    const paint = () => {
      const d = total();
      const pct = d ? Math.min(100, (audio.currentTime / d) * 100) : 0;
      if (fill) fill.style.width = `${pct}%`;
      if (track) track.setAttribute('aria-valuenow', String(Math.round(pct)));
      // Duration while idle, elapsed position once playback has started —
      // the time is always visible (never collapsed).
      if (timeEl) timeEl.textContent = fmtClock(audio.currentTime > 0 ? audio.currentTime : d);
    };

    audio.addEventListener('timeupdate', paint);
    audio.addEventListener('loadedmetadata', paint);
    audio.addEventListener('play', () => {
      if (activeVoice && activeVoice.audio !== audio) stopActiveVoice();
      activeVoice = { audio, wrap };
      wrap.classList.add('playing'); // CSS swaps the play/pause SVG
      if (btn) btn.setAttribute('aria-label', 'Pause voice message');
    });
    // Pause AND natural end both settle back to the idle state.
    const settle = () => {
      wrap.classList.remove('playing');
      if (btn) btn.setAttribute('aria-label', 'Play voice message');
      if (activeVoice && activeVoice.audio === audio) activeVoice = null;
    };
    audio.addEventListener('pause', settle);
    audio.addEventListener('ended', () => { audio.currentTime = 0; settle(); paint(); });

    btn?.addEventListener('click', () => {
      if (audio.paused) {
        audio.play().catch(() => toast('Could not play this voice note', 'error'));
      } else {
        audio.pause();
      }
    });
    track?.addEventListener('click', (e) => {
      const d = total();
      if (!d) return;
      const r = track.getBoundingClientRect();
      audio.currentTime = Math.max(0, Math.min(d, ((e.clientX - r.left) / r.width) * d));
      paint();
    });
    track?.addEventListener('keydown', (e) => {
      const d = total();
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); btn?.click(); return; }
      if (!d) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); audio.currentTime = Math.min(d, audio.currentTime + 5); paint(); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); audio.currentTime = Math.max(0, audio.currentTime - 5); paint(); }
    });
  });
}

/* ---------- Per-message actions (⋯ → delete) ---------- */

function closeMessageMenus() {
  document.querySelectorAll('.msg-menu').forEach((m) => m.remove());
}

// Inbox ↔ AI employees (Phase 04.1b): open task links, "Make this a task".
els.inboxMessages?.addEventListener('click', async (e) => {
  const report = e.target.closest('[data-open-checkin]');
  if (report) {
    setView('executive');
    if (executiveView) executiveView.openReport(report.dataset.openCheckin, report.dataset.day);
    return;
  }
  const xlsx = e.target.closest('[data-xlsx-checkin]');
  if (xlsx) {
    if (executiveView) executiveView.downloadExcel(xlsx.dataset.xlsxCheckin, xlsx.dataset.day);
    return;
  }
  const link = e.target.closest('[data-open-task]');
  if (link) {
    setView('tasks');
    if (tasksView) tasksView.openTaskById(link.dataset.openTask);
    return;
  }
  const make = e.target.closest('[data-make-task]');
  if (!make) return;
  const msgEl = make.closest('.msg');
  const msg = msgEl && msgEl._message;
  const peer = inboxState.selectedUserId;
  if (!msg || !peer) return;
  make.disabled = true;
  make.textContent = 'Creating task…';
  try {
    await agentAsk({ text: msg.content, employeeId: peer, source: 'inbox' });
    make.textContent = 'Task created ✓';
    toast('Task created. Progress and the result will appear in this chat.', 'success');
    pollInboxMessages();
  } catch (err) {
    make.disabled = false;
    make.textContent = 'Make this a task';
    toast(err.message || 'Could not create the task', 'error');
  }
});

/** Identity colour key for an AI employee contact (see theme-aurora.css --agent-*). */
function agentKeyOf(user) {
  return String(user?.id || '').startsWith('emp-ai-') ? agentKey(user.name) : '';
}

function wireMessageActions(msgEl, msg) {
  const act = msgEl.querySelector('.msg-act');
  if (!act) return;
  act.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasOpen = !!msgEl.querySelector('.msg-menu');
    closeMessageMenus();
    if (wasOpen) return; // second click closes it again
    openMessageMenu(msgEl, msg);
  });
}

function openMessageMenu(msgEl, msg) {
  const menu = document.createElement('div');
  menu.className = 'msg-menu';
  menu.setAttribute('role', 'menu');
  const mine = msg.role === 'user';
  const items = [{ act: 'me', label: 'Delete for me' }];
  if (mine && !msg.deleted) items.push({ act: 'all', label: 'Delete for everyone' });
  menu.innerHTML = items
    .map((it) => `<button type="button" role="menuitem" data-act="${it.act}">${it.label}</button>`)
    .join('');
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const scope = b.dataset.act === 'all' ? 'everyone' : 'me';
    closeMessageMenus();
    deleteInboxMessage(msg, scope);
  });
  msgEl.appendChild(menu);
  menu.querySelector('button')?.focus();
}

/** Delete locally + on the server. "Everyone" leaves a tombstone both sides
 *  render as "Message deleted"; "me" only drops this account's copy. */
async function deleteInboxMessage(msg, scope) {
  const peerId = inboxState.selectedUserId;
  if (!peerId) return;
  if (!msg.id) { toast('That message cannot be deleted', 'error'); return; }

  const ok = await showAppConfirm({
    title: scope === 'everyone' ? 'Delete for everyone' : 'Delete for me',
    detail: scope === 'everyone'
      ? 'This message is removed for both of you. The other person will see "Message deleted".'
      : 'This message is removed from your conversation only. The other person keeps it.',
    okLabel: 'Delete',
    cancelLabel: 'Cancel',
  });
  if (!ok) return;

  try {
    await inboxDelete({ id: msg.id, scope });
  } catch (err) {
    if (err && (err.status === 401 || err.code === 'unauthenticated')) {
      toast('Your session ended — sign in again', 'error');
    } else {
      toast(err?.message || 'Could not delete that message', 'error');
    }
    return;
  }

  const list = inboxState.messages[peerId] || [];
  if (scope === 'everyone') {
    const target = list.find((m) => m.id === msg.id);
    if (target) {
      target.deleted = true;
      target.content = '';
      target.attachments = [];
    }
    applyThreadPreview(peerId, 'Message deleted', msg.timestamp || Date.now());
  } else {
    inboxState.messages[peerId] = list.filter((m) => m.id !== msg.id);
  }
  renderInboxMessages(peerId);
  renderInboxList();
  toast(scope === 'everyone' ? 'Message deleted for everyone' : 'Message deleted');
}

/* ---------- Select inbox user ---------- */
async function selectInboxUser(userId) {
  if (userId === inboxState.selectedUserId) return;

  if (aiDraft.peer !== userId) closeAiDraft();
  inboxState.selectedUserId = userId;
  renderInboxList();
  showInboxUserDetail(userId);
  await loadInboxHistory(userId);
}

/* ---------- Server-backed helpers: history, merge, read receipts ---------- */

/** Wire message → the shape the bubble renderer already understands. */
function toClientMessage(m) {
  return {
    id: m.id,
    role: m.from === inboxState.meId ? 'user' : 'assistant',
    content: m.body || '',
    timestamp: m.ts,
    generated: !!m.generated,
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
    deleted: !!m.deleted || !!m.deletedAt,
  };
}

/** Merge server messages into the local cache (dedupe by id), oldest first.
 *  A message we already hold can still arrive again as a TOMBSTONE — the
 *  `since` cursor only moves forward on ts, so a delete-for-everyone of an
 *  older message is re-delivered with deleted_at > since. Refresh in place
 *  instead of skipping, or the other side would never see "Message deleted". */
function mergeMessages(peerId, incoming) {
  const list = inboxState.messages[peerId] || (inboxState.messages[peerId] = []);
  const seen = new Set(list.map((m) => m.id).filter(Boolean));
  let added = 0;
  for (const raw of incoming || []) {
    if (!raw || !raw.id) continue;
    if (seen.has(raw.id)) {
      const idx = list.findIndex((m) => m.id === raw.id);
      if (idx >= 0 && !list[idx].deleted && (raw.deleted || raw.deletedAt)) {
        list[idx] = toClientMessage(raw);
        added += 1;
      }
      continue;
    }
    seen.add(raw.id);
    list.push(toClientMessage(raw));
    added += 1;
  }
  list.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  return added;
}

/** Newest timestamp we already hold for a peer — the `since` poll cursor. */
function latestTs(peerId) {
  let max = (inboxState.threads[peerId] && inboxState.threads[peerId].lastTs) || 0;
  const list = inboxState.messages[peerId] || [];
  for (const m of list) if ((m.timestamp || 0) > max) max = m.timestamp;
  return max;
}

/** Keep the cached thread summary + the list row in sync after a change. */
function applyThreadPreview(peerId, preview, lastTs) {
  const t = inboxState.threads[peerId] ||
    (inboxState.threads[peerId] = { peerId, preview: '', lastTs: 0, unread: 0, readTs: 0 });
  t.preview = preview;
  t.lastTs = lastTs;
  const user = inboxState.users.find((u) => u.id === peerId);
  if (user) {
    user.lastMessage = preview;
    user.updatedAt = lastTs;
  }
}

/** Opening a thread (or seeing its message arrive while open) clears it. */
function markThreadRead(peerId) {
  const t = inboxState.threads[peerId];
  const user = inboxState.users.find((u) => u.id === peerId);
  const hadUnread = (t && t.unread > 0) || (user && user.unread > 0);
  if (t) {
    t.unread = 0;
    t.readTs = Date.now();
  }
  if (user) user.unread = 0;
  clearPeerNotifications(peerId); // it is on screen → the bell stops announcing it
  if (hadUnread) renderInboxList();
  if (authState.user) inboxRead(peerId).catch(() => { /* best-effort receipt */ });
}

/* ---------- Top-bar notifications (the header bell) ---------- */

/** Badge = unread entries in the notification feed. */
function updateNotifyBadge() {
  const badge = els.notifyBadge;
  if (!badge) return;
  const n = inboxState.notifications.filter((x) => !x.read).length;
  badge.hidden = n === 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  const btn = document.getElementById('btnNotify');
  if (btn) btn.setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
}

function renderNotifyPanel() {
  const list = els.notifyList;
  if (!list) return;
  if (!inboxState.notifications.length) {
    list.innerHTML = '<p class="notify-empty">No notifications.</p>';
    updateNotifyBadge();
    return;
  }
  list.innerHTML = inboxState.notifications.map((n) => `
    <button type="button" class="notify-row${n.read ? '' : ' unread'}" data-peer="${esc(n.peerId)}">
      <span class="notify-row-who">${esc(n.name)}</span>
      <span class="notify-row-body">${esc(n.preview)}</span>
      <span class="notify-row-time">${new Date(n.ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
    </button>`).join('');
  list.querySelectorAll('.notify-row').forEach((row) => {
    row.addEventListener('click', () => openPeerConversation(row.dataset.peer));
  });
  updateNotifyBadge();
}

/**
 * Announce a new direct message. One entry per conversation — a newer message
 * from the same person replaces (and re-lights) theirs instead of stacking.
 */
function pushNotification(peerId, name, preview, ts) {
  if (!peerId) return;
  const when = Number(ts) > 0 ? Number(ts) : Date.now();
  const list = inboxState.notifications;
  const i = list.findIndex((n) => n.peerId === peerId);
  const entry = {
    id: `${peerId}-${when}`,
    peerId,
    name: String(name || 'Someone'),
    preview: String(preview || 'New message'),
    ts: when,
    read: false,
  };
  if (i >= 0) list[i] = entry; else list.unshift(entry);
  list.sort((a, b) => b.ts - a.ts);
  if (list.length > 30) list.length = 30;
  renderNotifyPanel();
}

/** Reading a conversation removes its notification. Returns true if it did. */
function clearPeerNotifications(peerId) {
  const before = inboxState.notifications.length;
  inboxState.notifications = inboxState.notifications.filter((n) => n.peerId !== peerId);
  if (inboxState.notifications.length === before) return false;
  renderNotifyPanel();
  return true;
}

function openNotifyPanel(open) {
  const panel = els.notifyPanel;
  if (!panel) return;
  panel.hidden = !open;
  document.getElementById('btnNotify')?.setAttribute('aria-expanded', String(open));
  if (open) renderNotifyPanel();
}

/** Bell → open that conversation, wherever I am in the app. */
async function openPeerConversation(peerId) {
  if (!peerId) return;
  openNotifyPanel(false);
  if (state.activeView !== 'inbox') setView('inbox');
  if (chatState.mode === 'channels') setInboxMode('direct');
  clearPeerNotifications(peerId);
  try { await loadInboxUsers(); } catch { /* list refresh is best-effort */ }
  if (inboxState.selectedUserId !== peerId) await selectInboxUser(peerId);
}

document.getElementById('btnNotify')?.addEventListener('click', (e) => {
  e.stopPropagation();
  openNotifyPanel(!els.notifyPanel || els.notifyPanel.hidden);
});
els.notifyClear?.addEventListener('click', () => {
  const peers = inboxState.notifications.filter((n) => !n.read).map((n) => n.peerId);
  inboxState.notifications.forEach((n) => { n.read = true; });
  renderNotifyPanel();
  // "Mark all as read" is a real receipt, not just a local clear.
  for (const peer of new Set(peers)) {
    const t = inboxState.threads[peer];
    if (t) t.unread = 0;
    const u = inboxState.users.find((x) => x.id === peer);
    if (u) u.unread = 0;
    inboxRead(peer).catch(() => { /* best-effort receipt */ });
  }
  renderInboxList();
});
document.addEventListener('click', (e) => {
  if (!els.notifyPanel || els.notifyPanel.hidden) return;
  if (e.target && e.target.closest && e.target.closest('.notify-wrap')) return;
  openNotifyPanel(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeMessageMenus();
  openNotifyPanel(false);
});

/** Full history for one peer, then mark it read. */
async function loadInboxHistory(peerId) {
  if (!authState.user || !peerId) return;
  try {
    const data = await inboxMessages({ peer: peerId });
    if (inboxState.selectedUserId !== peerId) return; // user switched away
    if (Array.isArray(data.messages)) mergeMessages(peerId, data.messages);
    renderInboxMessages(peerId);
    markThreadRead(peerId);
  } catch (err) {
    if (err && (err.status === 401 || err.code === 'unauthenticated')) return;
    toast('Could not load this conversation', 'error');
  }
}

/* ---------- Receive: polling with a `since` cursor ---------- */

function pollInboxMessages() {
  if (!authState.user || state.activeView !== 'inbox') return;
  const peer = inboxState.selectedUserId;
  if (!peer || inboxState.activeRequest || inboxState.polling) return;

  inboxState.polling = true;
  inboxMessages({ peer, since: latestTs(peer) })
    .then((data) => {
      if (inboxState.selectedUserId !== peer) return;
      if (!Array.isArray(data.messages) || !data.messages.length) return;
      const added = mergeMessages(peer, data.messages);
      if (!added) return;
      const list = inboxState.messages[peer] || [];
      const last = list[list.length - 1];
      applyThreadPreview(peer, last.content, last.timestamp);
      if (last.role !== 'user') markThreadRead(peer); // it's on screen → read
      renderInboxMessages(peer);
      renderInboxList();
    })
    .catch(() => { /* transient — the next tick retries */ })
    .finally(() => { inboxState.polling = false; });
}

function pollInboxThreads() {
  // No `activeView` guard on purpose: the header bell must learn about a new
  // message even when the Inbox page is not the one on screen.
  if (!authState.user || inboxState.threadsBusy) return;
  inboxState.threadsBusy = true;
  inboxThreads()
    .then((data) => {
      if (!Array.isArray(data.threads)) return;
      if (data.me) inboxState.meId = data.me;
      const map = {};
      for (const t of data.threads) map[t.peerId] = t;
      const prev = inboxState.threads;
      inboxState.threads = map;

      // A rising unread count is a message that arrived while I was elsewhere —
      // exactly what the bell announces. (The first poll of the session also
      // lights up for anything seeded and still unread.)
      for (const t of data.threads) {
        const before = prev[t.peerId] ? (prev[t.peerId].unread || 0) : 0;
        const after = t.unread || 0;
        if (after > before) pushNotification(t.peerId, t.peerName, t.preview, t.lastTs);
      }

      // New conversation appeared — but LMS peers (`emp-*`) never render on
      // this page, so they must not trigger a reload loop.
      const unknown = data.threads.some((t) =>
        !String(t.peerId).startsWith('emp-') &&
        !inboxState.users.some((u) => u.id === t.peerId));
      if (unknown) { loadInboxUsers(); return; } // a new conversation appeared

      let changed = false;
      for (const user of inboxState.users) {
        const t = map[user.id];
        const unread = t ? (t.unread || 0) : 0;
        const preview = t ? (t.preview || '') : (user.lastMessage || '');
        const lastTs = t ? (t.lastTs || 0) : (user.updatedAt || 0);
        if ((user.unread || 0) !== unread || (user.lastMessage || '') !== preview || (user.updatedAt || 0) !== lastTs) {
          changed = true;
        }
        user.unread = unread;
        user.lastMessage = preview;
        user.updatedAt = lastTs;
      }
      if (changed) renderInboxList();
    })
    .catch(() => { /* transient */ })
    .finally(() => { inboxState.threadsBusy = false; });
}

function startInboxPolling() {
  if (!authState.user) return;
  if (!inboxState.pollTimer) inboxState.pollTimer = setInterval(pollInboxMessages, 2500);
  startThreadPolling();
}

/**
 * Thread previews + the bell run whenever an account is signed in — not only
 * while the Inbox view is open, so a new message is announced on any screen.
 */
function startThreadPolling() {
  if (!authState.user) return;
  if (!inboxState.threadTimer) {
    inboxState.threadTimer = setInterval(pollInboxThreads, 5000);
    pollInboxThreads(); // light the bell immediately for anything already unread
  }
}

function stopInboxPolling() {
  if (inboxState.pollTimer) { clearInterval(inboxState.pollTimer); inboxState.pollTimer = null; }
  if (inboxState.threadTimer) { clearInterval(inboxState.threadTimer); inboxState.threadTimer = null; }
}

/** (Re)load contacts + threads, then keep them fresh while the view is open. */
async function refreshInbox() {
  await loadInboxUsers();
  startInboxPolling();
  const peer = inboxState.selectedUserId;
  if (peer) await loadInboxHistory(peer);
  // Channels tab keeps its own data fresh too (cheap: one request).
  if (chatState.mode === 'channels') refreshChannels();
}

/* ==========================================================================
   CHANNELS — Slack-style group messaging (Direct / Channels tab switch)
   ========================================================================== */

function setInboxMode(mode) {
  const next = mode === 'channels' || mode === 'customers' ? mode : 'direct';
  if (chatState.mode === next) return;
  const prev = chatState.mode;
  chatState.mode = next;

  // Attachments belong to direct messages — never carry a half-composed photo
  // or an armed recorder across the tab switch.
  if (next !== 'direct') {
    if (voiceRecorder) stopVoiceRecording();
    if (inboxState.pending.length) { inboxState.pending = []; renderPendingAttachments(); }
  }

  for (const [id, m] of [['inboxTabDirect', 'direct'], ['inboxTabChannels', 'channels'], ['inboxTabCustomers', 'customers']]) {
    const tab = document.getElementById(id);
    if (!tab) continue;
    tab.classList.toggle('active', next === m);
    tab.setAttribute('aria-selected', String(next === m));
  }

  // Leaving channels mode tears down the socket subscription + timers.
  if (prev === 'channels') {
    chatUnsubscribe();
    stopChannelPolling();
    closeChannelDetail();
  }
  if (next === 'channels') {
    refreshChannels();
    startChannelPolling();
    connectChatSocket();
  }
  applyInboxModeDom();
  if (next !== 'customers') renderInboxList();
}

/** Show/hide the pieces that only belong to one mode. */
function applyInboxModeDom() {
  const isChannels = chatState.mode === 'channels';
  // Customers tab: its own panes + search replace the direct/channel ones.
  const isCustomers = chatState.mode === 'customers';
  const body = document.querySelector('#view-inbox .inbox-body');
  const search = document.querySelector('#view-inbox .inbox-search-wrap');
  if (body) body.hidden = isCustomers;
  if (search) search.hidden = isCustomers;
  if (typeof customersView !== 'undefined' && customersView) {
    if (isCustomers && state.activeView === 'inbox') customersView.show();
    else customersView.hide();
  }
  setInboxFocus(isCustomers && state.activeView === 'inbox');
  const newBtn = document.getElementById('inboxNewChannel');
  const depts = document.getElementById('inboxDepts');
  const form = document.getElementById('inboxNewChannelForm');
  if (newBtn) newBtn.hidden = !isChannels;
  if (depts) depts.hidden = !isChannels;
  if (form) form.hidden = true; // always start closed on a switch
  const empty = document.getElementById('inboxEmpty');
  if (empty && isChannels) empty.style.display = 'none';
}

/** Load my channels + departments, then re-render the list pane. */
async function refreshChannels() {
  if (!authState.user || chatState.loading) return;
  chatState.loading = true;
  try {
    const [chRes, depRes] = await Promise.allSettled([chatChannels(), chatDepartments()]);
    if (chRes.status === 'fulfilled' && Array.isArray(chRes.value.channels)) {
      chatState.channels = chRes.value.channels;
    }
    if (depRes.status === 'fulfilled' && Array.isArray(depRes.value.departments)) {
      chatState.departments = depRes.value.departments;
    }
    if (chatState.mode === 'channels') {
      renderChannelList();
      renderDepartments();
    }
    renderChannelBadge();
  } finally {
    chatState.loading = false;
  }
}

/** Unread total across channels → tab badge. */
function renderChannelBadge() {
  const badge = document.getElementById('inboxChannelsBadge');
  if (!badge) return;
  const total = chatState.channels.reduce((n, c) => n + (Number(c.unread) || 0), 0);
  badge.hidden = total <= 0;
  badge.textContent = String(total > 99 ? '99+' : total);
}

/** Row builder shared by channel rows (mirrors .inbox-row from direct). */
function buildRow({ id, avatarText, avatarClass, name, tag, preview, ts, unread, active }) {
  const li = document.createElement('li');
  li.className = 'inbox-row';
  li.dataset.channelId = id;
  li.tabIndex = 0;
  if (active) li.classList.add('active');

  const who = document.createElement('span');
  who.className = `inbox-who ${avatarClass || ''}`;
  who.textContent = avatarText;

  const copy = document.createElement('span');
  copy.className = 'inbox-copy';

  const nameRow = document.createElement('span');
  nameRow.className = 'inbox-name-row';
  if (tag) {
    const tagEl = document.createElement('span');
    tagEl.className = 'inbox-chan-tag';
    tagEl.textContent = tag;
    nameRow.appendChild(tagEl);
  }
  const nameEl = document.createElement('strong');
  nameEl.className = 'inbox-name';
  nameEl.textContent = name;
  nameRow.appendChild(nameEl);

  const prev = document.createElement('small');
  prev.className = 'inbox-preview';
  prev.textContent = preview || 'No messages yet';

  copy.append(nameRow, prev);

  const side = document.createElement('span');
  side.className = 'inbox-side';
  const time = document.createElement('span');
  time.className = 'inbox-meta';
  time.textContent = ts ? timeAgo(ts) : '';
  side.appendChild(time);
  if (Number(unread) > 0) {
    const badge = document.createElement('span');
    badge.className = 'inbox-unread';
    badge.textContent = String(unread);
    badge.setAttribute('aria-label', `${unread} unread`);
    side.appendChild(badge);
  }

  li.append(who, copy, side);
  return li;
}

function renderChannelList() {
  if (!els.inboxList) return;
  if (chatState.mode !== 'channels') return;
  els.inboxList.innerHTML = '';

  const empty = document.getElementById('inboxEmpty');
  if (!chatState.channels.length) {
    if (empty) {
      empty.style.display = '';
      empty.querySelector('p').textContent = 'No channels yet';
      const sub = empty.querySelector('.inbox-empty-sub');
      if (sub) sub.textContent = 'Create a channel or join a department above.';
    }
    return;
  }
  if (empty) empty.style.display = 'none';

  for (const ch of chatState.channels) {
    const li = buildRow({
      id: ch.id,
      avatarText: '#',
      avatarClass: 'channel',
      name: ch.name,
      tag: ch.type === 'department' ? 'dept' : 'group',
      preview: ch.lastBody || '',
      ts: ch.lastTs || ch.createdAt,
      unread: ch.unread,
      active: chatState.selectedChannelId === ch.id,
    });
    li.addEventListener('click', () => selectChannel(ch.id));
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectChannel(ch.id); }
    });
    els.inboxList.appendChild(li);
  }
  filterInboxRows(); // a new message must not undo the search
}

function renderDepartments() {
  const wrap = document.getElementById('inboxDepts');
  const list = document.getElementById('inboxDeptsList');
  if (!wrap || !list) return;
  if (chatState.mode !== 'channels') { wrap.hidden = true; return; }
  wrap.hidden = false;
  list.innerHTML = '';

  wrap.hidden = !chatState.departments.length;

  for (const dep of chatState.departments) {
    const row = document.createElement('div');
    row.className = 'inbox-dept-row';

    const ico = document.createElement('span');
    ico.className = 'material-symbols-outlined';
    ico.setAttribute('aria-hidden', 'true');
    ico.textContent = 'corporate_fare';

    const name = document.createElement('span');
    name.className = 'inbox-dept-name';
    name.textContent = dep.name;

    const count = document.createElement('span');
    count.className = 'inbox-dept-count';
    count.textContent = `${dep.memberCount || 0} member${dep.memberCount === 1 ? '' : 's'}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `inbox-dept-join${dep.joined ? ' joined' : ''}`;
    btn.textContent = dep.joined ? 'Joined' : 'Join';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (dep.joined) return;
      try {
        await chatJoinDepartment(dep.id);
        toast(`Joined ${dep.name}`, 'success');
        await refreshChannels();
        // Department join creates/enters its channel — open it right away.
        const chan = chatState.channels.find((c) => c.type === 'department' && c.departmentId === dep.id);
        if (chan) selectChannel(chan.id);
      } catch (err) {
        toast(err?.message || 'Could not join department', 'error');
      }
    });

    row.append(ico, name, count, btn);
    list.appendChild(row);
  }
}

/* ---------- Open a channel: header + history + live subscription ---------- */

async function selectChannel(id) {
  if (chatState.selectedChannelId === id) return;
  closeAiDraft();
  closeMembersPanel(); // panel belongs to the previous channel
  chatState.selectedChannelId = id;
  chatUnsubscribe(); // socket follows the open channel
  renderTypingLine(); // re-evaluated against the new channel's bucket
  renderChannelList();
  showChannelDetail(id);
  await loadChannelHistory(id);
  chatSubscribe(id);
}

function closeChannelDetail() {
  chatState.selectedChannelId = null;
  chatState.channelDetail = null;
  closeMembersPanel();
  const membersBtn = document.getElementById('inboxMembersBtn');
  if (membersBtn) membersBtn.hidden = true;
  const typing = document.getElementById('chatTyping');
  if (typing) typing.hidden = true;
  if (els.inboxDetail) els.inboxDetail.hidden = true;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = '';
}

/** Header for a channel: # avatar, name, member roster instead of status. */
async function showChannelDetail(id) {
  if (!els.inboxDetail) return;
  const ch = chatState.channels.find((c) => c.id === id);
  if (!ch) return;

  els.inboxDetail.hidden = false;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = 'none';

  if (els.inboxDetailAvatar) {
    els.inboxDetailAvatar.textContent = '#';
    els.inboxDetailAvatar.className = 'inbox-detail-avatar';
  }
  if (els.inboxDetailName) els.inboxDetailName.textContent = ch.name;
  if (els.inboxDetailRole) {
    els.inboxDetailRole.textContent = ch.type === 'department' ? 'Department channel' : 'Group channel';
  }

  const leaveBtn = document.getElementById('inboxLeaveChannel');
  if (leaveBtn) leaveBtn.hidden = false;
  const membersBtn = document.getElementById('inboxMembersBtn');
  if (membersBtn) membersBtn.hidden = false;
  const statusText = els.inboxDetailStatusText;
  const statusDot = els.inboxDetailStatusDot;
  if (statusDot) statusDot.parentElement.hidden = false;
  if (statusText) statusText.textContent = 'Connecting…';
  if (statusDot) statusDot.className = 'status-dot offline';

  // Full detail (member roster) — failures leave the header as-is.
  try {
    const data = await chatChannel(id);
    if (chatState.selectedChannelId !== id) return;
    chatState.channelDetail = data.channel;
    seedReadFromDetail(data.channel); // ✓ ticks know who already read
    updateChannelSubtitle();
    if (chatState.membersOpen) renderMembersPanel();
    if (statusText) statusText.textContent = chatState.wsReady ? 'Live' : 'Polling';
    if (statusDot) statusDot.className = `status-dot ${chatState.wsReady ? 'online' : 'offline'}`;
  } catch { /* header stays on the cached row data */ }
}

/** Full history for one channel, then mark it read. */
async function loadChannelHistory(id) {
  if (!authState.user || !id) return;
  try {
    const data = await chatMessages(id, { limit: 100 });
    if (chatState.selectedChannelId !== id) return;
    mergeChannelMessages(id, data.messages);
    renderChannelMessages(id);
    markChannelRead(id);
  } catch (err) {
    if (err && (err.status === 401 || err.code === 'unauthenticated')) return;
    toast('Could not load this channel', 'error');
  }
}

/** Merge server messages into the local cache (dedupe by id), oldest first. */
function mergeChannelMessages(channelId, incoming) {
  const list = chatState.messages[channelId] || (chatState.messages[channelId] = []);
  const seen = new Set(list.map((m) => m.id));
  let added = 0;
  for (const m of incoming || []) {
    if (!m || m.id === undefined || seen.has(m.id)) continue;
    seen.add(m.id);
    list.push(m);
    added += 1;
  }
  list.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  return added;
}

/** Bubbles for a channel — sender names shown above each author's run. */
function renderChannelMessages(id) {
  if (!els.inboxMessages) return;
  if (chatState.selectedChannelId !== id) return;
  els.inboxMessages.classList.remove('dm-thread');
  const messages = chatState.messages[id] || [];
  els.inboxMessages.innerHTML = '';

  if (!messages.length) {
    const empty = document.createElement('div');
    empty.className = 'inbox-thread-empty';
    empty.textContent = 'No messages yet. Say hello.';
    els.inboxMessages.appendChild(empty);
    return;
  }

  let lastFrom = null;
  let lastDate = null;
  const meUid = authState.user && authState.user.id;

  for (const msg of messages) {
    const d = new Date(msg.ts || 0);
    const dateStr = d.toLocaleDateString();
    if (dateStr !== lastDate) {
      const div = document.createElement('div');
      div.className = 'msg-date';
      div.textContent = dateStr;
      els.inboxMessages.appendChild(div);
      lastDate = dateStr;
      lastFrom = null; // new day → always re-announce the sender
    }

    const mine = msg.from === meUid;
    const grouped = lastFrom === msg.from;
    const seen = mine && isMessageSeen(id, msg);
    const el = document.createElement('div');
    el.className = `msg ${mine ? 'user' : 'agent'}${grouped ? ' msg-grouped' : ''}${seen ? ' seen' : ''}`;

    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    // My messages carry ✓ (sent) / ✓✓ Seen once any other member read up to them.
    const ticks = mine
      ? `<span class="msg-ticks" title="${seen ? 'Seen' : 'Sent'}">${seen ? '✓✓' : '✓'}</span>${seen ? '<span class="msg-seen">Seen</span>' : ''}`
      : '';
    el.innerHTML = `
      ${mine || grouped ? '' : `<div class="msg-sender">${esc(msg.fromName || 'Member')}</div>`}
      <div class="msg-body"><div class="msg-content">${renderMarkdown(msg.body || '')}</div></div>
      <span class="msg-meta"><span class="msg-time">${timeStr}</span>${ticks}</span>
    `;
    els.inboxMessages.appendChild(el);
    lastFrom = msg.from;
  }
  els.inboxMessages.scrollTop = els.inboxMessages.scrollHeight;
}

/** Opening a channel (or seeing a message arrive while open) clears it. */
function markChannelRead(id) {
  const ch = chatState.channels.find((c) => c.id === id);
  const hadUnread = ch && Number(ch.unread) > 0;
  if (ch) {
    ch.unread = 0;
    ch.lastReadTs = Date.now();
  }
  if (hadUnread) renderChannelBadge();
  if (!authState.user) return;
  // Prefer the WS frame — server persists AND broadcasts the watermark so
  // everyone's ✓ ticks update live. REST covers the not-subscribed gap.
  if (chatState.wsReady && chatState.subscribedId === id && chatState.ws) {
    try {
      chatState.ws.send(JSON.stringify({ type: 'read', channel: id, ts: Date.now() }));
    } catch { chatRead(id).catch(() => { /* best-effort */ }); }
  } else {
    chatRead(id).catch(() => { /* best-effort */ });
  }
}

/** Append one live message (WS push or REST echo) and refresh the row. */
function receiveChannelMessage(message) {
  if (!message || message.channel === undefined) return;
  const id = Number(message.channel);
  const added = mergeChannelMessages(id, [message]);
  const ch = chatState.channels.find((c) => c.id === id);

  if (chatState.selectedChannelId === id) {
    if (added) renderChannelMessages(id);
    markChannelRead(id);
    if (ch) { ch.lastBody = message.body; ch.lastTs = message.ts; }
  } else if (added && ch) {
    // Not looking at it → bump the badge + preview.
    ch.unread = (Number(ch.unread) || 0) + 1;
    ch.lastBody = message.body;
    ch.lastTs = message.ts;
    if (chatState.mode === 'channels') renderChannelList();
    renderChannelBadge();
  }
}

/* ---------- Send ---------- */

async function sendChannelMessage() {
  if (!els.inboxInput) return;
  const text = els.inboxInput.value.trim();
  const id = chatState.selectedChannelId;
  if (!text || !id || chatState.busy) return;
  if (!authState.user) { toast('Sign in to send messages', 'error'); return; }

  // Channel messages are text-only (attachments are Zara chat only).
  // Clear any lingering attachments to avoid vision errors on Render.
  if (state.attachments && state.attachments.length > 0) {
    state.attachments = [];
  }

  els.inboxInput.value = '';
  els.inboxInput.style.height = 'auto';
  if (els.inboxSend) els.inboxSend.disabled = true;
  chatState.busy = true;
  try {
    const { message } = await chatSend(id, text);
    sendTyping(false); // I stopped composing — clear my "typing" flag
    receiveChannelMessage(message);
    const ch = chatState.channels.find((c) => c.id === id);
    if (ch) { ch.lastBody = message.body; ch.lastTs = message.ts; }
    renderChannelList();
  } catch (err) {
    if (els.inboxInput) { els.inboxInput.value = text; els.inboxInput.style.height = 'auto'; }
    if (err && (err.status === 401 || err.code === 'unauthenticated')) {
      toast('Your session ended — sign in again', 'error');
    } else if (err && /image/i.test(err.message || '')) {
      toast('Images need a vision model — use Zara chat (which supports image analysis)', 'info');
    } else {
      toast(err?.message || 'Message failed to send', 'error');
    }
  } finally {
    chatState.busy = false;
    if (els.inboxSend) els.inboxSend.disabled = !els.inboxInput.value.trim();
    autoGrowTextarea();
  }
}

/* ---------- Live: WebSocket with polling fallback ---------- */

function chatWsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws/chat`;
}

function connectChatSocket() {
  if (!authState.user) return;
  if (chatState.ws && (chatState.ws.readyState === WebSocket.OPEN || chatState.ws.readyState === WebSocket.CONNECTING)) return;

  let ws;
  try { ws = new WebSocket(chatWsUrl()); } catch { scheduleReconnect(); return; }
  chatState.ws = ws;
  chatState.wsReady = false;

  ws.addEventListener('open', () => {
    chatState.wsReady = true;
    chatState.reconnectTries = 0;
    // Re-enter the channel we were watching (if any) and refresh the list.
    if (chatState.mode === 'channels' && chatState.selectedChannelId) chatSubscribe(chatState.selectedChannelId);
    refreshChannels();
    updateChannelLiveStatus();
  });

  ws.addEventListener('message', (ev) => {
    let frame;
    try { frame = JSON.parse(ev.data); } catch { return; }
    if (frame.type === 'message' && frame.message) receiveChannelMessage(frame.message);
    else if (frame.type === 'typing') receiveTypingFrame(frame);
    else if (frame.type === 'read') receiveReadFrame(frame);
    else if (frame.type === 'members') receiveMembersFrame(frame);
    else if (frame.type === 'error' && frame.code === 'permission' && frame.channel) {
      // Membership revoked while subscribed — drop out of the channel.
      if (chatState.selectedChannelId === Number(frame.channel)) {
        toast(frame.error || 'You left this channel', 'info');
        closeChannelDetail();
        renderChannelList();
      }
    }
  });

  const onDown = () => {
    chatState.wsReady = false;
    chatState.ws = null;
    chatState.subscribedId = null;
    updateChannelLiveStatus();
    scheduleReconnect();
  };
  ws.addEventListener('close', onDown);
  ws.addEventListener('error', () => { try { ws.close(); } catch { /* already down */ } });
}

function scheduleReconnect() {
  if (!authState.user || chatState.reconnectTimer) return;
  chatState.reconnectTries += 1;
  const delay = Math.min(30000, 1500 * (2 ** Math.min(chatState.reconnectTries, 4)));
  chatState.reconnectTimer = setTimeout(() => {
    chatState.reconnectTimer = null;
    if (chatState.mode === 'channels') connectChatSocket();
  }, delay);
}

function chatSubscribe(id) {
  chatState.subscribedId = id;
  if (chatState.ws && chatState.ws.readyState === WebSocket.OPEN) {
    chatState.ws.send(JSON.stringify({ type: 'subscribe', channel: id }));
  }
  // Sweep expired "is typing" entries so the line clears itself.
  if (!chatState.typingTimer) {
    chatState.typingTimer = setInterval(() => {
      if (chatState.selectedChannelId) renderTypingLine();
    }, 1500);
  }
  // No socket → the polling fallback covers us.
  startChannelPolling();
}

function chatUnsubscribe() {
  if (chatState.ws && chatState.ws.readyState === WebSocket.OPEN && chatState.subscribedId) {
    try { chatState.ws.send(JSON.stringify({ type: 'unsubscribe', channel: chatState.subscribedId })); } catch { /* closing */ }
  }
  chatState.subscribedId = null;
  if (chatState.typingTimer) { clearInterval(chatState.typingTimer); chatState.typingTimer = null; }
  const typing = document.getElementById('chatTyping');
  if (typing) typing.hidden = true;
}

function updateChannelLiveStatus() {
  if (chatState.mode !== 'channels' || !chatState.selectedChannelId) return;
  const statusText = els.inboxDetailStatusText;
  const statusDot = els.inboxDetailStatusDot;
  if (statusText) statusText.textContent = chatState.wsReady ? 'Live' : 'Polling';
  if (statusDot) statusDot.className = `status-dot ${chatState.wsReady ? 'online' : 'offline'}`;
}

/* Polling fallback: keeps previews fresh without WS, and receives messages
   for the open channel when the socket is down. */
function startChannelPolling() {
  if (!authState.user) return;
  if (!chatState.listTimer) chatState.listTimer = setInterval(pollChannelList, 6000);
  if (!chatState.msgTimer) chatState.msgTimer = setInterval(pollChannelMessages, 3000);
}

function stopChannelPolling() {
  if (chatState.listTimer) { clearInterval(chatState.listTimer); chatState.listTimer = null; }
  if (chatState.msgTimer) { clearInterval(chatState.msgTimer); chatState.msgTimer = null; }
}

function pollChannelList() {
  if (!authState.user || chatState.mode !== 'channels' || chatState.loading) return;
  refreshChannels();
}

function pollChannelMessages() {
  // WS already delivers these — only poll when it is down.
  if (chatState.wsReady) return;
  if (!authState.user || chatState.mode !== 'channels') return;
  const id = chatState.selectedChannelId;
  if (!id || chatState.busy) return;
  const list = chatState.messages[id] || [];
  const since = list.length ? list[list.length - 1].ts : 0;
  chatMessages(id, { since })
    .then((data) => {
      if (chatState.selectedChannelId !== id) return;
      if (mergeChannelMessages(id, data.messages)) {
        renderChannelMessages(id);
        markChannelRead(id);
      }
    })
    .catch(() => { /* transient — next tick retries */ });
}

/** Tear everything down on sign-out / view leave. */
function teardownChannels() {
  chatUnsubscribe();
  stopChannelPolling();
  if (chatState.reconnectTimer) { clearTimeout(chatState.reconnectTimer); chatState.reconnectTimer = null; }
  if (chatState.ws) { try { chatState.ws.close(); } catch { /* already closed */ } chatState.ws = null; }
  closeMembersPanel();
  chatState.wsReady = false;
  chatState.selectedChannelId = null;
  chatState.messages = {};
  chatState.channels = [];
  chatState.departments = [];
  chatState.channelDetail = null;
  chatState.typing = {};
  chatState.readBy = {};
  chatState.people = null;
  chatState.mode = 'direct';
}

/* ==========================================================================
   PHASE 3 — member picker + AI find + typing + read receipts
   ========================================================================== */

/* ---------- Typing indicators ---------- */

/** Throttled heartbeat so others see "X is typing…" while I compose. */
function sendTyping(active) {
  if (!chatState.wsReady || !chatState.subscribedId || !authState.user) return;
  const now = Date.now();
  if (active) {
    if (now - chatState.lastTypingSent < 1500) return; // at most every 1.5s
    chatState.lastTypingSent = now;
  }
  try {
    chatState.ws.send(JSON.stringify({ type: 'typing', channel: chatState.subscribedId, active }));
  } catch { /* socket died mid-send — next keystroke retries */ }
}

function receiveTypingFrame(frame) {
  const id = Number(frame.channel);
  if (!id) return;
  const bucket = chatState.typing[id] || (chatState.typing[id] = {});
  if (frame.active === false) delete bucket[frame.uid];
  else bucket[frame.uid] = { name: frame.name || 'Someone', ts: Date.now() };
  if (chatState.selectedChannelId === id) renderTypingLine();
}

/** Show the typing line for the open channel; sweeps entries older than 4.5s. */
function renderTypingLine() {
  const el = document.getElementById('chatTyping');
  if (!el) return;
  const id = chatState.selectedChannelId;
  const bucket = (id && chatState.typing[id]) || {};
  const now = Date.now();
  const names = [];
  for (const uid of Object.keys(bucket)) {
    if (now - bucket[uid].ts > 4500) { delete bucket[uid]; continue; }
    names.push(bucket[uid].name);
  }
  if (!names.length) { el.hidden = true; return; }
  const label = names.length === 1
    ? `${names[0]} is typing`
    : names.length === 2
      ? `${names[0]} and ${names[1]} are typing`
      : `${names.length} people are typing`;
  el.innerHTML = `<span class="chat-typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(label)}</span>`;
  el.hidden = false;
}

/* ---------- Read receipts (✓ ticks on my messages) ---------- */

/** Adopt the watermarks already stored on the roster when a channel opens. */
function seedReadFromDetail(channel) {
  if (!channel) return;
  const map = chatState.readBy[channel.id] || (chatState.readBy[channel.id] = {});
  for (const m of channel.members || []) {
    if (m.lastReadTs) map[m.uid] = Math.max(Number(map[m.uid]) || 0, Number(m.lastReadTs) || 0);
  }
}

function receiveReadFrame(frame) {
  const id = Number(frame.channel);
  if (!id || !frame.uid) return;
  const map = chatState.readBy[id] || (chatState.readBy[id] = {});
  const ts = Number(frame.ts) || Date.now();
  if ((Number(map[frame.uid]) || 0) >= ts) return;
  map[frame.uid] = ts;
  if (chatState.selectedChannelId === id) renderChannelMessages(id);
}

/** Has ANY other member read this message yet? */
function isMessageSeen(channelId, msg) {
  const map = chatState.readBy[channelId];
  if (!map) return false;
  const meUid = authState.user && authState.user.id;
  for (const uid of Object.keys(map)) {
    if (uid === meUid) continue;
    if (Number(map[uid]) >= Number(msg.ts)) return true;
  }
  return false;
}

/* ---------- Member picker + AI find ---------- */

async function ensureChatPeople() {
  if (chatState.people && chatState.people.length) return chatState.people;
  try {
    const data = await chatPeople();
    chatState.people = Array.isArray(data.people) ? data.people : [];
  } catch { chatState.people = chatState.people || []; }
  return chatState.people;
}

function updateChannelSubtitle() {
  const det = chatState.channelDetail;
  if (!det || !els.inboxDetailRole) return;
  const n = (det.members || []).length;
  const names = (det.members || []).slice(0, 3).map((m) => m.name).join(', ');
  els.inboxDetailRole.textContent = `${n} member${n === 1 ? '' : 's'}${names ? ` · ${names}` : ''}`;
}

function openMembersPanel() {
  const panel = document.getElementById('chatMembers');
  if (!panel || !chatState.selectedChannelId) return;
  chatState.membersOpen = true;
  panel.hidden = false;
  const input = document.getElementById('chatMemberSearch');
  if (input) input.value = '';
  hideFindAnswer();
  renderMembersPanel();
  renderMemberResults();
  input?.focus();
}

function closeMembersPanel() {
  chatState.membersOpen = false;
  const panel = document.getElementById('chatMembers');
  if (panel) panel.hidden = true;
}

function showFindAnswer(text) {
  const el = document.getElementById('chatFindAnswer');
  if (!el) return;
  el.innerHTML = text;
  el.hidden = false;
}
function hideFindAnswer() {
  const el = document.getElementById('chatFindAnswer');
  if (el) { el.hidden = true; el.innerHTML = ''; }
}

/** Roster inside the panel: name, role badge, remove/leave. */
function renderMembersPanel() {
  const list = document.getElementById('chatMembersList');
  const count = document.getElementById('chatMembersCount');
  const det = chatState.channelDetail;
  if (!list || !det) return;
  const members = det.members || [];
  if (count) count.textContent = String(members.length);
  list.innerHTML = '';

  const meUid = authState.user && authState.user.id;
  const iAmOwner = det.myRole === 'owner';

  for (const m of members) {
    const isSelf = m.uid === meUid;
    const row = document.createElement('div');
    row.className = 'chat-person-row';

    const ava = document.createElement('span');
    ava.className = 'chat-person-ava';
    ava.textContent = String(m.name || '?').trim().charAt(0).toUpperCase() || '?';

    const copy = document.createElement('span');
    copy.className = 'chat-person-copy';
    const name = document.createElement('span');
    name.className = `chat-person-name${m.uid === meUid ? ' chat-member-you' : ''}`;
    name.textContent = m.uid === meUid ? `${m.name} (you)` : m.name;
    const role = document.createElement('span');
    role.className = 'chat-person-role';
    role.textContent = m.role === 'owner' ? (isSelf ? 'You' : 'Owner') : 'Member';
    copy.append(name, role);

    row.append(ava, copy);

    if (m.role === 'owner') {
      const badge = document.createElement('span');
      badge.className = 'chat-member-owner';
      badge.textContent = 'Owner';
      row.appendChild(badge);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chat-member-remove';
    btn.textContent = isSelf ? 'Leave' : 'Remove';
    // Only owners may remove others; anyone may remove themselves.
    if (!isSelf && !iAmOwner) {
      btn.disabled = true;
      btn.title = 'Only channel owners can remove people';
    }
    btn.addEventListener('click', () => removeMemberFromChannel(m));
    row.appendChild(btn);

    list.appendChild(row);
  }
}

async function removeMemberFromChannel(m) {
  const id = chatState.selectedChannelId;
  if (!id) return;
  const meUid = authState.user && authState.user.id;
  const isSelf = m.uid === meUid;
  try {
    const data = await chatRemoveMember(id, m.uid);
    if (data && data.left) {
      // I left (possibly deleting the channel) — close everything.
      closeMembersPanel();
      closeChannelDetail();
      toast(data.deleted ? 'Channel deleted' : 'Left channel', 'info');
      await refreshChannels();
      renderInboxList();
      return;
    }
    if (data && data.channel) {
      chatState.channelDetail = data.channel;
      seedReadFromDetail(data.channel);
      updateChannelSubtitle();
      renderMembersPanel();
      renderMemberResults();
      if (isSelf) toast('Left the channel', 'info');
      else toast(`Removed ${m.name}`, 'success');
    }
  } catch (err) {
    toast(err?.message || 'Could not update members', 'error');
  }
}

/**
 * People-to-invite rows. Without a find payload this filters the directory
 * by the search box; with one it renders the AI/keyword results instead.
 */
async function renderMemberResults(query = '', findData = null) {
  const box = document.getElementById('chatMembersResults');
  if (!box) return;
  const det = chatState.channelDetail;
  if (!det) return;
  const memberIds = new Set((det.members || []).map((m) => m.uid));
  const q = String(query || '').trim().toLowerCase();

  let people;
  if (findData) {
    people = Array.isArray(findData.people) ? findData.people : [];
  } else {
    const all = await ensureChatPeople();
    people = all
      .filter((p) => !memberIds.has(p.uid))
      .filter((p) => !q || `${p.name} ${p.role}`.toLowerCase().includes(q))
      .slice(0, 8);
  }

  box.innerHTML = '';
  if (!people.length) {
    const none = document.createElement('div');
    none.className = 'chat-find-empty';
    none.textContent = findData
      ? 'No matching people found.'
      : q
        ? 'No one matches that search.'
        : 'Everyone in the workspace is already here — or type a name above.';
    box.appendChild(none);
    return;
  }

  for (const p of people) {
    const row = document.createElement('div');
    row.className = 'chat-person-row';

    const ava = document.createElement('span');
    ava.className = 'chat-person-ava';
    ava.textContent = String(p.name || '?').trim().charAt(0).toUpperCase() || '?';

    const copy = document.createElement('span');
    copy.className = 'chat-person-copy';
    const name = document.createElement('span');
    name.className = 'chat-person-name';
    name.textContent = p.name || 'Member';
    const role = document.createElement('span');
    role.className = 'chat-person-role';
    role.textContent = p.role || 'Member';
    copy.append(name, role);

    const btn = document.createElement('button');
    btn.type = 'button';
    const inChannel = memberIds.has(p.uid);
    btn.className = `chat-person-add${inChannel ? ' in' : ''}`;
    btn.textContent = inChannel ? 'In' : 'Add';
    if (inChannel) btn.disabled = true;
    btn.addEventListener('click', () => addMemberToChannel(p, btn));

    row.append(ava, copy, btn);
    box.appendChild(row);
  }
}

async function addMemberToChannel(p, btn) {
  const id = chatState.selectedChannelId;
  if (!id || !p || !p.uid) return;
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    const data = await chatAddMember(id, p.uid);
    if (data && data.channel) {
      chatState.channelDetail = data.channel;
      seedReadFromDetail(data.channel);
      updateChannelSubtitle();
      renderMembersPanel();
      renderMemberResults(document.getElementById('chatMemberSearch')?.value || '');
      toast(`Added ${p.name}`, 'success');
    }
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = 'Add'; }
    toast(err?.message || 'Could not add member', 'error');
  }
}

/** AI-assisted pick: server keyword-scores, LLM re-ranks from a whitelist. */
async function runAiFind() {
  const input = document.getElementById('chatMemberSearch');
  const btn = document.getElementById('chatMemberAiFind');
  const q = (input && input.value.trim()) || '';
  if (!q) { toast('Type a query — e.g. "who handles billing?"', 'info'); input?.focus(); return; }
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  showFindAnswer('Searching the workspace…');
  try {
    const data = await chatFind(q);
    if (data.answer) {
      showFindAnswer(`${data.ai ? '✨' : '🔎'} ${esc(data.answer)}${data.ai ? '' : ' <b>(keyword match — AI offline)</b>'}`);
    } else {
      showFindAnswer('🔎 Keyword matches below.');
    }
    await renderMemberResults(q, data);
  } catch (err) {
    hideFindAnswer();
    toast(err?.message || 'Search failed', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '✨ AI'; }
  }
}

/** Someone joined/left while I'm looking at the channel → refresh roster. */
async function receiveMembersFrame(frame) {
  const id = Number(frame.channel);
  if (!id) return;
  const meUid = authState.user && authState.user.id;
  if (frame.action === 'remove' && frame.uid === meUid) {
    closeMembersPanel();
    closeChannelDetail();
    toast('You were removed from this channel', 'info');
    await refreshChannels();
    renderInboxList();
    return;
  }
  if (chatState.selectedChannelId !== id) return;
  try {
    const data = await chatChannel(id);
    if (chatState.selectedChannelId !== id) return;
    chatState.channelDetail = data.channel;
    seedReadFromDetail(data.channel);
    updateChannelSubtitle();
    if (chatState.membersOpen) {
      renderMembersPanel();
      renderMemberResults(document.getElementById('chatMemberSearch')?.value || '');
    }
  } catch { /* next refresh will catch it */ }
}

/* ---------- Create channel (inline form) ---------- */

function wireChannelComposer() {
  const newBtn = document.getElementById('inboxNewChannel');
  const form = document.getElementById('inboxNewChannelForm');
  const input = document.getElementById('inboxNewChannelInput');
  const cancel = document.getElementById('inboxNewChannelCancel');
  if (!newBtn || !form || !input) return;

  newBtn.addEventListener('click', () => {
    form.hidden = !form.hidden;
    if (!form.hidden) input.focus();
  });
  cancel?.addEventListener('click', () => { form.hidden = true; input.value = ''; });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    if (!authState.user) { toast('Sign in to create channels', 'error'); return; }
    try {
      const { channel } = await chatCreateChannel(name);
      input.value = '';
      form.hidden = true;
      await refreshChannels();
      toast(`Channel #${channel.name} created`, 'success');
      selectChannel(channel.id);
    } catch (err) {
      toast(err?.message || 'Could not create channel', 'error');
    }
  });
}

/* ---------- Photos + voice notes: choose, preview, record ---------- */

/** Client-side caps (the server enforces its own, stricter copies). */
const MAX_PENDING_FILES = 6;
const PHOTO_CAP_BYTES = 2 * 1024 * 1024; // 2 MB per photo
const VOICE_CAP_MS = 120000; // 2 minutes, then the recording stops itself
const VOICE_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

/** Live recorder state (null when not recording). */
let voiceRecorder = null;
let voiceChunks = [];
let voiceStartedAt = 0;
let voiceTicker = null;

/** Send is enabled when there is text OR at least one pending attachment. */
function updateSendEnabled() {
  if (!els.inboxSend) return;
  const text = (els.inboxInput?.value || '').trim();
  els.inboxSend.disabled = !!inboxState.activeRequest || (!text && !inboxState.pending.length);
}

function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('Could not read that file.'));
    fr.readAsDataURL(file);
  });
}

/** Thumbnails / voice chips for files chosen but not sent yet. */
function renderPendingAttachments() {
  const wrap = els.inboxPending;
  if (!wrap) return;
  if (!inboxState.pending.length) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    updateSendEnabled();
    return;
  }
  wrap.hidden = false;
  wrap.innerHTML = inboxState.pending.map((p, i) => {
    const remove = `<button type="button" class="pending-remove" data-i="${i}" aria-label="Remove attachment"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>`;
    if (p.kind === 'image') {
      return `<div class="pending-chip"><img src="${p.data}" alt="${esc(p.name || 'Photo')}">${remove}</div>`;
    }
    return `<div class="pending-chip voice"><span class="material-symbols-outlined" aria-hidden="true">mic</span><span class="pending-dur">${fmtClock(p.dur)}</span>${remove}</div>`;
  }).join('');
  wrap.querySelectorAll('button.pending-remove').forEach((b) => {
    b.addEventListener('click', () => {
      inboxState.pending.splice(Number(b.dataset.i) || 0, 1);
      renderPendingAttachments();
    });
  });
  updateSendEnabled();
}

els.inboxAttach?.addEventListener('click', () => {
  if (chatState.mode === 'channels') { toast('Photos can be sent in direct messages', 'info'); return; }
  els.inboxFile?.click();
});

els.inboxFile?.addEventListener('change', async () => {
  const files = Array.from(els.inboxFile.files || []);
  els.inboxFile.value = ''; // allow re-picking the same file later
  if (chatState.mode === 'channels') return; // channels do not carry attachments
  for (const file of files) {
    if (inboxState.pending.length >= MAX_PENDING_FILES) {
      toast(`You can attach up to ${MAX_PENDING_FILES} files per message`, 'error');
      break;
    }
    if (!String(file.type).startsWith('image/')) {
      toast('Photos only — use the microphone button for voice notes', 'error');
      continue;
    }
    if (file.size > PHOTO_CAP_BYTES) {
      toast('That photo is over 2 MB', 'error');
      continue;
    }
    try {
      const data = await readFileDataUrl(file);
      inboxState.pending.push({ kind: 'image', mime: file.type, data, name: file.name || 'Photo', dur: 0 });
    } catch {
      toast('Could not read that photo', 'error');
    }
  }
  renderPendingAttachments();
});

/* ---- recording ---- */

function setMicRecording(on) {
  const btn = els.inboxMic;
  if (!btn) return;
  btn.classList.toggle('recording', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? 'Stop recording' : 'Voice message — tap to record, tap again to stop';
}

/** The red "Recording 0:12" strip above the composer while the mic runs. */
function showRecordingChip(on) {
  let chip = document.getElementById('inboxRec');
  if (!on) { chip?.remove(); return; }
  if (chip) return;
  chip = document.createElement('div');
  chip.id = 'inboxRec';
  chip.className = 'inbox-rec';
  chip.setAttribute('role', 'status');
  chip.innerHTML = `
    <span class="rec-dot" aria-hidden="true"></span>
    <span class="rec-label">Recording</span>
    <span class="rec-time" id="inboxRecTime">0:00</span>
    <button type="button" class="rec-stop" aria-label="Stop recording">
      <span class="material-symbols-outlined" aria-hidden="true">stop</span>
    </button>`;
  chip.querySelector('.rec-stop')?.addEventListener('click', stopVoiceRecording);
  els.inboxPending?.parentNode?.insertBefore(chip, els.inboxPending);
}

function stopVoiceTicker() {
  if (voiceTicker) { clearInterval(voiceTicker); voiceTicker = null; }
}

function startVoiceTicker() {
  stopVoiceTicker();
  voiceTicker = setInterval(() => {
    const el = document.getElementById('inboxRecTime');
    const secs = Math.floor((Date.now() - voiceStartedAt) / 1000);
    if (el) el.textContent = fmtClock(secs);
    if (Date.now() - voiceStartedAt >= VOICE_CAP_MS) stopVoiceRecording();
  }, 500);
}

/** Mic button: tap to record, tap again to stop (WhatsApp behaviour). */
async function toggleVoiceRecording() {
  if (voiceRecorder) { stopVoiceRecording(); return; }
  if (chatState.mode === 'channels') { toast('Voice notes can be sent in direct messages', 'info'); return; }
  if (!authState.user) { toast('Sign in to send voice notes', 'error'); return; }
  if (!inboxState.selectedUserId) { toast('Select a conversation first', 'error'); return; }
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('Voice notes are not supported in this browser', 'error');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = VOICE_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    voiceChunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) voiceChunks.push(e.data); };
    rec.onstop = () => finishVoiceRecording(rec, stream);
    rec.start();
    voiceRecorder = rec;
    voiceStartedAt = Date.now();
    setMicRecording(true);
    showRecordingChip(true);
    startVoiceTicker();
  } catch {
    toast('Microphone unavailable — check browser permissions', 'error');
    setMicRecording(false);
    showRecordingChip(false);
  }
}

function stopVoiceRecording() {
  if (!voiceRecorder) return;
  try { voiceRecorder.stop(); } catch { /* already stopped */ }
}

/** Turn the finished recording into a pending voice-note attachment. */
function finishVoiceRecording(rec, stream) {
  const durSec = Math.max(1, Math.round(Math.min(VOICE_CAP_MS, Date.now() - voiceStartedAt) / 1000));
  try { stream.getTracks().forEach((t) => t.stop()); } catch { /* stream gone */ }
  if (voiceRecorder === rec) voiceRecorder = null;
  voiceChunks = voiceChunks || [];
  setMicRecording(false);
  showRecordingChip(false);
  stopVoiceTicker();

  const mime = String((rec && rec.mimeType) || voiceChunks[0] && voiceChunks[0].type || 'audio/webm').split(';')[0];
  const blob = new Blob(voiceChunks, { type: mime });
  voiceChunks = [];
  if (!blob.size) { toast('Nothing was recorded', 'error'); return; }

  const fr = new FileReader();
  fr.onload = () => {
    inboxState.pending.push({
      kind: 'audio',
      mime: blob.type || 'audio/webm',
      data: String(fr.result || ''),
      name: 'Voice message',
      dur: durSec,
    });
    renderPendingAttachments();
  };
  fr.onerror = () => toast('Could not read the recording', 'error');
  fr.readAsDataURL(blob);
}

els.inboxMic?.addEventListener('click', () => { toggleVoiceRecording(); });

/* ---------- Send inbox message (delivered + persisted server-side) ---------- */
async function sendInboxMessage() {
  // Channels mode posts to the open channel instead of a 1:1 peer.
  if (chatState.mode === 'channels') { await sendChannelMessage(); return; }
  if (!els.inboxInput) return;
  const text = els.inboxInput.value.trim();
  const attachments = inboxState.pending.slice();
  // Attachment-only sends (a photo with no caption, or a voice note) are valid.
  if ((!text && !attachments.length) || inboxState.activeRequest) return;

  if (!authState.user) {
    toast('Sign in to send messages', 'error');
    return;
  }
  const userId = inboxState.selectedUserId;
  if (!userId) return;
  const user = inboxState.users.find((u) => u.id === userId);

  els.inboxInput.value = '';
  els.inboxInput.style.height = 'auto';
  inboxState.pending = [];
  renderPendingAttachments(); // clears the chips and disables Send

  inboxState.activeRequest = true;
  try {
    const { message } = await inboxSend({
      to: userId,
      body: text,
      attachments,
      toName: user ? user.name : '',
      toRole: user ? user.role : '',
    });
    mergeMessages(userId, [message]);
    if (String(userId).startsWith('emp-ai-') && text) inboxState.aiTyping = { peer: userId, since: message.ts || Date.now() };
    applyThreadPreview(userId, text || attachmentPreview(attachments), message.ts);
    markThreadRead(userId); // sending counts as reading that thread
    renderInboxMessages(userId);
    renderInboxList();
  } catch (err) {
    // Put the text AND the attachments back so nothing the user made is lost.
    if (els.inboxInput) { els.inboxInput.value = text; els.inboxInput.style.height = 'auto'; }
    inboxState.pending = attachments;
    renderPendingAttachments();
    if (err && (err.status === 401 || err.code === 'unauthenticated')) {
      toast('Your session ended — sign in again', 'error');
    } else {
      toast(err?.message || 'Message failed to send', 'error');
    }
  } finally {
    inboxState.activeRequest = null;
    updateSendEnabled();
    autoGrowTextarea();
  }
}

/* ==========================================================================
   AI DRAFTS A MESSAGE ON YOUR BEHALF — instruction → preview → you confirm
   ========================================================================== */
const aiDraft = { peer: null, instruction: '', text: '', abort: null, editing: false, busy: false };

const aiEls = {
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

function setAiDraftState(text, busy) {
  if (aiEls.state) aiEls.state.textContent = text || '';
  if (aiEls.send) aiEls.send.disabled = !!busy || !aiDraft.text;
  if (aiEls.regen) aiEls.regen.disabled = !!busy;
}

function setAiDraftText(text) {
  aiDraft.text = text || '';
  if (aiEls.body) aiEls.body.textContent = aiDraft.text;
  if (aiEls.editBox) aiEls.editBox.value = aiDraft.text;
  if (aiEls.send) aiEls.send.disabled = !aiDraft.text || aiDraft.busy;
}

function showAiDraftPanel(show) {
  if (aiEls.panel) aiEls.panel.hidden = !show;
}

function setAiDraftEditing(editing) {
  aiDraft.editing = editing;
  if (aiEls.body) aiEls.body.hidden = editing;
  if (aiEls.editBox) {
    aiEls.editBox.hidden = !editing;
    if (editing) { aiEls.editBox.value = aiDraft.text; aiEls.editBox.focus(); }
  }
  if (aiEls.edit) aiEls.edit.textContent = editing ? 'Done' : 'Edit';
}

function closeAiDraft() {
  if (aiDraft.abort) {
    try { aiDraft.abort.abort(); } catch { /* noop */ }
    aiDraft.abort = null;
  }
  aiDraft.busy = false;
  aiDraft.instruction = '';
  setAiDraftEditing(false);
  setAiDraftText('');
  showAiDraftPanel(false);
  if (aiEls.state) aiEls.state.textContent = 'Writing…';
}

async function generateAiDraft() {
  const peer = aiDraft.peer;
  if (!peer || !aiDraft.instruction) return;
  const user = inboxState.users.find((u) => u.id === peer);

  // Vision model required but not available.
  const hasImages = state.attachments && state.attachments.some(a => a.dataUrl && a.dataUrl.startsWith('data:image/'));
  if (hasImages && !state.vision?.available) {
    toast('Images need a vision model for AI analysis — ask admin to load one in LM Studio', 'error');
    return;
  }

  aiDraft.busy = true;
  setAiDraftEditing(false);
  setAiDraftText('');
  setAiDraftState('Writing…', true);
  aiDraft.abort = new AbortController();

  const history = (inboxState.messages[peer] || [])
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'Me' : (user ? user.name : 'Them')}: ${m.content}`)
    .join('\n');

  const system = [
    'You draft a short outgoing chat message on behalf of the user of a local messaging app.',
    `Recipient: ${user ? user.name : 'the contact'}${user && user.role ? ` (${user.role})` : ''}.`,
    history ? `Conversation so far:\n${history}` : 'This is a brand new conversation — there are no previous messages.',
    'Output ONLY the message text that will be sent to the recipient. No quotation marks, no preamble, no subject line, no sign-off unless the instruction asks for one.',
    'Keep it natural, concise and in the language of the instruction.',
  ].join('\n\n');

  try {
    const res = await streamChat({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: aiDraft.instruction },
      ],
      signal: aiDraft.abort.signal,
      onToken: (tok, full) => {
        if (!aiDraft.abort || aiDraft.abort.signal.aborted) return;
        setAiDraftText(full);
      },
    });
    if (!aiDraft.abort || aiDraft.abort.signal.aborted) return; // cancelled mid-stream
    const finalText = String(res.content || '').trim();
    setAiDraftText(finalText);
    setAiDraftState(finalText ? 'Review before sending' : 'No draft produced — hit Regenerate', false);
    if (!finalText) toast('The model returned an empty draft.', 'error');
  } catch (err) {
    if (aiDraft.abort && aiDraft.abort.signal.aborted) return; // user cancelled
    setAiDraftState('Draft failed', false);
    toast(err?.message || 'Could not draft a message', 'error');
  } finally {
    aiDraft.busy = false;
    aiDraft.abort = null;
    if (aiEls.send) aiEls.send.disabled = !aiDraft.text;
    if (aiEls.regen) aiEls.regen.disabled = false;
  }
}

/** Composer text is the INSTRUCTION; the draft lands in the preview panel. */
async function startAiDraft() {
  if (!authState.user) {
    toast('Sign in to use the inbox', 'error');
    return;
  }
  if (!inboxState.selectedUserId) {
    toast('Select a conversation first', 'error');
    return;
  }
  const instruction = (els.inboxInput?.value || '').trim();
  if (!instruction) {
    els.inboxInput?.focus();
    toast('Type what the message should say, then tap the AI button', 'info');
    return;
  }

  if (els.inboxInput) { els.inboxInput.value = ''; els.inboxInput.style.height = 'auto'; }
  updateSendEnabled(); // pending attachments may still be waiting to go out

  if (aiDraft.peer !== inboxState.selectedUserId) closeAiDraft();
  aiDraft.peer = inboxState.selectedUserId;
  aiDraft.instruction = instruction;
  showAiDraftPanel(true);
  await generateAiDraft();
}

/** Confirm: the reviewed draft is delivered as a `generated: true` message. */
async function sendAiDraft() {
  const peer = aiDraft.peer;
  const text = String(aiDraft.editing ? (aiEls.editBox?.value || '') : aiDraft.text).trim();
  if (!peer || !text || aiDraft.busy) return;

  const user = inboxState.users.find((u) => u.id === peer);
  aiDraft.busy = true;
  if (aiEls.send) aiEls.send.disabled = true;
  if (aiEls.regen) aiEls.regen.disabled = true;
  setAiDraftState('Sending…', true);

  try {
    const { message } = await inboxSend({
      to: peer,
      body: text,
      generated: true,
      toName: user ? user.name : '',
      toRole: user ? user.role : '',
    });
    mergeMessages(peer, [message]);
    applyThreadPreview(peer, text, message.ts);
    markThreadRead(peer);
    renderInboxMessages(peer);
    renderInboxList();
    closeAiDraft();
    toast('Message sent (drafted by AI)', 'info');
  } catch (err) {
    setAiDraftState('Could not send', false);
    toast(err?.message || 'Message failed to send', 'error');
  } finally {
    aiDraft.busy = false;
    if (aiEls.send) aiEls.send.disabled = !aiDraft.text;
    if (aiEls.regen) aiEls.regen.disabled = false;
  }
}

aiEls.btn?.addEventListener('click', startAiDraft);
aiEls.regen?.addEventListener('click', () => { if (!aiDraft.busy && aiDraft.instruction) generateAiDraft(); });
aiEls.cancel?.addEventListener('click', closeAiDraft);
aiEls.close?.addEventListener('click', closeAiDraft);
aiEls.send?.addEventListener('click', sendAiDraft);
aiEls.edit?.addEventListener('click', () => {
  if (!aiDraft.editing && !aiDraft.text) return;
  if (aiDraft.editing) {
    setAiDraftText((aiEls.editBox?.value || aiDraft.text).trim());
    setAiDraftEditing(false);
    setAiDraftState(aiDraft.text ? 'Review before sending' : 'Draft is empty', false);
  } else {
    setAiDraftEditing(true);
    setAiDraftState('Editing', false);
  }
});

/* ==========================================================================
   AUTH — local login (scrypt accounts + signed httpOnly session cookie)
   ========================================================================== */
const authState = { user: null, mode: 'login', setupOpen: false };

/** Server-side codes from src/auth/google.js, mirrored for the UI. */
const GOOGLE_SIGNIN_ERRORS = {
  not_configured: 'Google sign-in is not configured yet — add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the server.',
  bad_state: 'That sign-in attempt expired. Please try again.',
  denied: 'Google sign-in was cancelled.',
  no_code: 'Google did not return a sign-in code. Please try again.',
  no_email: 'That Google account has no email address we can use.',
  exchange_failed: 'Google rejected the sign-in. Please try again.',
  failed: 'Could not sign you in with Google. Please try again.',
};

const authEls = {
  screen: document.getElementById('authScreen'),
  form: document.getElementById('authForm'),
  tabLogin: document.getElementById('authTabLogin'),
  tabRegister: document.getElementById('authTabRegister'),
  heading: document.getElementById('authTitle'),
  subtitle: document.getElementById('authSubtitle'),
  nameField: document.getElementById('authNameField'),
  name: document.getElementById('authName'),
  email: document.getElementById('authEmail'),
  password: document.getElementById('authPassword'),
  pwToggle: document.getElementById('authPwToggle'),
  codeField: document.getElementById('authCodeField'),
  code: document.getElementById('authCode'),
  codeHint: document.getElementById('authCodeHint'),
  error: document.getElementById('authError'),
  submit: document.getElementById('authSubmit'),
  switchText: document.getElementById('authSwitchText'),
  switchBtn: document.getElementById('authSwitch'),
  setupRow: document.getElementById('authSetupRow'),
  setupText: document.getElementById('authSetupText'),
  setupBtn: document.getElementById('authSetupBtn'),
  google: document.getElementById('authGoogle'),
  avatar: document.getElementById('btnUserMenu'),
  menu: document.getElementById('userMenu'),
  menuAvatar: document.getElementById('userMenuAvatar'),
  menuName: document.getElementById('userName'),
  menuEmail: document.getElementById('userEmail'),
  logout: document.getElementById('btnLogout'),
};

function authSubmitLabel() {
  if (authState.mode === 'setup') return 'Create founder account';
  return authState.mode === 'register' ? 'Create account' : 'Sign in';
}

/** Copy for the three form shapes — one place so they never drift apart. */
const AUTH_COPY = {
  login: {
    heading: 'Sign in',
    subtitle: 'Sign in to open your workspace and inbox.',
    switchText: 'Don’t have an account?',
    switchBtn: 'Create one',
  },
  register: {
    heading: 'Create your account',
    subtitle: 'It takes a minute — then your workspace is ready.',
    switchText: 'Already have an account?',
    switchBtn: 'Sign in',
  },
  setup: {
    heading: 'Set up first admin',
    subtitle: 'This workspace has no administrator yet. Create the founder account.',
    switchText: 'Already have an account?',
    switchBtn: 'Sign in',
  },
};

function showAuthError(msg) {
  if (!authEls.error) return;
  authEls.error.textContent = msg || '';
  authEls.error.hidden = !msg;
  // Mark the fields invalid so assistive tech announces the problem too.
  const invalid = !!msg;
  for (const el of [authEls.email, authEls.password, authEls.name, authEls.code]) {
    if (el) el.setAttribute('aria-invalid', String(invalid));
  }
}

function setAuthMode(mode) {
  authState.mode = mode === 'register' || mode === 'setup' ? mode : 'login';
  const isReg = authState.mode === 'register';
  const isSetup = authState.mode === 'setup';
  const wantsName = isReg || isSetup;

  authEls.tabLogin?.classList.toggle('active', !isReg && !isSetup);
  authEls.tabRegister?.classList.toggle('active', isReg);
  authEls.tabLogin?.setAttribute('aria-selected', String(!isReg && !isSetup));
  authEls.tabRegister?.setAttribute('aria-selected', String(isReg));

  if (authEls.nameField) authEls.nameField.hidden = !wantsName;
  if (authEls.codeField) authEls.codeField.hidden = !isSetup;
  if (authEls.password) {
    authEls.password.autocomplete = wantsName ? 'new-password' : 'current-password';
    authEls.password.placeholder = wantsName ? 'At least 6 characters' : '••••••••';
  }
  if (authEls.submit) authEls.submit.textContent = authSubmitLabel();

  // Headline + the "already have an account?" link follow the active mode.
  const copy = AUTH_COPY[authState.mode];
  if (authEls.heading) authEls.heading.textContent = copy.heading;
  if (authEls.subtitle) authEls.subtitle.textContent = copy.subtitle;
  if (authEls.switchText) authEls.switchText.textContent = copy.switchText;
  if (authEls.switchBtn) authEls.switchBtn.textContent = copy.switchBtn;

  // The setup offer only belongs on the plain sign-in form — never while the
  // setup form itself is open, and never on Create account.
  if (authEls.setupRow) authEls.setupRow.hidden = authState.mode !== 'login' || !authState.setupOpen;

  resetPasswordVisibility();
  showAuthError('');
}

/** Put the password back to hidden when the form changes shape. */
function resetPasswordVisibility() {
  const input = authEls.password;
  const btn = authEls.pwToggle;
  if (input) input.type = 'password';
  if (btn) {
    btn.classList.remove('on');
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', 'Show password');
    btn.title = 'Show password';
  }
}

function showAuthScreen(show) {
  if (authEls.screen) authEls.screen.hidden = !show;
  // Hides the floating voice assistant + Foppy while signed out.
  document.body.classList.toggle('is-unauthenticated', !!show);
  if (show) {
    // Always land on a clean Sign in form (a logout must not come back to a
    // still-open Create account tab, and a stale password is never kept).
    setAuthMode('login');
    authEls.form?.reset();
    closeUserMenu();
    // Re-check the first-admin window every time this screen appears — it can
    // only ever close, so the offer may disappear but never reappear wrongly.
    refreshSetupOffer().catch(() => {});
    setTimeout(() => authEls.email?.focus(), 60);
  }
}

function applyAuthUser(user) {
  authState.user = user || null;
  inboxState.meId = user ? 'usr-' + user.id : null;
  const initial = user
    ? (String(user.name || user.email || '?').trim().charAt(0).toUpperCase() || '?')
    : '?';
  if (authEls.avatar) authEls.avatar.textContent = initial;
  if (authEls.menuAvatar) authEls.menuAvatar.textContent = initial;
  if (authEls.menuName) authEls.menuName.textContent = user ? user.name : 'Not signed in';
  if (authEls.menuEmail) authEls.menuEmail.textContent = user ? user.email : '';
  applyNavGating();
  if (user) {
    startThreadPolling(); // the bell follows the signed-in account
  } else {
    stopInboxPolling();
    inboxState.pending = [];
    inboxState.notifications = [];
    renderPendingAttachments();
    renderNotifyPanel();
    teardownChannels();
  }
}

function closeUserMenu() {
  if (authEls.menu) authEls.menu.hidden = true;
}

function toggleUserMenu() {
  if (!authEls.menu || !authEls.avatar) return;
  if (!authEls.menu.hidden) { closeUserMenu(); return; }
  const rect = authEls.avatar.getBoundingClientRect();
  authEls.menu.hidden = false;
  const width = authEls.menu.offsetWidth;
  authEls.menu.style.top = `${Math.round(rect.bottom + 8)}px`;
  authEls.menu.style.left = `${Math.max(8, Math.round(rect.right - width))}px`;
}

/** Consume ?auth=google / ?auth_error=… left behind by the OAuth redirect,
 *  then strip them so a refresh never replays the message. */
function consumeAuthRedirect() {
  const params = new URLSearchParams(window.location.search);
  const ok = params.get('auth');
  const err = params.get('auth_error');
  if (!ok && !err) return;

  params.delete('auth');
  params.delete('auth_error');
  const qs = params.toString();
  window.history.replaceState(
    {},
    '',
    window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
  );

  if (err) showAuthError(GOOGLE_SIGNIN_ERRORS[err] || GOOGLE_SIGNIN_ERRORS.failed);
  else if (ok === 'google') toast('Signed in with Google', 'info');
}

async function initAuth() {
  setAuthMode('login');
  try {
    const data = await authMe();
    applyAuthUser(data.user || null);
    // showAuthScreen(true) also re-checks the first-admin window.
    showAuthScreen(!data.user);
    if (data.user && state.activeView === 'inbox') refreshInbox();
  } catch {
    applyAuthUser(null);
    showAuthScreen(true);
  }
  // After showAuthScreen() so a fresh Sign-in form is on screen first.
  consumeAuthRedirect();
  consumeAppRedirect();
}

/** Consume ?app=<id>&status=… left by an app-connection OAuth redirect. */
function consumeAppRedirect() {
  const params = new URLSearchParams(window.location.search);
  const appId = params.get('app');
  const status = params.get('status');
  if (!status || appId === null) return;
  params.delete('app');
  params.delete('status');
  params.delete('reason');
  const qs = params.toString();
  window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);

  const name = appId ? appId.replace(/-/g, ' ') : 'App';
  if (status === 'connected') toast(`${name} connected`, 'success');
  else if (status === 'denied') toast(`${name} connection was cancelled`, 'info');
  else toast(`Couldn't finish connecting ${name}. Please try again.`, 'error');
  setView('apps');
  refreshApps();
}

/**
 * Ask the server whether the first-admin window is still open, and render
 * (or remove) the "Set up first admin" offer to match. The endpoint answers
 * `needed: false` forever once an admin exists, so this can only ever hide
 * the offer — never resurrect it.
 */
async function refreshSetupOffer() {
  let state = null;
  try {
    state = await authSetupStatus();
  } catch {
    state = null; // unreachable/offline → treat as closed, never offer it
  }
  authState.setupOpen = !!(state && state.needed);
  if (authState.mode === 'login' && authEls.setupRow) {
    authEls.setupRow.hidden = !authState.setupOpen;
  }
  if (authEls.setupText) {
    authEls.setupText.textContent = 'No administrator yet?';
  }
  if (authEls.codeHint) {
    authEls.codeHint.textContent = state && state.codeSource === 'env'
      ? 'Use the SETUP_CODE configured for this server.'
      : 'Find the code in the server log (look for "first-admin code").';
  }
  return authState.setupOpen;
}

authEls.tabLogin?.addEventListener('click', () => setAuthMode('login'));
authEls.tabRegister?.addEventListener('click', () => setAuthMode('register'));

/* The link under the form is the same switch as the tabs, worded for the
   mode you are NOT in — so "already have an account?" is one click away.
   From the setup form it always returns to Sign in. */
authEls.switchBtn?.addEventListener('click', () => {
  const next = authState.mode === 'login' ? 'register' : 'login';
  setAuthMode(next);
  (next === 'register' ? authEls.name : authEls.email)?.focus();
});

/* First-admin offer → the setup form. Rendered only while the server says
   zero admins exist; see refreshSetupOffer(). */
authEls.setupBtn?.addEventListener('click', () => {
  setAuthMode('setup');
  authEls.code?.focus();
});

/* Password view / hide — the button keeps focus so it can be toggled back. */
authEls.pwToggle?.addEventListener('click', () => {
  const input = authEls.password;
  const btn = authEls.pwToggle;
  if (!input || !btn) return;
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  const label = showing ? 'Show password' : 'Hide password';
  btn.classList.toggle('on', !showing);
  btn.setAttribute('aria-pressed', String(!showing));
  btn.setAttribute('aria-label', label);
  btn.title = label;
});

/* Google sign-in — a full-page redirect handled by /api/auth/google. */
authEls.google?.addEventListener('click', () => {
  if (!authEls.google || authEls.google.disabled) return;
  authEls.google.disabled = true;
  authEls.google.setAttribute('aria-busy', 'true');
  window.location.assign('/api/auth/google');
});

authEls.form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const isSetup = authState.mode === 'setup';
  const isReg = authState.mode === 'register';
  const wantsName = isReg || isSetup;
  const payload = {
    name: (authEls.name?.value || '').trim(),
    email: (authEls.email?.value || '').trim(),
    password: authEls.password?.value || '',
    code: (authEls.code?.value || '').trim(),
  };
  if (!payload.email || !payload.password) {
    showAuthError('Enter your email and password.');
    return;
  }
  if (wantsName && !payload.name) {
    showAuthError('Enter your name.');
    return;
  }
  if (isSetup && !payload.code) {
    showAuthError('Enter the setup code from the server log.');
    authEls.code?.focus();
    return;
  }

  showAuthError('');
  if (authEls.submit) {
    authEls.submit.disabled = true;
    authEls.submit.textContent = isSetup ? 'Setting up…' : isReg ? 'Creating…' : 'Signing in…';
  }

  try {
    const data = isSetup
      ? await authSetup(payload)
      : isReg ? await authRegister(payload) : await authLogin(payload);
    // The window is closed for good — never offer it again this session.
    authState.setupOpen = false;
    applyAuthUser(data.user);
    showAuthScreen(false);
    authEls.form?.reset();
    toast(isSetup ? 'Workspace ready — you are the founder' : `Welcome, ${data.user.name}`, 'info');
    if (state.activeView === 'inbox') refreshInbox();
  } catch (err) {
    // Someone else completed setup first → the window is shut for good.
    // Switch mode BEFORE showing the error: setAuthMode() clears the error
    // slot, so doing it the other way round swallowed the reason entirely.
    if (isSetup && err?.code === 'setup_complete') {
      authState.setupOpen = false;
      setAuthMode('login');
    }
    showAuthError(err?.message || 'Could not sign in.');
  } finally {
    if (authEls.submit) {
      authEls.submit.disabled = false;
      authEls.submit.textContent = authSubmitLabel();
    }
  }
});

authEls.avatar?.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleUserMenu();
});

document.addEventListener('click', (e) => {
  if (!authEls.menu || authEls.menu.hidden) return;
  if (authEls.menu.contains(e.target) || authEls.avatar?.contains(e.target)) return;
  closeUserMenu();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (authEls.menu && !authEls.menu.hidden) { closeUserMenu(); return; }
  if (aiDraft.instruction && aiEls.panel && !aiEls.panel.hidden) closeAiDraft();
});

authEls.logout?.addEventListener('click', async () => {
  closeUserMenu();

  // Confirm first — a stray click on the menu must not end the session.
  // Reuses the shared utility dialog (Escape / backdrop / × all cancel).
  const confirmed = await showAppConfirm({
    title: 'Log out?',
    detail: 'You will need to sign in again to open your workspace. Your conversations and settings stay saved on this device.',
    okLabel: 'Log out',
    cancelLabel: 'Stay signed in',
  });
  if (!confirmed) return;

  try { await authLogout(); } catch { /* cookie cleared best effort */ }

  // Reset inbox to a signed-out state so no account data lingers on screen.
  inboxState.messages = {};
  inboxState.threads = {};
  inboxState.users = [];
  inboxState.selectedUserId = null;
  inboxState.meId = null;
  teardownChannels(); // drop WS + channel cache with it
  aiDraft.peer = null;
  closeAiDraft();
  if (els.inboxDetail) els.inboxDetail.hidden = true;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = '';
  if (els.inboxMessages) els.inboxMessages.innerHTML = '';
  renderInboxList();

  applyAuthUser(null);
  showAuthScreen(true);
  toast('Signed out', 'info');
});

initAuth();

/* ==========================================================================
   ADMIN — users, roles and per-page permissions ===========================
   Server is the source of truth (all /api/auth/users* routes are
   admin/founder-gated); this block only renders what the API returns.
   ========================================================================== */
const adminState = {
  users: [],
  pages: [],        // ['home', 'inbox', …]
  roles: [],        // [{ id, label, defaults }]
  assignable: [],   // roles the signed-in actor may assign
  matrixUserId: null,
  draft: {},        // permission matrix edits before save
  employees: [],    // AI employees
};

const adminEls = {
  form: document.getElementById('adminCreateForm'),
  name: document.getElementById('adminName'),
  email: document.getElementById('adminEmail'),
  password: document.getElementById('adminPassword'),
  role: document.getElementById('adminRole'),
  submit: document.getElementById('adminCreateBtn'),
  error: document.getElementById('adminCreateError'),
  rows: document.getElementById('adminUserRows'),
  refresh: document.getElementById('adminRefresh'),
  matrixCard: document.getElementById('adminMatrixCard'),
  matrixWho: document.getElementById('adminMatrixWho'),
  matrix: document.getElementById('adminMatrix'),
  save: document.getElementById('adminSavePerms'),
  cancel: document.getElementById('adminCancelPerms'),
  matrixError: document.getElementById('adminMatrixError'),
  // AI Employees
  empRows: document.getElementById('adminEmployeeRows'),
  empError: document.getElementById('adminEmployeesError'),
  empInitBtn: document.getElementById('adminInitEmployees'),
};

const ADMIN_PAGE_LABELS = {
  home: 'Home', inbox: 'Inbox', zara: 'Zara Gen AI', sales: 'Sales Agent',
  apps: 'Apps', store: 'Store', command: 'Command Centre', settings: 'Settings', admin: 'Admin',
  health: 'Sales Health',
};

function adminShowError(el, msg) {
  if (!el) return;
  el.textContent = msg || '';
  el.hidden = !msg;
}

function adminFmtDate(ts) {
  const n = Number(ts) || 0;
  if (!n) return '—';
  try {
    return new Date(n).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch { return '—'; }
}

/** Role badge — text + colour, never colour alone (contrast + a11y). */
function adminRoleBadge(role) {
  const span = document.createElement('span');
  span.className = `admin-role-badge role-${role || 'employee'}`;
  span.textContent = role || 'employee';
  return span;
}

/** Load catalogue + user list, then render. Called every time Admin opens. */
async function adminLoad() {
  try {
    const [cat, list, employees] = await Promise.all([
      adminPages(), adminListUsers(), employeesList()
    ]);
    adminState.pages = Array.isArray(cat.pages) ? cat.pages : [];
    adminState.roles = Array.isArray(cat.roles) ? cat.roles : [];
    adminState.assignable = Array.isArray(cat.assignable) ? cat.assignable : [];
    adminState.users = Array.isArray(list.users) ? list.users : [];
    adminState.employees = Array.isArray(employees.employees) ? employees.employees : [];
  } catch (err) {
    if (adminEls.rows) {
      adminEls.rows.innerHTML = '';
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'admin-note';
      td.textContent = err && err.status === 403
        ? 'You do not have permission to manage users.'
        : (err && err.message) || 'Could not load users.';
      tr.appendChild(td);
      adminEls.rows.appendChild(tr);
    }
    return;
  }
  adminFillRoleSelect();
  adminRenderUsers();
  adminRenderAiEmployees();
}

/** Only roles the actor can actually assign appear in the dropdown. */
function adminFillRoleSelect() {
  const sel = adminEls.role;
  if (!sel) return;
  sel.innerHTML = '';
  const allowed = adminState.assignable.length
    ? adminState.assignable
    : ['employee'];
  for (const id of allowed) {
    const def = adminState.roles.find((r) => r.id === id);
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = (def && def.label) || id;
    if (id === 'employee') opt.selected = true;
    sel.appendChild(opt);
  }
}

function adminRenderUsers() {
  const body = adminEls.rows;
  if (!body) return;
  body.innerHTML = '';
  const meId = (authState.user && authState.user.id) || '';

  if (!adminState.users.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'admin-note';
    td.textContent = 'No users yet.';
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }

  for (const u of adminState.users) {
    const tr = document.createElement('tr');
    if (u.id === meId) tr.classList.add('is-self');

    const tdName = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = u.name || '—';
    tdName.appendChild(strong);
    if (u.id === meId) {
      const you = document.createElement('small');
      you.className = 'admin-you';
      you.textContent = 'You';
      tdName.appendChild(you);
    }

    const tdEmail = document.createElement('td');
    tdEmail.className = 'admin-email';
    tdEmail.textContent = u.email || '—';

    const tdRole = document.createElement('td');
    // Role change: a select limited to assignable roles (server re-validates).
    const roleSel = document.createElement('select');
    roleSel.className = 'admin-role-select';
    roleSel.setAttribute('aria-label', `Role for ${u.name || u.email}`);
    const allowed = adminState.assignable.length ? adminState.assignable : ['employee'];
    const options = [...new Set([...allowed, u.role || 'employee'])];
    for (const id of options) {
      const def = adminState.roles.find((r) => r.id === id);
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = (def && def.label) || id;
      if (id === (u.role || 'employee')) opt.selected = true;
      roleSel.appendChild(opt);
    }
    roleSel.addEventListener('change', () => adminChangeRole(u, roleSel.value, roleSel));
    tdRole.appendChild(roleSel);

    // Reports to: the person's team lead / manager. The Executive Agent tells
    // this person when someone on their team misses a daily check-in.
    const tdLead = document.createElement('td');
    const leadSel = document.createElement('select');
    leadSel.className = 'admin-role-select';
    leadSel.setAttribute('aria-label', `${u.name || u.email} reports to`);
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'Nobody';
    leadSel.appendChild(none);
    for (const other of adminState.users) {
      if (other.id === u.id) continue;
      const opt = document.createElement('option');
      opt.value = other.id;
      opt.textContent = other.name || other.email;
      if (other.id === u.managerId) opt.selected = true;
      leadSel.appendChild(opt);
    }
    leadSel.addEventListener('change', () => adminChangeLead(u, leadSel.value, leadSel));
    tdLead.appendChild(leadSel);

    const tdCreated = document.createElement('td');
    tdCreated.className = 'admin-created';
    tdCreated.textContent = adminFmtDate(u.createdAt);

    const tdActions = document.createElement('td');
    tdActions.className = 'admin-actions';

    const permBtn = document.createElement('button');
    permBtn.type = 'button';
    permBtn.className = 'admin-mini';
    permBtn.textContent = 'Access';
    permBtn.setAttribute('aria-label', `Edit page access for ${u.name || u.email}`);
    permBtn.addEventListener('click', () => adminOpenMatrix(u));
    tdActions.appendChild(permBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'admin-mini danger';
    delBtn.textContent = 'Delete';
    delBtn.setAttribute('aria-label', `Delete ${u.name || u.email}`);
    if (u.id === meId) {
      delBtn.disabled = true;
      delBtn.title = 'You cannot delete your own account.';
    }
    delBtn.addEventListener('click', () => adminDeleteUserFlow(u));
    tdActions.appendChild(delBtn);

    tr.append(tdName, tdEmail, tdRole, tdLead, tdCreated, tdActions);
    body.appendChild(tr);
  }
}

async function adminChangeLead(user, managerId, sel) {
  const prev = user.managerId || '';
  if (managerId === prev) return;
  try {
    const res = await adminUpdateUser(user.id, { managerId: managerId || null });
    user.managerId = (res.user && res.user.managerId) || null;
    const lead = adminState.users.find((x) => x.id === user.managerId);
    toast(lead ? `${user.name || user.email} now reports to ${lead.name || lead.email}` : `${user.name || user.email} reports to nobody`, 'info');
  } catch (err) {
    sel.value = prev;
    toast((err && err.message) || 'Could not update who they report to', 'error');
  }
}

async function adminChangeRole(user, role, sel) {
  const prev = user.role || 'employee';
  if (role === prev) return;
  try {
    const res = await adminUpdateUser(user.id, { role });
    user.role = (res.user && res.user.role) || role;
    user.pages = (res.user && res.user.pages) || user.pages;
    toast(`Role updated — ${user.name || user.email} is now ${role}`, 'info');
    // If an admin demoted themselves, re-gate the nav immediately.
    if (authState.user && user.id === authState.user.id) applyAuthUser(res.user);
  } catch (err) {
    sel.value = prev;
    toast((err && err.message) || 'Could not update role', 'error');
  }
}

async function adminDeleteUserFlow(user) {
  const confirmed = await showAppConfirm({
    title: `Delete ${user.name || user.email}?`,
    detail: 'This removes the account and its sign-in access. Conversations they already sent stay in other people’s inboxes.',
    okLabel: 'Delete user',
    cancelLabel: 'Cancel',
  });
  if (!confirmed) return;
  try {
    await adminDeleteUser(user.id);
    toast(`Deleted ${user.name || user.email}`, 'info');
    await adminLoad();
  } catch (err) {
    toast((err && err.message) || 'Could not delete user', 'error');
  }
}

/* ---- Permission matrix (Allow / Deny / Default per page) ---- */

function adminOpenMatrix(user) {
  if (!adminEls.matrixCard) return;
  adminState.matrixUserId = user.id;
  // Draft starts from the raw overrides; absence = role default.
  adminState.draft = { ...(user.permissions || {}) };
  if (adminEls.matrixWho) {
    adminEls.matrixWho.textContent = `— ${user.name || user.email}`;
  }
  adminShowError(adminEls.matrixError, '');
  adminRenderMatrix(user);
  adminEls.matrixCard.hidden = false;
  const smooth = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  adminEls.matrixCard.scrollIntoView({ block: 'nearest', behavior: smooth });
}

function adminRenderMatrix(user) {
  const wrap = adminEls.matrix;
  if (!wrap) return;
  wrap.innerHTML = '';
  const role = user.role || 'employee';
  const roleDef = adminState.roles.find((r) => r.id === role);
  const defaults = (roleDef && roleDef.defaults) || [];

  for (const page of adminState.pages) {
    const locked = page === 'admin'; // never grantable by override
    const row = document.createElement('div');
    row.className = 'admin-matrix-row' + (locked ? ' locked' : '');

    const label = document.createElement('span');
    label.className = 'admin-matrix-label';
    label.textContent = ADMIN_PAGE_LABELS[page] || page;

    const state_ = page in adminState.draft
      ? (adminState.draft[page] ? 'allow' : 'deny')
      : 'default';
    const effective = state_ === 'default' ? defaults.includes(page) : state_ === 'allow';

    const seg = document.createElement('div');
    seg.className = 'seg-group admin-matrix-seg';
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', `${ADMIN_PAGE_LABELS[page] || page} access`);

    for (const [value, text] of [['default', 'Default'], ['allow', 'Allow'], ['deny', 'Deny']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.value = value;
      b.textContent = text;
      b.classList.toggle('active', state_ === value);
      b.setAttribute('aria-checked', String(state_ === value));
      b.setAttribute('role', 'radio');
      if (locked) b.disabled = true;
      b.addEventListener('click', () => {
        if (locked) return;
        if (value === 'default') delete adminState.draft[page];
        else adminState.draft[page] = value === 'allow';
        adminRenderMatrix(user);
      });
      seg.appendChild(b);
    }

    const eff = document.createElement('span');
    eff.className = 'admin-matrix-eff ' + (effective ? 'on' : 'off');
    eff.textContent = effective ? 'On' : 'Off';
    eff.title = locked
      ? 'Admin page is limited to admin and founder roles.'
      : `Currently ${effective ? 'allowed' : 'blocked'} for this user`;

    row.append(label, seg, eff);
    wrap.appendChild(row);
  }
}

async function adminSavePerms() {
  const user = adminState.users.find((u) => u.id === adminState.matrixUserId);
  if (!user) return;
  adminShowError(adminEls.matrixError, '');
  if (adminEls.save) adminEls.save.disabled = true;
  try {
    const res = await adminSetPermissions(user.id, adminState.draft);
    user.permissions = res.permissions || {};
    user.pages = res.pages || user.pages;
    if (authState.user && user.id === authState.user.id) applyAuthUser(res.user);
    toast('Page access saved', 'info');
    adminOpenMatrix(user); // re-render against the saved state
  } catch (err) {
    adminShowError(adminEls.matrixError, (err && err.message) || 'Could not save access.');
  } finally {
    if (adminEls.save) adminEls.save.disabled = false;
  }
}

function adminCloseMatrix() {
  if (adminEls.matrixCard) adminEls.matrixCard.hidden = true;
  adminState.matrixUserId = null;
  adminState.draft = {};
}

/* ---- AI Employees ---- */

function adminRenderAiEmployees() {
  const body = adminEls.empRows;
  if (!body) return;
  body.innerHTML = '';
  const employees = adminState.employees || [];

  if (!employees.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'admin-note';
    td.textContent = 'No AI employees initialized yet. Click "Initialize AI Employees" to create them.';
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }

  for (const e of employees) {
    const tr = document.createElement('tr');
    const tdCode = document.createElement('td'); tdCode.textContent = e.employee_code || '—';
    const tdName = document.createElement('td'); tdName.textContent = e.name || '—';
    const tdDesignation = document.createElement('td'); tdDesignation.textContent = e.designation || '—';
    const tdStatus = document.createElement('td');
    const spanStatus = document.createElement('span');
    spanStatus.className = 'admin-status-badge ' + (e.status === 'active' ? 'active' : 'inactive');
    spanStatus.textContent = (e.status || 'unknown').toUpperCase();
    tdStatus.appendChild(spanStatus);
    const tdCreated = document.createElement('td'); tdCreated.textContent = adminFmtDate(e.created_at);
    const tdActions = document.createElement('td');
    const btn = document.createElement('button');
    btn.className = 'admin-icon-btn';
    btn.type = 'button';
    btn.title = 'View profile';
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/></svg>';
    tdActions.appendChild(btn);
    tr.append(tdCode, tdName, tdDesignation, tdStatus, tdCreated, tdActions);
    body.appendChild(tr);
  }
}

async function adminInitAiEmployees() {
  if (!adminEls.empInitBtn) return;
  adminEls.empInitBtn.disabled = true;
  adminShowError(adminEls.empError, '');
  try {
    const codes = ['AI-CHIEF-001', 'AI-CUSTOMER-001', 'AI-EXEC-001'];
    const res = await employeesInitialize(codes);
    if (res.results) {
      for (const r of res.results) {
        if (r.created) toast(`Created ${r.employee?.name || r.code}`, 'success');
        else if (r.reason === 'already_exists') { /* skip */ }
        else toast(r.reason, 'warning');
      }
    }
    await adminLoad();
  } catch (err) {
    adminShowError(adminEls.empError, (err && err.message) || 'Could not initialize employees.');
  } finally {
    if (adminEls.empInitBtn) adminEls.empInitBtn.disabled = false;
  }
}

adminEls.empInitBtn?.addEventListener('click', adminInitAiEmployees);

/** Create-user submit. */
adminEls.form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  adminShowError(adminEls.error, '');
  const name = (adminEls.name && adminEls.name.value || '').trim();
  const email = (adminEls.email && adminEls.email.value || '').trim();
  const password = adminEls.password && adminEls.password.value || '';
  const role = adminEls.role && adminEls.role.value || 'employee';

  if (!name) return adminShowError(adminEls.error, 'Please enter a name.');
  if (!email) return adminShowError(adminEls.error, 'Please enter an email address.');
  if (password.length < 6) return adminShowError(adminEls.error, 'Password must be at least 6 characters.');

  if (adminEls.submit) adminEls.submit.disabled = true;
  try {
    const res = await adminCreateUser({ name, email, password, role });
    toast(`Created ${res.user && res.user.name ? res.user.name : email}`, 'info');
    adminEls.form.reset();
    adminFillRoleSelect();
    await adminLoad();
  } catch (err) {
    adminShowError(adminEls.error, (err && err.message) || 'Could not create user.');
  } finally {
    if (adminEls.submit) adminEls.submit.disabled = false;
  }
});

adminEls.refresh?.addEventListener('click', () => adminLoad());
adminEls.save?.addEventListener('click', adminSavePerms);
adminEls.cancel?.addEventListener('click', adminCloseMatrix);

/** Called from setView('admin'). */
function adminOpen() {
  adminCloseMatrix();
  adminLoad();
}

/* ---- AI Employee Profile Modal ---- */

function adminOpenEmployeeProfile(employee) {
  // Reuse matrix card for employee profile view
  if (!adminEls.matrixCard) return;
  adminEls.matrixWho.textContent = `— ${employee.name || employee.employee_code}`;
  adminEls.matrixCard.hidden = false;
  // For now, just show basic info in matrix area
  adminEls.matrix.innerHTML = '';
  const info = document.createElement('div');
  info.style.padding = '12px';
  info.innerHTML = `
    <div style="display: grid; gap: 8px; font-size: 13px;">
      <div><strong>Code:</strong> ${employee.employee_code}</div>
      <div><strong>Name:</strong> ${employee.name}</div>
      <div><strong>Designation:</strong> ${employee.designation}</div>
      <div><strong>Type:</strong> ${employee.employee_type}</div>
      <div><strong>Status:</strong> <span class="admin-status-badge ${employee.status === 'active' ? 'active' : 'inactive'}">${employee.status}</span></div>
      ${employee.description ? `<div><strong>Role:</strong> ${employee.description}</div>` : ''}
    </div>
  `;
  adminEls.matrix.appendChild(info);
  adminEls.save.hidden = true;
  adminEls.cancel.textContent = 'Close';
}

function adminCloseEmployeeProfile() {
  if (adminEls.matrixCard) adminEls.matrixCard.hidden = true;
  adminEls.save.hidden = false;
}

/* ==========================================================================
   NAV GATING — hide pages the signed-in user may not open ==================
   The server enforces this too (requirePage on the data APIs + role-gated
   admin routes); this only keeps the sidebar honest.
   ========================================================================== */
const NAV_PAGE_EL = {
  home: () => els.navHome,
  inbox: () => els.navInbox,
  zara: () => els.navZara,
  sales: () => els.agentSales,
  apps: () => els.navApps,
  store: () => els.navStore,
  command: () => els.navCommand,
  settings: () => els.navSettings,
  admin: () => els.navAdmin,
  tasks: () => els.navTasks,
  chief: () => els.navChief,
  executive: () => els.navExecutive,
  automations: () => els.navAutomations,
  customer: () => els.navCustomer,
  research: () => els.navResearch,
  sdr: () => els.navSdr,
  data: () => els.navData,
  meetings: () => els.navMeetings,
  controls: () => els.navControls,
  deck: () => els.navDeck,
  health: () => els.navHealth,
};

function applyNavGating() {
  const pages = (authState.user && authState.user.pages) || null;
  for (const [page, get] of Object.entries(NAV_PAGE_EL)) {
    if (!get) continue;
    const el = get();
    if (!el) continue;
    if (page === 'admin') {
      // Admin nav is opt-in: hidden unless the resolved map grants it.
      el.hidden = !(pages && pages.admin);
      continue;
    }
    // No map (signed out / old session shape) → keep everything visible.
    el.hidden = pages ? !pages[page] : false;
  }
  // The voice assistant talks to the Sales Agent.
  const voice = document.getElementById('topVoice');
  if (voice) voice.hidden = !!pages && pages.sales === false;
  refreshMenu();

  if (typeof homeView !== 'undefined' && homeView) homeView.refresh();

  // Customers tab in the Inbox follows the Customer page permission.
  if (typeof customersView !== 'undefined' && customersView) {
    const canCustomers = !!(authState.user && pages && pages.customer);
    customersView.setAllowed(canCustomers);
    if (!canCustomers && chatState.mode === 'customers') setInboxMode('direct');
  }

  // If the view we're on just became forbidden, fall back to Home.
  if (pages && state.activeView && VIEW_META[state.activeView] && pages[state.activeView] === false) {
    setView('home');
  }
}

/* ---------- Apps marketplace (uses existing /api/integrations) ---------- */
const appsState = { categories: [], apps: [], selectedId: null, query: '', activeCategory: 'all' };

const APP_STATUS_LABEL = {
  connected: 'Connected',
  not_connected: 'Not connected',
  reauth: 'Needs reconnect',
  not_configured: 'Not configured',
  coming_soon: 'Coming soon',
};

async function refreshApps() {
  try {
    const data = await listIntegrations();
    appsState.categories = data.categories || [];
    appsState.apps = data.apps || [];
  } catch { /* keep whatever we had */ }
  renderApps();
}

/* Flat Google Material icons for the Apps page — app id → { icon, color }.
   Falls back to the catalog emoji when an id is not mapped. */
const APP_FLAT_ICONS = {
  gmail:        { icon: 'mail',            color: '#EA4335' },
  gcal:         { icon: 'calendar_month',  color: '#4285F4' },
  gdrive:       { icon: 'folder',          color: '#F9AB00' },
  gdocs:        { icon: 'description',     color: '#1A73E8' },
  gsheets:      { icon: 'table_chart',     color: '#34A853' },
  gmeet:        { icon: 'videocam',        color: '#00AC47' },
  gchat:        { icon: 'chat',            color: '#0F9D58' },
  outlook:      { icon: 'mark_email_read', color: '#0078D4' },
  mscal:        { icon: 'calendar_month',  color: '#28A8EA' },
  teams:        { icon: 'groups',          color: '#6264A7' },
  onedrive:     { icon: 'cloud',           color: '#0364B8' },
  sharepoint:   { icon: 'hub',             color: '#038387' },
  excel:        { icon: 'table_view',      color: '#217346' },
  word:         { icon: 'article',         color: '#2B579A' },
  slack:        { icon: 'forum',           color: '#E01E5A' },
  notion:       { icon: 'web',             color: '#9CA3AF' },
  trello:       { icon: 'dashboard',       color: '#0079BF' },
  asana:        { icon: 'task_alt',        color: '#F06A6A' },
  clickup:      { icon: 'rocket_launch',   color: '#7B68EE' },
  dropbox:      { icon: 'inventory_2',     color: '#0061FF' },
  canva:        { icon: 'palette',         color: '#00C4CC' },
  salesforce:   { icon: 'handshake',       color: '#00A1E0' },
  hubspot:      { icon: 'hub',             color: '#FF7A59' },
  zoho:         { icon: 'apps',            color: '#E42527' },
  sap:          { icon: 'factory',         color: '#008FD3' },
  oracle:       { icon: 'database',        color: '#C74634' },
  dynamics:     { icon: 'analytics',       color: '#742774' },
  'aculyze-lms':    { icon: 'school',      color: '#6d28d9' },
  'aculyze-sales':  { icon: 'work',        color: '#db2777' },
  'aculyze-api':    { icon: 'api',         color: '#0891b2' },
};

function renderApps() {
  const root = document.getElementById('appsContent');
  if (!root) return;
  const q = appsState.query.trim().toLowerCase();
  const apps = appsState.apps.filter((a) => {
    if (!q) return true;
    return `${a.name} ${a.desc || ''} ${a.category || ''}`.toLowerCase().includes(q);
  });

  root.innerHTML = '';

  // Search bar
  const search = document.createElement('div');
  search.className = 'apps-search';
  search.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/></svg>`;
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search integrations';
  searchInput.value = appsState.query;
  searchInput.addEventListener('input', () => {
    appsState.query = searchInput.value;
    renderApps();
    const again = document.querySelector('#appsContent .apps-search input');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  });
  search.appendChild(searchInput);
  root.appendChild(search);

  if (!apps.length) {
    const empty = document.createElement('div');
    empty.className = 'apps-empty';
    empty.textContent = appsState.query ? 'No integrations match your search.' : 'No integrations configured yet.';
    root.appendChild(empty);
    return;
  }

  const labelFor = (id) => (appsState.categories.find((c) => c.id === id) || {}).label || id;

  // Category pills
  const pillBar = document.createElement('div');
  pillBar.className = 'apps-category-pills';
  const allPill = document.createElement('button');
  allPill.type = 'button';
  allPill.className = `apps-category-pill ${appsState.activeCategory === 'all' ? 'active' : ''}`;
  allPill.textContent = 'All Apps';
  allPill.addEventListener('click', () => { appsState.activeCategory = 'all'; renderApps(); });
  pillBar.appendChild(allPill);

  const categoryOrder = ['work', 'productivity', 'creative', 'crm', 'erp', 'aculyze'];
  categoryOrder.forEach((catId) => {
    const cat = appsState.categories.find((c) => c.id === catId);
    if (!cat) return;
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `apps-category-pill ${appsState.activeCategory === catId ? 'active' : ''}`;
    pill.textContent = cat.label;
    pill.addEventListener('click', () => { appsState.activeCategory = catId; renderApps(); });
    pillBar.appendChild(pill);
  });
  root.appendChild(pillBar);

  // Filter apps by active category
  let filteredApps = apps;
  if (appsState.activeCategory && appsState.activeCategory !== 'all') {
    filteredApps = apps.filter((a) => a.category === appsState.activeCategory);
  }

  // Split into featured and non-featured
  const featuredApps = filteredApps.filter((a) => a.featured);
  const otherApps = filteredApps.filter((a) => !a.featured);

  // Section header helper
  const sectionHeader = (title, sub) => {
    const h = document.createElement('div');
    h.className = 'apps-section-header';
    h.innerHTML = `<div><div class="apps-section-title">${title}</div><div class="apps-section-sub">${sub}</div></div>`;
    return h;
  };

  // Build app card
  const buildCard = (a) => {
    const card = document.createElement('a');
    card.className = 'app-card ac-app-card-link';
    card.href = '#';
    card.addEventListener('click', (e) => { e.preventDefault(); openAppDrawer(a.id); });

    const statusText = APP_STATUS_LABEL[a.status] || a.status || 'Available';
    const statusClass = a.status === 'connected' ? 'connected'
      : a.status === 'coming_soon' ? 'coming-soon'
      : 'not-configured';
    const isComingSoon = a.status === 'coming_soon';
    const btnText = a.status === 'connected' ? 'Configure' : isComingSoon ? 'Coming soon' : 'Get';
    const btnDisabled = isComingSoon;

    const flat = APP_FLAT_ICONS[a.id];
    const iconHtml = flat
      ? `<span class="ac-app-ico" aria-hidden="true" style="background:${flat.color}1A"><span class="material-symbols-outlined" style="color:${flat.color}">${flat.icon}</span></span>`
      : `<span class="ac-app-ico" aria-hidden="true">${(a.icon || '•').slice(0, 2)}</span>`;

    card.innerHTML = `
      ${iconHtml}
      <div class="ac-app-name">${a.name}</div>
      <p class="ac-app-desc">${a.desc || ''}</p>
      <div class="ac-app-status-row">
        <span class="ac-app-status ${statusClass}"><span class="ac-app-status-dot"></span>${statusText}</span>
        <span class="ac-btn-details" aria-label="Details for ${a.name}">→</span>
      </div>
      <div class="ac-app-actions">
        <button class="ac-btn-primary" type="button" ${btnDisabled ? 'disabled' : ''}>${btnText}</button>
      </div>
    `;
    return card;
  };

  // Featured section
  if (featuredApps.length) {
    root.appendChild(sectionHeader('Featured Integrations', 'Handpicked for your workspace'));
    const featuredGrid = document.createElement('div');
    featuredGrid.className = 'apps-grid';
    featuredApps.forEach((a) => featuredGrid.appendChild(buildCard(a)));
    root.appendChild(featuredGrid);
  }

  // All apps section (remaining)
  if (otherApps.length) {
    const sectionTitle = appsState.activeCategory && appsState.activeCategory !== 'all'
      ? labelFor(appsState.activeCategory)
      : 'All Integrations';
    const sectionSub = 'Connect and manage your integrations';
    root.appendChild(sectionHeader(sectionTitle, sectionSub));
    const otherGrid = document.createElement('div');
    otherGrid.className = 'apps-grid';
    otherApps.forEach((a) => otherGrid.appendChild(buildCard(a)));
    root.appendChild(otherGrid);
  }
}

async function openAppDrawer(appId) {
  const drawer = document.getElementById('appDrawer');
  const body = document.getElementById('appDrawerBody');
  const title = document.getElementById('appDrawerTitle');
  if (!drawer || !body) return;
  appsState.selectedId = appId;
  if (title) title.textContent = 'Integration';
  body.innerHTML = '<p class="utility-status-line">Loading…</p>';
  drawer.hidden = false;

  let detail = null;
  try {
    detail = await integrationDetail(appId);
  } catch (err) {
    body.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'utility-status-line';
    p.textContent = String(err.message || 'Could not load this integration.');
    body.appendChild(p);
    return;
  }

  const app = (appsState.apps.find((a) => a.id === appId) || detail.app || {});
  if (title) title.textContent = app.name || appId;

  body.innerHTML = '';

  // Header: name + status
  const header = document.createElement('div');
  header.className = 'utility-detail-header';
  const nameEl = document.createElement('h3');
  nameEl.className = 'utility-detail-name';
  nameEl.textContent = detail.name || app.name || appId;
  header.appendChild(nameEl);
  
  // Provider indicator for OAuth apps
  if (detail.provider) {
    const providerEl = document.createElement('span');
    providerEl.className = 'utility-provider';
    providerEl.style.fontSize = '11px';
    providerEl.style.color = 'var(--text-muted)';
    providerEl.textContent = detail.provider === 'google' ? 'Google OAuth 2.0' : detail.provider;
    header.appendChild(providerEl);
  }
  
  const status = document.createElement('span');
  const statusClass = detail.status === 'connected' ? 'connected' 
    : detail.status === 'not_configured' ? 'not-configured'
    : detail.status === 'connecting' ? 'connecting'
    : detail.status === 'disconnected' ? 'not-connected'
    : detail.status === 'error' ? 'error'
    : 'action';
  status.className = `app-status ${statusClass}`;
  const statusText = {
    connected: 'Connected',
    not_configured: 'Not configured',
    connecting: 'Connecting',
    disconnected: 'Not connected',
    error: 'Error',
    reauth: 'Needs re-auth',
    coming_soon: 'Coming soon',
  }[detail.status] || (detail.status || 'Available');
  status.textContent = statusText;
  header.appendChild(status);
  body.appendChild(header);

  // OAuth apps don't need the generic API config fields
  const isOAuthApp = detail.auth === 'oauth' && detail.provider;
  
  // OAuth/Provider info section
  if (isOAuthApp) {
    // Show provider-specific info
    if (detail.provider === 'google') {
      const oauthSection = document.createElement('div');
      oauthSection.className = 'settings-row utility-static';
      oauthSection.innerHTML = `
        <div>
          <strong>Authentication</strong>
          <small>OAuth 2.0 flow via Google</small>
        </div>
        <div class="setting-control">
          <span class="app-status ${detail.status === 'connected' ? 'connected' : 'not-connected'}">${statusText}</span>
        </div>
      `;
      body.appendChild(oauthSection);
      
      // Show connected account if connected
      if (detail.status === 'connected' && detail.account) {
        const accountRow = document.createElement('div');
        accountRow.className = 'settings-row utility-static';
        accountRow.innerHTML = `
          <div>
            <strong>Google Account</strong>
            <small>Authorized for Gmail access</small>
          </div>
          <div class="setting-control">
            <span class="app-status connected">${detail.account}</span>
          </div>
        `;
        body.appendChild(accountRow);
      }
    }
  } else {
    // API key apps - show generic config fields
    const configFields = [
      { label: 'API Name', value: detail.name || app.name || appId },
      { label: 'Base URL', value: detail.baseUrl || 'https://lm.aculyze.in/api/v1' },
      { label: 'API Key', value: detail.hasKey ? '••••••••••••' : 'Not set', masked: true },
    ];
    configFields.forEach((field) => {
      const row = document.createElement('div');
      row.className = 'settings-row utility-static';
      const left = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = field.label;
      const small = document.createElement('small');
      small.textContent = field.masked ? (detail.hasKey ? 'Saved (server-side)' : 'Not configured') : field.value;
      left.appendChild(strong);
      left.appendChild(small);
      const right = document.createElement('div');
      right.className = 'setting-control';
      row.appendChild(left);
      if (field.masked) {
        const badge = document.createElement('span');
        badge.className = 'app-status ' + (detail.hasKey ? 'connected' : 'unavailable');
        badge.textContent = detail.hasKey ? 'Set' : 'Not set';
        right.appendChild(badge);
        row.appendChild(right);
      }
      body.appendChild(row);
    });
  }

  // Permissions (fix [object Object] — render label + granted state)
  if (detail.permissions && detail.permissions.length) {
    const permsLabel = document.createElement('p');
    permsLabel.className = 'utility-status-line';
    permsLabel.textContent = 'Permissions';
    body.appendChild(permsLabel);
    const ul = document.createElement('ul');
    ul.className = 'utility-perm-list';
    detail.permissions.forEach((p) => {
      const li = document.createElement('li');
      li.textContent = p.label || p.id;
      li.classList.toggle('granted', !!p.granted);
      ul.appendChild(li);
    });
    body.appendChild(ul);
  }

  // Last test result
  if (detail.lastTest) {
    const testRow = document.createElement('div');
    testRow.className = 'settings-row utility-static';
    const testLeft = document.createElement('div');
    const testStrong = document.createElement('strong');
    testStrong.textContent = 'Last verify';
    const testSmall = document.createElement('small');
    testSmall.textContent = `${detail.lastTest.label || ''} ${detail.lastTest.ms !== undefined ? `(${detail.lastTest.ms} ms)` : ''}`.trim();
    testLeft.appendChild(testStrong);
    testLeft.appendChild(testSmall);
    const testRight = document.createElement('div');
    testRight.className = 'setting-control';
    const testBadge = document.createElement('span');
    testBadge.className = `app-status ${detail.lastTest.ok ? 'connected' : 'action'}`;
    testBadge.textContent = detail.lastTest.ok ? 'Verified' : (detail.lastTest.label || 'Failed');
    testRight.appendChild(testBadge);
    testRow.appendChild(testLeft);
    testRow.appendChild(testRight);
    body.appendChild(testRow);
  }

  // Action buttons
  const actions = document.createElement('div');
  actions.className = 'utility-actions';

  if (detail.status === 'connected') {
    // OAuth apps with connected account
    if (isOAuthApp && detail.account) {
      // Gmail-specific: Add "Search Emails" button
      if (appId === 'gmail' && detail.granted && detail.granted.includes('READ_EMAIL')) {
        const searchEmails = document.createElement('button');
        searchEmails.type = 'button';
        searchEmails.className = 'utility-primary';
        searchEmails.textContent = 'Search Emails';
        searchEmails.addEventListener('click', () => {
          openAppDrawer(appId);
          // Trigger Gmail search UI
          triggerGmailSearchUI();
        });
        actions.appendChild(searchEmails);
      }

      // Gmail-specific: Add "Draft Email" button
      if (appId === 'gmail' && detail.granted && (detail.granted.includes('CREATE_DRAFT') || detail.granted.includes('SEND_EMAIL'))) {
        const draftEmail = document.createElement('button');
        draftEmail.type = 'button';
        draftEmail.className = 'utility-secondary';
        draftEmail.textContent = 'Draft Email';
        draftEmail.addEventListener('click', () => {
          openDraftEditor();
        });
        actions.appendChild(draftEmail);
      }
    }

    const disconnect = document.createElement('button');
    disconnect.type = 'button';
    disconnect.className = 'utility-secondary';
    disconnect.textContent = 'Disconnect';
    disconnect.addEventListener('click', async () => {
      disconnect.disabled = true;
      try {
        await integrationDisconnect(appId);
        toast('Disconnected');
        closeAppDrawer();
        refreshApps();
      } catch (err) {
        toast(err.message || 'Could not disconnect', 'error');
        disconnect.disabled = false;
      }
    });
    actions.appendChild(disconnect);

    // Show Verify for connected apps
    if (!detail.lastTest) {
      const verify = document.createElement('button');
      verify.type = 'button';
      verify.className = 'utility-primary';
      verify.textContent = 'Verify Connection';
      verify.addEventListener('click', async () => {
        verify.disabled = true;
        verify.textContent = 'Verifying…';
        try {
          const r = await integrationTest(appId);
          const ok = r && r.test && r.test.ok;
          toast(ok ? 'Connection verified' : 'Verification failed', ok ? 'info' : 'error');
          refreshApps();
          openAppDrawer(appId);
        } catch (err) {
          toast(err.message || 'Verification failed', 'error');
        }
        verify.disabled = false;
        verify.textContent = 'Verify Connection';
      });
      actions.appendChild(verify);
    }
  } else if (detail.status === 'not_configured') {
    // Admin Setup Required message for OAuth apps
    if (isOAuthApp && detail.provider) {
      const setupNote = document.createElement('div');
      setupNote.className = 'utility-status-line';
      setupNote.style.fontSize = '12px';
      setupNote.style.color = 'var(--text-muted)';
      setupNote.style.marginBottom = '8px';
      setupNote.textContent = 'Admin setup required: Configure Google OAuth credentials in .env';
      body.insertBefore(setupNote, actions);
      // Still show Connect button, but it will fail with a helpful error
      const connectDisabled = document.createElement('button');
      connectDisabled.type = 'button';
      connectDisabled.className = 'utility-primary';
      connectDisabled.textContent = 'Connect (setup required)';
      connectDisabled.disabled = true;
      connectDisabled.title = 'OAuth credentials not configured in .env';
      actions.appendChild(connectDisabled);
    } else {
      // Non-OAuth apps that are not configured
      const connect = document.createElement('button');
      connect.type = 'button';
      connect.className = 'utility-primary';
      connect.textContent = 'Connect';
      connect.addEventListener('click', () => startIntegrationConnect(appId, connect));
      actions.appendChild(connect);
    }
  } else if (detail.status === 'not_connected' || detail.status === 'disconnected') {
    // OAuth is configured but no account connected - show Connect
    const connect = document.createElement('button');
    connect.type = 'button';
    connect.className = 'utility-primary';
    connect.textContent = 'Connect';
    connect.addEventListener('click', () => startIntegrationConnect(appId, connect));
    actions.appendChild(connect);
  } else if (detail.status !== 'coming_soon' && detail.status !== 'error') {
    const connect = document.createElement('button');
    connect.type = 'button';
    connect.className = 'utility-primary';
    connect.textContent = 'Connect';
    connect.addEventListener('click', () => startIntegrationConnect(appId, connect));
    actions.appendChild(connect);
  } else if (detail.status === 'error') {
    const errorNote = document.createElement('div');
    errorNote.className = 'utility-status-line';
    errorNote.style.fontSize = '12px';
    errorNote.style.color = 'var(--error, #ef4444)';
    errorNote.textContent = 'Connection error. Please reconnect.';
    body.insertBefore(errorNote, actions);
  }
  body.appendChild(actions);

  const note = document.createElement('p');
  note.className = 'utility-status-line';
  if (isOAuthApp) {
    note.textContent = 'OAuth 2.0 tokens are stored server-side and encrypted.';
  } else {
    note.textContent = 'API keys are stored server-side and never shown here.';
  }
  body.appendChild(note);
}

/**
 * Connect an app. OAuth apps (Google, Microsoft, Canva) answer with an
 * authorizationUrl: send the browser there; the provider redirects back to
 * /?app=<id>&status=connected|denied|error, handled by consumeAppRedirect().
 * API-key apps connect immediately.
 */
async function startIntegrationConnect(appId, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Connecting…'; }
  try {
    const r = await integrationConnect(appId, {});
    if (r && r.authorizationUrl) {
      window.location.href = r.authorizationUrl;
      return;
    }
    toast('Connected');
    closeAppDrawer();
    refreshApps();
  } catch (err) {
    toast(err.message || 'Could not connect', 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Connect'; }
  }
}

function closeAppDrawer() {
  const drawer = document.getElementById('appDrawer');
  if (drawer) drawer.hidden = true;
  appsState.selectedId = null;
}
document.getElementById('appDrawerClose')?.addEventListener('click', closeAppDrawer);

/* ---------- Gmail UI helpers ---------- */

/** Show Gmail search interface in the app drawer */
async function triggerGmailSearchUI() {
  const drawer = document.getElementById('appDrawer');
  const body = document.getElementById('appDrawerBody');
  if (!drawer || !body) return;

  // Build Gmail search UI
  body.innerHTML = '';

  const searchTitle = document.createElement('h3');
  searchTitle.className = 'utility-detail-name';
  searchTitle.textContent = 'Gmail Search';
  body.appendChild(searchTitle);

  const searchForm = document.createElement('div');
  searchForm.className = 'utility-form';
  searchForm.innerHTML = `
    <div class="settings-row">
      <div><strong>Search query</strong><small>Enter search terms (e.g., "from:barathi@ in:inbox")</small></div>
      <input type="search" id="gmailSearchInput" placeholder="Search emails..." style="width: 200px">
    </div>
    <div class="settings-row">
      <div><strong>Maximum results</strong></div>
      <input type="number" id="gmailMaxResults" value="10" min="1" max="50" style="width: 60px">
    </div>
  `;
  body.appendChild(searchForm);

  const searchBtn = document.createElement('button');
  searchBtn.type = 'button';
  searchBtn.className = 'utility-primary';
  searchBtn.textContent = 'Search';
  body.appendChild(searchBtn);

  const resultsDiv = document.createElement('div');
  resultsDiv.id = 'gmailResults';
  resultsDiv.className = 'gmail-results';
  body.appendChild(resultsDiv);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'utility-secondary';
  closeBtn.textContent = 'Close';
  closeBtn.style.marginTop = '10px';
  closeBtn.addEventListener('click', () => {
    refreshApps();
    openAppDrawer('gmail');
  });
  body.appendChild(closeBtn);

  // Search button handler
  searchBtn.addEventListener('click', async () => {
    const q = document.getElementById('gmailSearchInput')?.value?.trim();
    const max = Number(document.getElementById('gmailMaxResults')?.value || 10);
    if (!q) return toast('Please enter a search query', 'info');

    searchBtn.disabled = true;
    searchBtn.textContent = 'Searching…';
    resultsDiv.innerHTML = '<p class="utility-status-line">Searching Gmail…</p>';

    try {
      // Use the integrations API to search
      const result = await executeIntegration({
        tool: 'gmail.search',
        args: { q, max }
      });

      if (result.ok && result.sources && result.sources.length) {
        const items = result.sources[0].items || [];
        if (items.length) {
          resultsDiv.innerHTML = `
            <p class="utility-status-line">Found ${items.length} email(s)</p>
            <ul class="utility-perm-list">
              ${items.map(item => `
                <li style="margin-bottom: 8px; padding: 8px; border: 1px solid var(--border); border-radius: 6px;">
                  <strong>${item.title || '(no subject)'}</strong>
                  <div style="font-size: 11px; color: var(--text-muted); margin-top: 4px;">
                    ${item.meta || ''}
                  </div>
                  <button class="ac-btn-details" style="margin-top: 6px;" onclick="openEmailDetail('${item.title || ''}', '${encodeURIComponent(JSON.stringify(item).replace(/"/g, '\\"'))}')">
                    Read
                  </button>
                </li>
              `).join('')}
            </ul>
          `;
        } else {
          resultsDiv.innerHTML = '<p class="utility-status-line">No emails found matching your search.</p>';
        }
      } else {
        resultsDiv.innerHTML = `<p class="utility-status-line">Search failed: ${result.detail || result.error || 'unknown error'}</p>`;
      }
    } catch (err) {
      resultsDiv.innerHTML = `<p class="utility-status-line">Error: ${err.message || 'Search failed'}</p>`;
    }

    searchBtn.disabled = false;
    searchBtn.textContent = 'Search';
  });
}

/** Open draft editor modal */
function openDraftEditor() {
  // Create or reuse draft modal
  let modal = document.getElementById('draftModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'draftModal';
    modal.className = 'utility-overlay';
    modal.innerHTML = `
      <section class="utility-dialog" role="dialog" aria-modal="true" aria-labelledby="draftTitle">
        <header>
          <div><small>Aculyze AI Studio</small><h2 id="draftTitle">Draft Email</h2></div>
          <button class="icon-btn ghost" id="draftClose" type="button" aria-label="Close">×</button>
        </header>
        <div class="utility-content" id="draftContent">
          <div class="settings-row">
            <div><strong>To</strong></div>
            <input type="email" id="draftTo" placeholder="recipient@example.com" style="width: 200px;">
          </div>
          <div class="settings-row">
            <div><strong>Subject</strong></div>
            <input type="text" id="draftSubject" placeholder="Subject" style="width: 200px;">
          </div>
          <div class="settings-row">
            <div><strong>Message</strong></div>
            <textarea id="draftBody" rows="5" placeholder="Your message..." style="width: 100%;"></textarea>
          </div>
          <div class="utility-actions" style="flex-direction: row; gap: 8px; margin-top: 10px;">
            <button class="utility-secondary" id="draftCancel">Cancel</button>
            <button class="utility-primary" id="draftSend">Send</button>
          </div>
          <div id="draftStatus" style="margin-top: 8px; font-size: 12px;"></div>
        </div>
      </section>
    `;
    document.body.appendChild(modal);

    modal.querySelector('#draftClose').addEventListener('click', () => {
      modal.hidden = true;
    });
    modal.querySelector('#draftCancel').addEventListener('click', () => {
      modal.hidden = true;
    });
  }

  // Reset form
  modal.querySelector('#draftTo').value = '';
  modal.querySelector('#draftSubject').value = 'Message from Zara';
  modal.querySelector('#draftBody').value = '';
  modal.querySelector('#draftStatus').textContent = '';
  modal.hidden = false;

  const sendBtn = modal.querySelector('#draftSend');
  sendBtn.disabled = true;
  sendBtn.textContent = 'Send';

  const toInput = modal.querySelector('#draftTo');
  const subjectInput = modal.querySelector('#draftSubject');
  const bodyInput = modal.querySelector('#draftBody');
  const statusDiv = modal.querySelector('#draftStatus');

  // Enable button when form is valid
  const updateState = () => {
    const valid = toInput.value.trim() && bodyInput.value.trim();
    sendBtn.disabled = !valid;
  };

  toInput.addEventListener('input', updateState);
  subjectInput.addEventListener('input', updateState);
  bodyInput.addEventListener('input', updateState);

  sendBtn.addEventListener('click', async () => {
    const to = toInput.value.trim();
    const subject = subjectInput.value.trim();
    const body = bodyInput.value.trim();

    if (!isValidEmail(to)) {
      statusDiv.textContent = 'Please enter a valid email address.';
      return;
    }

    sendBtn.disabled = true;
    sendBtn.textContent = 'Sending…';
    statusDiv.textContent = '';

    try {
      const result = await executeIntegration({
        tool: 'gmail.send_message',
        args: { to, subject, body },
        confirm: true // Requires user confirmation
      });

      if (result.ok) {
        statusDiv.textContent = '✓ Email sent successfully!';
        statusDiv.style.color = 'var(--accent)';
        setTimeout(() => {
          modal.hidden = true;
          refreshApps();
        }, 1500);
      } else {
        statusDiv.textContent = result.error || 'Failed to send email.';
        statusDiv.style.color = 'var(--error, #ef4444)';
      }
    } catch (err) {
      statusDiv.textContent = err.message || 'Failed to send email.';
      statusDiv.style.color = 'var(--error, #ef4444)';
    }

    sendBtn.disabled = false;
    sendBtn.textContent = 'Send';
  });
}

/** Validate email format */
function isValidEmail(address) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(String(address || '').trim());
}

/* ---------- New chat button (right panel) — dispatches by active agent ---------- */
document.getElementById('copilotNewChat')?.addEventListener('click', () => {
  showNewChat();
});

/* ---------- Inbox composer event listeners ---------- */
els.inboxSend?.addEventListener('click', sendInboxMessage);

/* ---------- Direct / Channels tabs + channel actions ---------- */
document.getElementById('inboxTabDirect')?.addEventListener('click', () => setInboxMode('direct'));
document.getElementById('inboxTabChannels')?.addEventListener('click', () => setInboxMode('channels'));
document.getElementById('inboxTabCustomers')?.addEventListener('click', () => setInboxMode('customers'));

document.getElementById('inboxLeaveChannel')?.addEventListener('click', async () => {
  const id = chatState.selectedChannelId;
  if (!id) return;
  const ch = chatState.channels.find((c) => c.id === id);
  try {
    const data = await chatLeaveChannel(id);
    const wasDeleted = data && data.channel && data.channel.deleted;
    toast(wasDeleted ? `Deleted #${ch ? ch.name : 'channel'}` : `Left #${ch ? ch.name : 'channel'}`, 'info');
    closeChannelDetail();
    await refreshChannels();
    renderInboxList();
  } catch (err) {
    toast(err?.message || 'Could not leave channel', 'error');
  }
});

// Inline "New channel" form (shown only while the Channels tab is active).
wireChannelComposer();

// ---------- Member picker panel (roster + invite + AI find) ----------
document.getElementById('inboxMembersBtn')?.addEventListener('click', () => {
  if (chatState.membersOpen) closeMembersPanel();
  else openMembersPanel();
});
document.getElementById('chatMembersClose')?.addEventListener('click', closeMembersPanel);

let memberSearchTimer = null;
document.getElementById('chatMemberSearch')?.addEventListener('input', (e) => {
  // Local filter as you type (debounced); Enter / ✨ AI runs the smart search.
  if (memberSearchTimer) clearTimeout(memberSearchTimer);
  const q = e.target.value.trim();
  memberSearchTimer = setTimeout(() => {
    hideFindAnswer();
    renderMemberResults(q);
  }, 160);
});
document.getElementById('chatMemberSearch')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); runAiFind(); }
});
document.getElementById('chatMemberAiFind')?.addEventListener('click', runAiFind);

// Apply the initial (direct) mode visibility once at boot.
applyInboxModeDom();

els.inboxAi?.addEventListener('click', async (e) => {
  e.preventDefault();
  if (!authState.user) {
    toast('Sign in to use AI drafting', 'info');
    return;
  }
  if (!els.inboxInput?.value?.trim()) {
    if (els.inboxMessages) {
      const lastMsg = els.inboxMessages.lastElementChild;
      const lastContent = lastMsg?.querySelector('.msg-content')?.textContent;
      if (lastContent) els.inboxInput.value = `Respond to: ${lastContent.slice(0, 100)}...`;
    }
  }
  await draftInboxWithAi();
});
els.inboxInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendInboxMessage();
  }
  autoGrowTextarea();
});
els.inboxInput?.addEventListener('input', () => {
  autoGrowTextarea();
  updateSendEnabled();
  // Live "is typing…" heartbeat (throttled inside) while composing in a channel.
  if (chatState.mode === 'channels' && chatState.selectedChannelId) sendTyping(true);
});

/* ==========================================================================
   SETTINGS OVERLAY (ported from app.js) ================================== */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const settingsClose = $('#settingsClose');
const settingsBack = $('#settingsBack');

function openSettings(page) {
  setView('settings');
  syncSettingsForm();
  refreshSalesPluginStatus();
  refreshAccountProvider();
  const target = page || 'account';
  showSettingsPage(target);
}
function closeSettings() {
  setView('home');
}
function showSettingsPage(page) {
  if (page === 'memory' && typeof memorySettingsView !== 'undefined' && memorySettingsView) memorySettingsView.load();
  $$('.spanel').forEach((s) => s.classList.toggle('active', s.dataset.page === page));
  $$('.snav-item').forEach((b) => {
    const p = b.dataset.page;
    const active = p === page
      || (page === 'provider-detail' && p === 'models')
      || (page === 'sales-detail' && p === 'apps')
      || (page === 'app-detail' && p === 'apps');
    b.classList.toggle('active', active);
  });
  document.getElementById('settingsPage')?.dataset.page?.toString();
  document.getElementById('settingsPage')?.setAttribute('data-page', page);
  document.getElementById('settingsPage')?.setAttribute('data-view', page === 'account' ? 'list' : 'detail');
  const content = document.querySelector('.settings-content');
  if (content) content.scrollTop = 0;
}

function syncSettingsForm() {
  const providerName = state.prefs.providerName || 'lmstudio';
  $('#setProvider').value = providerName === 'lmstudio' ? 'LM Studio' : providerName;
  const sel = $('#setModel');
  sel.innerHTML = '';
  if (state.prefs.availableModels && state.prefs.availableModels.length > 0) {
    for (const m of state.prefs.availableModels) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.name || m.id;
      sel.appendChild(o);
    }
    sel.value = state.prefs.model || state.prefs.availableModels[0].id;
  } else {
    const o = document.createElement('option');
    o.textContent = state.prefs.model || 'No models available';
    o.value = state.prefs.model || '';
    sel.appendChild(o);
  }
  $('#setTemp').value = state.prefs.temperature || 0.7;
  $('#setMaxTokens').value = state.prefs.maxTokens || 2048;
  const setSwitch = (id, on) => {
    const wrap = document.getElementById(id);
    if (!wrap) return;
    const input = wrap.tagName === 'LABEL' ? wrap.querySelector('input') : wrap;
    if (input) input.checked = !!on;
    wrap.setAttribute('aria-checked', on ? 'true' : 'false');
  };
  $$('#themeGroup button').forEach((b) => {
    b.classList.toggle('active', b.value === state.prefs.theme);
  });
  setSwitch('setCompact', state.prefs.compact);
  setSwitch('setAnimations', state.prefs.animations !== false);
  setSwitch('setVoiceReplies', !!state.prefs.voiceReplies);
  setSwitch('setWebResearch', !!state.prefs.webResearch);
}

async function refreshSalesPluginStatus({ fillFields = true } = {}) {
  const line = $('#salesStatusLine');
  line.textContent = 'Checking…';
  try {
    const s = await salesStatus();
    if (fillFields) {
      $('#setSalesProvider').value = s.providerName || '';
      $('#setSalesUrl').value = s.baseUrl || '';
      $('#setSalesKey').value = '';
      $('#setSalesKey').placeholder = s.hasKey ? '•••••••• (saved — leave blank to keep)' : 'Paste your API key';
      $('#setSalesUse').checked = !!s.inUse;
    }
    if (!s.connected) {
      line.textContent = 'Not connected';
      setSalesCard('down', '○ Not connected', '');
    } else if (s.lastTest && s.lastTest.ok) {
      line.textContent = `Connected to ${s.providerName} ✓ (tested ${s.lastTest.status}, ${s.lastTest.ms} ms)${s.inUse ? ' · in use' : ' · paused'}`;
      setSalesCard('ok', '● Connected', s.inUse ? 'In use' : 'Paused');
    } else if (s.lastTest && !s.lastTest.ok) {
      line.textContent = `Saved for ${s.providerName} — last test failed${s.lastTest.error ? `: ${s.lastTest.error}` : s.lastTest.status ? ` (HTTP ${s.lastTest.status})` : ''}${s.inUse ? ' · in use' : ''}`;
      setSalesCard('down', '⚠ Last test failed', '');
    } else {
      line.textContent = `Connected to ${s.providerName}${s.inUse ? ' · in use' : ' · paused'}`;
      setSalesCard('ok', '● Connected', s.inUse ? 'In use' : 'Paused');
    }
    return s;
  } catch {
    line.textContent = 'Server unreachable';
    setSalesCard('err', '⚠ Server unreachable', '');
    return null;
  }
}

function setSalesCard(kind, text, sync) {
  const card = $('#salesCardStatus');
  if (!card) return;
  card.textContent = text;
  card.classList.remove('ok', 'down', 'err');
  card.classList.add(kind);
  const syncEl = $('#salesCardSync');
  if (syncEl) syncEl.textContent = sync;
}

$('#salesConnectBtn')?.addEventListener('click', async () => {
  const btn = $('#salesConnectBtn');
  const providerName = $('#setSalesProvider').value.trim();
  const baseUrl = $('#setSalesUrl').value.trim();
  const apiKey = $('#setSalesKey').value.trim();
  if (!providerName || !baseUrl || !apiKey) {
    toast('Provider name, API base URL and API key are all required');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  $('#salesStatusLine').textContent = 'Testing connection…';
  try {
    const r = await salesConnect({ providerName, baseUrl, apiKey, inUse: $('#setSalesUse').checked });
    if (r.test && r.test.ok) toast(`✅ ${providerName} connected (${r.test.ms} ms)`);
    else if (r.test && !r.test.ok) toast(`⚠ Saved, but connection test failed: ${r.test.error || `HTTP ${r.test.status}`}`);
    else toast('💾 Plugin saved');
  } catch (err) {
    toast(err.hint ? `${err.message} — ${err.hint}` : err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save changes';
    await refreshSalesPluginStatus();
  }
});

$('#setSalesUse')?.addEventListener('change', async (e) => {
  try {
    await salesConnect({ inUse: e.target.checked });
    toast(e.target.checked ? '🔌 Sales AI plugin is now in use' : 'Sales AI plugin paused');
  } catch (err) { toast(err.message || 'Could not update plugin'); }
  await refreshSalesPluginStatus({ fillFields: false });
});

$('#salesKeyEye')?.addEventListener('click', () => {
  const key = $('#setSalesKey');
  const show = key.type === 'password';
  key.type = show ? 'text' : 'password';
  $('#salesKeyEye').setAttribute('aria-label', show ? 'Hide API key' : 'Show API key');
});

settingsClose?.addEventListener('click', closeSettings);
settingsBack?.addEventListener('click', () => {
  const settingsPage = document.getElementById('settingsPage');
  const page = settingsPage?.getAttribute('data-page');
  const parent = { 'provider-detail': 'models', 'sales-detail': 'apps', 'app-detail': 'apps' }[page];
  if (parent) showSettingsPage(parent);
  else settingsPage?.setAttribute('data-view', 'list');
});

$$('.snav-item')?.forEach((b) =>
  b.addEventListener('click', () => showSettingsPage(b.dataset.page))
);

/* ---------- Settings form listeners ---------- */
$('#setProvider')?.addEventListener('change', (e) => {
  state.prefs.providerName = e.target.value;
  savePrefs();
});
$('#setModel')?.addEventListener('change', (e) => {
  state.prefs.model = e.target.value;
  savePrefs();
});
$('#setTemp')?.addEventListener('change', (e) => {
  state.prefs.temperature = Number(e.target.value) || 0.7;
  savePrefs();
});
$('#setMaxTokens')?.addEventListener('change', (e) => {
  state.prefs.maxTokens = Number(e.target.value) || 2048;
  savePrefs();
});
$$('#themeGroup button')?.forEach((b) =>
  b.addEventListener('click', () => {
    state.prefs.theme = b.value;
    savePrefs();
    applyTheme(b.value);
    $$('#themeGroup button').forEach((x) => x.classList.toggle('active', x === b));
  })
);
const bindSwitch = (id, key, after) => {
  const wrap = document.getElementById(id);
  if (!wrap) return;
  const input = wrap.tagName === 'LABEL' ? wrap.querySelector('input') : wrap;
  if (!input) return;
  input.addEventListener('change', (e) => {
    state.prefs[key] = e.target.checked;
    savePrefs();
    wrap.setAttribute('aria-checked', e.target.checked ? 'true' : 'false');
    if (after) after(e.target.checked);
  });
};
bindSwitch('setCompact', 'compact', (on) => document.body.classList.toggle('compact', !!on));
bindSwitch('setAnimations', 'animations', (on) => document.body.classList.toggle('no-animations', !on));
bindSwitch('setVoiceReplies', 'voiceReplies');
bindSwitch('setWebResearch', 'webResearch');

/* ---------- Settings navigation buttons ---------- */
$('#manageSalesBtn')?.addEventListener('click', () => showSettingsPage('sales-detail'));
$('#appsBtn')?.addEventListener('click', () => {
  closeSettings();
  setView('apps');
});
$('#clearLocalData')?.addEventListener('click', () => {
  try {
    localStorage.removeItem('aculyze.studio.conversations.v1');
    localStorage.removeItem('aculyze.studio.threads.v1');
    localStorage.removeItem('aculyze.studio.sales-conversations.v1');
    state.conversationCache = [];
    state.threads = [];
    state.selectedConversationId = null;
    salesState.conversationCache = [];
    salesState.selectedConversationId = null;
    toast('Local conversation data cleared');
  } catch { toast('Could not clear local data', 'error'); }
});

/* ---------- Account panel provider status ---------- */
async function refreshAccountProvider() {
  const line = document.getElementById('accountProvider');
  const badge = document.getElementById('accountProviderStatus');
  if (!line || !badge) return;
  try {
    const s = await fetchStatus();
    line.textContent = s.status === 'connected' ? `${s.provider} · connected` : `${s.provider} · ${s.status}`;
    badge.textContent = s.status === 'connected' ? 'Online' : 'Offline';
    badge.classList.toggle('connected', s.status === 'connected');
  } catch {
    line.textContent = 'Backend unreachable';
    badge.textContent = 'Offline';
    badge.classList.remove('connected');
  }
}

/* ---------- Inbox search + back + attach listeners ---------- */
function filterInboxRows() {
  const q = els.inboxSearch.value.trim().toLowerCase();
  const rows = els.inboxList?.querySelectorAll('.inbox-row') || [];
  rows.forEach((row) => {
    const name = row.querySelector('.inbox-name')?.textContent?.toLowerCase() || '';
    row.style.display = name.includes(q) ? '' : 'none';
  });
}
els.inboxSearch?.addEventListener('input', filterInboxRows);
els.inboxBack?.addEventListener('click', () => {
  if (chatState.mode === 'channels') {
    closeChannelDetail();
    chatUnsubscribe();
    renderInboxList();
    return;
  }
  inboxState.selectedUserId = null;
  closeAiDraft();
  if (els.inboxDetail) els.inboxDetail.hidden = true;
  if (els.inboxEmptyDetail) els.inboxEmptyDetail.style.display = '';
  renderInboxList();
});

/* ==========================================================================
   SALES DASHBOARD — live data from Aculyze LMS
   ========================================================================== */
let salesDashboardState = { connected: false, permission: false, lastUpdated: null };

/* Sections hidden while a non-success state is shown (markup is preserved so
   Retry can restore real data without a page reload). */
const SALES_SECTIONS_SEL = '#salesKpis, #view-sales .sd-row, #view-sales .customers-table-panel';

const SALES_STATE_MESSAGES = {
  loading: 'Loading sales data…',
  disconnected: 'Aculyze LMS is not connected.',
  auth: 'Unable to load Sales Agent data. LMS API authentication failed.',
  permission: 'Sales Agent does not have the required LMS permission.',
  validation: 'Aculyze LMS rejected the request (validation error).',
  not_found: 'Aculyze LMS endpoint not found.',
  rate_limited: 'Aculyze LMS rate limit exceeded — try again shortly.',
  unavailable: 'Aculyze LMS is temporarily unavailable. Try again later.',
  network: 'Unable to reach Aculyze LMS. Check the server connection.',
  nodata: 'No sales data available for this period.',
};

function setSalesSectionsVisible(show) {
  document.querySelectorAll(SALES_SECTIONS_SEL).forEach((el) => { el.hidden = !show; });
}

/** Header live pill: connecting / live / error + last-updated timestamp. */
function setSalesLive(state, timeText) {
  const pill = document.getElementById('salesLive');
  const text = document.getElementById('salesLiveText');
  const time = document.getElementById('salesLastUpdated');
  if (pill) pill.className = `work-summary sd-live is-${state}`;
  if (text) {
    text.textContent = state === 'live' ? 'Connected to the LMS'
      : state === 'loading' ? 'Refreshing…'
      : state === 'error' ? 'Unavailable'
      : 'Connecting…';
  }
  if (time) time.textContent = timeText || '';
}

/** Marks the refresh button busy while a load is in flight. */
function setRefreshBusy(busy) {
  const btn = document.getElementById('salesRefresh');
  if (!btn) return;
  btn.classList.toggle('is-busy', !!busy);
  btn.disabled = !!busy;
  const label = btn.querySelector('span');
  if (label) label.textContent = busy ? 'Refreshing…' : 'Refresh data';
}

/** HTML-escape LMS strings; never let objects reach innerHTML. */
function esc(v) {
  if (v === null || v === undefined || v === '') return '-';
  if (typeof v === 'object') return '-'; // guards against [object Object]
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** `assigned_employee: { id, name }` → name; falls back to plain string fields. */
function employeeName(r) {
  const e = r && r.assigned_employee;
  if (e && typeof e === 'object') return e.name || (e.id != null ? `#${e.id}` : '-');
  return r && (r.employee || r.assignee) || '-';
}

/** ISO timestamps → YYYY-MM-DD for compact table cells. */
function dateOnly(v) {
  if (!v) return '-';
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s;
}

/** Read { error, category, label } from a failed backend response. */
async function readSalesError(res) {
  const data = await res.json().catch(() => ({}));
  return { status: res.status, category: data.category || '', label: data.label || '', error: data.error || '' };
}

/** Map a failed response to one of SALES_STATE_MESSAGES' keys. */
function salesErrorType(info) {
  const byStatus = { 401: 'auth', 403: 'permission', 404: 'not_found', 409: 'disconnected', 422: 'validation', 429: 'rate_limited' };
  const byCategory = {
    invalid_key: 'auth', permission: 'permission', not_found: 'not_found',
    not_connected: 'disconnected', validation: 'validation', rate_limited: 'rate_limited',
    server_unavailable: 'unavailable',
  };
  return byCategory[info.category] || byStatus[info.status] || 'unavailable';
}

/** Transient LMS failures worth one silent automatic retry before erroring. */
const SALES_TRANSIENT_ERRORS = new Set(['unavailable', 'network', 'rate_limited']);

/**
 * Auto-retry once for transient errors (LMS timeout, 5xx, rate limit).
 * Returns true when a retry was launched (its result already rendered the
 * dashboard or the error), false when the error should be shown as-is.
 */
async function salesAutoRetry(type, attempt) {
  if (attempt >= 1 || !SALES_TRANSIENT_ERRORS.has(type)) return false;
  const note = document.getElementById('salesDataNote');
  if (note) {
    note.hidden = false;
    note.textContent = 'Aculyze LMS responded slowly — retrying…';
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await loadSalesDashboard(attempt + 1);
  return true;
}

async function loadSalesDashboard(attempt = 0) {
  const note = document.getElementById('salesDataNote');
  showSalesState('loading');
  setRefreshBusy(true);
  setSalesLive('loading', document.getElementById('salesLastUpdated')?.textContent || '');

  const dateFrom = document.getElementById('salesDateFrom')?.value || '';
  const dateTo = document.getElementById('salesDateTo')?.value || '';
  const range = [];
  if (dateFrom) range.push(`date_from=${encodeURIComponent(dateFrom)}`);
  if (dateTo) range.push(`date_to=${encodeURIComponent(dateTo)}`);
  const rangeQs = range.length ? `?${range.join('&')}` : '';
  const rangeAmp = range.length ? `&${range.join('&')}` : '';
  if (note) {
    note.hidden = false;
    note.textContent = range.length
      ? `Loading Aculyze LMS data for ${dateFrom || '…'} → ${dateTo || '…'}…`
      : 'Loading Aculyze LMS data…';
  }

  let summary = null, salesRows = [], leadsRows = [], customersRows = [];
  // Real record counts from each list's pagination.total — the summary endpoint's
  // `customers` field counts only customers *with sales in the period* (1 sale → 1),
  // while /customers reports the full directory (639).
  const totals = { sales: null, leads: null, customers: null };
  try {
    const [sRes, salesRes, leadsRes, customersRes] = await Promise.all([
      fetch(`/api/sales/summary${rangeQs}`),
      fetch(`/api/sales/records?resource=sales&per_page=10${rangeAmp}`),
      fetch(`/api/sales/records?resource=leads&per_page=10${rangeAmp}`),
      fetch(`/api/sales/records?resource=customers&per_page=10${rangeAmp}`),
    ]);

    // Summary drives KPIs + charts — a failure here is a dashboard failure.
    if (!sRes.ok) {
      const info = await readSalesError(sRes);
      const type = salesErrorType(info);
      if (await salesAutoRetry(type, attempt)) return;
      // Show a human reason: map transport codes to plain words, keep the
      // full raw text in the tooltip for support/debugging.
      const raw = String(info.error || info.label || '')
        .replace(/^Could not reach Aculyze LMS\.\s*/, '')
        .replace(/^Server unavailable[—-]?\s*/, '')
        .trim();
      const low = raw.toLowerCase();
      let reason = '';
      if (type === 'auth' || type === 'permission') reason = '';
      else if (low.includes('connect_timeout') || low.includes('etimedout') || low.includes('timed out')) {
        reason = 'connection to the LMS server timed out — its firewall/network is not accepting requests from this server';
      } else if (low.includes('enotfound') || low.includes('eai_again')) {
        reason = 'the LMS server address could not be resolved (DNS)';
      } else if (low.includes('refused')) {
        reason = 'the LMS server refused the connection';
      } else if (raw) reason = raw.slice(0, 120);
      showSalesState(type, reason ? `(${reason})` : '', raw);
      return;
    }
    summary = await sRes.json();

    // Tables: abort on credential/permission errors, otherwise keep whatever loaded.
    for (const [res, setter, key] of [
      [salesRes, (d) => { salesRows = d; }, 'sales'],
      [leadsRes, (d) => { leadsRows = d; }, 'leads'],
      [customersRes, (d) => { customersRows = d; }, 'customers'],
    ]) {
      if (res.ok) {
        const data = await res.json();
        setter(data.rows || []);
        const total = data.pagination && data.pagination.total;
        if (Number.isFinite(Number(total))) totals[key] = Number(total);
        continue;
      }
      const info = await readSalesError(res);
      const type = salesErrorType(info);
      if (type === 'auth' || type === 'permission' || type === 'disconnected') { showSalesState(type); return; }
    }
  } catch (err) {
    console.warn('[sales-dashboard] request failed:', err && err.message);
    if (await salesAutoRetry('network', attempt)) return;
    showSalesState('network');
    return;
  }

  if (!summary || !summary.summary) { showSalesState('nodata'); return; }

  salesDashboardState.connected = true;
  salesDashboardState.permission = true;
  salesDashboardState.lastUpdated = new Date();

  setSalesSectionsVisible(true);
  setRefreshBusy(false);
  const stateBox = document.getElementById('salesState');
  if (stateBox) stateBox.hidden = true;
  const stamp = salesDashboardState.lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  setSalesLive('live', `Updated ${stamp}`);
  if (note) {
    note.hidden = true; // the line under the page name says the same
  }

  const summ = summary.summary;
  const currency = summary.currency || 'INR';
  const kpiEls = {
    total_sales: document.querySelector('#salesKpis [data-context="total_sales"] strong'),
    orders: document.querySelector('#salesKpis [data-context="orders"] strong'),
    customers: document.querySelector('#salesKpis [data-context="customers"] strong'),
  };
  if (kpiEls.total_sales) kpiEls.total_sales.textContent = `${currency} ${(summ.total_sales || 0).toLocaleString()}`;
  if (kpiEls.orders) kpiEls.orders.textContent = (summ.orders || 0).toLocaleString();
  // Customers = the LMS customer directory (pagination.total), not the summary's
  // "customers with sales in period" figure — fall back to the summary if the
  // list request failed so the card never shows a made-up number.
  const customersTotal = totals.customers != null ? totals.customers : (Number(summ.customers) || 0);
  if (kpiEls.customers) kpiEls.customers.textContent = customersTotal.toLocaleString();

  // Continuous month series: zero-fills gaps and — unless a "to" date filter
  // is set — extends through the current calendar month, so this month's
  // revenue (even when 0) is always on the chart and in the panel chips.
  const monthSeries = normalizeByMonth(summary.byMonth || [], !dateTo);

  // Delta chips + sparklines — both derived from by_month (latest month vs previous month).
  renderKpiDeltas(monthSeries);

  renderSalesChart(monthSeries);
  renderOrdersChart(monthSeries);
  renderRevenueMetrics(monthSeries, currency);
  renderEmployeeBars(summary.byEmployee || []);
  renderStatusDonut(summary.byStatus || []);

  const salesBody = document.getElementById('salesTableBody');
  if (salesBody) {
    if (salesRows.length) {
      salesBody.innerHTML = salesRows.map((r) => `
        <tr>
          <td>${esc(r.proposal_number || (r.id != null ? `#${r.id}` : ''))}</td>
          <td>${esc(r.customer)}</td>
          <td>${esc(r.employee)}</td>
          <td class="sd-amount">${esc(r.currency || currency)} ${Number(r.amount || 0).toLocaleString()}</td>
          <td><span class="app-status ${r.status === 'won' ? 'connected' : r.status === 'lost' ? 'action' : ''}">${esc(r.status)}</span></td>
          <td>${esc(dateOnly(r.date))}</td>
        </tr>
      `).join('');
    } else {
      salesBody.innerHTML = '<tr><td colspan="6" class="data-empty">No sales data available for this period.</td></tr>';
    }
  }

  const salesMetrics = document.getElementById('salesMetrics');
  if (salesMetrics) {
    const totalAmt = salesRows.reduce((s, r) => s + Number(r.amount || 0), 0);
    salesMetrics.innerHTML = `
      <span class="sd-metric"><span>Records</span><b>${(totals.sales != null ? totals.sales : salesRows.length).toLocaleString()}</b></span>
      <span class="sd-metric"><span>Total value</span><b>${esc(currency)} ${totalAmt.toLocaleString()}</b></span>
      <span class="sd-metric"><span>Avg deal</span><b>${esc(currency)} ${salesRows.length ? Math.round(totalAmt / salesRows.length).toLocaleString() : '0'}</b></span>
    `;
  }

  const leadsBody = document.getElementById('leadsTableBody');
  if (leadsBody) {
    if (leadsRows.length) {
      leadsBody.innerHTML = leadsRows.map((r) => `
        <tr>
          <td>${esc(r.company)}</td>
          <td><span class="app-status">${esc(r.status_label || r.status)}</span></td>
          <td>${esc(r.stage)}</td>
          <td><span class="app-status">${esc(r.temperature_label || r.temperature)}</span></td>
          <td>${esc(employeeName(r))}</td>
          <td>${esc(dateOnly(r.created_at))}</td>
        </tr>
      `).join('');
    } else {
      leadsBody.innerHTML = '<tr><td colspan="6" class="data-empty">No leads data available.</td></tr>';
    }
  }

  const leadsMetrics = document.getElementById('leadsMetrics');
  if (leadsMetrics) {
    const warm = leadsRows.filter((r) => String(r.temperature_label || r.temperature || '').toLowerCase() === 'warm').length;
    const hot = leadsRows.filter((r) => String(r.temperature_label || r.temperature || '').toLowerCase() === 'hot').length;
    leadsMetrics.innerHTML = `
      <span class="sd-metric"><span>Total leads</span><b>${(totals.leads != null ? totals.leads : leadsRows.length).toLocaleString()}</b></span>
      <span class="sd-metric"><span>Warm</span><b>${warm}</b></span>
      <span class="sd-metric"><span>Hot</span><b>${hot}</b></span>
    `;
  }

  const custBody = document.getElementById('customersTableBody');
  if (custBody) {
    if (customersRows.length) {
      custBody.innerHTML = customersRows.map((r) => `
        <tr>
          <td>${esc(r.company_name || r.company)}</td>
          <td>${esc(r.city)}</td>
          <td>${esc(r.industry)}</td>
          <td>${esc(employeeName(r))}</td>
          <td>${esc(dateOnly(r.created_at))}</td>
        </tr>
      `).join('');
    } else {
      custBody.innerHTML = '<tr><td colspan="5" class="data-empty">No customers data available.</td></tr>';
    }
  }

  const customersMetrics = document.getElementById('customersMetrics');
  if (customersMetrics) {
    // Same source as the KPI card: the directory total, not the 10 rows on this page.
    customersMetrics.innerHTML = `<span class="sd-metric"><span>Total customers</span><b>${customersTotal.toLocaleString()}</b></span>`;
  }
}

/**
 * KPI delta chips + sparklines — computed from by_month only (no invented stats).
 * Delta = latest month vs previous month for revenue and orders; sparkline = the
 * full monthly series. Cards with no series (customers) are left untouched.
 */
function renderKpiDeltas(byMonth) {
  const series = [
    { key: 'total_sales', get: (m) => Number(m.total_sales) || 0 },
    { key: 'orders', get: (m) => Number(m.orders) || 0 },
  ];
  series.forEach(({ key, get }) => {
    const values = (byMonth || []).map(get);
    const chip = document.querySelector(`#salesKpis [data-delta="${key}"]`);
    const spark = document.querySelector(`#salesKpis [data-spark="${key}"]`);

    // Sparkline: polyline across the monthly series.
    if (spark) {
      if (values.length >= 2) {
        const max = Math.max(...values, 1);
        const min = Math.min(...values, 0);
        const span = max - min || 1;
        const pts = values.map((v, i) => {
          const x = (i / (values.length - 1)) * 94 + 1;
          const y = 28 - ((v - min) / span) * 26;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(' ');
        spark.innerHTML = `<polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
        spark.hidden = false;
      } else {
        spark.innerHTML = '';
        spark.hidden = true;
      }
    }

    // Delta chip: latest month vs previous month.
    if (!chip) return;
    if (values.length >= 2 && values[values.length - 2] !== 0) {
      const prev = values[values.length - 2];
      const curr = values[values.length - 1];
      const pct = ((curr - prev) / Math.abs(prev)) * 100;
      const up = pct >= 0;
      chip.hidden = false;
      chip.className = `kpi-delta ${up ? 'is-up' : 'is-down'}`;
      chip.innerHTML = `<span aria-hidden="true">${up ? '▲' : '▼'}</span> ${Math.abs(pct).toFixed(1)}% <em>from last month</em>`;
      chip.title = `${curr.toLocaleString()} this month vs ${prev.toLocaleString()} last month`;
    } else {
      chip.hidden = true;
    }
  });
}

/* ---------- Month-series helpers ------------------------------------------------
   The LMS only lists months that HAVE sales, so gaps — and months up to today
   — are missing from by_month (that's why only 2026-09 showed up). We zero-fill
   the continuous range and, unless a "to" date filter is applied, extend the
   series through the current calendar month, so current-month revenue (even 0)
   is always visible. */
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAME_TO_IDX = (() => {
  const names = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const map = {};
  names.forEach((n, i) => { map[n] = i; map[n.slice(0, 3)] = i; });
  return map;
})();

/** Parse a by_month label into { y, mo, fmt } — supports 2026-09, 09/2026, Sep 2026. */
function parseMonthKey(key) {
  const s = String(key == null ? '' : key).trim();
  let m = /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m) return { y: +m[1], mo: +m[2], fmt: 'ym' };
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return { y: +m[2], mo: +m[1], fmt: 'my' };
  m = /^([A-Za-z]{3,9})\.?\s+(\d{4})$/.exec(s);
  if (m) {
    const name = m[1].toLowerCase();
    const idx = MONTH_NAME_TO_IDX[name] != null ? MONTH_NAME_TO_IDX[name] : MONTH_NAME_TO_IDX[name.slice(0, 3)];
    if (idx != null) return { y: +m[2], mo: idx + 1, fmt: 'nameY' };
  }
  return null;
}

function formatMonthKey(y, mo, fmt) {
  const pad = (n) => String(n).padStart(2, '0');
  if (fmt === 'my') return `${pad(mo)}/${y}`;
  if (fmt === 'nameY') return `${MONTH_ABBR[mo - 1]} ${y}`;
  return `${y}-${pad(mo)}`;
}

/** Chronological, gap-free { month, total_sales, orders } series (gaps = 0). */
function normalizeByMonth(byMonth, extendToCurrent) {
  if (!Array.isArray(byMonth) || !byMonth.length) return [];
  const rows = byMonth.filter((m) => m && m.month != null);
  const parsed = rows.map((m) => ({ raw: m, key: parseMonthKey(m.month) }));
  if (!parsed.length || parsed.some((p) => !p.key || p.key.mo < 1 || p.key.mo > 12)) {
    // Year-less labels ("Jun") can't be ordered or gap-filled safely — pass through.
    return rows.map((m) => ({ month: String(m.month), total_sales: Number(m.total_sales) || 0, orders: Number(m.orders) || 0 }));
  }
  const fmt = parsed[0].key.fmt;
  const byIndex = new Map();
  parsed.forEach(({ raw, key }) => {
    const idx = key.y * 12 + (key.mo - 1);
    const add = { total_sales: Number(raw.total_sales) || 0, orders: Number(raw.orders) || 0 };
    const cur = byIndex.get(idx);
    byIndex.set(idx, cur
      ? { month: cur.month, total_sales: cur.total_sales + add.total_sales, orders: cur.orders + add.orders }
      : { month: String(raw.month), ...add });
  });
  let minIdx = Math.min(...byIndex.keys());
  let maxIdx = Math.max(...byIndex.keys());
  const now = new Date();
  const nowIdx = now.getFullYear() * 12 + now.getMonth();
  // Extend through the current month — but never invent more than 6 months of
  // zeros (that would mean the data source is stale, not that sales are zero).
  if (extendToCurrent && nowIdx > maxIdx && nowIdx - maxIdx <= 6) maxIdx = nowIdx;
  const out = [];
  for (let i = minIdx; i <= maxIdx; i += 1) {
    out.push(byIndex.get(i) || { month: formatMonthKey(Math.floor(i / 12), (i % 12) + 1, fmt), total_sales: 0, orders: 0 });
  }
  return out;
}

const SD_SVG_NS = 'http://www.w3.org/2000/svg';
function sdSvg(tag, attrs) {
  const el = document.createElementNS(SD_SVG_NS, tag);
  Object.keys(attrs || {}).forEach((k) => el.setAttribute(k, attrs[k]));
  return el;
}

/** Round an axis maximum up to 1 / 2 / 2.5 / 5 × 10^k. */
function chartNiceMax(v) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

function chartAxisNum(v) {
  if (Math.abs(v) >= 10000) return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
  return Math.round(v).toLocaleString();
}

/**
 * Month line chart shared by Revenue performance + Orders trend.
 * Horizontal grid + value axis, gradient area/line, current-month band,
 * emphasised latest point, thinned labels — and a readable single-point
 * state instead of the degenerate triangle.
 */
function renderMonthChart({ svgId, emptyId, series, valueKey, colors, fallbackHeight, idPrefix }) {
  const svg = document.getElementById(svgId);
  const empty = document.getElementById(emptyId);
  if (!svg) return;
  const rows = Array.isArray(series) ? series : [];
  if (!rows.length) { svg.innerHTML = ''; if (empty) empty.hidden = false; return; }
  if (empty) empty.hidden = true;

  const width = svg.clientWidth || 660;
  const height = svg.clientHeight || fallbackHeight;
  const padding = { t: 18, r: 22, b: 34, l: 54 };
  const chartW = Math.max(width - padding.l - padding.r, 40);
  const chartH = Math.max(height - padding.t - padding.b, 40);
  const values = rows.map((m) => Number(m[valueKey]) || 0);
  const labels = rows.map((m) => String(m.month));
  const n = values.length;
  const maxVal = Math.max(...values);
  const gridCount = maxVal > 0 ? 4 : 1;
  const yMax = maxVal > 0 ? chartNiceMax(maxVal) : 1;
  const step = n > 1 ? chartW / (n - 1) : 0;
  const xAt = (i) => (n === 1 ? padding.l + chartW / 2 : padding.l + i * step);
  const yAt = (v) => height - padding.b - (v / yMax) * chartH;
  const baseY = height - padding.b;
  const [cA, cB] = colors;

  svg.innerHTML = '';
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  const frag = document.createDocumentFragment();

  // Current-month emphasis band (behind the data).
  if (n > 1) {
    const half = step / 2;
    const bx = Math.max(xAt(n - 1) - half, padding.l);
    const bw = Math.min(xAt(n - 1) + half, padding.l + chartW) - bx;
    frag.appendChild(sdSvg('rect', { x: bx, y: padding.t, width: Math.max(bw, 0), height: chartH, rx: 6, fill: cA, 'fill-opacity': 0.06 }));
  }

  // Horizontal grid + value labels on the left.
  for (let g = 0; g <= gridCount; g += 1) {
    const v = (yMax * g) / gridCount;
    const y = yAt(v);
    frag.appendChild(sdSvg('line', { x1: padding.l, y1: y, x2: padding.l + chartW, y2: y, class: 'chart-grid' }));
    const t = sdSvg('text', { x: padding.l - 9, y: y + 3.5, 'text-anchor': 'end', class: 'chart-axis' });
    t.textContent = chartAxisNum(v);
    frag.appendChild(t);
  }

  // Gradients: area fade (vertical) + two-tone line (horizontal).
  const defs = sdSvg('defs', {});
  const areaGrad = sdSvg('linearGradient', { id: `${idPrefix}Area`, x1: 0, y1: 0, x2: 0, y2: 1 });
  areaGrad.appendChild(sdSvg('stop', { offset: '0%', 'stop-color': cA, 'stop-opacity': 0.25 }));
  areaGrad.appendChild(sdSvg('stop', { offset: '100%', 'stop-color': cA, 'stop-opacity': 0 }));
  const lineGrad = sdSvg('linearGradient', { id: `${idPrefix}Line`, x1: 0, y1: 0, x2: 1, y2: 0 });
  lineGrad.appendChild(sdSvg('stop', { offset: '0%', 'stop-color': cA }));
  lineGrad.appendChild(sdSvg('stop', { offset: '100%', 'stop-color': cB }));
  defs.appendChild(areaGrad);
  defs.appendChild(lineGrad);
  frag.appendChild(defs);

  const points = values.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
  if (n > 1) {
    frag.appendChild(sdSvg('path', {
      d: `M ${xAt(0).toFixed(1)},${baseY} L ${points.join(' ')} L ${xAt(n - 1).toFixed(1)},${baseY} Z`,
      fill: `url(#${idPrefix}Area)`,
    }));
    frag.appendChild(sdSvg('path', { d: `M ${points.join(' ')}`, class: 'sd-chart-line', stroke: `url(#${idPrefix}Line)` }));
  } else {
    // Single month: level guide across the plot — never the old wedge.
    frag.appendChild(sdSvg('line', {
      x1: padding.l, y1: yAt(values[0]), x2: padding.l + chartW, y2: yAt(values[0]),
      stroke: cA, 'stroke-opacity': 0.5, 'stroke-width': 2, 'stroke-dasharray': '6 8',
    }));
  }

  const hits = [];
  values.forEach((v, i) => {
    frag.appendChild(sdSvg('circle', {
      cx: xAt(i), cy: yAt(v), r: i === n - 1 && n > 1 ? 5.5 : 3.5, fill: cA, class: 'sd-chart-dot',
    }));
    // A wide invisible target with the exact number for mouse users.
    const hit = sdSvg('rect', { x: xAt(i) - Math.max(step / 2, 12), y: padding.t, width: Math.max(step, 24), height: chartH, fill: 'transparent' });
    hit.appendChild(sdSvg('title', {})).textContent = `${labels[i]}: ${v.toLocaleString()}`;
    hits.push(hit);
  });

  // Value at the latest month (the "current month" number, even when 0).
  const valText = sdSvg('text', {
    x: n === 1 ? xAt(0) + 14 : xAt(n - 1),
    // Below the dot when the line comes down to it, so the number never sits on the line.
    y: n > 1 && values[n - 2] > values[n - 1] && yAt(values[n - 1]) + 22 < baseY ? yAt(values[n - 1]) + 22 : Math.max(yAt(values[n - 1]) - 13, padding.t + 4),
    'text-anchor': n === 1 ? 'start' : 'end',
    class: 'chart-value',
  });
  valText.textContent = chartAxisNum(values[n - 1]);
  frag.appendChild(valText);

  // X labels — thin them on long series, always keep the latest one.
  const skip = Math.max(1, Math.ceil((n * (n > 12 ? 56 : 40)) / chartW));
  const nice = (lbl) => { const k = parseMonthKey(lbl); return k ? MONTH_ABBR[k.mo - 1] + (n > 12 ? ` ${String(k.y).slice(2)}` : '') : lbl; };
  labels.forEach((lbl, i) => {
    if ((n - 1 - i) % skip !== 0) return; // counted from the latest month, so it never overlaps
    const t = sdSvg('text', {
      x: xAt(i), y: baseY + 19, 'text-anchor': 'middle',
      class: i === n - 1 ? 'chart-axis is-now' : 'chart-axis',
    });
    t.textContent = nice(lbl);
    frag.appendChild(t);
  });

  hits.forEach((h) => frag.appendChild(h));
  svg.appendChild(frag);
}

/** Revenue performance line chart (by_month.total_sales). */
function renderSalesChart(series) {
  renderMonthChart({
    svgId: 'revenueChart', emptyId: 'revenueChartEmpty', series,
    valueKey: 'total_sales', colors: ['currentColor', 'currentColor'], fallbackHeight: 288, idPrefix: 'revGrad',
  });
}

/** Orders trend line chart (by_month.orders). */
function renderOrdersChart(series) {
  renderMonthChart({
    svgId: 'ordersChart', emptyId: 'ordersChartEmpty', series,
    valueKey: 'orders', colors: ['currentColor', 'currentColor'], fallbackHeight: 208, idPrefix: 'ordGrad',
  });
}

/** "This month" / "Previous month" (+ peak) chips for the Revenue panel. */
function renderRevenueMetrics(series, currency) {
  const el = document.getElementById('revenueMetrics');
  if (!el) return;
  const rows = Array.isArray(series) ? series : [];
  if (!rows.length) { el.innerHTML = ''; return; }

  const now = new Date();
  const nowIdx = now.getFullYear() * 12 + now.getMonth();
  const isCurrent = (row) => {
    const k = parseMonthKey(row.month);
    return !!k && k.y * 12 + (k.mo - 1) === nowIdx;
  };
  const money = (v) => `${esc(currency || 'INR')} ${(Number(v) || 0).toLocaleString()}`;

  const last = rows[rows.length - 1];
  const prev = rows.length > 1 ? rows[rows.length - 2] : null;
  const chips = [`<span class="sd-metric"><span>${isCurrent(last) ? 'This month' : esc(last.month)}</span><b>${money(last.total_sales)}</b></span>`];
  if (prev) {
    chips.push(`<span class="sd-metric"><span>${isCurrent(last) ? 'Previous month' : esc(prev.month)}</span><b>${money(prev.total_sales)}</b></span>`);
  }
  // Peak month — only when it adds information (i.e. isn't the latest month).
  const values = rows.map((r) => Number(r.total_sales) || 0);
  const peakVal = Math.max(...values);
  const peakIdx = values.indexOf(peakVal);
  if (peakVal > 0 && peakIdx !== rows.length - 1) {
    chips.push(`<span class="sd-metric"><span>Peak ${esc(rows[peakIdx].month)}</span><b>${money(peakVal)}</b></span>`);
  }
  el.innerHTML = chips.join('');
}

/** Ranked horizontal bar chart — sales by employee (total_sales). */
function renderEmployeeBars(byEmployee) {
  const panel = document.getElementById('employeeData');
  if (!panel) return;
  if (!byEmployee || !byEmployee.length) {
    panel.classList.add('data-empty');
    panel.innerHTML = 'No employee data';
    panel.style.display = '';
    return;
  }
  panel.classList.remove('data-empty');

  const sorted = [...byEmployee].sort((a, b) => Number(b.total_sales || 0) - Number(a.total_sales || 0));
  const maxVal = Math.max(...sorted.map((e) => Number(e.total_sales || 0)), 1);
  const currency = '';

  panel.innerHTML = '<div class="sd-bars"></div>';
  const bars = panel.querySelector('.sd-bars');
  sorted.forEach((e, idx) => {
    const pct = Math.round((Number(e.total_sales || 0) / maxVal) * 100);
    const name = esc(e.employee || e.name || 'Unknown');
    const total = Number(e.total_sales || 0);
    const orders = Number(e.orders || 0);
    const div = document.createElement('div');
    div.className = 'sd-bar-row';
    div.innerHTML = `
      <span class="sd-bar-name">${idx + 1}. ${name}</span>
      <span class="sd-bar-value">${total.toLocaleString()}</span>
      <div class="sd-bar-track"><div class="sd-bar-fill" style="width:${pct}%"></div></div>
    `;
    bars.appendChild(div);
  });
  panel.style.display = '';
}

/** Donut + legend — sales status (by_status). */
function renderStatusDonut(byStatus) {
  const panel = document.getElementById('statusData');
  if (!panel) return;
  if (!byStatus || !byStatus.length) {
    panel.classList.add('data-empty');
    panel.innerHTML = 'No status data';
    panel.style.display = '';
    return;
  }
  panel.classList.remove('data-empty');

  const total = byStatus.reduce((s, x) => s + Number(x.count || 0), 0);
  const colors = { won: 'var(--st-done)', hold: 'var(--warn)', lost: 'var(--danger)', open: 'var(--accent)' };

  // Ring segments: one <circle> per status with stroke-dasharray (a true donut,
  // so the centre total sits on the panel background, not on top of the slices).
  const R = 58;
  const CIRC = 2 * Math.PI * R;
  let startFrac = 0;
  const segs = byStatus.map((s) => {
    const frac = total ? Number(s.count || 0) / total : 0;
    const out = {
      col: colors[s.status] || 'var(--text-muted)',
      status: s.status,
      count: Number(s.count || 0),
      pct: Math.round(frac * 100),
      len: Math.max(frac * CIRC - 3, 0.001),   // 3px gap between segments
      offset: startFrac * CIRC,
    };
    startFrac += frac;
    return out;
  });

  panel.innerHTML = `
    <div class="sd-donut-wrap">
      <svg class="sd-donut" viewBox="0 0 148 148" role="img" aria-label="Sales status distribution">
        <circle cx="74" cy="74" r="${R}" fill="none" stroke="currentColor" stroke-opacity=".08" stroke-width="20"/>
        ${segs.map((sl) => `<circle cx="74" cy="74" r="${R}" fill="none" style="stroke:${sl.col}" stroke-width="20"
          stroke-dasharray="${sl.len.toFixed(2)} ${(CIRC - sl.len).toFixed(2)}"
          stroke-dashoffset="${(-sl.offset).toFixed(2)}" transform="rotate(-90 74 74)"/>`).join('')}
        <text class="sd-donut-center-val" x="74" y="72" text-anchor="middle">${total}</text>
        <text class="sd-donut-center-lbl" x="74" y="90" text-anchor="middle">orders</text>
      </svg>
      <div class="sd-legend">
        ${segs.map((sl) => `
          <div class="sd-legend-row">
            <div class="sd-legend-dot" style="background:${sl.col}"></div>
            <span class="sd-legend-name">${sl.status}</span>
            <span class="sd-legend-val">${sl.count} (${sl.pct}%)</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
  panel.style.display = '';
}

function showSalesState(type, detail, title) {
  const note = document.getElementById('salesDataNote');
  const stateBox = document.getElementById('salesState');
  if (!stateBox) return;

  // Loading is announced by the data note only — keep the state box out of it.
  if (type === 'loading') {
    stateBox.hidden = true;
    if (note) note.hidden = false;
    return;
  }

  // Hide the data sections instead of emptying them, so a Retry can restore
  // the real KPI/chart/table markup without a reload.
  setSalesSectionsVisible(false);
  setRefreshBusy(false);
  setSalesLive('error', '');
  if (note) note.hidden = true;

  stateBox.className = `sales-state ${type}`;
  stateBox.hidden = false;
  stateBox.textContent = SALES_STATE_MESSAGES[type] || SALES_STATE_MESSAGES.unavailable;
  if (detail) stateBox.textContent += ` ${detail}`;
  // Full upstream text (transport codes) on hover — short banner stays readable.
  stateBox.title = title || detail || '';

  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'period-select sales-retry';
  retry.textContent = 'Retry';
  retry.addEventListener('click', () => loadSalesDashboard());
  stateBox.appendChild(retry);
}

$('#salesRefresh')?.addEventListener('click', () => loadSalesDashboard());
$('#salesDateFrom')?.addEventListener('change', () => loadSalesDashboard());
$('#salesDateTo')?.addEventListener('change', () => loadSalesDashboard());

/* ==========================================================================
   TASKS + CHIEF OF STAFF — implemented in tasks-view.js and chief-view.js.
   `var` so setView() can safely call these before this point has run.
   ========================================================================== */
var tasksView = initTasksView({ toast, confirm: showAppConfirm, getUser: () => authState.user });
var homeView = initHomeView({
  getUser: () => authState.user,
  openView: setView,
  openTask: (id) => { setView('tasks'); if (tasksView) tasksView.openTaskById(id); },
  openPeer: openPeerConversation,
  openInbox: (mode) => { setView('inbox'); setInboxMode(mode); },
});
homeView.refresh();
var chiefView = initChiefView({
  toast,
  showTasksFor: (id) => { setView('tasks'); tasksView.showAssignee(id); },
});

function refreshTasks() { return tasksView ? tasksView.refresh() : undefined; }
function chiefOnOpen() { if (chiefView) chiefView.onOpen(); }
var executiveView = initExecutiveView({ toast, confirm: showAppConfirm });
var customerView = initCustomerView({
  toast,
  confirm: showAppConfirm,
  // The Pipeline tab takes the whole width (Zara folds away, like Inbox › Customers).
  onWide: (on) => setFocusMode('pipeline-focus', on && state.activeView === 'customer'),
  // Pipeline › deal › "Open chat": jump to that chat in Inbox › Customers.
  openChat: (id) => { setView('inbox'); setInboxMode('customers'); customersView.openChat(id); },
});
var researchView = initResearchView({ toast, confirm: showAppConfirm });
var sdrView = initSdrView({ toast, confirm: showAppConfirm });
var dataView = initDataView({ toast });
var deckView = initDeckView({ toast, confirm: showAppConfirm });
var salesHealthView = initSalesHealthView({ toast });
var customersView = initCustomersView({ toast });
customersView.setAllowed(!!(authState.user && authState.user.pages && authState.user.pages.customer));
var meetingsView = initMeetingsView({ toast, confirm: showAppConfirm });
var controlsView = initControlsView({ toast, confirm: showAppConfirm });
var memorySettingsView = initMemorySettings({ toast, confirm: showAppConfirm });
var automationsView = initAutomationsView({
  toast,
  confirm: showAppConfirm,
  getUser: () => authState.user,
  openTask: (id) => { setView('tasks'); if (tasksView) tasksView.openTaskById(id); },
});

// If the app started on one of these pages, load it now that the views exist.
if (els.viewTasks?.classList.contains('active')) refreshTasks();
if (els.viewChief?.classList.contains('active')) chiefOnOpen();
