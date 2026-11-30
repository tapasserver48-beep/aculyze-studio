/**
 * Sales Development Rep page (Phase 04.5.2): research a prospect and draft an
 * outreach email, edit it, then create a Gmail draft or send it — the send goes
 * through the Gmail integration's approval dialog, so nothing leaves without a
 * human OK. Saved outreach is listed for reopen / delete.
 */

import {
  sdrDraft, sdrOutreachList, sdrOutreachGet, sdrOutreachUpdate, sdrOutreachDelete,
  executeIntegration, listIntegrations,
} from './api.js';
import { renderMarkdown } from './markdown.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const STATUS = { draft: ['Draft', ''], gmail_draft: ['Saved to Gmail drafts', 'is-warn'], sent: ['Sent', 'is-ok'] };

export function initSdrView({ toast, confirm }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-sdr');
  if (!root) return { onOpen: () => {} };

  const state = { running: false, abort: null, current: null, gmailConnected: null };

  async function gmailReady() {
    if (state.gmailConnected !== null) return state.gmailConnected;
    try {
      const data = await listIntegrations();
      const g = (data.apps || []).find((i) => i.id === 'gmail');
      state.gmailConnected = !!(g && g.status === 'connected');
    } catch { state.gmailConnected = false; }
    return state.gmailConnected;
  }

  function showEmail(rec) {
    state.current = rec;
    $('sdrEmail').hidden = false;
    $('sdrTo').value = rec.to || '';
    $('sdrSubject').value = (rec.email && rec.email.subject) || '';
    $('sdrBody').value = (rec.email && rec.email.body) || '';
    const [label, cls] = STATUS[rec.status] || STATUS.draft;
    const chip = $('sdrStatus');
    chip.textContent = label;
    chip.className = `ex-chip ${cls}`;
    const brief = rec.brief || '';
    $('sdrBriefBox').hidden = !brief;
    if (brief) {
      $('sdrBrief').innerHTML = renderMarkdown(brief);
      $('sdrSources').innerHTML = (rec.sources || []).map((s) => `<li><span class="rs-n">${s.n}</span><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.site || s.url)}</a></li>`).join('');
    }
    gmailReady().then((ok) => {
      $('sdrGmailHint').hidden = ok;
      if (!ok) { $('sdrGmailHint').textContent = 'Connect Gmail in Apps to send or save drafts. You can still copy the email.'; }
      $('sdrSend').disabled = !ok;
      $('sdrGmailDraft').disabled = !ok;
    });
  }

  /* ---------------- run a draft ---------------- */
  $('sdrForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.running) return;
    const f = e.currentTarget;
    const company = f.company.value.trim();
    const err = $('sdrError');
    err.hidden = true;
    if (!company) { err.textContent = 'Enter the prospect company.'; err.hidden = false; return; }

    state.running = true;
    state.abort = new AbortController();
    $('sdrRun').disabled = true;
    $('sdrRun').textContent = 'Working…';
    $('sdrStop').hidden = false;
    $('sdrResult').hidden = false;
    $('sdrEmail').hidden = true;
    $('sdrBriefBox').hidden = true;
    const trail = $('sdrTrail');
    trail.classList.remove('is-done', 'is-failed');
    $('sdrTrailTitle').textContent = 'Working…';
    const steps = $('sdrSteps');
    steps.innerHTML = '';
    const addStep = (t, cls) => { const li = document.createElement('li'); li.className = cls || ''; li.textContent = t; steps.appendChild(li); };
    $('sdrResult').scrollIntoView({ behavior: 'smooth', block: 'start' });

    try {
      const r = await sdrDraft(
        { company, person: f.person.value.trim(), role: f.role.value.trim(), to: f.to.value.trim(), goal: f.goal.value.trim(), context: f.context.value.trim(), tone: f.tone.value },
        {
          signal: state.abort.signal,
          onProgress: (p) => {
            if (p.stage === 'research' || p.phase === 'research') {
              if (p.stage === 'search') addStep(p.query ? `Searching “${p.query}”` : p.text, 'is-search');
              else if (p.stage === 'read') addStep(p.text, 'is-read');
              else if (p.stage === 'research') addStep('Researching the company', 'is-plan');
            } else if (p.stage === 'draft') addStep('Writing the email', 'is-write');
          },
        },
      );
      trail.classList.add('is-done');
      $('sdrTrailTitle').textContent = `Researched & drafted · ${Math.max(1, Math.round((r.tookMs || 0) / 1000))}s`;
      if (!r.grounded) addStep('Limited research — the email is kept general and honest', 'is-plan');
      showEmail(r.record);
      load();
    } catch (ex) {
      if (state.abort && state.abort.signal.aborted) { trail.classList.add('is-done'); addStep('Stopped', 'is-error'); }
      else { trail.classList.add('is-done', 'is-failed'); $('sdrTrailTitle').textContent = 'Could not draft'; addStep(ex.message || 'Unknown error', 'is-error'); }
    } finally {
      state.running = false;
      state.abort = null;
      $('sdrRun').disabled = false;
      $('sdrRun').textContent = 'Research & draft email';
      $('sdrStop').hidden = true;
    }
  });
  $('sdrStop').addEventListener('click', () => { if (state.abort) state.abort.abort(); });

  /* ---------------- edit / save / copy ---------------- */
  function currentEmail() {
    return { to: $('sdrTo').value.trim(), subject: $('sdrSubject').value.trim(), body: $('sdrBody').value };
  }
  async function saveEdits(silent) {
    if (!state.current) return state.current;
    const { to, subject, body } = currentEmail();
    try {
      const { record } = await sdrOutreachUpdate(state.current.id, { to, email: { subject, body } });
      state.current = record;
      if (!silent) toast('Saved');
      load();
      return record;
    } catch (err) { toast(err.message, 'error'); return null; }
  }
  $('sdrSave').addEventListener('click', () => saveEdits(false));
  $('sdrCopy').addEventListener('click', async () => {
    const { subject, body } = currentEmail();
    try { await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`); toast('Email copied'); }
    catch { toast('Could not copy', 'error'); }
  });

  /* ---------------- Gmail: draft / send (approval dialog) ---------------- */
  async function gmailAction(tool, okStatus, successMsg) {
    const { to, subject, body } = currentEmail();
    if (!to) { toast('Add a recipient email first', 'error'); $('sdrTo').focus(); return; }
    if (!subject || !body) { toast('Subject and body are required', 'error'); return; }
    await saveEdits(true);
    const args = { to, subject, body };
    try {
      // Step 1: ask the server to plan the write — returns a confirmation.
      const planned = await executeIntegration({ tool, args });
      if (planned && planned.confirm) {
        const ok = await confirm({
          title: planned.confirm.title || 'Confirm',
          detail: planned.confirm.detail,
          preview: planned.confirm.preview,
          okLabel: planned.confirm.verb || 'Confirm',
          cancelLabel: 'Cancel',
        });
        if (!ok) { toast('Cancelled — nothing was sent'); return; }
        // Step 2: execute with confirmation.
        const done = await executeIntegration({ tool, args, confirm: true });
        if (state.current) { const { record } = await sdrOutreachUpdate(state.current.id, { status: okStatus }); state.current = record; showEmail(record); }
        load();
        toast(`${(done && done.summary) || successMsg}`);
      } else if (planned && planned.ok) {
        // Executed without a confirm step (shouldn't happen for writes, handle anyway).
        if (state.current) { const { record } = await sdrOutreachUpdate(state.current.id, { status: okStatus }); state.current = record; showEmail(record); }
        toast(successMsg);
      }
    } catch (err) {
      toast(err.message || 'The action could not be completed', 'error');
    }
  }
  $('sdrSend').addEventListener('click', () => gmailAction('gmail.send_message', 'sent', 'Email sent'));
  $('sdrGmailDraft').addEventListener('click', () => gmailAction('gmail.create_draft', 'gmail_draft', 'Saved to Gmail drafts'));

  /* ---------------- saved outreach ---------------- */
  async function load() {
    try {
      const { outreach } = await sdrOutreachList();
      const list = $('sdrList');
      if (!outreach.length) { list.innerHTML = '<li class="work-empty">No saved outreach yet. Draft your first email above.</li>'; return; }
      list.innerHTML = outreach.map((r) => {
        const [label, cls] = STATUS[r.status] || STATUS.draft;
        return `<li class="rp-card" data-id="${esc(r.id)}">
          <button type="button" class="rp-open" data-sdr-open="${esc(r.id)}">
            <span class="rp-card-title">${esc(r.company)}${r.person ? ` · ${esc(r.person)}` : ''}</span>
            <span class="rp-card-meta">${esc(r.subject || '(no subject)')} · <span class="ex-chip ${cls} sdr-mini">${label}</span> · ${esc(relativeTime(r.createdAt))}</span>
          </button>
          <div class="rp-card-actions"><button type="button" class="icon-btn ghost" data-sdr-del="${esc(r.id)}" title="Delete" aria-label="Delete outreach to ${esc(r.company)}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button></div>
        </li>`;
      }).join('');
    } catch (err) { $('sdrList').innerHTML = `<li class="work-empty">${esc(err.message || 'Could not load outreach.')}</li>`; }
  }

  root.addEventListener('click', async (e) => {
    const open = e.target.closest('[data-sdr-open]');
    const del = e.target.closest('[data-sdr-del]');
    if (open) {
      try {
        const { record } = await sdrOutreachGet(open.dataset.sdrOpen);
        $('sdrResult').hidden = false;
        $('sdrTrail').classList.add('is-done');
        $('sdrTrailTitle').textContent = `${record.company}${record.person ? ` · ${record.person}` : ''}`;
        $('sdrSteps').innerHTML = '';
        showEmail(record);
        $('sdrResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (del) {
      const card = del.closest('.rp-card');
      const name = card ? card.querySelector('.rp-card-title').textContent : 'this outreach';
      const ok = await confirm({ title: 'Delete this outreach?', detail: `The draft to ${name} will be permanently deleted.`, okLabel: 'Delete' });
      if (!ok) return;
      try { await sdrOutreachDelete(del.dataset.sdrDel); if (state.current && state.current.id === del.dataset.sdrDel) { $('sdrEmail').hidden = true; state.current = null; } load(); toast('Deleted'); }
      catch (err) { toast(err.message, 'error'); }
    }
  });

  return { onOpen() { state.gmailConnected = null; load(); } };
}
