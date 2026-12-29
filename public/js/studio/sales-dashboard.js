/**
 * The old sales dashboard with live numbers from the Aculyze LMS.
 *
 * Moved out of aculyze-studio.js in Phase 06 stage 2 (plan: docs/plan-split-studio-js.md). The code
 * is as it was; top-level work runs in the start function(s), which aculyze-studio.js calls at
 * the same point as before.
 */
import { showAppConfirm, state, toast } from './core.js';
import { $ } from './settings.js';
import { authState } from './auth.js';

/* ==========================================================================
   SALES DASHBOARD — live data from Aculyze LMS
   ========================================================================== */
export let salesDashboardState = { connected: false, permission: false, lastUpdated: null, pages: { sales: 1, leads: 1, customers: 1 } };
export let salesRecommendationsState = { rows: [], team: [], loaded: false };

/* Sections hidden while a non-success state is shown (markup is preserved so
   Retry can restore real data without a page reload). */
export const SALES_SECTIONS_SEL = '#salesKpis, #view-sales .sd-row, #view-sales .customers-table-panel';

export const SALES_STATE_MESSAGES = {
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

export function setSalesSectionsVisible(show) {
  document.querySelectorAll(SALES_SECTIONS_SEL).forEach((el) => { el.hidden = !show; });
}

/** Header live pill: connecting / live / error + last-updated timestamp. */
export function setSalesLive(state, timeText) {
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
export function setRefreshBusy(busy) {
  const btn = document.getElementById('salesRefresh');
  if (!btn) return;
  btn.classList.toggle('is-busy', !!busy);
  btn.disabled = !!busy;
  const label = btn.querySelector('span');
  if (label) label.textContent = busy ? 'Refreshing…' : 'Refresh data';
}

/** HTML-escape LMS strings; never let objects reach innerHTML. */
export function esc(v) {
  if (v === null || v === undefined || v === '') return '-';
  if (typeof v === 'object') return '-'; // guards against [object Object]
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** `assigned_employee: { id, name }` → name; falls back to plain string fields. */
export function employeeName(r) {
  const e = r && r.assigned_employee;
  if (e && typeof e === 'object') return e.name || (e.id != null ? `#${e.id}` : '-');
  return r && (r.employee || r.assignee) || '-';
}

/** ISO timestamps → YYYY-MM-DD for compact table cells. */
export function dateOnly(v) {
  if (!v) return '-';
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s;
}

/** Read { error, category, label } from a failed backend response. */
export async function readSalesError(res) {
  const data = await res.json().catch(() => ({}));
  return { status: res.status, category: data.category || '', label: data.label || '', error: data.error || '' };
}

/** Map a failed response to one of SALES_STATE_MESSAGES' keys. */
export function salesErrorType(info) {
  const byStatus = { 401: 'auth', 403: 'permission', 404: 'not_found', 409: 'disconnected', 422: 'validation', 429: 'rate_limited' };
  const byCategory = {
    invalid_key: 'auth', permission: 'permission', not_found: 'not_found',
    not_connected: 'disconnected', validation: 'validation', rate_limited: 'rate_limited',
    server_unavailable: 'unavailable',
  };
  return byCategory[info.category] || byStatus[info.status] || 'unavailable';
}

/** Transient LMS failures worth one silent automatic retry before erroring. */
export const SALES_TRANSIENT_ERRORS = new Set(['unavailable', 'network', 'rate_limited']);
const DASHBOARD_REQUEST_TIMEOUT_MS = 35000;

function recommendationTime(value) {
  const d = value ? new Date(value) : null;
  return d && Number.isFinite(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}

export function renderSalesRecommendations(rows = [], asOf = '', team = []) {
  const root = document.getElementById('salesRecommendations');
  const list = document.getElementById('salesRecommendationList');
  const source = document.getElementById('salesRecommendationsSource');
  if (!root || !list) return;
  salesRecommendationsState.rows = Array.isArray(rows) ? rows : [];
  salesRecommendationsState.team = Array.isArray(team) ? team : [];
  salesRecommendationsState.loaded = true;
  root.hidden = false;
  if (source) source.textContent = asOf ? `Checked ${recommendationTime(asOf)}` : '';
  if (!salesRecommendationsState.rows.length) {
    list.innerHTML = '<p class="sales-recommendations-empty">No urgent next action found in the current LMS data.</p>';
    return;
  }
  list.innerHTML = salesRecommendationsState.rows.map((r) => {
    const lifecycle = r.state || {};
    const status = lifecycle.status || 'open';
    const assigned = lifecycle.assignedTo || (authState.user && authState.user.id) || '';
    const assignee = salesRecommendationsState.team.length > 1 && status === 'open' ? `
      <label class="sales-recommendation-assignee">Assign to
        <select data-recommendation-assignee="${esc(r.id)}">
          ${salesRecommendationsState.team.map((person) => `<option value="${esc(person.id)}"${person.id === assigned ? ' selected' : ''}>${esc(person.name)}</option>`).join('')}
        </select>
      </label>` : '';
    const controls = status === 'task_created'
      ? '<span class="sales-recommendation-state is-done">Task created</span>'
      : status === 'dismissed' || status === 'handled'
        ? `<button type="button" class="utility-secondary" data-recommendation-action="restore" data-recommendation-id="${esc(r.id)}">Restore</button>`
        : `<button type="button" class="utility-secondary sales-recommendation-task" data-recommendation-action="task" data-recommendation-id="${esc(r.id)}">Create task</button>
           <button type="button" class="sales-recommendation-link" data-recommendation-action="handled" data-recommendation-id="${esc(r.id)}">Already handled</button>
           <button type="button" class="sales-recommendation-link" data-recommendation-action="dismiss" data-recommendation-id="${esc(r.id)}">Dismiss</button>`;
    return `
    <article class="sales-recommendation" data-recommendation-id="${esc(r.id)}">
      <div class="sales-recommendation-copy">
        <span class="sales-recommendation-kind is-${esc(r.priority || 'medium')} ${status !== 'open' ? 'is-closed' : ''}">${esc(r.kind === 'hot_lead' ? 'Hot lead' : 'Stalled proposal')} · ${esc(status.replace('_', ' '))}</span>
        <h3>${esc(r.title)}</h3>
        <p>${esc(r.reason)}</p>
        <small>${esc(r.action)}</small>
      </div>
      <div class="sales-recommendation-actions">${assignee}${controls}</div>
    </article>
  `;
  }).join('');
}

export async function loadSalesRecommendations() {
  const root = document.getElementById('salesRecommendations');
  if (!root) return;
  try {
    const res = await fetchSalesDashboard('/api/sales/recommendations', { timeoutMs: 20000 });
    if (!res.ok) { root.hidden = true; return; }
    const data = await res.json();
    renderSalesRecommendations(data.recommendations || [], data.asOf, data.team || []);
  } catch (err) {
    console.warn('[sales-dashboard] recommendations failed:', err && err.message);
    root.hidden = true;
  }
}

async function recommendationRequest(id, method, body) {
  const res = await fetch(`/api/sales/recommendations/${encodeURIComponent(id)}`, {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Recommendation update failed.');
  return data;
}

export async function createSalesRecommendationTask(id, button) {
  const rec = salesRecommendationsState.rows.find((row) => row.id === id);
  const userId = authState.user && authState.user.id;
  if (!rec || !userId || !button || button.disabled) return;
  const article = button.closest('[data-recommendation-id]');
  const assignee = article?.querySelector('[data-recommendation-assignee]')?.value || userId;
  const confirmed = await showAppConfirm({
    title: 'Create follow-up task?',
    detail: 'This creates a task for you. Nothing is sent to the customer automatically.',
    okLabel: 'Create task',
    preview: [
      { label: 'Task', value: rec.taskTitle || rec.title },
      { label: 'Reason', value: rec.reason || '' },
      { label: 'Suggested action', value: rec.action || '' },
    ],
  });
  if (!confirmed) return;
  button.disabled = true;
  button.textContent = 'Creating…';
  try {
    const data = await fetch(`/api/sales/recommendations/${encodeURIComponent(id)}/task`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assignedTo: assignee, dueDate: new Date(Date.now() + 86400000).toISOString() }),
    });
    const body = await data.json().catch(() => ({}));
    if (!data.ok) throw new Error(body.error || 'Could not create task.');
    rec.state = body.state || { status: 'task_created', taskId: body.task?.id, assignedTo: assignee };
    renderSalesRecommendations(salesRecommendationsState.rows, '', salesRecommendationsState.team);
    toast('Task created for you');
  } catch (err) {
    button.disabled = false;
    button.textContent = 'Create task';
    toast(`Could not create task: ${err?.message || 'Please try again.'}`, 'error');
  }
}

export async function updateSalesRecommendation(id, action) {
  const rec = salesRecommendationsState.rows.find((row) => row.id === id);
  if (!rec) return;
  const status = action === 'dismiss' ? 'dismissed' : action === 'handled' ? 'handled' : 'open';
  try {
    const data = await recommendationRequest(id, 'PATCH', { status });
    rec.state = data.state;
    renderSalesRecommendations(salesRecommendationsState.rows, '', salesRecommendationsState.team);
    toast(status === 'open' ? 'Recommendation restored' : status === 'handled' ? 'Marked as handled' : 'Recommendation dismissed');
  } catch (err) {
    toast(err?.message || 'Could not update recommendation.', 'error');
  }
}

async function assignSalesRecommendation(id, assignedTo) {
  const rec = salesRecommendationsState.rows.find((row) => row.id === id);
  if (!rec || !assignedTo) return;
  try {
    const data = await recommendationRequest(id, 'PATCH', { assignedTo });
    rec.state = data.state;
    toast('Recommendation assigned');
  } catch (err) {
    toast(err?.message || 'Could not assign recommendation.', 'error');
    renderSalesRecommendations(salesRecommendationsState.rows, '', salesRecommendationsState.team);
  }
}

/** A browser-side deadline prevents one stalled LMS request from freezing the page forever. */
export async function fetchSalesDashboard(url, { timeoutMs = DASHBOARD_REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function resetSalesDashboardPages() {
  salesDashboardState.pages = { sales: 1, leads: 1, customers: 1 };
}

function renderTablePagination(id, resource, pagination) {
  const el = document.getElementById(id);
  if (!el) return;
  const p = pagination || {};
  const current = Math.max(1, Number(p.currentPage ?? p.current_page) || 1);
  const last = Math.max(current, Number(p.lastPage ?? p.last_page) || 1);
  const total = Math.max(0, Number(p.total) || 0);
  if (last <= 1) { el.innerHTML = ''; return; }
  const previous = current > 1 ? `<button type="button" data-sales-page="${resource}" data-page="${current - 1}">Previous</button>` : '';
  const next = current < last ? `<button type="button" data-sales-page="${resource}" data-page="${current + 1}">Next</button>` : '';
  el.innerHTML = `<span>Page ${current} of ${last} · ${total.toLocaleString()} records</span>${previous}${next}`;
}

/**
 * Auto-retry once for transient errors (LMS timeout, 5xx, rate limit).
 * Returns true when a retry was launched (its result already rendered the
 * dashboard or the error), false when the error should be shown as-is.
 */
export async function salesAutoRetry(type, attempt) {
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

export async function loadSalesDashboard(attempt = 0) {
  const note = document.getElementById('salesDataNote');
  showSalesState('loading');
  setRefreshBusy(true);
  setSalesLive('loading', document.getElementById('salesLastUpdated')?.textContent || '');

  const dateFrom = document.getElementById('salesDateFrom')?.value || '';
  const dateTo = document.getElementById('salesDateTo')?.value || '';
  const range = [];
  if (dateFrom) range.push(`date_from=${encodeURIComponent(dateFrom)}`);
  if (dateTo) range.push(`date_to=${encodeURIComponent(dateTo)}`);
  const search = document.getElementById('salesSearch')?.value.trim() || '';
  const employee = document.getElementById('salesEmployee')?.value.trim() || '';
  const status = document.getElementById('salesStatus')?.value || '';
  const temperature = document.getElementById('salesTemperature')?.value || '';
  const pages = salesDashboardState.pages || { sales: 1, leads: 1, customers: 1 };
  const summaryQuery = new URLSearchParams();
  if (dateFrom) summaryQuery.set('date_from', dateFrom);
  if (dateTo) summaryQuery.set('date_to', dateTo);
  if (search) summaryQuery.set('customer', search);
  if (employee) summaryQuery.set('employee', employee);
  if (status) summaryQuery.set('status', status);
  const summaryQs = summaryQuery.toString() ? `?${summaryQuery}` : '';
  const recordUrl = (resource) => {
    const q = new URLSearchParams({ resource, page: String(pages[resource] || 1), per_page: '10' });
    if (search) q.set(resource === 'sales' ? 'customer' : 'q', search);
    if (employee) q.set('employee', employee);
    if (resource !== 'customers' && status) q.set('status', status);
    if (resource === 'leads' && temperature) q.set('temperature', temperature);
    if (dateFrom) q.set('date_from', dateFrom);
    if (dateTo) q.set('date_to', dateTo);
    return `/api/sales/records?${q}`;
  };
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
  const pagination = { sales: null, leads: null, customers: null };
  try {
    const results = await Promise.allSettled([
      fetchSalesDashboard(`/api/sales/summary${summaryQs}`),
      fetchSalesDashboard(recordUrl('sales')),
      fetchSalesDashboard(recordUrl('leads')),
      fetchSalesDashboard(recordUrl('customers')),
    ]);
    const [sResult, salesResult, leadsResult, customersResult] = results;

    // Summary drives KPIs + charts — a failure here is a dashboard failure.
    if (sResult.status === 'rejected') throw sResult.reason;
    const sRes = sResult.value;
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
    for (const [result, setter, key] of [
      [salesResult, (d) => { salesRows = d; }, 'sales'],
      [leadsResult, (d) => { leadsRows = d; }, 'leads'],
      [customersResult, (d) => { customersRows = d; }, 'customers'],
    ]) {
      if (result.status === 'rejected') continue; // Keep the summary usable if one table is unavailable.
      const res = result.value;
      if (res.ok) {
        const data = await res.json();
        setter(data.rows || []);
        pagination[key] = data.pagination || null;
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
  renderTablePagination('salesTablePagination', 'sales', pagination.sales);
  renderTablePagination('leadsTablePagination', 'leads', pagination.leads);
  renderTablePagination('customersTablePagination', 'customers', pagination.customers);
  loadSalesRecommendations();
}

/**
 * KPI delta chips + sparklines — computed from by_month only (no invented stats).
 * Delta = latest month vs previous month for revenue and orders; sparkline = the
 * full monthly series. Cards with no series (customers) are left untouched.
 */
export function renderKpiDeltas(byMonth) {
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
export const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAME_TO_IDX = (() => {
  const names = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const map = {};
  names.forEach((n, i) => { map[n] = i; map[n.slice(0, 3)] = i; });
  return map;
})();

/** Parse a by_month label into { y, mo, fmt } — supports 2026-09, 09/2026, Sep 2026. */
export function parseMonthKey(key) {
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

export function formatMonthKey(y, mo, fmt) {
  const pad = (n) => String(n).padStart(2, '0');
  if (fmt === 'my') return `${pad(mo)}/${y}`;
  if (fmt === 'nameY') return `${MONTH_ABBR[mo - 1]} ${y}`;
  return `${y}-${pad(mo)}`;
}

/** Chronological, gap-free { month, total_sales, orders } series (gaps = 0). */
export function normalizeByMonth(byMonth, extendToCurrent) {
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

export const SD_SVG_NS = 'http://www.w3.org/2000/svg';
export function sdSvg(tag, attrs) {
  const el = document.createElementNS(SD_SVG_NS, tag);
  Object.keys(attrs || {}).forEach((k) => el.setAttribute(k, attrs[k]));
  return el;
}

/** Round an axis maximum up to 1 / 2 / 2.5 / 5 × 10^k. */
export function chartNiceMax(v) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

export function chartAxisNum(v) {
  if (Math.abs(v) >= 10000) return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
  return Math.round(v).toLocaleString();
}

/**
 * Month line chart shared by Revenue performance + Orders trend.
 * Horizontal grid + value axis, gradient area/line, current-month band,
 * emphasised latest point, thinned labels — and a readable single-point
 * state instead of the degenerate triangle.
 */
export function renderMonthChart({ svgId, emptyId, series, valueKey, colors, fallbackHeight, idPrefix }) {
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
export function renderSalesChart(series) {
  renderMonthChart({
    svgId: 'revenueChart', emptyId: 'revenueChartEmpty', series,
    valueKey: 'total_sales', colors: ['currentColor', 'currentColor'], fallbackHeight: 288, idPrefix: 'revGrad',
  });
}

/** Orders trend line chart (by_month.orders). */
export function renderOrdersChart(series) {
  renderMonthChart({
    svgId: 'ordersChart', emptyId: 'ordersChartEmpty', series,
    valueKey: 'orders', colors: ['currentColor', 'currentColor'], fallbackHeight: 208, idPrefix: 'ordGrad',
  });
}

/** "This month" / "Previous month" (+ peak) chips for the Revenue panel. */
export function renderRevenueMetrics(series, currency) {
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
export function renderEmployeeBars(byEmployee) {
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
export function renderStatusDonut(byStatus) {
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

export function showSalesState(type, detail, title) {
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

/** Wires up this part of the page; called by aculyze-studio.js where this code used to be. */
export function startSalesDashboard() {
  $('#salesRefresh')?.addEventListener('click', () => loadSalesDashboard());
  const resetAndLoad = () => { resetSalesDashboardPages(); loadSalesDashboard(); };
  $('#salesDateFrom')?.addEventListener('change', resetAndLoad);
  $('#salesDateTo')?.addEventListener('change', resetAndLoad);
  ['salesSearch', 'salesEmployee', 'salesStatus', 'salesTemperature'].forEach((id) => document.getElementById(id)?.addEventListener('change', resetAndLoad));
  ['salesSearch', 'salesEmployee'].forEach((id) => document.getElementById(id)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); resetAndLoad(); } }));
  $('#salesClearFilters')?.addEventListener('click', () => {
    ['salesSearch', 'salesEmployee'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
    ['salesStatus', 'salesTemperature'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
    resetAndLoad();
  });
  document.addEventListener('click', (e) => {
    const actionButton = e.target.closest('[data-recommendation-action]');
    if (actionButton) {
      const id = actionButton.dataset.recommendationId;
      if (actionButton.dataset.recommendationAction === 'task') createSalesRecommendationTask(id, actionButton);
      else updateSalesRecommendation(id, actionButton.dataset.recommendationAction);
      return;
    }
    const button = e.target.closest('[data-sales-page][data-page]');
    if (!button) return;
    const resource = button.dataset.salesPage;
    salesDashboardState.pages = { ...salesDashboardState.pages, [resource]: Number(button.dataset.page) || 1 };
    loadSalesDashboard();
  });
  document.addEventListener('change', (e) => {
    const select = e.target.closest('[data-recommendation-assignee]');
    if (select) assignSalesRecommendation(select.dataset.recommendationAssignee, select.value);
  });
}
