/**
 * Apps (connect Gmail, Calendar and others) and the Gmail helpers.
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { executeIntegration, integrationConnect, integrationDetail, integrationDisconnect, integrationTest, listIntegrations } from '../api.js';
import { showAppConfirm, toast } from './core.js';
import { escHtml } from './zara.js';

/* ---------- Apps marketplace (uses existing /api/integrations) ---------- */
export const appsState = { categories: [], apps: [], selectedId: null, query: '', activeCategory: 'all' };

export const APP_STATUS_LABEL = {
  connected: 'Connected',
  not_connected: 'Not connected',
  reauth: 'Needs reconnect',
  not_configured: 'Needs setup',
  coming_soon: 'Coming soon',
};

export async function refreshApps() {
  try {
    const data = await listIntegrations();
    appsState.categories = data.categories || [];
    appsState.apps = data.apps || [];
  } catch { /* keep whatever we had */ }
  renderApps();
}

/* Flat Google Material icons for the Apps page — app id → { icon, color }.
   Falls back to the catalog emoji when an id is not mapped. */
export const APP_FLAT_ICONS = {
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

export function renderApps() {
  const root = document.getElementById('appsContent');
  if (!root) return;
  const on = appsState.apps.filter((a) => a.status === 'connected').length;
  const sum = document.getElementById('appsSummary');
  if (sum) sum.textContent = on ? `${on} app${on === 1 ? '' : 's'} connected.` : 'Connect the tools your team already uses.';

  // The search box and the choices are built once, so typing never loses the cursor.
  if (!root.querySelector('.apps-tools')) {
    root.innerHTML = `
      <div class="apps-tools">
        <div class="tm-search"><span class="material-symbols-outlined" aria-hidden="true">search</span><input type="search" id="appsSearch" placeholder="Search apps" aria-label="Search apps"></div>
        <select id="appsCategory" aria-label="Kind of app"></select>
      </div>
      <div id="appsList"></div>`;
    root.querySelector('#appsSearch').addEventListener('input', (e) => { appsState.query = e.target.value; renderApps(); });
    root.querySelector('#appsCategory').addEventListener('change', (e) => { appsState.activeCategory = e.target.value; renderApps(); });
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-app]');
      if (b) openAppDrawer(b.dataset.app);
    });
  }
  const pick = root.querySelector('#appsCategory');
  pick.innerHTML = `<option value="all">All kinds</option>${appsState.categories.filter((c) => appsState.apps.some((a) => a.category === c.id)).map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.label)}</option>`).join('')}`;
  pick.value = appsState.activeCategory || 'all';

  const q = appsState.query.trim().toLowerCase();
  const apps = appsState.apps.filter((a) => (pick.value === 'all' || a.category === pick.value)
    && (!q || `${a.name} ${a.desc || ''} ${a.category || ''}`.toLowerCase().includes(q)));
  const list = root.querySelector('#appsList');
  if (!apps.length) {
    list.innerHTML = `<p class="work-empty">${appsState.apps.length ? 'No app matches.' : 'The apps could not be loaded. Open this page again to retry.'}</p>`;
    return;
  }

  const icon = (a) => {
    const flat = APP_FLAT_ICONS[a.id];
    return flat
      ? `<span class="app-ico" aria-hidden="true" style="--app:${flat.color}"><span class="material-symbols-outlined">${flat.icon}</span></span>`
      : `<span class="app-ico" aria-hidden="true">${escHtml((a.icon || a.name || '').slice(0, 2))}</span>`;
  };
  const desc = (a) => escHtml(String(a.desc || '').replace(/\s*[—–-]\s*coming soon\b/i, '').replace(/\s—\s/g, ', '));
  const card = (a) => {
    const soon = a.status === 'coming_soon';
    const tone = a.status === 'connected' ? 'ok' : a.status === 'reauth' ? 'warn' : 'muted';
    const label = a.status === 'connected' ? 'Manage' : a.status === 'reauth' ? 'Reconnect' : a.status === 'not_configured' ? 'Details' : 'Connect';
    return `<li class="app-card">${icon(a)}
      <div class="app-text"><strong>${escHtml(a.name)}</strong><p>${desc(a)}</p></div>
      ${soon ? '' : `<div class="app-end"><span class="ex-chip is-${tone}">${escHtml(APP_STATUS_LABEL[a.status] || a.status || 'Available')}</span>
        <button type="button" class="utility-secondary" data-app="${escHtml(a.id)}" aria-label="${label}: ${escHtml(a.name)}">${label}</button></div>`}
    </li>`;
  };
  const group = (title, items) => (items.length ? `<section class="cc-section"><h3>${title}</h3><ul class="apps-grid">${items.map(card).join('')}</ul></section>` : '');
  const is = (...st) => apps.filter((a) => st.includes(a.status));
  list.innerHTML = group('Connected', is('connected', 'reauth'))
    + group('Available', apps.filter((a) => !['connected', 'reauth', 'coming_soon'].includes(a.status)).sort((a, b) => !!b.featured - !!a.featured))
    + group('Coming soon', is('coming_soon'));
}

export async function openAppDrawer(appId) {
  const drawer = document.getElementById('appDrawer');
  const body = document.getElementById('appDrawerBody');
  const title = document.getElementById('appDrawerTitle');
  if (!drawer || !body) return;
  appsState.selectedId = appId;
  if (title) title.textContent = (appsState.apps.find((a) => a.id === appId) || {}).name || 'App';
  body.innerHTML = '<p class="utility-status-line">Loading…</p>';
  drawer.hidden = false;
  document.getElementById('appDrawerClose')?.focus();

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
  const status = document.createElement('span');
  status.className = `ex-chip is-${detail.status === 'connected' ? 'ok' : detail.status === 'error' ? 'err' : detail.status === 'reauth' ? 'warn' : 'muted'}`;
  const statusText = {
    connected: 'Connected',
    not_configured: 'Needs setup',
    connecting: 'Connecting',
    disconnected: 'Not connected',
    error: 'Error',
    reauth: 'Needs reconnect',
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
      // Show connected account if connected
      if (detail.status === 'connected' && detail.account) {
        const accountRow = document.createElement('div');
        accountRow.className = 'settings-row utility-static';
        accountRow.innerHTML = `
          <div>
            <strong>Google account</strong>
            <small>${escHtml(detail.account)}</small>
          </div>
        `;
        body.appendChild(accountRow);
      }
    }
  } else {
    // API key apps - show generic config fields
    const configFields = [
      { label: 'System', value: detail.name || app.name || appId },
      { label: 'Address', value: detail.baseUrl || 'Not set yet' },
      { label: 'API key', value: detail.hasKey ? '••••••••••••' : 'Not set', masked: true },
    ];
    configFields.forEach((field) => {
      const row = document.createElement('div');
      row.className = 'settings-row utility-static';
      const left = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = field.label;
      const small = document.createElement('small');
      small.textContent = field.masked ? (detail.hasKey ? 'Saved on the server' : 'Not set yet') : field.value;
      left.appendChild(strong);
      left.appendChild(small);
      const right = document.createElement('div');
      right.className = 'setting-control';
      row.appendChild(left);
      if (field.masked) {
        const badge = document.createElement('span');
        badge.className = `ex-chip is-${detail.hasKey ? 'ok' : 'muted'}`;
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
    permsLabel.className = 'app-drawer-label';
    permsLabel.textContent = 'What it may do';
    body.appendChild(permsLabel);
    const ul = document.createElement('ul');
    ul.className = 'utility-perm-list';
    detail.permissions.forEach((p) => {
      const li = document.createElement('li');
      li.textContent = (p.label || p.id) + (isOAuthApp && detail.status === 'connected' && !p.granted ? ' (not allowed yet)' : '');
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
    testStrong.textContent = 'Last check';
    const testSmall = document.createElement('small');
    testSmall.textContent = `${detail.lastTest.label || ''} ${detail.lastTest.ms !== undefined ? `(${detail.lastTest.ms} ms)` : ''}`.trim();
    testLeft.appendChild(testStrong);
    testLeft.appendChild(testSmall);
    const testRight = document.createElement('div');
    testRight.className = 'setting-control';
    const testBadge = document.createElement('span');
    testBadge.className = `ex-chip is-${detail.lastTest.ok ? 'ok' : 'err'}`;
    testBadge.textContent = detail.lastTest.ok ? 'Working' : (detail.lastTest.label || 'Failed');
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
        searchEmails.textContent = 'Search emails';
        searchEmails.addEventListener('click', () => {
          triggerGmailSearchUI();
        });
        actions.appendChild(searchEmails);
      }

      // Gmail-specific: Add "Draft Email" button
      if (appId === 'gmail' && detail.granted && (detail.granted.includes('CREATE_DRAFT') || detail.granted.includes('SEND_EMAIL'))) {
        const draftEmail = document.createElement('button');
        draftEmail.type = 'button';
        draftEmail.className = 'utility-secondary';
        draftEmail.textContent = 'Write an email';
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
      const ok = await showAppConfirm({ title: `Disconnect ${detail.name || app.name || 'this app'}?`, detail: 'Zara and your AI employees stop using it until you connect it again.', okLabel: 'Disconnect' });
      if (!ok) return;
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
      verify.textContent = 'Check connection';
      verify.addEventListener('click', async () => {
        verify.disabled = true;
        verify.textContent = 'Checking…';
        try {
          const r = await integrationTest(appId);
          const ok = r && r.test && r.test.ok;
          toast(ok ? 'The connection works' : 'The connection does not work', ok ? 'info' : 'error');
          refreshApps();
          openAppDrawer(appId);
        } catch (err) {
          toast(err.message || 'The connection could not be checked', 'error');
        }
        verify.disabled = false;
        verify.textContent = 'Check connection';
      });
      actions.appendChild(verify);
    }
  } else if (detail.status === 'not_configured') {
    // Admin Setup Required message for OAuth apps
    if (isOAuthApp && detail.provider) {
      const setupNote = document.createElement('p');
      setupNote.className = 'utility-status-line';
      setupNote.textContent = `An administrator has to set up ${detail.provider.charAt(0).toUpperCase()}${detail.provider.slice(1)} sign-in on the server first.`;
      body.appendChild(setupNote);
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
    const errorNote = document.createElement('p');
    errorNote.className = 'tm-form-error';
    errorNote.textContent = 'The connection stopped working. Connect it again.';
    body.appendChild(errorNote);
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'utility-primary';
    again.textContent = 'Connect';
    again.addEventListener('click', () => startIntegrationConnect(appId, again));
    actions.appendChild(again);
  }
  body.appendChild(actions);

  const note = document.createElement('p');
  note.className = 'utility-status-line';
  if (isOAuthApp) {
    note.textContent = 'Sign-in details are stored encrypted on the server.';
  } else {
    note.textContent = 'The API key stays on the server and is never shown here.';
  }
  body.appendChild(note);
}

/**
 * Connect an app. OAuth apps (Google, Microsoft, Canva) answer with an
 * authorizationUrl: send the browser there; the provider redirects back to
 * /?app=<id>&status=connected|denied|error, handled by consumeAppRedirect().
 * API-key apps connect immediately.
 */
export async function startIntegrationConnect(appId, btn) {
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

export function closeAppDrawer() {
  const drawer = document.getElementById('appDrawer');
  if (drawer) drawer.hidden = true;
  appsState.selectedId = null;
}

/* ---------- Gmail UI helpers ---------- */

/** Show Gmail search interface in the app drawer */
export async function triggerGmailSearchUI() {
  const drawer = document.getElementById('appDrawer');
  const body = document.getElementById('appDrawerBody');
  if (!drawer || !body) return;

  // Build Gmail search UI
  body.innerHTML = '';

  const searchForm = document.createElement('div');
  searchForm.className = 'settings-form';
  searchForm.innerHTML = `
    <label class="ex-field">Search your email<input type="search" id="gmailSearchInput" placeholder="from:asha invoice"></label>
    <label class="ex-field">How many to show<input type="number" id="gmailMaxResults" value="8" min="1" max="8"></label>`;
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
  closeBtn.textContent = 'Back';
  closeBtn.addEventListener('click', () => {
    refreshApps();
    openAppDrawer('gmail');
  });
  body.appendChild(closeBtn);

  // Search button handler
  searchBtn.addEventListener('click', async () => {
    const q = document.getElementById('gmailSearchInput')?.value?.trim();
    const max = Number(document.getElementById('gmailMaxResults')?.value || 8);
    if (!q) return toast('Type what to search for', 'info');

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
          // Subjects and senders come from other people's email: always escaped.
          resultsDiv.innerHTML = `<p class="utility-status-line">${items.length} email${items.length === 1 ? '' : 's'} found. Ask Zara to open or summarise one.</p>
            <ul class="settings-list">${items.map((item) => `<li class="settings-row"><div><strong>${escHtml(item.title || '(no subject)')}</strong><small>${escHtml(item.meta || '')}</small></div></li>`).join('')}</ul>`;
        } else {
          resultsDiv.innerHTML = '<p class="utility-status-line">No email matches.</p>';
        }
      } else {
        resultsDiv.innerHTML = `<p class="utility-status-line">The search did not work. ${escHtml(result.detail || result.error || '')}</p>`;
      }
    } catch (err) {
      resultsDiv.innerHTML = `<p class="utility-status-line">The search did not work. ${escHtml(err.message || '')}</p>`;
    }

    searchBtn.disabled = false;
    searchBtn.textContent = 'Search';
  });
}

/** Open draft editor modal */
export function openDraftEditor() {
  // Create or reuse draft modal
  let modal = document.getElementById('draftModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'draftModal';
    modal.className = 'utility-overlay';
    modal.innerHTML = `
      <section class="utility-dialog" role="dialog" aria-modal="true" aria-labelledby="draftTitle">
        <header>
          <div><h2 id="draftTitle">Write an email</h2></div>
          <button class="icon-btn ghost" id="draftClose" type="button" aria-label="Close">×</button>
        </header>
        <div class="utility-content settings-form">
          <label class="ex-field">To<input type="email" id="draftTo" placeholder="asha@company.com"></label>
          <label class="ex-field">Subject<input type="text" id="draftSubject"></label>
          <label class="ex-field">Message<textarea id="draftBody" rows="6"></textarea></label>
          <p class="utility-status-line" id="draftStatus" role="status"></p>
          <div class="utility-actions">
            <button class="utility-secondary" id="draftCancel" type="button">Cancel</button>
            <button class="utility-primary" id="draftSend" type="button">Send</button>
          </div>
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
  modal.querySelector('#draftSubject').value = '';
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
  let busy = false; // typing while it sends must not bring the button back
  const updateState = () => {
    const valid = toInput.value.trim() && bodyInput.value.trim();
    sendBtn.disabled = busy || !valid;
  };

  // Set, not added: the window is reused, and a second handler would send the email twice.
  toInput.oninput = updateState;
  bodyInput.oninput = updateState;
  statusDiv.style.color = '';
  toInput.focus();

  sendBtn.onclick = async () => {
    const to = toInput.value.trim();
    const subject = subjectInput.value.trim();
    const body = bodyInput.value.trim();

    if (!isValidEmail(to)) {
      statusDiv.textContent = 'Please enter a valid email address.';
      return;
    }

    busy = true;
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
        statusDiv.textContent = 'Email sent.';
        statusDiv.style.color = 'var(--st-done)';
        setTimeout(() => { modal.hidden = true; }, 1500);
        return; // a sent email cannot be sent again by mistake
      } else {
        statusDiv.textContent = result.error || 'Failed to send email.';
        statusDiv.style.color = 'var(--danger)';
      }
    } catch (err) {
      statusDiv.textContent = err.message || 'Failed to send email.';
      statusDiv.style.color = 'var(--danger)';
    }

    sendBtn.textContent = 'Send';
    busy = false;
    sendBtn.disabled = false;
  };
}

/** Validate email format */
export function isValidEmail(address) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(String(address || '').trim());
}

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startApps() {
  document.getElementById('appDrawerClose')?.addEventListener('click', closeAppDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const draft = document.getElementById('draftModal');
    if (draft && !draft.hidden) { draft.hidden = true; return; }
    if (document.querySelector('.utility-overlay:not([hidden])')) return;
    if (document.getElementById('appDrawer')?.hidden === false) closeAppDrawer();
  });
}
