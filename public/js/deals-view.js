/**
 * Customer Executive › Pipeline tab (Customer Inbox stage F, Phase 05.2 F).
 *
 * A Kanban board of deals per pipeline: drag a card to another stage (or use
 * the Stage field in the deal, which also works with a keyboard or on a
 * phone). Won/Lost stages close a deal. The workspace owner or an admin edits
 * pipelines and stages; everyone who works in the business adds and moves deals.
 * Idea from wacrm (MIT, github.com/ArnasDon/wacrm).
 */
import {
  dealsBoard, dealsCreatePipeline, dealsUpdatePipeline, dealsSaveStages, dealsDeletePipeline,
  dealCreate, dealUpdate, dealMove, dealDelete, customerContactsSearch,
} from './api.js';
import { escapeHtml as esc } from './work-ui.js';

export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD', 'JPY', 'SAR', 'MYR', 'ZAR'];
const KIND_LABEL = { open: 'Open', won: 'Won', lost: 'Lost' };

/** "₹1,250" — exact for one deal. */
export function money(v, cur, { compact = false } = {}) {
  if (v == null || v === '') return '';
  try {
    const big = compact && Math.abs(v) >= 10000;
    const frac = big ? 1 : (compact || Number(v) % 1 === 0 ? 0 : 2);
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency: cur || 'INR', notation: big ? 'compact' : 'standard',
      minimumFractionDigits: 0, maximumFractionDigits: frac,
    }).format(v);
  } catch {
    return `${cur || ''} ${Number(v).toLocaleString()}`.trim();
  }
}
/** Sum of several deals that may be in different currencies: "₹1.2L + $300". */
export function totals(deals, opts = { compact: true }) {
  const by = new Map();
  for (const d of deals) if (d.value != null) by.set(d.currency || 'INR', (by.get(d.currency || 'INR') || 0) + Number(d.value));
  return [...by].map(([c, v]) => money(v, c, opts)).join(' + ');
}
const today = () => new Date().toISOString().slice(0, 10);
export function dueLabel(s) {
  if (!s) return '';
  const d = new Date(`${s}T00:00:00`);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}
const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const CHAT_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M4 5h16v11H9l-5 4z"/></svg>';

export function initDealsView({ toast, confirm, getWorkspaceId, openChat }) {
  const root = document.getElementById('ceDl');
  if (!root) return { load() {} };
  const state = {
    wsId: null, pipelineId: null, data: null, error: '', q: '', mine: false,
    edit: null, // deal being edited/created
    stages: null, // stage editor
    dragId: null,
  };

  // Editors live on <body> as app-style overlays, below the app's confirm (z 10000).
  const overlay = document.createElement('div');
  overlay.className = 'utility-overlay dl-overlay';
  overlay.hidden = true;
  document.body.appendChild(overlay);
  let lastFocus = null;

  const pipe = () => (state.data ? state.data.pipelines.find((p) => p.id === state.data.pipelineId) : null);
  const stageOf = (id) => (pipe() ? pipe().stages.find((s) => s.id === id) : null);

  async function load() {
    const ws = getWorkspaceId();
    if (ws !== state.wsId) { state.wsId = ws; state.pipelineId = null; }
    try {
      state.data = await dealsBoard(state.wsId, state.pipelineId);
      state.pipelineId = state.data.pipelineId;
      state.error = '';
    } catch (err) {
      state.data = null;
      state.error = err.message || 'Could not load the pipeline.';
    }
    render();
  }

  /* ---------------- board ---------------- */
  function visibleDeals() {
    const d = state.data;
    const q = state.q.trim().toLowerCase();
    return d.deals.filter((x) => {
      if (state.mine && (!x.owner || x.owner.id !== d.me)) return false;
      if (!q) return true;
      return [x.title, x.contact && x.contact.name, x.contact && x.contact.company, x.contact && x.contact.email]
        .some((v) => v && String(v).toLowerCase().includes(q));
    });
  }

  function cardHtml(x, stage) {
    const late = stage.kind === 'open' && x.expectedClose && x.expectedClose < today();
    const who = x.contact ? [x.contact.name || x.contact.email || x.contact.phone, x.contact.company].filter(Boolean).join(' · ') : '';
    const label = [x.title, who, money(x.value, x.currency), x.expectedClose ? `close ${dueLabel(x.expectedClose)}${late ? ', overdue' : ''}` : '']
      .filter(Boolean).join(', ');
    return `<article class="dl-card${late ? ' is-late' : ''}" draggable="true" data-deal="${esc(x.id)}" tabindex="0" role="button" aria-label="${esc(label)}">
      <div class="dl-card-title">${esc(x.title)}</div>
      ${who ? `<div class="dl-card-who">${esc(who)}</div>` : ''}
      <div class="dl-card-meta">
        ${x.value != null ? `<span class="dl-val">${esc(money(x.value, x.currency))}</span>` : '<span class="dl-val is-empty">No value</span>'}
        ${x.expectedClose ? `<span class="dl-due${late ? ' is-late' : ''}" title="Expected close">${esc(dueLabel(x.expectedClose))}</span>` : ''}
        <span class="dl-meta-end">
          ${x.conversationId ? `<span class="dl-chat" title="Linked to a chat">${CHAT_ICON}</span>` : ''}
          ${x.owner ? `<span class="dl-owner" title="Owner: ${esc(x.owner.name)}">${esc(initials(x.owner.name))}</span>` : ''}
        </span>
      </div>
    </article>`;
  }

  function render() {
    const d = state.data;
    if (!d) {
      root.innerHTML = `<p class="tm-form-error" role="alert">${esc(state.error || 'Could not load the pipeline.')}</p>`;
      return;
    }
    const p = pipe();
    const list = visibleDeals();
    const open = list.filter((x) => (stageOf(x.stageId) || {}).kind === 'open');
    const wonStages = new Set(p.stages.filter((s) => s.kind === 'won').map((s) => s.id));
    const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
    const wonMonth = list.filter((x) => wonStages.has(x.stageId) && x.closedAt && x.closedAt >= month.getTime());
    const focus = document.activeElement && root.contains(document.activeElement) ? document.activeElement.dataset.dl : null;
    root.innerHTML = `
      <div class="dl-bar">
        <div class="dl-bar-title">
          ${d.pipelines.length > 1
            ? `<label class="dl-pipe"><span class="sr-only">Pipeline</span><select data-dl="pipeline">${d.pipelines.map((x) => `<option value="${esc(x.id)}"${x.id === p.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`
            : `<h3>${esc(p.name)}</h3>`}
          ${d.canManage ? '<button type="button" class="utility-secondary ce-small" data-dl="stages">Edit stages</button>' : ''}
        </div>
        <p class="dl-sum">
          <span><strong>${esc(totals(open) || money(0, p.currency))}</strong> open in ${open.length} deal${open.length === 1 ? '' : 's'}</span>
          ${wonMonth.length ? `<span class="dl-sum-won">${esc(totals(wonMonth))} won this month</span>` : ''}
        </p>
        <div class="dl-bar-tools">
          <input type="search" class="dl-search" data-dl="q" value="${esc(state.q)}" placeholder="Search deals" aria-label="Search deals">
          <label class="dl-mine"><input type="checkbox" data-dl="mine"${state.mine ? ' checked' : ''}> Only mine</label>
          <button type="button" class="utility-primary ce-small" data-dl="new">New deal</button>
        </div>
      </div>
      <div class="dl-board" role="list" aria-label="${esc(p.name)} pipeline">
        ${p.stages.map((s) => {
          const cards = list.filter((x) => x.stageId === s.id).sort((a, b) => a.position - b.position);
          return `<section class="dl-col dl-k-${esc(s.kind)}" role="listitem" aria-label="${esc(s.name)}: ${cards.length} deal${cards.length === 1 ? '' : 's'}">
            <header class="dl-col-head">
              <h4>${esc(s.name)}</h4><span class="dl-col-n">${cards.length}</span>
              <span class="dl-col-sum">${esc(totals(cards))}</span>
            </header>
            <div class="dl-cards" data-drop="${esc(s.id)}">
              ${cards.map((x) => cardHtml(x, s)).join('') || `<p class="dl-empty">${s.kind === 'open' ? 'No deals' : `Drag deals here when ${s.kind === 'won' ? 'won' : 'lost'}`}</p>`}
            </div>
            ${s.kind === 'open' ? `<button type="button" class="dl-add" data-dl="add" data-stage="${esc(s.id)}">+ Add deal</button>` : ''}
          </section>`;
        }).join('')}
      </div>
      ${!d.deals.length ? '<p class="ex-hint dl-tip">Tip: open a customer chat in Inbox › Customers and press “+ Deal” in the contact panel to start a deal from the conversation.</p>' : ''}`;
    if (focus === 'q') { const el = root.querySelector('[data-dl="q"]'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }

  root.addEventListener('input', (e) => {
    if (e.target.dataset.dl === 'q') { state.q = e.target.value; render(); }
  });
  root.addEventListener('change', (e) => {
    const k = e.target.dataset.dl;
    if (k === 'mine') { state.mine = e.target.checked; render(); }
    if (k === 'pipeline') { state.pipelineId = e.target.value; load(); }
  });
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dl]');
    if (b && b.dataset.dl === 'new') return openEditor(null);
    if (b && b.dataset.dl === 'add') return openEditor(null, b.dataset.stage);
    if (b && b.dataset.dl === 'stages') return openStages();
    const card = e.target.closest('[data-deal]');
    if (card) openEditor(state.data.deals.find((x) => x.id === card.dataset.deal));
  });
  root.addEventListener('keydown', (e) => {
    const card = e.target.closest && e.target.closest('[data-deal]');
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); card.click(); }
  });

  /* ---------------- drag and drop ---------------- */
  let ph = null;
  const placeholder = () => { if (!ph) { ph = document.createElement('div'); ph.className = 'dl-ph'; } return ph; };
  function cardAfter(zone, y) {
    return [...zone.querySelectorAll('.dl-card:not(.is-dragging)')].find((c) => {
      const r = c.getBoundingClientRect();
      return y < r.top + r.height / 2;
    }) || null;
  }
  root.addEventListener('dragstart', (e) => {
    const card = e.target.closest && e.target.closest('[data-deal]');
    if (!card) return;
    state.dragId = card.dataset.deal;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', state.dragId);
    requestAnimationFrame(() => card.classList.add('is-dragging'));
  });
  root.addEventListener('dragover', (e) => {
    const zone = e.target.closest && e.target.closest('[data-drop]');
    if (!zone || !state.dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    root.querySelectorAll('.dl-col.is-over').forEach((c) => c !== zone.parentElement && c.classList.remove('is-over'));
    zone.parentElement.classList.add('is-over');
    const after = cardAfter(zone, e.clientY);
    const p = placeholder();
    if (after) zone.insertBefore(p, after); else zone.appendChild(p);
  });
  function endDrag() {
    if (ph) ph.remove();
    root.querySelectorAll('.is-dragging, .is-over').forEach((el) => el.classList.remove('is-dragging', 'is-over'));
    state.dragId = null;
  }
  root.addEventListener('dragend', endDrag);
  root.addEventListener('drop', (e) => {
    const zone = e.target.closest && e.target.closest('[data-drop]');
    const id = state.dragId;
    if (!zone || !id) return endDrag();
    e.preventDefault();
    const next = ph && ph.parentElement === zone ? ph.nextElementSibling : null;
    const beforeId = next && next.dataset ? next.dataset.deal || null : null;
    endDrag();
    move(id, zone.dataset.drop, beforeId);
  });

  /** Move locally at once, then tell the server; on failure reload. */
  async function move(id, stageId, beforeId) {
    const deals = state.data.deals;
    const deal = deals.find((x) => x.id === id);
    if (!deal) return;
    const column = deals.filter((x) => x.stageId === stageId && x.id !== id).sort((a, b) => a.position - b.position);
    let index = beforeId ? column.findIndex((x) => x.id === beforeId) : column.length;
    if (index < 0) index = column.length;
    const same = deal.stageId === stageId;
    if (same) {
      const cur = deals.filter((x) => x.stageId === stageId).sort((a, b) => a.position - b.position).findIndex((x) => x.id === id);
      if (cur === index) return;
    }
    column.splice(index, 0, deal);
    deal.stageId = stageId;
    column.forEach((x, i) => { x.position = i; });
    render();
    try {
      const r = await dealMove(id, stageId, index);
      Object.assign(deal, r.deal);
      render();
      const s = stageOf(stageId);
      if (!same && s && s.kind !== 'open') toast(`${deal.title} marked as ${s.kind}`, 'success');
    } catch (err) {
      toast(err.message || 'Could not move the deal', 'error');
      load();
    }
  }

  /* ---------------- overlays ---------------- */
  function showOverlay(html) {
    if (overlay.hidden) lastFocus = document.activeElement;
    overlay.innerHTML = html;
    overlay.hidden = false;
    const first = overlay.querySelector('[autofocus], input, select, textarea, button');
    if (first) setTimeout(() => first.focus(), 30);
  }
  function closeOverlay() {
    overlay.hidden = true;
    overlay.innerHTML = '';
    state.edit = null;
    state.stages = null;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeOverlay(); return; }
    if (e.key !== 'Tab') return;
    const f = [...overlay.querySelectorAll('button:not([disabled]), input:not([hidden]), select, textarea, [href]')].filter((el) => el.offsetParent !== null);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeOverlay(); });

  /* ---------------- deal editor ---------------- */
  function openEditor(deal, stageId) {
    const p = pipe();
    const firstOpen = p.stages.find((s) => s.kind === 'open') || p.stages[0];
    state.edit = deal
      ? { ...deal, contact: deal.contact, ownerId: deal.owner ? deal.owner.id : '', results: null, error: '', busy: false }
      : { id: null, title: '', value: null, currency: p.currency, stageId: stageId || firstOpen.id, expectedClose: '', notes: '',
        contact: null, conversationId: null, ownerId: state.data.me, results: null, error: '', busy: false };
    renderEditor();
  }

  function contactField(ed) {
    if (ed.contact) {
      const c = ed.contact;
      return `<div class="dl-contact"><span><strong>${esc(c.name || c.email || c.phone || 'Contact')}</strong>${c.company ? ` · ${esc(c.company)}` : ''}</span>
        <button type="button" class="cinbox-link" data-ed="contact-clear">Change</button></div>`;
    }
    return `<input type="search" data-ed="contact-q" placeholder="Search contacts by name, email or phone" aria-label="Contact" autocomplete="off">
      <div class="dl-results" aria-live="polite">${resultsHtml(ed)}</div>`;
  }
  function resultsHtml(ed) {
    if (ed.results == null) return '';
    if (!ed.results.length) return '<p class="ex-hint">No contact found. Contacts are added from chats in Inbox › Customers.</p>';
    return ed.results.map((c) => `<button type="button" data-ed="contact-pick" data-id="${esc(c.id)}">${esc(c.name || c.email || c.phone)}${c.company ? ` <small>${esc(c.company)}</small>` : ''}</button>`).join('');
  }

  function renderEditor() {
    const ed = state.edit;
    const p = pipe();
    const people = state.data.people;
    const curs = CURRENCIES.includes(ed.currency) ? CURRENCIES : [ed.currency, ...CURRENCIES];
    const canDelete = ed.id && (state.data.canManage || ed.createdBy === state.data.me || (ed.owner && ed.owner.id === state.data.me));
    showOverlay(`
      <form class="utility-dialog dl-dialog" role="dialog" aria-modal="true" aria-labelledby="dlEdTitle" novalidate>
        <header>
          <div><small>${esc(p.name)}</small><h2 id="dlEdTitle">${ed.id ? 'Deal' : 'New deal'}</h2></div>
          <button class="icon-btn ghost" type="button" data-ed="close" aria-label="Close">×</button>
        </header>
        <div class="dl-form">
          <label class="ex-field">Name<input name="title" maxlength="120" value="${esc(ed.title)}" placeholder="e.g. Website redesign" required autofocus></label>
          <div class="dl-row">
            <label class="ex-field">Value<input name="value" inputmode="decimal" value="${ed.value == null ? '' : esc(String(ed.value))}" placeholder="0"></label>
            <label class="ex-field dl-cur">Currency<select name="currency">${curs.map((c) => `<option${c === ed.currency ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
          </div>
          <div class="dl-row">
            <label class="ex-field">Stage<select name="stageId">${p.stages.map((s) => `<option value="${esc(s.id)}"${s.id === ed.stageId ? ' selected' : ''}>${esc(s.name)}${s.kind !== 'open' ? ` (${KIND_LABEL[s.kind]})` : ''}</option>`).join('')}</select></label>
            <label class="ex-field">Expected close<input type="date" name="expectedClose" value="${esc(ed.expectedClose || '')}"></label>
          </div>
          <div class="ex-field dl-contact-field"><span>Contact</span>${contactField(ed)}</div>
          <label class="ex-field">Owner<select name="ownerId"><option value="">No owner</option>${people.map((x) => `<option value="${esc(x.id)}"${x.id === ed.ownerId ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
          <label class="ex-field">Notes<textarea name="notes" rows="3" maxlength="4000">${esc(ed.notes || '')}</textarea></label>
          ${ed.closedAt ? `<p class="ex-hint">Closed ${esc(new Date(ed.closedAt).toLocaleDateString([], { dateStyle: 'medium' }))}.</p>` : ''}
          <p class="tm-form-error" role="alert"${ed.error ? '' : ' hidden'}>${esc(ed.error)}</p>
        </div>
        <div class="dl-actions">
          ${canDelete ? '<button type="button" class="dl-danger" data-ed="delete">Delete</button>' : ''}
          ${ed.conversationId && openChat ? '<button type="button" class="utility-secondary" data-ed="chat">Open chat</button>' : ''}
          <span class="dl-grow"></span>
          <button type="button" class="utility-secondary" data-ed="close">Cancel</button>
          <button type="submit" class="utility-primary"${ed.busy ? ' disabled aria-busy="true"' : ''}>${ed.busy ? 'Saving…' : ed.id ? 'Save' : 'Add deal'}</button>
        </div>
      </form>`);
  }

  /** Keep what was typed before re-rendering the editor. */
  function readEditor() {
    const f = overlay.querySelector('.dl-dialog');
    if (!f || !state.edit) return;
    for (const k of ['title', 'value', 'currency', 'stageId', 'expectedClose', 'ownerId', 'notes']) {
      if (f.elements[k]) state.edit[k] = f.elements[k].value;
    }
  }

  let searchTimer = null;
  let searchSeq = 0;
  overlay.addEventListener('input', (e) => {
    if (e.target.dataset.ed !== 'contact-q' || !state.edit) return;
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    searchTimer = setTimeout(async () => {
      const seq = ++searchSeq;
      let results = [];
      if (q) { try { results = (await customerContactsSearch(state.wsId, q)).contacts || []; } catch { results = []; } }
      if (seq !== searchSeq || !state.edit) return;
      state.edit.results = q ? results : null;
      const box = overlay.querySelector('.dl-results');
      if (box) box.innerHTML = resultsHtml(state.edit);
    }, 200);
  });

  overlay.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ed], [data-st]');
    if (!b) return;
    if (b.dataset.ed) await onEditorClick(b);
    else onStagesClick(b);
  });

  async function onEditorClick(b) {
    const ed = state.edit;
    const k = b.dataset.ed;
    if (k === 'close') return closeOverlay();
    if (!ed) return;
    if (k === 'contact-clear') { readEditor(); ed.contact = null; ed.results = null; renderEditor(); overlay.querySelector('[data-ed="contact-q"]')?.focus(); return; }
    if (k === 'contact-pick') {
      readEditor();
      ed.contact = (ed.results || []).find((c) => c.id === b.dataset.id) || null;
      ed.results = null;
      renderEditor();
      return;
    }
    if (k === 'chat') { const id = ed.conversationId; closeOverlay(); openChat(id); return; }
    if (k === 'delete') {
      const title = ed.title;
      const id = ed.id;
      closeOverlay();
      const ok = await confirm({ title: `Delete “${title}”?`, detail: 'The deal is removed from the pipeline. The contact and chat stay.', okLabel: 'Delete deal' });
      if (!ok) return;
      try {
        await dealDelete(id);
        state.data.deals = state.data.deals.filter((x) => x.id !== id);
        render();
        toast('Deal deleted', 'success');
      } catch (err) { toast(err.message || 'Could not delete the deal', 'error'); }
    }
  }

  overlay.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (e.target.classList.contains('dl-stages')) return saveStages();
    const ed = state.edit;
    if (!ed || ed.busy) return;
    readEditor();
    if (!ed.title.trim()) { ed.error = 'Give the deal a name.'; renderEditor(); return; }
    ed.busy = true; ed.error = '';
    renderEditor();
    const fields = {
      title: ed.title, value: ed.value === '' ? null : ed.value, currency: ed.currency, expectedClose: ed.expectedClose || '',
      notes: ed.notes, contactId: ed.contact ? ed.contact.id : null, ownerId: ed.ownerId || null,
    };
    try {
      if (ed.id) {
        const before = state.data.deals.find((x) => x.id === ed.id);
        let { deal } = await dealUpdate(ed.id, fields);
        if (before && before.stageId !== ed.stageId) deal = (await dealMove(ed.id, ed.stageId, 0)).deal;
        state.data.deals = state.data.deals.map((x) => (x.id === deal.id ? deal : x));
        toast('Deal saved', 'success');
      } else {
        const { deal } = await dealCreate({ ...fields, workspaceId: state.wsId, pipelineId: pipe().id, stageId: ed.stageId });
        state.data.deals.forEach((x) => { if (x.stageId === deal.stageId) x.position += 1; });
        state.data.deals.push({ ...deal, position: 0 });
        toast('Deal added', 'success');
      }
      closeOverlay();
      render();
    } catch (err) {
      if (!state.edit) return;
      state.edit.busy = false;
      state.edit.error = err.message || 'Could not save the deal.';
      renderEditor();
    }
  });

  /* ---------------- stage editor (owner/admin) ---------------- */
  function openStages(mode = 'edit') {
    const p = pipe();
    state.stages = mode === 'new'
      ? { mode, name: '', currency: p.currency, rows: [], error: '', busy: false }
      : { mode, name: p.name, currency: p.currency, rows: p.stages.map((s) => ({ ...s })), error: '', busy: false };
    renderStages();
  }
  function readStages() {
    const f = overlay.querySelector('.dl-stages');
    const st = state.stages;
    if (!f || !st) return;
    st.name = f.elements.name.value;
    st.currency = f.elements.currency.value;
    f.querySelectorAll('[data-row]').forEach((row) => {
      const r = st.rows[Number(row.dataset.row)];
      if (!r) return;
      r.name = row.querySelector('[data-f="name"]').value;
      r.kind = row.querySelector('[data-f="kind"]').value;
    });
  }
  function renderStages() {
    const st = state.stages;
    const counts = new Map();
    for (const x of state.data.deals) counts.set(x.stageId, (counts.get(x.stageId) || 0) + 1);
    const curs = CURRENCIES.includes(st.currency) ? CURRENCIES : [st.currency, ...CURRENCIES];
    const isNew = st.mode === 'new';
    showOverlay(`
      <form class="utility-dialog dl-dialog dl-stages" role="dialog" aria-modal="true" aria-labelledby="dlStTitle" novalidate>
        <header>
          <div><small>Pipeline</small><h2 id="dlStTitle">${isNew ? 'New pipeline' : 'Edit pipeline'}</h2></div>
          <button class="icon-btn ghost" type="button" data-st="close" aria-label="Close">×</button>
        </header>
        <div class="dl-form">
          <div class="dl-row">
            <label class="ex-field">Name<input name="name" maxlength="60" value="${esc(st.name)}" placeholder="e.g. Partnerships" required></label>
            <label class="ex-field dl-cur">Currency<select name="currency">${curs.map((c) => `<option${c === st.currency ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
          </div>
          ${isNew ? '<p class="ex-hint">It starts with New, Qualified, Proposal sent, Negotiation, Won and Lost. You can change them afterwards.</p>' : `
          <fieldset class="dl-stage-list"><legend>Stages, in order</legend>
            ${st.rows.map((r, i) => `<div class="dl-stage-row" data-row="${i}">
              <input data-f="name" maxlength="40" value="${esc(r.name)}" aria-label="Stage ${i + 1} name">
              <select data-f="kind" aria-label="Stage ${i + 1} type">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}"${r.kind === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
              <button type="button" class="icon-btn ghost" data-st="up" data-i="${i}" aria-label="Move ${esc(r.name)} up"${i === 0 ? ' disabled' : ''}>↑</button>
              <button type="button" class="icon-btn ghost" data-st="down" data-i="${i}" aria-label="Move ${esc(r.name)} down"${i === st.rows.length - 1 ? ' disabled' : ''}>↓</button>
              <button type="button" class="icon-btn ghost" data-st="remove" data-i="${i}" aria-label="Remove ${esc(r.name)}"${r.id && counts.get(r.id) ? ` disabled title="Has ${counts.get(r.id)} deal(s): move them first"` : ''}>×</button>
            </div>`).join('')}
            <button type="button" class="cinbox-link dl-add-stage" data-st="add"${st.rows.length >= 12 ? ' disabled' : ''}>+ Add stage</button>
            <p class="ex-hint">“Won” and “Lost” stages close a deal. Stages with deals can’t be removed until the deals are moved.</p>
          </fieldset>`}
          <p class="tm-form-error" role="alert"${st.error ? '' : ' hidden'}>${esc(st.error)}</p>
        </div>
        <div class="dl-actions">
          ${!isNew && state.data.pipelines.length > 1 ? '<button type="button" class="dl-danger" data-st="delete">Delete pipeline</button>' : ''}
          ${!isNew && state.data.pipelines.length < 10 ? '<button type="button" class="utility-secondary" data-st="new">New pipeline</button>' : ''}
          <span class="dl-grow"></span>
          <button type="button" class="utility-secondary" data-st="close">Cancel</button>
          <button type="submit" class="utility-primary"${st.busy ? ' disabled aria-busy="true"' : ''}>${st.busy ? 'Saving…' : isNew ? 'Create' : 'Save'}</button>
        </div>
      </form>`);
  }

  async function onStagesClick(b) {
    const k = b.dataset.st;
    const st = state.stages;
    if (k === 'close') return closeOverlay();
    if (!st) return;
    readStages();
    const i = Number(b.dataset.i);
    if (k === 'up' && i > 0) [st.rows[i - 1], st.rows[i]] = [st.rows[i], st.rows[i - 1]];
    if (k === 'down' && i < st.rows.length - 1) [st.rows[i + 1], st.rows[i]] = [st.rows[i], st.rows[i + 1]];
    if (k === 'remove') st.rows.splice(i, 1);
    if (k === 'add') {
      const firstClosed = st.rows.findIndex((r) => r.kind !== 'open');
      st.rows.splice(firstClosed < 0 ? st.rows.length : firstClosed, 0, { id: null, name: '', kind: 'open' });
    }
    if (k === 'new') return openStages('new');
    if (k === 'delete') {
      const p = pipe();
      closeOverlay();
      const ok = await confirm({ title: `Delete the “${p.name}” pipeline?`, detail: 'Only a pipeline without deals can be deleted.', okLabel: 'Delete pipeline' });
      if (!ok) return;
      try {
        await dealsDeletePipeline(p.id);
        state.pipelineId = null;
        toast('Pipeline deleted', 'success');
        load();
      } catch (err) { toast(err.message || 'Could not delete the pipeline', 'error'); }
      return;
    }
    renderStages();
    if (k === 'add') {
      const rows = overlay.querySelectorAll('[data-f="name"]');
      const idx = st.rows.findIndex((r) => !r.id && !r.name);
      if (rows[idx]) rows[idx].focus();
    } else if (k === 'up' || k === 'down') {
      const to = k === 'up' ? i - 1 : i + 1;
      overlay.querySelector(`[data-st="${k}"][data-i="${to}"]`)?.focus();
    }
  }

  async function saveStages() {
    const st = state.stages;
    if (!st || st.busy) return;
    readStages();
    st.busy = true; st.error = '';
    renderStages();
    try {
      if (st.mode === 'new') {
        const { pipeline } = await dealsCreatePipeline({ workspaceId: state.wsId, name: st.name, currency: st.currency });
        state.pipelineId = pipeline.id;
        toast('Pipeline created', 'success');
      } else {
        const id = pipe().id;
        await dealsUpdatePipeline(id, { name: st.name, currency: st.currency });
        await dealsSaveStages(id, st.rows.map((r) => ({ id: r.id || undefined, name: r.name, kind: r.kind })));
        toast('Pipeline saved', 'success');
      }
      closeOverlay();
      load();
    } catch (err) {
      if (!state.stages) return;
      state.stages.busy = false;
      state.stages.error = err.message || 'Could not save the pipeline.';
      renderStages();
    }
  }

  return { load };
}
