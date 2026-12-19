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
import { initLeadsView } from './leads-view.js';
import { initCustomersView } from './customers-view.js';
import { initMemorySettings } from './memory-view.js';
import { createMascot } from './mascot.js';
import { loadConversations, saveConversations, createConversation, autoTitleFrom, groupConversations, loadSettings, saveSettings, uid } from './store.js';
import { refreshMenu } from './shell.js';
import { agentKey, labelCells } from './work-ui.js';
import { aiDraft, aiEls, applyTheme, autoTitleConversation, chatOnScreen, chatState, els, generateConversationId, inboxState, isPlaceholderTitle, registerStudioHooks, salesState, saveConversationCache, savePrefs, saveSalesConversationCache, showAppConfirm, state, timeAgo, toast, VIEW_META, views } from './studio/core.js';
import { openSettings, refreshCommandCentre, startCommandCentre, startSettings } from './studio/settings.js';
import { authState, startAuth } from './studio/auth.js';
import { adminOpen, startAdmin } from './studio/admin.js';
import { appsState, refreshApps, startApps } from './studio/apps.js';
import { esc, loadSalesDashboard, startSalesDashboard } from './studio/sales-dashboard.js';
import { renderSalesConversationList, sendSalesMessage, showSalesConversationDetail, stopSales } from './studio/sales-agent.js';
import { closeAiDraft, openPeerConversation, refreshInbox, renderInboxList, renderNotifyPanel, renderPendingAttachments, startInbox, startInboxComposer, startInboxKeys, startInboxSearch, startInboxSend, startThreadPolling, stopInboxPolling } from './studio/inbox.js';
import { setInboxMode, startChannelTabs, startMemberPicker, teardownChannels } from './studio/channels.js';
import { answerActionsHtml, attachAnswerActions, autoGrowTextarea, chatStartHtml, conversationMatches, escHtml, plainPreview, removeThinking, renderConversationList, renderMessageBody, setChatTime, setListEmpty, showConversationList, showNewChat, showThinking, startZaraComposer, startZaraConversations, wideZara } from './studio/zara.js';

// Functions below that the files in studio/ call, through the stubs in studio/core.js.
registerStudioHooks({ openAnyTask, setInboxFocus, setView });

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
els.navLeads?.addEventListener('click', () => setView('leads'));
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
  const navMap = { zara: els.navZara, home: els.navHome, inbox: els.navInbox, sales: els.agentSales, apps: els.navApps, store: els.navStore, command: els.navCommand, settings: els.navSettings, admin: els.navAdmin, tasks: els.navTasks, chief: els.navChief, executive: els.navExecutive, automations: els.navAutomations, customer: els.navCustomer, research: els.navResearch, sdr: els.navSdr, data: els.navData, meetings: els.navMeetings, controls: els.navControls, deck: els.navDeck, health: els.navHealth, leads: els.navLeads };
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
  els.viewLeads?.classList.toggle('active', next === 'leads');
  if (next === 'leads' && typeof leadsView !== 'undefined' && leadsView) leadsView.onOpen();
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
  else if (next === 'leads') {
    showConversationList();
    if (els.workspaceTitle) els.workspaceTitle.textContent = 'Lead finder';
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

startZaraConversations(); // moved to studio/zara.js

startZaraComposer(); // moved to studio/zara.js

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
var leadsView = initLeadsView({ toast, confirm: showAppConfirm });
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
