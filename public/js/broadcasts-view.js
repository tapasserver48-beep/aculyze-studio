/**
 * Customer Executive › Broadcasts tab (Customer Inbox stage E, Phase 05.2 E).
 *
 * Send one approved WhatsApp template to every opted-in contact with chosen
 * tags, now or later, and follow it: sent → delivered → read → replied.
 * Only people who agreed to WhatsApp messages are included; the server
 * decides who that is (see src/broadcasts/audience.js).
 */
import { broadcastsList, broadcastAudience, broadcastCreate, broadcastGet, broadcastCancel } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const STATUS_LABEL = { scheduled: 'Scheduled', sending: 'Sending', done: 'Sent', cancelled: 'Cancelled', failed: 'Stopped' };
const R_LABEL = { queued: 'Waiting', sent: 'Sent', delivered: 'Delivered', read: 'Read', replied: 'Replied', failed: 'Failed', skipped: 'Skipped' };
const SOURCES = [['first_name', 'First name'], ['name', 'Full name'], ['company', 'Company'], ['text', 'Fixed text']];
const EXCLUDED = [
  ['notOptedIn', 'haven\'t agreed to WhatsApp messages'],
  ['optedOut', 'opted out'],
  ['noPhone', 'have no phone number'],
  ['noCountryCode', 'have a phone without +country code'],
  ['duplicate', 'share a number with someone above'],
];

function varCount(body) {
  let max = 0;
  for (const m of String(body || '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)) max = Math.max(max, Number(m[1]));
  return max;
}
const fmtTime = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

export function initBroadcastsView({ toast, confirm, getWorkspaceId }) {
  const root = document.getElementById('ceBc');
  if (!root) return { load() {}, stop() {} };
  const state = {
    wsId: null, view: 'list', data: null, error: '', busy: false,
    detail: null, form: null, audience: null, audienceSeq: 0, timer: null,
  };

  function newForm() {
    return { name: '', templateId: '', tagIds: [], vars: [], when: 'now', at: '' };
  }

  async function load() {
    state.wsId = getWorkspaceId();
    state.error = '';
    if (state.view === 'detail' && state.detail) return openDetail(state.detail.broadcast.id);
    try {
      state.data = await broadcastsList(state.wsId);
    } catch (err) {
      state.data = null;
      state.error = err.message || 'Could not load broadcasts.';
    }
    render();
    schedulePoll();
  }

  function stop() {
    clearTimeout(state.timer);
    state.timer = null;
  }
  function schedulePoll() {
    stop();
    const live = state.view === 'detail'
      ? state.detail && ['scheduled', 'sending'].includes(state.detail.broadcast.status)
      : state.view === 'list' && state.data && state.data.broadcasts.some((b) => ['scheduled', 'sending'].includes(b.status));
    if (!live || root.closest('[hidden]')) return;
    state.timer = setTimeout(() => { if (!root.closest('[hidden]')) load(); }, 3000);
  }

  /* ---------------- list ---------------- */
  function progress(c) {
    if (!c) return '';
    const reached = c.sent + c.delivered + c.read + c.replied;
    const total = c.total - c.skipped;
    return `${reached} of ${total}`;
  }
  function renderList() {
    const d = state.data;
    if (!d) {
      root.innerHTML = `<p class="tm-form-error" role="alert">${esc(state.error || 'Could not load broadcasts.')}</p>`;
      return;
    }
    if (!d.hasWhatsApp) {
      root.innerHTML = `<section class="ce-card"><h3>Broadcasts</h3>
        <p class="ex-note">Connect a WhatsApp number first (the WhatsApp tab), then fetch your approved templates. Broadcasts send one template to every contact who agreed to WhatsApp messages.</p></section>`;
      return;
    }
    root.innerHTML = `
      <section class="ce-card">
        <div class="ce-card-head">
          <h3>Broadcasts</h3>
          <button type="button" class="utility-primary ce-small" data-bc="new"${d.templates.length ? '' : ' disabled'}>New broadcast</button>
        </div>
        <p class="ex-note">Send an approved template to contacts by tag. Only people who agreed to WhatsApp messages get it; anyone who replies STOP is taken off automatically.</p>
        ${d.templates.length ? '' : '<p class="ex-note"><strong>No templates you can send yet.</strong> Create one in Meta\'s WhatsApp Manager, wait for approval, then press “Fetch from Meta” in the WhatsApp tab.</p>'}
        ${d.broadcasts.length ? `<div class="tm-table-wrap"><table class="tm-table bc-table">
          <thead><tr><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Reached</th><th scope="col">Read</th><th scope="col">Replied</th><th scope="col">When</th></tr></thead>
          <tbody>${d.broadcasts.map((b) => `<tr>
            <td><button type="button" class="bc-link" data-bc="open" data-id="${esc(b.id)}">${esc(b.name)}</button><br><span class="ex-hint"><code>${esc(b.template.name)}</code></span></td>
            <td><span class="ex-chip bc-st-${esc(b.status)}">${esc(STATUS_LABEL[b.status] || b.status)}</span></td>
            <td>${esc(progress(b.counts))}</td>
            <td>${b.counts ? b.counts.read + b.counts.replied : 0}</td>
            <td>${b.counts ? b.counts.replied : 0}</td>
            <td>${esc(b.status === 'scheduled' ? fmtTime(b.scheduledAt) : relativeTime(b.startedAt || b.createdAt))}</td>
          </tr>`).join('')}</tbody></table></div>`
        : '<p class="work-empty">No broadcasts yet.</p>'}
      </section>`;
  }

  /* ---------------- new ---------------- */
  const tpl = () => (state.data ? state.data.templates.find((t) => t.id === state.form.templateId) : null);
  function sample(v) {
    const ex = { first_name: 'Priya', name: 'Priya Shah', company: 'Shah Traders' };
    return v.source === 'text' ? (v.text || '…') : ex[v.source];
  }
  function preview() {
    const t = tpl();
    if (!t) return '';
    return esc(t.body).replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => {
      const v = state.form.vars[Number(n) - 1];
      return v ? `<mark>${esc(sample(v))}</mark>` : m;
    });
  }
  function audienceHtml() {
    const a = state.audience;
    if (!a) return '<p class="ex-note">Counting…</p>';
    if (a.error) return `<p class="tm-form-error">${esc(a.error)}</p>`;
    const c = a.counts;
    const out = EXCLUDED.filter(([k]) => c[k]).map(([k, label]) => `<li>${c[k]} ${esc(label)}</li>`).join('');
    return `<p class="bc-count"><strong>${c.sendable}</strong> ${c.sendable === 1 ? 'person' : 'people'} will get it
      <span class="ex-hint">of ${c.matched} contact${c.matched === 1 ? '' : 's'}${state.form.tagIds.length ? ' with these tags' : ''}</span></p>
      ${out ? `<details class="bc-excluded"><summary>Why not the others</summary><ul>${out}</ul>
        <p class="ex-hint">Mark someone as agreed in their contact panel (Inbox › Customers) once they've said yes.</p></details>` : ''}`;
  }
  function renderNew() {
    const d = state.data;
    const f = state.form;
    const t = tpl();
    const n = t ? t.variables : 0;
    const minAt = new Date(Date.now() + 5 * 60000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    root.innerHTML = `
      <form class="ce-card bc-form" id="bcForm" novalidate>
        <div class="ce-card-head">
          <h3>New broadcast</h3>
          <button type="button" class="utility-secondary ce-small" data-bc="back">Back</button>
        </div>
        <label class="ex-field">Name (only your team sees it)
          <input name="name" maxlength="120" value="${esc(f.name)}" placeholder="e.g. Spring sale – VIPs" required>
        </label>
        <label class="ex-field">Template
          <select name="templateId" required>
            <option value="">Choose an approved template…</option>
            ${d.templates.map((x) => `<option value="${esc(x.id)}"${x.id === f.templateId ? ' selected' : ''}>${esc(x.name)} (${esc(x.language)})</option>`).join('')}
          </select>
        </label>
        ${n ? `<fieldset class="bc-vars"><legend>Fill in the variables</legend>
          ${Array.from({ length: n }, (_, i) => {
            const v = f.vars[i] || { source: 'text', text: '' };
            return `<div class="bc-var"><span class="bc-var-n">{{${i + 1}}}</span>
              <select data-var-src="${i}" aria-label="Value for {{${i + 1}}}">${SOURCES.map(([k, l]) => `<option value="${k}"${v.source === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
              <input data-var-text="${i}" maxlength="200" value="${esc(v.text)}" aria-label="${v.source === 'text' ? 'Text' : 'If empty, use'} for {{${i + 1}}}" placeholder="${v.source === 'text' ? 'Text' : 'If empty, use… (e.g. there)'}">
            </div>`;
          }).join('')}
        </fieldset>` : ''}
        ${t ? `<div class="bc-preview" aria-label="Preview"><span class="ex-hint">Preview</span><p>${preview()}</p></div>` : ''}
        <fieldset class="bc-tags"><legend>Who gets it</legend>
          ${d.tags.length ? `<div class="bc-tag-list">${d.tags.map((x) => `<label class="bc-tag" style="--tag:${esc(x.color)}">
            <input type="checkbox" value="${esc(x.id)}"${f.tagIds.includes(x.id) ? ' checked' : ''}> ${esc(x.name)}</label>`).join('')}</div>
            <p class="ex-hint">Contacts with any of the ticked tags. Tick none to send to everyone who agreed.</p>`
          : '<p class="ex-hint">No tags yet: it goes to everyone who agreed. Tag contacts in Inbox › Customers to send to a group.</p>'}
          <div class="bc-audience" aria-live="polite">${audienceHtml()}</div>
        </fieldset>
        <fieldset class="bc-when"><legend>When</legend>
          <label><input type="radio" name="when" value="now"${f.when === 'now' ? ' checked' : ''}> Now</label>
          <label><input type="radio" name="when" value="later"${f.when === 'later' ? ' checked' : ''}> Later</label>
          <input type="datetime-local" name="at" min="${minAt}" value="${esc(f.at)}"${f.when === 'later' ? '' : ' hidden'} aria-label="Send at">
        </fieldset>
        <p class="tm-form-error" role="alert"${state.error ? '' : ' hidden'}>${esc(state.error)}</p>
        <div class="tm-ai-actions">
          <button type="button" class="utility-secondary" data-bc="back">Cancel</button>
          <button type="submit" class="utility-primary"${state.busy ? ' disabled aria-busy="true"' : ''}>${state.busy ? 'Creating…' : f.when === 'later' ? 'Schedule' : 'Send'}</button>
        </div>
      </form>`;
  }

  let audTimer = null;
  function refreshAudience() {
    clearTimeout(audTimer);
    audTimer = setTimeout(async () => {
      const seq = ++state.audienceSeq;
      try {
        const r = await broadcastAudience(state.wsId, state.form.tagIds);
        if (seq !== state.audienceSeq) return;
        state.audience = { counts: r.counts };
      } catch (err) {
        if (seq !== state.audienceSeq) return;
        state.audience = { error: err.message };
      }
      const box = root.querySelector('.bc-audience');
      if (box) box.innerHTML = audienceHtml();
    }, 200);
  }

  /* ---------------- detail ---------------- */
  async function openDetail(id) {
    try {
      state.detail = await broadcastGet(id);
      state.view = 'detail';
    } catch (err) {
      toast(err.message || 'Could not open the broadcast', 'error');
      state.view = 'list';
    }
    render();
    schedulePoll();
  }
  function renderDetail() {
    const { broadcast: b, recipients } = state.detail;
    const c = b.counts;
    const stat = (k, label) => `<div class="bc-stat bc-r-${k}"><strong>${c[k]}</strong><span>${label}</span></div>`;
    root.innerHTML = `
      <section class="ce-card">
        <div class="ce-card-head">
          <h3>${esc(b.name)} <span class="ex-chip bc-st-${esc(b.status)}">${esc(STATUS_LABEL[b.status] || b.status)}</span></h3>
          <span class="bc-head-actions">
            ${['scheduled', 'sending'].includes(b.status) ? '<button type="button" class="utility-secondary ce-small" data-bc="cancel">Stop sending</button>' : ''}
            <button type="button" class="utility-secondary ce-small" data-bc="back">All broadcasts</button>
          </span>
        </div>
        <p class="ex-note"><code>${esc(b.template.name)}</code> ·
          ${b.status === 'scheduled' ? `sends ${esc(fmtTime(b.scheduledAt))}` : b.startedAt ? `started ${esc(fmtTime(b.startedAt))}` : `created ${esc(fmtTime(b.createdAt))}`}
          ${b.finishedAt && b.status === 'done' ? ` · finished ${esc(relativeTime(b.finishedAt))}` : ''}</p>
        ${b.error ? `<p class="tm-form-error">${esc(b.error)}</p>` : ''}
        <div class="bc-stats">
          ${stat('queued', 'Waiting')}${stat('sent', 'Sent')}${stat('delivered', 'Delivered')}${stat('read', 'Read')}${stat('replied', 'Replied')}${stat('failed', 'Failed')}${stat('skipped', 'Skipped')}
        </div>
        <p class="ex-hint">Counts only move forward: someone who read it is counted under Read, not Delivered.</p>
        <div class="tm-table-wrap"><table class="tm-table bc-table">
          <thead><tr><th scope="col">Contact</th><th scope="col">Status</th><th scope="col">Message</th></tr></thead>
          <tbody>${recipients.map((r) => `<tr>
            <td>${esc(r.name || r.phone)}${r.name ? `<br><span class="ex-hint">${esc(r.phone)}</span>` : ''}</td>
            <td><span class="ex-chip bc-r-${esc(r.status)}">${esc(R_LABEL[r.status] || r.status)}</span>${r.error ? `<br><span class="ex-hint">${esc(r.error)}</span>` : ''}</td>
            <td class="bc-text">${esc(r.text)}</td></tr>`).join('')}</tbody></table></div>
      </section>`;
  }

  function render() {
    if (state.view === 'new' && state.data) renderNew();
    else if (state.view === 'detail' && state.detail) renderDetail();
    else renderList();
  }

  /* ---------------- events ---------------- */
  function readForm() {
    const form = root.querySelector('#bcForm');
    if (!form) return;
    const f = state.form;
    f.name = form.elements.name.value;
    f.templateId = form.elements.templateId.value;
    f.tagIds = [...form.querySelectorAll('.bc-tag input:checked')].map((i) => i.value);
    f.when = form.querySelector('input[name="when"]:checked')?.value || 'now';
    f.at = form.elements.at.value;
    const n = tpl() ? tpl().variables : 0;
    f.vars = Array.from({ length: n }, (_, i) => ({
      source: form.querySelector(`[data-var-src="${i}"]`)?.value || 'text',
      text: form.querySelector(`[data-var-text="${i}"]`)?.value || '',
    }));
  }

  root.addEventListener('input', (e) => {
    if (state.view !== 'new') return;
    readForm();
    if (e.target.matches('[data-var-text]')) {
      const p = root.querySelector('.bc-preview p');
      if (p) p.innerHTML = preview();
    }
  });
  root.addEventListener('change', (e) => {
    if (state.view !== 'new') return;
    readForm();
    if (e.target.matches('.bc-tag input')) return refreshAudience();
    if (e.target.name === 'templateId' || e.target.matches('[data-var-src]') || e.target.name === 'when') {
      const focusName = e.target.name || null;
      render();
      if (focusName) root.querySelector(`[name="${focusName}"]${e.target.type === 'radio' ? ':checked' : ''}`)?.focus();
      if (e.target.name === 'when' && state.form.when === 'later') root.querySelector('[name="at"]')?.focus();
    }
  });

  root.addEventListener('submit', async (e) => {
    if (e.target.id !== 'bcForm') return;
    e.preventDefault();
    readForm();
    const f = state.form;
    const t = tpl();
    state.error = '';
    if (!f.name.trim()) state.error = 'Give the broadcast a name.';
    else if (!t) state.error = 'Choose a template.';
    else if (f.vars.some((v) => v.source === 'text' && !v.text.trim())) state.error = 'Fill in every fixed-text variable.';
    else if (f.when === 'later' && !f.at) state.error = 'Pick a date and time, or choose Now.';
    if (state.error) { render(); return; }
    const scheduledAt = f.when === 'later' ? new Date(f.at).getTime() : null;
    const count = state.audience && state.audience.counts ? state.audience.counts.sendable : null;
    const ok = await confirm({
      title: f.when === 'later' ? `Schedule for ${fmtTime(scheduledAt)}?` : `Send to ${count == null ? 'these' : count} ${count === 1 ? 'person' : 'people'} now?`,
      detail: 'WhatsApp messages can\'t be taken back once sent. Meta charges for each template message (marketing rates are higher), billed to your WhatsApp Business account.',
      okLabel: f.when === 'later' ? 'Schedule' : 'Send',
    });
    if (!ok) return;
    state.busy = true;
    render();
    try {
      const r = await broadcastCreate({ workspaceId: state.wsId, name: f.name, templateId: f.templateId, tagIds: f.tagIds, vars: f.vars, scheduledAt });
      toast(f.when === 'later' ? 'Broadcast scheduled' : `Sending to ${r.counts.sendable} ${r.counts.sendable === 1 ? 'person' : 'people'}`, 'success');
      state.busy = false;
      state.form = null;
      await openDetail(r.broadcast.id);
    } catch (err) {
      state.busy = false;
      state.error = err.message || 'Could not create the broadcast.';
      render();
    }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-bc]');
    if (!b) return;
    const act = b.dataset.bc;
    if (act === 'new') {
      state.view = 'new';
      state.form = newForm();
      state.error = '';
      state.audience = null;
      stop();
      render();
      refreshAudience();
      root.querySelector('[name="name"]')?.focus();
    } else if (act === 'back') {
      state.view = 'list';
      state.detail = null;
      state.error = '';
      load();
    } else if (act === 'open') {
      openDetail(b.dataset.id);
    } else if (act === 'cancel') {
      const ok = await confirm({ title: 'Stop this broadcast?', detail: 'People who already got it keep the message. Nobody else will get it.', okLabel: 'Stop sending' });
      if (!ok) return;
      try {
        await broadcastCancel(state.detail.broadcast.id);
        toast('Broadcast stopped', 'success');
      } catch (err) {
        toast(err.message || 'Could not stop it', 'error');
      }
      openDetail(state.detail.broadcast.id);
    }
  });

  return {
    load() {
      if (getWorkspaceId() !== state.wsId) { state.view = 'list'; state.detail = null; state.form = null; }
      if (state.view === 'new') { render(); return; }
      load();
    },
    stop,
  };
}
