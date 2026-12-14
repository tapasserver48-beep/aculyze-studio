/**
 * Customer Executive › WhatsApp tab (Customer Inbox stage D, Phase 05.2 D).
 *
 * Connect one WhatsApp Business number (Meta Cloud API) to the workspace: its
 * website assistant answers it, and chats land in Inbox › Customers. The
 * access token goes to the server once and is never shown again.
 */
import { waSetup, waSaveAccount, waDeleteAccount, waTestAccount, waSyncTemplates, waTemplates } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

export function initWhatsAppSettings({ toast, confirm, getWorkspaceId, getChatbotId }) {
  const root = document.getElementById('ceWa');
  if (!root) return { load() {} };
  const state = { setup: null, templates: [], busy: '', error: '', wsId: null };

  const entry = () => (state.setup && state.setup.workspaces.find((w) => w.workspaceId === state.wsId)) || null;

  async function load() {
    state.wsId = getWorkspaceId();
    state.error = '';
    try {
      state.setup = await waSetup();
      const e = entry();
      state.templates = e && e.account ? (await waTemplates(state.wsId)).templates || [] : [];
    } catch (err) {
      state.setup = null;
      state.error = err.message || 'Could not load the WhatsApp settings.';
    }
    render();
  }

  function check(ok, yes, no) {
    return `<li class="ce-wa-check ${ok ? 'ok' : 'todo'}"><span aria-hidden="true">${ok ? '✓' : '!'}</span>${esc(ok ? yes : no)}</li>`;
  }

  function render() {
    if (!state.setup) {
      root.innerHTML = `<p class="tm-form-error" role="alert">${esc(state.error || 'Could not load the WhatsApp settings.')}</p>`;
      return;
    }
    const s = state.setup;
    const e = entry();
    if (!e) {
      root.innerHTML = '<section class="ce-card"><h3>WhatsApp</h3><p class="ex-note">Only the workspace owner or an admin can connect a WhatsApp number.</p></section>';
      return;
    }
    const a = e.account;
    const busy = (k) => (state.busy === k ? ' disabled aria-busy="true"' : state.busy ? ' disabled' : '');
    root.innerHTML = `
      <div class="ce-wa-grid">
        <form class="ce-card" id="ceWaForm" novalidate>
          <div class="ce-card-head">
            <h3>WhatsApp number</h3>
            <span class="ex-chip${a ? ' is-ok' : ''}">${a ? 'Connected' : 'Not connected'}</span>
          </div>
          ${a ? `<p class="ce-wa-number"><strong>${esc(a.displayPhone || a.phoneNumberId)}</strong>${a.verifiedName ? ` · ${esc(a.verifiedName)}` : ''}</p>
            <p class="ex-note">${a.lastWebhookAt ? `Last message from Meta ${esc(relativeTime(a.lastWebhookAt))}.` : 'No messages from Meta yet. Check the webhook settings, then send this number a WhatsApp message.'}
            Your website assistant answers it, with the same hand-over rules; chats appear in Inbox › Customers.</p>`
          : '<p class="ex-note">Customers message your WhatsApp Business number; your website assistant answers, and your team takes over in Inbox › Customers.</p>'}
          <label class="ex-field">Phone number id
            <input name="phoneNumberId" inputmode="numeric" autocomplete="off" maxlength="30" value="${esc(a ? a.phoneNumberId : '')}" placeholder="e.g. 106540352242922" required>
            <span class="ex-hint">Meta › WhatsApp › API setup. Not the phone number itself.</span>
          </label>
          <label class="ex-field">WhatsApp Business Account id
            <input name="wabaId" inputmode="numeric" autocomplete="off" maxlength="30" value="${esc(a && a.wabaId ? a.wabaId : '')}" placeholder="e.g. 102290129340398">
            <span class="ex-hint">Needed to fetch message templates.</span>
          </label>
          <label class="ex-field">Permanent access token
            <input name="token" type="password" autocomplete="off" maxlength="1000" placeholder="${a ? 'Saved. Leave empty to keep it' : 'System-user token from Meta Business settings'}"${a ? '' : ' required'}>
            <span class="ex-hint">Stored encrypted. Needs whatsapp_business_messaging and whatsapp_business_management.</span>
          </label>
          <p class="tm-form-error" id="ceWaError" role="alert"${state.error ? '' : ' hidden'}>${esc(state.error)}</p>
          <div class="tm-ai-actions">
            ${a ? `<button type="button" class="utility-secondary" data-wa="disconnect"${busy('disconnect')}>Disconnect</button>
              <button type="button" class="utility-secondary" data-wa="test"${busy('test')}>${state.busy === 'test' ? 'Checking…' : 'Test connection'}</button>` : ''}
            <button type="submit" class="utility-primary"${busy('save')}>${state.busy === 'save' ? 'Checking with Meta…' : a ? 'Save changes' : 'Connect'}</button>
          </div>
        </form>

        <section class="ce-card" aria-labelledby="ceWaHookHead">
          <div class="ce-card-head"><h3 id="ceWaHookHead">Webhook (in your Meta app)</h3></div>
          <label class="ex-field">Callback URL
            <span class="ce-wa-copy"><input readonly value="${esc(s.webhookUrl)}" aria-label="Webhook callback URL">
            <button type="button" class="utility-secondary ce-small" data-wa="copy">Copy</button></span>
          </label>
          <p class="ex-note">Subscribe the app to the <strong>messages</strong> field. Use the verify token you set on the server.</p>
          <ul class="ce-wa-checks">
            ${check(s.verifyTokenSet, 'Verify token is set (WA_VERIFY_TOKEN)', 'Set WA_VERIFY_TOKEN on the server, then use the same value in Meta.')}
            ${check(s.appSecretSet, 'App secret is set: messages from Meta are checked', 'Set META_APP_SECRET on the server. Until then every webhook is refused.')}
          </ul>
        </section>

        <section class="ce-card ce-wa-templates" aria-labelledby="ceWaTplHead">
          <div class="ce-card-head">
            <h3 id="ceWaTplHead">Message templates</h3>
            ${a ? `<button type="button" class="utility-secondary ce-small" data-wa="sync"${busy('sync')}>${state.busy === 'sync' ? 'Fetching…' : 'Fetch from Meta'}</button>` : ''}
          </div>
          <p class="ex-note">24 hours after a customer's last message, WhatsApp only allows approved templates. Create them in Meta's WhatsApp Manager, then fetch them here.</p>
          ${!a ? '' : state.templates.length ? `<div class="tm-table-wrap"><table class="tm-table">
            <thead><tr><th scope="col">Name</th><th scope="col">Language</th><th scope="col">Status</th><th scope="col">Text</th></tr></thead>
            <tbody>${state.templates.map((t) => `<tr>
              <td><code>${esc(t.name)}</code>${t.category ? `<br><span class="ex-hint">${esc(t.category.toLowerCase())}</span>` : ''}</td>
              <td>${esc(t.language)}</td>
              <td>${t.sendable ? '<span class="ex-chip is-ok">Can send</span>' : `<span class="ex-chip">${esc(String(t.status || '').toLowerCase() === 'approved' ? 'Media/buttons: not here' : (t.status || 'Unknown').toLowerCase())}</span>`}</td>
              <td>${esc(t.body)}</td></tr>`).join('')}</tbody></table></div>`
            : `<p class="ex-note">${a.templatesSyncedAt ? 'No templates found in this account.' : 'Not fetched yet.'}</p>`}
        </section>
      </div>`;
  }

  async function run(kind, fn) {
    if (state.busy) return;
    state.busy = kind;
    state.error = '';
    render();
    try { await fn(); } catch (err) { state.error = err.message || 'Something went wrong.'; }
    state.busy = '';
    render();
  }

  root.addEventListener('submit', (e) => {
    if (e.target.id !== 'ceWaForm') return;
    e.preventDefault();
    const fd = new FormData(e.target);
    const fields = {
      phoneNumberId: String(fd.get('phoneNumberId') || '').trim(),
      wabaId: String(fd.get('wabaId') || '').trim(),
      token: String(fd.get('token') || '').trim(),
      chatbotId: getChatbotId(),
    };
    if (!fields.phoneNumberId) { state.error = 'Paste the phone number id from Meta.'; render(); return; }
    run('save', async () => {
      await waSaveAccount(state.wsId, fields);
      toast('WhatsApp number connected', 'success');
      state.setup = await waSetup();
    });
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wa]');
    if (!b) return;
    const act = b.dataset.wa;
    if (act === 'copy') {
      const input = b.parentElement.querySelector('input');
      try { await navigator.clipboard.writeText(input.value); toast('Callback URL copied', 'success'); } catch { input.select(); }
      return;
    }
    if (act === 'test') {
      run('test', async () => {
        const r = await waTestAccount(state.wsId);
        toast(`Connected to ${r.displayPhone || 'WhatsApp'}${r.quality ? ` (quality ${String(r.quality).toLowerCase()})` : ''}`, 'success');
      });
    }
    if (act === 'sync') {
      run('sync', async () => {
        const r = await waSyncTemplates(state.wsId);
        state.templates = r.templates || [];
        state.setup = await waSetup();
        toast(`${state.templates.length} template${state.templates.length === 1 ? '' : 's'} fetched`, 'success');
      });
    }
    if (act === 'disconnect') {
      const ok = await confirm({
        title: 'Disconnect WhatsApp?',
        detail: 'New WhatsApp messages will stop arriving here. Existing chats stay in the Inbox, but you can\'t reply to them until you connect again.',
        okLabel: 'Disconnect',
      });
      if (!ok) return;
      run('disconnect', async () => {
        await waDeleteAccount(state.wsId);
        state.templates = [];
        state.setup = await waSetup();
        toast('WhatsApp disconnected', 'success');
      });
    }
  });

  return { load };
}
