/**
 * Admin: people, roles, Reports to, page permissions and AI employees; hides the pages a
 * person may not open (the server checks too).
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { adminCreateUser, adminDeleteUser, adminListUsers, adminPages, adminRevokeUserSessions, adminSetPermissions, adminUpdateUser, employeesInitialize, employeesList } from '../api.js';
import { refreshMenu } from '../shell.js';
import { labelCells } from '../work-ui.js';
import { applyAuthUser, authState } from './auth.js';
import { chatState, els, setView, showAppConfirm, state, toast, VIEW_META, views } from './core.js';
import { setInboxMode } from './channels.js';
import { esc } from './sales-dashboard.js';

/* ==========================================================================
   ADMIN — users, roles and per-page permissions ===========================
   Server is the source of truth (all /api/auth/users* routes are
   admin/founder-gated); this block only renders what the API returns.
   ========================================================================== */
export const adminState = {
  users: [],
  pages: [],        // ['home', 'inbox', …]
  roles: [],        // [{ id, label, defaults }]
  assignable: [],   // roles the signed-in actor may assign
  matrixUserId: null,
  draft: {},        // permission matrix edits before save
  employees: [],    // AI employees
};

export const adminEls = {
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

export const ADMIN_PAGE_LABELS = {
  home: 'Home', inbox: 'Inbox', zara: 'Zara', sales: 'Sales Agent',
  apps: 'Apps', store: 'Store', command: 'Command Centre', settings: 'Settings', admin: 'Admin',
  health: 'Sales Health', tasks: 'Tasks', chief: 'Chief of Staff', executive: 'Executive Agent', automations: 'Automations',
  customer: 'Customer Executive', research: 'Research Analyst', sdr: 'Sales Outreach', data: 'Data Analyst', meetings: 'Meeting Prep',
  controls: 'Agent Controls', deck: 'Deck Designer', leads: 'Lead finder',
};

export function adminShowError(el, msg) {
  if (!el) return;
  el.textContent = msg || '';
  el.hidden = !msg;
}

export function adminFmtDate(ts) {
  const n = Number(ts) || 0;
  if (!n) return '—';
  try {
    return new Date(n).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch { return '—'; }
}

/** Load catalogue + user list, then render. Called every time Admin opens. */
export async function adminLoad() {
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
      td.className = 'work-empty';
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
export function adminFillRoleSelect() {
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

export function adminRenderUsers() {
  const body = adminEls.rows;
  if (!body) return;
  body.innerHTML = '';
  const meId = (authState.user && authState.user.id) || '';

  if (!adminState.users.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'work-empty';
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
    strong.textContent = u.name || 'No name';
    tdName.appendChild(strong);
    if (u.id === meId) {
      const you = document.createElement('small');
      you.className = 'admin-you';
      you.textContent = 'You';
      tdName.appendChild(you);
    }

    const tdEmail = document.createElement('td');
    tdEmail.className = 'admin-email';
    tdEmail.textContent = u.email || '';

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
    permBtn.className = 'utility-secondary';
    permBtn.textContent = 'Pages';
    permBtn.setAttribute('aria-label', `Edit page access for ${u.name || u.email}`);
    permBtn.addEventListener('click', () => adminOpenMatrix(u));
    tdActions.appendChild(permBtn);

    const revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'utility-secondary';
    revokeBtn.textContent = 'Sign out all';
    revokeBtn.setAttribute('aria-label', `Sign out all sessions for ${u.name || u.email}`);
    revokeBtn.addEventListener('click', () => adminRevokeSessionsFlow(u));
    tdActions.appendChild(revokeBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'tm-danger-link';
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
  labelCells(document.getElementById('adminUserTable'));
}

export async function adminChangeLead(user, managerId, sel) {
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

export async function adminChangeRole(user, role, sel) {
  const prev = user.role || 'employee';
  if (role === prev) return;
  try {
    const res = await adminUpdateUser(user.id, { role });
    user.role = (res.user && res.user.role) || role;
    user.pages = (res.user && res.user.pages) || user.pages;
    toast(`${user.name || user.email} is now ${role}`, 'info');
    // If an admin demoted themselves, re-gate the nav immediately.
    if (authState.user && user.id === authState.user.id) applyAuthUser(res.user);
  } catch (err) {
    sel.value = prev;
    toast((err && err.message) || 'Could not update role', 'error');
  }
}

export async function adminDeleteUserFlow(user) {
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

export async function adminRevokeSessionsFlow(user) {
  const confirmed = await showAppConfirm({
    title: `Sign out ${user.name || user.email} everywhere?`,
    detail: 'All active sessions for this person will stop working. They can sign in again with their password.',
    okLabel: 'Sign out all',
    cancelLabel: 'Cancel',
  });
  if (!confirmed) return;
  try {
    await adminRevokeUserSessions(user.id);
    toast(`Signed out ${user.name || user.email} on all devices`, 'info');
  } catch (err) {
    toast((err && err.message) || 'Could not revoke sessions', 'error');
  }
}

/* ---- Permission matrix (Allow / Deny / Default per page) ---- */

export function adminOpenMatrix(user) {
  if (!adminEls.matrixCard) return;
  adminState.matrixUserId = user.id;
  // Draft starts from the raw overrides; absence = role default.
  adminState.draft = { ...(user.permissions || {}) };
  if (adminEls.matrixWho) {
    adminEls.matrixWho.textContent = user.name || user.email;
  }
  adminShowError(adminEls.matrixError, '');
  adminRenderMatrix(user);
  adminEls.matrixCard.hidden = false;
  const smooth = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  adminEls.matrixCard.scrollIntoView({ block: 'start', behavior: smooth });
}

export function adminRenderMatrix(user) {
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
    seg.className = 'work-seg admin-matrix-seg';
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', `${ADMIN_PAGE_LABELS[page] || page} access`);

    for (const [value, text] of [['default', 'Default'], ['allow', 'Allow'], ['deny', 'Block']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.value = value;
      b.textContent = text;
      b.dataset.access = `${page}:${value}`;
      b.setAttribute('aria-pressed', String(state_ === value));
      if (locked) b.disabled = true;
      b.addEventListener('click', () => {
        if (locked) return;
        if (value === 'default') delete adminState.draft[page];
        else adminState.draft[page] = value === 'allow';
        adminRenderMatrix(user);
        adminEls.matrix.querySelector(`[data-access="${page}:${value}"]`)?.focus(); // it was drawn again
      });
      seg.appendChild(b);
    }

    const eff = document.createElement('span');
    eff.className = `ex-chip is-${effective ? 'ok' : 'muted'}`;
    eff.textContent = effective ? 'Can open' : 'Hidden';
    eff.title = locked
      ? 'Admin page is limited to admin and founder roles.'
      : `Currently ${effective ? 'allowed' : 'blocked'} for this user`;

    row.append(label, seg, eff);
    wrap.appendChild(row);
  }
}

export async function adminSavePerms() {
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

export function adminCloseMatrix() {
  if (adminEls.matrixCard) adminEls.matrixCard.hidden = true;
  adminState.matrixUserId = null;
  adminState.draft = {};
}

/* ---- AI Employees ---- */

export function adminRenderAiEmployees() {
  const body = adminEls.empRows;
  if (!body) return;
  body.innerHTML = '';
  const employees = adminState.employees || [];
  const have = new Set(employees.map((e) => e.employee_code));
  document.getElementById('adminInitRow').hidden = CORE_AI_CODES.every((code) => have.has(code));
  body.innerHTML = employees.length ? employees.map((e) => {
    const title = e.designation && e.designation !== e.name ? `<small>${esc(e.designation)}</small>` : '';
    const on = e.status === 'active';
    return `<tr><td><strong>${esc(e.name || 'No name')}</strong>${title}</td><td>${esc(e.employee_code || '')}</td>
      <td><span class="ex-chip is-${on ? 'ok' : 'muted'}">${on ? 'Active' : esc(e.status || 'Unknown')}</span></td><td>${esc(adminFmtDate(e.created_at))}</td></tr>`;
  }).join('') : '<tr><td colspan="4" class="work-empty">No AI employees yet.</td></tr>';
  labelCells(document.getElementById('adminEmployeeTable'));
}

export const CORE_AI_CODES = ['AI-CHIEF-001', 'AI-CUSTOMER-001', 'AI-EXEC-001'];

export async function adminInitAiEmployees() {
  if (!adminEls.empInitBtn) return;
  adminEls.empInitBtn.disabled = true;
  adminShowError(adminEls.empError, '');
  try {
    const res = await employeesInitialize(CORE_AI_CODES);
    if (res.results) {
      for (const r of res.results) {
        if (r.created) toast(`Created ${r.employee?.name || r.code}`, 'success');
        else if (r.reason === 'already_exists') { /* skip */ }
        else toast(r.reason, 'warning');
      }
    }
    await adminLoad();
  } catch (err) {
    adminShowError(adminEls.empError, (err && err.message) || 'The AI employees could not be added.');
  } finally {
    if (adminEls.empInitBtn) adminEls.empInitBtn.disabled = false;
  }
}

export function adminShowForm(show) {
  if (!adminEls.form) return;
  adminEls.form.hidden = !show;
  document.getElementById('adminNewBtn')?.setAttribute('aria-expanded', String(show));
  adminShowError(adminEls.error, '');
  if (show) adminEls.name?.focus();
}

/** Called from setView('admin'). */
export function adminOpen() {
  adminCloseMatrix();
  adminShowForm(false);
  adminLoad();
}

/* ==========================================================================
   NAV GATING — hide pages the signed-in user may not open ==================
   The server enforces this too (requirePage on the data APIs + role-gated
   admin routes); this only keeps the sidebar honest.
   ========================================================================== */
export const NAV_PAGE_EL = {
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
  leads: () => els.navLeads,
};

export function applyNavGating() {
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

  if (typeof views.homeView !== 'undefined' && views.homeView) views.homeView.refresh();

  // Customers tab in the Inbox follows the Customer page permission.
  if (typeof views.customersView !== 'undefined' && views.customersView) {
    const canCustomers = !!(authState.user && pages && pages.customer);
    views.customersView.setAllowed(canCustomers);
    if (!canCustomers && chatState.mode === 'customers') setInboxMode('direct');
  }

  // If the view we're on just became forbidden, fall back to Home.
  if (pages && state.activeView && VIEW_META[state.activeView] && pages[state.activeView] === false) {
    setView('home');
  }
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startAdmin() {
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
      adminShowForm(false);
      await adminLoad();
    } catch (err) {
      adminShowError(adminEls.error, (err && err.message) || 'Could not create user.');
    } finally {
      if (adminEls.submit) adminEls.submit.disabled = false;
    }
  });
  document.getElementById('adminNewBtn')?.addEventListener('click', () => adminShowForm(adminEls.form.hidden));
  document.getElementById('adminCreateCancel')?.addEventListener('click', () => adminShowForm(false));

  adminEls.refresh?.addEventListener('click', () => adminLoad());
  adminEls.save?.addEventListener('click', adminSavePerms);
  adminEls.cancel?.addEventListener('click', adminCloseMatrix);
}
