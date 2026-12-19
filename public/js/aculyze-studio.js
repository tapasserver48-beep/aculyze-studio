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
import { initAiWorkView } from './ai-work-view.js';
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
import { agentKey, labelCells } from './work-ui.js';
import { aiDraft, aiEls, applyTheme, autoTitleConversation, chatOnScreen, chatState, els, inboxState, isPlaceholderTitle, registerStudioHooks, salesState, saveConversationCache, savePrefs, saveSalesConversationCache, state, VIEW_META, views } from './studio/core.js';
import { openSettings, refreshCommandCentre, startCommandCentre, startSettings } from './studio/settings.js';
import { authState, startAuth } from './studio/auth.js';
import { adminOpen, startAdmin } from './studio/admin.js';
import { appsState, refreshApps, startApps } from './studio/apps.js';
import { esc, loadSalesDashboard, startSalesDashboard } from './studio/sales-dashboard.js';
import { renderSalesConversationList, sendSalesMessage, showSalesConversationDetail, stopSales } from './studio/sales-agent.js';
import { closeAiDraft, openPeerConversation, refreshInbox, renderInboxList, renderNotifyPanel, renderPendingAttachments, startInbox, startInboxComposer, startInboxKeys, startInboxSearch, startInboxSend, startThreadPolling, stopInboxPolling } from './studio/inbox.js';
import { setInboxMode, startChannelTabs, startMemberPicker, teardownChannels } from './studio/channels.js';

// Functions below that the files in studio/ call, through the stubs in studio/core.js.
registerStudioHooks({ answerActionsHtml, attachAnswerActions, autoGrowTextarea, chatStartHtml, conversationMatches, escHtml, generateConversationId, openAnyTask, plainPreview, removeThinking, renderMessageBody, setChatTime, setInboxFocus, setListEmpty, setView, showAppConfirm, showConversationList, showThinking, timeAgo, toast });

const SYSTEM_PROMPTS = {
  sales: `You are the Sales Agent of Aculyze Studio, a business-intelligence assistant powered by Aculyze LMS. Answer sales/customer/lead/performance questions using ONLY Aculyze LMS data. Never invent revenue, customer, lead, employee, or conversion statistics. If not available in the business data, say exactly: "I don't have that information in the available Aculyze business data." Be concise, professional, helpful.`,
  zara: `You are Zara, Aculyze's AI copilot. Answer clearly and helpfully. Questions that need current facts are researched on the web separately, so in THIS reply you have no web access: never claim to have searched, never invent sources, links or facts. If the person needs up-to-date or source-backed information, answer from general knowledge with a note that it may be out of date, and suggest switching on Web (the globe button) or asking "search the web for …". Be clear about where information came from.`,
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

startCommandCentre(); // moved to studio/settings.js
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

startInbox(); // moved to studio/inbox.js

startInboxComposer(); // moved to studio/inbox.js

startAuth(); // moved to studio/auth.js

startAdmin(); // moved to studio/admin.js

startApps(); // moved to studio/apps.js

/* ---------- New chat button (right panel) — dispatches by active agent ---------- */
document.getElementById('copilotNewChat')?.addEventListener('click', () => {
  showNewChat();
});

startInboxSend(); // moved to studio/inbox.js

startChannelTabs(); // moved to studio/channels.js

startMemberPicker(); // moved to studio/channels.js

startInboxKeys(); // moved to studio/inbox.js

startSettings(); // moved to studio/settings.js

startInboxSearch(); // moved to studio/inbox.js

startSalesDashboard(); // moved to studio/sales-dashboard.js

/* ==========================================================================
   TASKS + CHIEF OF STAFF — implemented in tasks-view.js and chief-view.js.
   `var` so setView() can safely call these before this point has run.
   ========================================================================== */
var tasksView = initTasksView({ toast, confirm: showAppConfirm, getUser: () => authState.user });
var homeView = initHomeView({
  getUser: () => authState.user,
  openView: setView,
  openTask: (id) => openAnyTask(id),
  openPeer: openPeerConversation,
  openInbox: (mode) => { setView('inbox'); setInboxMode(mode); },
});
homeView.refresh();
var chiefView = initChiefView({
  toast,
  // An AI employee's work is listed on this page; a person's is on Tasks.
  showTasksFor: (id) => {
    if (String(id).startsWith('emp-ai-') && aiWorkView) { aiWorkView.show(id); return; }
    setView('tasks'); tasksView.showAssignee(id);
  },
});
var aiWorkView = initAiWorkView({ tasksView, toast });

/**
 * Open any task from elsewhere (Home, Inbox, Automations). AI employees' tasks open on the
 * Chief of Staff page for those who have it; people's tasks open on Tasks.
 */
async function openAnyTask(id) {
  if (!tasksView) return;
  const t = await tasksView.findTask(id);
  const chief = !!(authState.user && authState.user.pages && authState.user.pages.chief);
  setView(t && t.assigned_to_type === 'ai' && chief ? 'chief' : 'tasks');
  tasksView.openTaskById(id);
}

function refreshTasks() { return tasksView ? tasksView.refresh() : undefined; }
function chiefOnOpen() { if (chiefView) chiefView.onOpen(); if (aiWorkView) aiWorkView.refresh(); }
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
var salesHealthView = initSalesHealthView({ toast, confirm: showAppConfirm });
var customersView = initCustomersView({ toast });
customersView.setAllowed(!!(authState.user && authState.user.pages && authState.user.pages.customer));
var meetingsView = initMeetingsView({ toast, confirm: showAppConfirm });
var controlsView = initControlsView({ toast, confirm: showAppConfirm });
var memorySettingsView = initMemorySettings({ toast, confirm: showAppConfirm });
Object.assign(views, { homeView, customersView, memorySettingsView, salesHealthView, executiveView }); // for the files in studio/
var automationsView = initAutomationsView({
  toast,
  confirm: showAppConfirm,
  getUser: () => authState.user,
  openTask: (id) => openAnyTask(id),
});

// If the app started on one of these pages, load it now that the views exist.
if (els.viewTasks?.classList.contains('active')) refreshTasks();
if (els.viewChief?.classList.contains('active')) chiefOnOpen();
