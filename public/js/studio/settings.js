/**
 * Settings pages, the Store contact dialog and the command centre (plans, daily tasks,
 * employee plans, token usage).
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { loadEmployees as apiLoadEmployees, fetchStatus, loadTokenUsage, salesConnect, salesStatus } from '../api.js';
import { labelCells } from '../work-ui.js';
import { openAppDrawer } from './apps.js';
import { applyTheme, salesState, savePrefs, setView, showAppConfirm, state, toast, views } from './core.js';

/* ---------- Aculyze Store — contact / free-trial dialog ---------- */
export const storeContactOverlay = document.getElementById('storeContactOverlay');
export const storeContactContext = document.getElementById('storeContactContext');
export const storeContactMail = document.getElementById('storeContactMail');

export function openStoreContact(app, reason) {
  if (!storeContactOverlay) return;
  if (storeContactContext) {
    storeContactContext.textContent = reason
      ? `${reason}: ${app}. Our team replies within one business day.`
      : `Questions about ${app}? Our team replies within one business day.`;
  }
  if (storeContactMail) {
    const subject = reason ? `${app}: ${reason}` : `Aculyze Store: ${app}`;
    storeContactMail.href = `mailto:admin@aculyze.in?subject=${encodeURIComponent(subject)}`;
  }
  storeContactOverlay.hidden = false;
}

export function closeStoreContact() {
  if (storeContactOverlay) storeContactOverlay.hidden = true;
}

/* ============================================================
   COMMAND CENTRE — plan selection, daily tasks, report mail,
   employee plans and real token usage.

   Everything the page edits is persisted on this device under
   the `cc.*` localStorage keys (report recipient, tasks, plan,
   per-employee plans). Server-backed data — token usage and the
   employee list — is fetched fresh each time the page opens.
   ============================================================ */
export const ccStore = {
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

export const ccEls = {
  refresh: document.getElementById('ccRefresh'),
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

export function ccDayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 1234 → "1.2K", 4820000 → "4.8M" */
export function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e5 ? 0 : 1)}K`;
  return String(v);
}

/* ---- Plan selection (no billing yet — selection only) ---- */
export function ccApplyPlan(plan) {
  const isFree = plan !== 'agents';
  ccEls.planFree?.classList.toggle('selected', isFree);
  ccEls.planAgents?.classList.toggle('selected', !isFree);
  document.querySelectorAll('.cc-plan-btn').forEach((btn) => {
    const active = (btn.getAttribute('data-plan-select') === (isFree ? 'free' : 'agents'));
    btn.textContent = active ? 'Selected' : `Choose ${btn.getAttribute('data-plan-select') === 'agents' ? 'Agents' : 'Free'}`;
    btn.disabled = active;
  });
  if (ccEls.zaraPlanName) ccEls.zaraPlanName.textContent = isFree ? 'Free' : 'Agents';
  if (ccEls.zaraPlanLimit) {
    ccEls.zaraPlanLimit.textContent = isFree
      ? '200K tokens per person a day'
      : 'Unlimited tokens';
  }
}

/* ---- Daily tasks (a fresh list for every calendar day) ---- */
export function ccRenderTasks() {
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
    check.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">${task.done ? 'check_circle' : 'radio_button_unchecked'}</span>`;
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
    del.className = 'icon-btn ghost';
    del.setAttribute('aria-label', `Remove: ${task.text || 'this item'}`);
    del.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">delete</span>';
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

/* ---- Employees — plan details (roster from Aculyze LMS) ---- */
export async function ccRenderEmployees() {
  const body = ccEls.empBody;
  if (!body) return;
  const noteRow = (msg) => {
    body.innerHTML = '';
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.className = 'work-empty';
    td.textContent = msg;
    tr.appendChild(td);
    body.appendChild(tr);
  };

  try {
    const data = await apiLoadEmployees();
    const list = (data && data.employees) || [];
    if (!list.length) {
      noteRow('The LMS has no employees yet.');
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
        const mail = document.createElement('small');
        mail.className = 'cc-mail';
        mail.textContent = emp.email;
        tdName.appendChild(mail);
      }

      const tdRole = document.createElement('td');
      tdRole.textContent = emp.role || 'Not set';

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
      tdLimit.textContent = plan === 'free' ? '200K tokens' : 'Unlimited';

      select.addEventListener('change', () => {
        const all = ccStore.get('empPlans', {});
        all[id] = select.value;
        ccStore.set('empPlans', all);
        tdLimit.textContent = select.value === 'free' ? '200K tokens' : 'Unlimited';
        toast(`${emp.name || 'Employee'} is on the ${select.value === 'free' ? 'Free' : 'Agents'} plan`, 'info');
      });

      tdPlan.appendChild(select);
      tr.append(tdName, tdRole, tdPlan, tdLimit);
      body.appendChild(tr);
    }
    labelCells(document.getElementById('ccEmpTable'));
  } catch (err) {
    noteRow(`The employees could not be loaded from the LMS.${err && err.message ? ` ${err.message}` : ''}`);
  }
}

/* ---- Token usage (server-side accounting, data/ai-usage.json) ---- */
export async function ccRefreshUsage() {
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
      if (el) el.textContent = '–';
    }
  }
}

/* ---- Time left until the daily limit starts again ---- */
export function ccTickReset() {
  const el = ccEls.resetIn;
  if (!el || state.activeView !== 'command') return;
  const now = new Date();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const s = Math.max(0, Math.floor((midnight.getTime() - now.getTime()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s - h * 3600) / 60);
  const text = h ? `${h} h ${m} min` : `${m} min`;
  if (el.textContent !== text) el.textContent = text;
}

/* ---- Open/refresh the whole page ---- */
export function refreshCommandCentre() {
  ccApplyPlan(ccStore.get('plan', 'free'));
  ccRenderTasks();
  ccRenderEmployees();
  ccRefreshUsage();
  ccTickReset();
}

/* ==========================================================================
   SETTINGS ================================== */

export const $ = (sel) => document.querySelector(sel);
export const $$ = (sel) => document.querySelectorAll(sel);

export const settingsBack = $('#settingsBack');

export function openSettings(page) {
  setView('settings');
  syncSettingsForm();
  refreshSalesPluginStatus();
  refreshAccountProvider();
  const target = page || 'account';
  showSettingsPage(target);
}
export function showSettingsPage(page) {
  if (page === 'memory' && typeof views.memorySettingsView !== 'undefined' && views.memorySettingsView) views.memorySettingsView.load();
  $$('.spanel').forEach((s) => s.classList.toggle('active', s.dataset.page === page));
  $$('.snav-item').forEach((b) => {
    const p = b.dataset.page;
    const active = p === page || (page === 'sales-detail' && p === 'apps');
    b.setAttribute('aria-selected', String(active));
    b.tabIndex = active ? 0 : -1;
    if (active) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

export function syncSettingsForm() {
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
  $('#setTemp').value = state.prefs.temperature ?? 0.7;
  $('#setTempValue').textContent = $('#setTemp').value;
  $('#setMaxTokens').value = state.prefs.maxTokens || 2048;
  const setSwitch = (id, on) => {
    const wrap = document.getElementById(id);
    if (!wrap) return;
    const input = wrap.tagName === 'LABEL' ? wrap.querySelector('input') : wrap;
    if (input) input.checked = !!on;
  };
  $$('#themeGroup button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.value === state.prefs.theme));
  });
  setSwitch('setCompact', state.prefs.compact);
  setSwitch('setAnimations', state.prefs.animations !== false);
  setSwitch('setVoiceReplies', !!state.prefs.voiceReplies);
  setSwitch('setWebResearch', !!state.prefs.webResearch);
}

export async function refreshSalesPluginStatus({ fillFields = true } = {}) {
  const line = $('#salesStatusLine');
  line.textContent = 'Checking…';
  try {
    const s = await salesStatus();
    if (fillFields) {
      $('#setSalesProvider').value = s.providerName || '';
      $('#setSalesUrl').value = s.baseUrl || '';
      $('#setSalesKey').value = '';
      $('#setSalesKey').dataset.saved = s.hasKey ? '1' : '';
      $('#setSalesKey').placeholder = s.hasKey ? 'Saved. Paste a new key to change it.' : 'Paste the API key';
      $('#setSalesUse input').checked = !!s.inUse;
    }
    if (!s.connected) {
      line.textContent = 'Not connected';
      setSalesCard('down', 'Off');
    } else if (s.lastTest && s.lastTest.ok) {
      line.textContent = `Connected to ${s.providerName}. The last check worked.`;
      setSalesCard('ok', s.inUse ? 'In use' : 'Paused');
    } else if (s.lastTest && !s.lastTest.ok) {
      line.textContent = `Saved for ${s.providerName}, but the last check failed${s.lastTest.error ? `: ${s.lastTest.error}` : s.lastTest.status ? ` (error ${s.lastTest.status})` : ''}.`;
      setSalesCard('err', 'Check failed');
    } else {
      line.textContent = `Connected to ${s.providerName}.`;
      setSalesCard('ok', s.inUse ? 'In use' : 'Paused');
    }
    return s;
  } catch {
    line.textContent = 'The server did not answer.';
    setSalesCard('err', 'Unknown');
    return null;
  }
}

export function setSalesCard(kind, text) {
  const card = $('#salesCardStatus');
  if (!card) return;
  card.textContent = text;
  card.className = `ex-chip is-${{ ok: 'ok', err: 'err' }[kind] || 'muted'}`;
}
export const bindSwitch = (id, key, after) => {
  const wrap = document.getElementById(id);
  if (!wrap) return;
  const input = wrap.tagName === 'LABEL' ? wrap.querySelector('input') : wrap;
  if (!input) return;
  input.addEventListener('change', (e) => {
    state.prefs[key] = e.target.checked;
    savePrefs();
    if (after) after(e.target.checked);
  });
};

/* ---------- Account panel provider status ---------- */
export async function refreshAccountProvider() {
  const line = document.getElementById('accountProvider');
  const badge = document.getElementById('accountProviderStatus');
  if (!line || !badge) return;
  try {
    const s = await fetchStatus();
    line.textContent = { lmstudio: 'LM Studio', nvidia: 'NVIDIA', hybrid: 'NVIDIA, with LM Studio as backup' }[s.provider] || s.provider;
    badge.textContent = s.status === 'connected' ? 'Online' : 'Offline';
    badge.className = `ex-chip is-${s.status === 'connected' ? 'ok' : 'err'}`;
  } catch {
    line.textContent = 'The server did not answer.';
    badge.textContent = 'Offline';
    badge.className = 'ex-chip is-err';
  }
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startCommandCentre() {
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

  document.querySelectorAll('[data-plan-select]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const plan = btn.getAttribute('data-plan-select') === 'agents' ? 'agents' : 'free';
      ccStore.set('plan', plan);
      ccApplyPlan(plan);
      toast(plan === 'agents'
        ? 'Agents plan chosen. There is no payment yet.'
        : 'Free plan chosen', 'info');
    });
  });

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
  setInterval(ccTickReset, 1000);
  ccEls.refresh?.addEventListener('click', () => {
    refreshCommandCentre();
    toast('Numbers updated', 'info');
  });
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startSettings() {
  loadDeploymentReadiness();
  $('#salesConnectBtn')?.addEventListener('click', async () => {
    const btn = $('#salesConnectBtn');
    const providerName = $('#setSalesProvider').value.trim();
    const baseUrl = $('#setSalesUrl').value.trim();
    const apiKey = $('#setSalesKey').value.trim();
    const saved = $('#setSalesKey').dataset.saved === '1'; // an empty box keeps the saved key
    if (!providerName || !baseUrl || !(apiKey || saved)) {
      toast('Fill in the system name, the API address and the API key.', 'error');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    $('#salesStatusLine').textContent = 'Testing connection…';
    try {
      const r = await salesConnect({ providerName, baseUrl, ...(apiKey ? { apiKey } : {}), inUse: $('#setSalesUse input').checked });
      if (r.test && r.test.ok) toast(`${providerName} is connected`, 'success');
      else if (r.test && !r.test.ok) toast(`Saved, but the check failed: ${r.test.error || `error ${r.test.status}`}`, 'error');
      else toast('Saved');
    } catch (err) {
      toast(err.hint ? `${err.message} ${err.hint}` : err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save and test';
      await refreshSalesPluginStatus();
    }
  });

  $('#setSalesUse')?.addEventListener('change', async (e) => {
    try {
      await salesConnect({ inUse: e.target.checked });
      toast(e.target.checked ? 'Sales Agent now uses this data' : 'Sales Agent stopped using this data');
    } catch (err) {
      e.target.checked = !e.target.checked;
      toast(err.message || 'Could not change it', 'error');
    }
    await refreshSalesPluginStatus({ fillFields: false });
  });

  $('#salesKeyEye')?.addEventListener('click', () => {
    const key = $('#setSalesKey');
    const show = key.type === 'password';
    key.type = show ? 'text' : 'password';
    $('#salesKeyEye').setAttribute('aria-label', show ? 'Hide API key' : 'Show API key');
    $('#salesKeyEye').textContent = show ? 'Hide' : 'Show';
  });

  settingsBack?.addEventListener('click', () => showSettingsPage('apps'));

  $$('.snav-item')?.forEach((b) =>
    b.addEventListener('click', () => showSettingsPage(b.dataset.page))
  );

  /* ---------- Settings form listeners ---------- */
  $('#setModel')?.addEventListener('change', (e) => {
    state.prefs.model = e.target.value;
    savePrefs();
  });
  $('#setTemp')?.addEventListener('change', (e) => {
    state.prefs.temperature = Number(e.target.value); // 0 is a real choice
    savePrefs();
  });
  $('#setTemp')?.addEventListener('input', (e) => { $('#setTempValue').textContent = e.target.value; });
  $('#setMaxTokens')?.addEventListener('change', (e) => {
    state.prefs.maxTokens = Number(e.target.value) || 2048;
    savePrefs();
  });
  $$('#themeGroup button')?.forEach((b) =>
    b.addEventListener('click', () => {
      state.prefs.theme = b.value;
      savePrefs();
      applyTheme(b.value);
      $$('#themeGroup button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    })
  );
  bindSwitch('setCompact', 'compact', (on) => document.body.classList.toggle('compact', !!on));
  bindSwitch('setAnimations', 'animations', (on) => document.body.classList.toggle('no-animations', !on));
  bindSwitch('setVoiceReplies', 'voiceReplies');
  bindSwitch('setWebResearch', 'webResearch');

  /* ---------- Settings navigation buttons ---------- */
  $('#manageSalesBtn')?.addEventListener('click', () => showSettingsPage('sales-detail'));
  $('#appsBtn')?.addEventListener('click', () => {
    setView('apps');
  });
  $('#settingsLmsBtn')?.addEventListener('click', () => { setView('apps'); openAppDrawer('aculyze-lms'); });
  $('#clearLocalData')?.addEventListener('click', async () => {
    const ok = await showAppConfirm({ title: 'Delete all chats in this browser?', detail: 'Your Zara and Sales Agent chats are deleted for good. Inbox messages stay.', okLabel: 'Delete chats' });
    if (!ok) return;
    try {
      localStorage.removeItem('aculyze.studio.conversations.v1');
      localStorage.removeItem('aculyze.studio.threads.v1');
      localStorage.removeItem('aculyze.studio.sales-conversations.v1');
      state.conversationCache = [];
      state.threads = [];
      state.selectedConversationId = null;
      salesState.conversationCache = [];
      salesState.selectedConversationId = null;
      toast('Chats deleted');
    } catch { toast('The chats could not be deleted', 'error'); }
  });
}

/** Render the admin-only deployment checklist without exposing secrets. */
export async function loadDeploymentReadiness() {
  const root = document.getElementById('deploymentReadiness');
  if (!root) return;
  try {
    const response = await fetch('/api/deployment/readiness', { credentials: 'include' });
    if (response.status === 401 || response.status === 403) { root.hidden = true; return; }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not read deployment readiness.');
    root.innerHTML = '';
    const headline = document.createElement('div');
    headline.className = 'settings-row';
    const heading = document.createElement('strong');
    heading.textContent = data.ready ? 'Ready for deployment' : 'Needs attention';
    const note = document.createElement('small');
    note.textContent = `${data.identity?.name || 'Company'} · ${data.identity?.id || 'unknown deployment'}`;
    headline.append(heading, note);
    root.appendChild(headline);
    (data.checks || []).forEach((check) => {
      const row = document.createElement('div');
      row.className = 'settings-row deployment-check';
      const copy = document.createElement('div');
      const label = document.createElement('strong');
      label.textContent = check.label || 'Configuration check';
      const detail = document.createElement('small');
      detail.textContent = check.detail || '';
      copy.append(label, detail);
      const status = document.createElement('span');
      status.className = `ex-chip ${check.ok ? 'connected' : 'action'}`;
      status.textContent = check.ok ? 'Ready' : 'Fix';
      row.append(copy, status);
      root.appendChild(row);
    });
    (data.recovery || []).forEach((text) => {
      const row = document.createElement('div');
      row.className = 'settings-row';
      const copy = document.createElement('div');
      const label = document.createElement('strong');
      label.textContent = 'Recovery note';
      const detail = document.createElement('small');
      detail.textContent = text;
      copy.append(label, detail);
      row.appendChild(copy);
      root.appendChild(row);
    });
  } catch (err) {
    root.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'settings-row';
    row.textContent = err?.message || 'Deployment readiness is unavailable.';
    root.appendChild(row);
  }
}
