/**
 * Meeting Prep page (Phase 04.5.4): pick an upcoming calendar meeting (or enter
 * one), get a researched, cited prep brief, and save / export it.
 */

import {
  meetingsUpcoming, meetingsBrief, meetingsList, meetingsGet, meetingsDelete, meetingsExport,
} from './api.js';
import { renderMarkdown } from './markdown.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

export function initMeetingsView({ toast, confirm }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-meetings');
  if (!root) return { onOpen: () => {} };

  const state = { running: false, abort: null, loadedEvents: false };

  function linkCitations(html, sources) {
    if (!sources || !sources.length) return html;
    return html.replace(/\[(\d{1,2})\]/g, (m, n) => {
      const s = sources[Number(n) - 1];
      return s ? `<a class="cite" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title || s.site)}">${n}</a>` : m;
    });
  }
  function sourcesHtml(sources) {
    if (!sources || !sources.length) return '';
    return `<details class="research-sources" open><summary>${sources.length} source${sources.length === 1 ? '' : 's'}</summary><ol>${sources.map((s) => `<li><span class="rs-n">${s.n}</span><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.site)}</a></li>`).join('')}</ol></details>`;
  }
  function renderBrief(rec, { saved = true } = {}) {
    const actions = saved && rec.id
      ? `<div class="rp-actions"><button type="button" class="utility-secondary rp-sm" data-mp-export="pdf" data-id="${esc(rec.id)}">Export PDF</button><button type="button" class="utility-secondary rp-sm" data-mp-export="docx" data-id="${esc(rec.id)}">Export Word</button></div>`
      : '';
    $('mpReport').innerHTML = `${actions}<div class="rp-body">${linkCitations(renderMarkdown(rec.brief || ''), rec.sources)}</div>${sourcesHtml(rec.sources)}`;
  }

  /* ---------------- upcoming meetings ---------------- */
  async function loadUpcoming() {
    if (state.loadedEvents) return;
    state.loadedEvents = true;
    try {
      const { connected, events } = await meetingsUpcoming();
      if (!connected || !events.length) { $('mpUpcoming').hidden = true; return; }
      $('mpUpcoming').hidden = false;
      $('mpEvents').innerHTML = events.slice(0, 8).map((e, i) => {
        const when = e.start ? new Date(e.start).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
        const who = (e.attendees || []).map((a) => a.name || a.email).filter(Boolean).slice(0, 3).join(', ');
        return `<button type="button" class="mp-event" data-ev="${i}">
          <span class="mp-event-title">${esc(e.title)}</span>
          <span class="mp-event-meta">${esc(when)}${who ? ` · ${esc(who)}` : ''}</span>
        </button>`;
      }).join('');
      state.events = events;
    } catch { $('mpUpcoming').hidden = true; }
  }

  $('mpEvents').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ev]');
    if (!btn || !state.events) return;
    const ev = state.events[Number(btn.dataset.ev)];
    const f = $('mpForm');
    f.title.value = ev.title || '';
    f.when.value = ev.start ? new Date(ev.start).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    f.attendees.value = (ev.attendees || []).map((a) => a.name || a.email).filter(Boolean).join(', ');
    // Guess the other company from an attendee's work email domain.
    const FREE = /gmail|outlook|hotmail|yahoo|icloud|proton|live|aol/i;
    const dom = (ev.attendees || []).map((a) => (a.email || '').split('@')[1]).find((d) => d && !FREE.test(d));
    f.company.value = dom ? dom.replace(/\.(com|co|io|in|org|net|ai|app)(\.[a-z]{2})?$/i, '').replace(/^\w/, (c) => c.toUpperCase()) : '';
    f.agenda.value = ev.description || '';
    f.title.scrollIntoView({ behavior: 'smooth', block: 'center' });
    f.title.focus();
  });

  /* ---------------- prepare ---------------- */
  $('mpForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.running) return;
    const f = e.currentTarget;
    const title = f.title.value.trim();
    const err = $('mpError');
    err.hidden = true;
    if (!title) { err.textContent = 'Enter the meeting title.'; err.hidden = false; return; }

    state.running = true;
    state.abort = new AbortController();
    $('mpRun').disabled = true;
    $('mpRun').textContent = 'Preparing…';
    $('mpStop').hidden = false;
    $('mpLive').hidden = false;
    $('mpReport').innerHTML = '';
    const trail = $('mpTrail');
    trail.classList.remove('is-done', 'is-failed');
    $('mpTrailTitle').textContent = 'Preparing…';
    const steps = $('mpSteps');
    steps.innerHTML = '';
    const addStep = (t, cls) => { const li = document.createElement('li'); li.className = cls || ''; li.textContent = t; steps.appendChild(li); };
    $('mpLive').scrollIntoView({ behavior: 'smooth', block: 'start' });

    const attendees = f.attendees.value.split(',').map((s) => s.trim()).filter(Boolean).map((v) => (v.includes('@') ? { email: v, name: '' } : { name: v, email: '' }));
    try {
      const r = await meetingsBrief(
        { title, company: f.company.value.trim(), when: f.when.value.trim(), attendees, agenda: f.agenda.value.trim() },
        {
          signal: state.abort.signal,
          onProgress: (p) => {
            if (p.stage === 'research' || p.phase === 'research') {
              if (p.stage === 'search') addStep(p.query ? `Searching “${p.query}”` : p.text, 'is-search');
              else if (p.stage === 'read') addStep(p.text, 'is-read');
              else if (p.stage === 'research') addStep('Researching the company', 'is-plan');
            } else if (p.stage === 'write') addStep('Writing the brief', 'is-write');
          },
          onToken: (full) => { $('mpReport').innerHTML = `<div class="rp-body">${renderMarkdown(full)}</div>`; },
        },
      );
      trail.classList.add('is-done');
      $('mpTrailTitle').textContent = `Prepared · ${Math.max(1, Math.round((r.tookMs || 0) / 1000))}s`;
      renderBrief(r.record, { saved: true });
      load();
      toast('Brief saved');
    } catch (ex) {
      if (state.abort && state.abort.signal.aborted) { trail.classList.add('is-done'); addStep('Stopped', 'is-error'); }
      else { trail.classList.add('is-done', 'is-failed'); $('mpTrailTitle').textContent = 'Could not prepare'; addStep(ex.message || 'Unknown error', 'is-error'); }
    } finally {
      state.running = false;
      state.abort = null;
      $('mpRun').disabled = false;
      $('mpRun').textContent = 'Prepare brief';
      $('mpStop').hidden = true;
    }
  });
  $('mpStop').addEventListener('click', () => { if (state.abort) state.abort.abort(); });

  /* ---------------- saved briefs ---------------- */
  async function load() {
    try {
      const { briefs } = await meetingsList();
      const list = $('mpList');
      if (!briefs.length) { list.innerHTML = '<li class="work-empty">No saved briefs yet. Prepare your first one above.</li>'; return; }
      list.innerHTML = briefs.map((b) => `
        <li class="rp-card" data-id="${esc(b.id)}">
          <button type="button" class="rp-open" data-mp-open="${esc(b.id)}">
            <span class="rp-card-title">${esc(b.title)}</span>
            <span class="rp-card-meta">${b.company ? `${esc(b.company)} · ` : ''}${b.sourceCount} source${b.sourceCount === 1 ? '' : 's'} · ${esc(relativeTime(b.createdAt))}</span>
          </button>
          <div class="rp-card-actions">
            <button type="button" class="icon-btn ghost" data-mp-export="pdf" data-id="${esc(b.id)}" title="Export PDF" aria-label="Export ${esc(b.title)} as PDF"><span class="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span></button>
            <button type="button" class="icon-btn ghost" data-mp-del="${esc(b.id)}" title="Delete" aria-label="Delete ${esc(b.title)}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
          </div>
        </li>`).join('');
    } catch (err) { $('mpList').innerHTML = `<li class="work-empty">${esc(err.message || 'Could not load briefs.')}</li>`; }
  }

  function downloadFile(out) {
    const bin = atob(out.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: out.mime }));
    const a = document.createElement('a');
    a.href = url; a.download = out.filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function exportBrief(id, format) {
    toast(`Making ${format.toUpperCase()}…`);
    try { downloadFile(await meetingsExport(id, format)); toast('Downloaded'); }
    catch (err) { toast(err.message || 'Export failed', 'error'); }
  }

  root.addEventListener('click', async (e) => {
    const open = e.target.closest('[data-mp-open]');
    const exp = e.target.closest('[data-mp-export]');
    const del = e.target.closest('[data-mp-del]');
    if (open) {
      try {
        const { brief } = await meetingsGet(open.dataset.mpOpen);
        $('mpLive').hidden = false;
        $('mpTrail').classList.add('is-done');
        $('mpTrailTitle').textContent = brief.title;
        $('mpSteps').innerHTML = '';
        renderBrief(brief, { saved: true });
        $('mpLive').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (exp) { exportBrief(exp.dataset.id, exp.dataset.mpExport); return; }
    if (del) {
      const card = del.closest('.rp-card');
      const name = card ? card.querySelector('.rp-card-title').textContent : 'this brief';
      const ok = await confirm({ title: 'Delete this brief?', detail: `"${name}" will be permanently deleted.`, okLabel: 'Delete' });
      if (!ok) return;
      try { await meetingsDelete(del.dataset.mpDel); load(); toast('Deleted'); }
      catch (err) { toast(err.message, 'error'); }
    }
  });

  return { onOpen() { loadUpcoming(); load(); } };
}
