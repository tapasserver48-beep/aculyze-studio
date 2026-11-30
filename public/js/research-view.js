/**
 * Research Analyst page (Phase 04.5): give a brief, watch it research the web
 * live, read the cited report, and manage saved reports (reopen, export, delete).
 */

import {
  researchReport, researchReportsList, researchReportGet, researchReportRename, researchReportDelete, researchReportExport,
} from './api.js';
import { renderMarkdown } from './markdown.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

export function initResearchView({ toast, confirm }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-research');
  if (!root) return { onOpen: () => {} };

  const state = { running: false, abort: null, current: null, loaded: false };

  function linkCitations(html, sources) {
    if (!sources || !sources.length) return html;
    return html.replace(/\[(\d{1,2})\]/g, (m, n) => {
      const s = sources[Number(n) - 1];
      return s ? `<a class="cite" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title || s.site)}">${n}</a>` : m;
    });
  }
  function sourcesHtml(sources) {
    if (!sources || !sources.length) return '';
    return `<details class="research-sources" open><summary>${sources.length} source${sources.length === 1 ? '' : 's'}</summary><ol>${sources.map((s) => `<li><span class="rs-n">${s.n}</span><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.site)}</a><span class="rs-site">${esc(s.site || '')}</span></li>`).join('')}</ol></details>`;
  }

  function renderReport(r, { saved = true } = {}) {
    const md = r.markdown || r.answer || '';
    const actions = saved && r.id
      ? `<div class="rp-actions"><button type="button" class="utility-secondary rp-sm" data-rp-export="pdf" data-id="${esc(r.id)}">Export PDF</button><button type="button" class="utility-secondary rp-sm" data-rp-export="docx" data-id="${esc(r.id)}">Export Word</button></div>`
      : '';
    $('rpReport').innerHTML = `${actions}<div class="rp-body">${linkCitations(renderMarkdown(md), r.sources)}</div>${sourcesHtml(r.sources)}`;
  }

  /* ---------------- run a new report ---------------- */
  $('rpForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.running) return;
    const brief = $('rpForm').brief.value.trim();
    const err = $('rpError');
    err.hidden = true;
    if (brief.length < 8) { err.textContent = 'Give a bit more detail about what to research.'; err.hidden = false; return; }

    state.running = true;
    state.abort = new AbortController();
    $('rpRun').disabled = true;
    $('rpRun').textContent = 'Researching…';
    $('rpStop').hidden = false;
    $('rpLive').hidden = false;
    $('rpReport').innerHTML = '';
    const trail = $('rpTrail');
    trail.classList.remove('is-done', 'is-failed');
    $('rpTrailTitle').textContent = 'Researching…';
    const steps = $('rpSteps');
    steps.innerHTML = '';
    const addStep = (t, cls) => { const li = document.createElement('li'); li.className = cls || ''; li.textContent = t; steps.appendChild(li); };
    $('rpLive').scrollIntoView({ behavior: 'smooth', block: 'start' });

    try {
      const r = await researchReport(brief, {
        signal: state.abort.signal,
        onProgress: (p) => {
          if (p.stage === 'plan') addStep('Planning the search', 'is-plan');
          else if (p.stage === 'search') addStep(p.query ? `Searching “${p.query}”` : p.text, 'is-search');
          else if (p.stage === 'read') addStep(p.text, 'is-read');
          else if (p.stage === 'write') addStep(p.text, 'is-write');
        },
        onToken: (full) => { $('rpReport').innerHTML = `<div class="rp-body">${renderMarkdown(full)}</div>`; },
      });
      trail.classList.add('is-done');
      $('rpTrailTitle').textContent = `Researched the web · ${Math.max(1, Math.round((r.tookMs || 0) / 1000))}s`;
      if (!r.grounded) {
        $('rpReport').innerHTML = `<div class="rp-body"><p>${esc(r.answer)}</p></div>`;
        toast('No solid sources found — try a more specific brief', 'error');
      } else {
        renderReport(r.report || r, { saved: !!r.report });
        toast('Report saved');
        load();
        $('rpForm').brief.value = '';
      }
    } catch (ex) {
      if (state.abort && state.abort.signal.aborted) { trail.classList.add('is-done'); addStep('Stopped', 'is-error'); }
      else { trail.classList.add('is-done', 'is-failed'); $('rpTrailTitle').textContent = 'Research failed'; addStep(ex.message || 'Unknown error', 'is-error'); }
    } finally {
      state.running = false;
      state.abort = null;
      $('rpRun').disabled = false;
      $('rpRun').textContent = 'Research & write report';
      $('rpStop').hidden = true;
    }
  });
  $('rpStop').addEventListener('click', () => { if (state.abort) state.abort.abort(); });

  /* ---------------- saved reports ---------------- */
  async function load() {
    try {
      const { reports } = await researchReportsList();
      const list = $('rpList');
      if (!reports.length) {
        list.innerHTML = '<li class="work-empty">No saved reports yet. Enter a brief above to create your first one.</li>';
        return;
      }
      list.innerHTML = reports.map((r) => `
        <li class="rp-card" data-id="${esc(r.id)}">
          <button type="button" class="rp-open" data-rp-open="${esc(r.id)}">
            <span class="rp-card-title">${esc(r.title)}</span>
            <span class="rp-card-meta">${r.sourceCount} source${r.sourceCount === 1 ? '' : 's'} · ${r.pagesRead} page${r.pagesRead === 1 ? '' : 's'} · ${esc(relativeTime(r.createdAt))}</span>
          </button>
          <div class="rp-card-actions">
            <button type="button" class="icon-btn ghost" data-rp-export="pdf" data-id="${esc(r.id)}" title="Export PDF" aria-label="Export ${esc(r.title)} as PDF"><span class="material-symbols-outlined" aria-hidden="true">picture_as_pdf</span></button>
            <button type="button" class="icon-btn ghost" data-rp-del="${esc(r.id)}" title="Delete" aria-label="Delete ${esc(r.title)}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
          </div>
        </li>`).join('');
    } catch (err) {
      $('rpList').innerHTML = `<li class="work-empty">${esc(err.message || 'Could not load reports.')}</li>`;
    }
  }

  function downloadFile(out) {
    const bin = atob(out.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: out.mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = out.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function exportReport(id, format) {
    toast(`Making ${format.toUpperCase()}…`);
    try { downloadFile(await researchReportExport(id, format)); toast('Downloaded'); }
    catch (err) { toast(err.message || 'Export failed', 'error'); }
  }

  root.addEventListener('click', async (e) => {
    const open = e.target.closest('[data-rp-open]');
    const exp = e.target.closest('[data-rp-export]');
    const del = e.target.closest('[data-rp-del]');
    if (open) {
      try {
        const { report } = await researchReportGet(open.dataset.rpOpen);
        state.current = report;
        $('rpLive').hidden = false;
        $('rpTrail').classList.add('is-done');
        $('rpTrailTitle').textContent = report.title;
        $('rpSteps').innerHTML = '';
        renderReport(report, { saved: true });
        $('rpLive').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (exp) { exportReport(exp.dataset.id, exp.dataset.rpExport); return; }
    if (del) {
      const card = del.closest('.rp-card');
      const title = card ? card.querySelector('.rp-card-title').textContent : 'this report';
      const ok = await confirm({ title: 'Delete this report?', detail: `"${title}" will be permanently deleted.`, okLabel: 'Delete' });
      if (!ok) return;
      try { await researchReportDelete(del.dataset.rpDel); load(); toast('Deleted'); }
      catch (err) { toast(err.message, 'error'); }
    }
  });

  return { onOpen() { load(); } };
}
