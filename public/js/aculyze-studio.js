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

// Functions below that the files in studio/ call, through the stubs in studio/core.js.
registerStudioHooks({ closeAiDraft, escHtml, refreshInbox, renderInboxList, renderNotifyPanel, renderPendingAttachments, setInboxMode, setView, showAppConfirm, startThreadPolling, stopInboxPolling, teardownChannels, toast });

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
    // Giving work to AI employees is for managers, admins and founders (Tasks redesign stage 1).
    const canMakeTask = aiThread && role === 'user' && !deleted && !!msg.content && msg.content.trim().length >= 3
      && ['founder', 'admin', 'manager'].includes(authState.user && authState.user.role);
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
    openAnyTask(link.dataset.openTask);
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

startAuth(); // moved to studio/auth.js

startAdmin(); // moved to studio/admin.js

startApps(); // moved to studio/apps.js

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

startSettings(); // moved to studio/settings.js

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
Object.assign(views, { homeView, customersView, memorySettingsView, salesHealthView }); // for the files in studio/
var automationsView = initAutomationsView({
  toast,
  confirm: showAppConfirm,
  getUser: () => authState.user,
  openTask: (id) => openAnyTask(id),
});

// If the app started on one of these pages, load it now that the views exist.
if (els.viewTasks?.classList.contains('active')) refreshTasks();
if (els.viewChief?.classList.contains('active')) chiefOnOpen();
