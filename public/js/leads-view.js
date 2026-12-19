/**
 * Lead finder page (plan: docs/plan-lead-finder.md, stage 1): say what kind of business and
 * where; the server looks on OpenStreetMap, the web and (with a key) Google Places, and saves
 * up to 25 new leads. Businesses you already have are shown apart, not added twice.
 * Managers can switch to their team's leads; admins also see the settings.
 */
import { leadsSearch, leadsList, leadsSearches, leadsSettings, leadsSaveSettings } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const SOURCE = { google: 'Google', osm: 'Map', web: 'Web' };
const ALREADY = { list: 'In your leads', contacts: 'In Customer Inbox' };

export function initLeadsView({ toast }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-leads');
  if (!root) return { onOpen: () => {} };
  const state = { running: false, scope: 'mine', searchId: '', settings: null, loaded: false };

  const telHref = (p) => `tel:${String(p).replace(/[^\d+]/g, '')}`;
  const host = (w) => { try { return new URL(w).hostname.replace(/^www\./, ''); } catch { return w; } };

  function card(l, { already = null, owner = false } = {}) {
    const bits = [];
    if (l.category) bits.push(esc(l.category));
    if (l.rating != null) bits.push(`★ ${esc(String(l.rating))}${l.ratingCount ? ` (${esc(String(l.ratingCount))})` : ''}`);
    const sources = (l.sources || [l.source]).map((s) => SOURCE[s] || s).join(' + ');
    return `<li class="lf-card${already ? ' is-already' : ''}">
      <div class="lf-card-head">
        <strong class="lf-name">${esc(l.name)}</strong>
        ${already ? `<span class="ex-chip is-muted">${esc(ALREADY[already] || 'Already have')}</span>` : `<span class="lf-source">${esc(sources)}</span>`}
      </div>
      ${bits.length ? `<p class="lf-meta">${bits.join(' · ')}</p>` : ''}
      ${l.address ? `<p class="lf-meta">${esc(l.address)}</p>` : ''}
      <p class="lf-contact">
        ${l.phone ? `<a href="${esc(telHref(l.phone))}"><span class="material-symbols-outlined" aria-hidden="true">call</span>${esc(l.phone)}</a>` : '<span class="lf-none">No phone yet</span>'}
        ${l.email ? `<a href="mailto:${esc(l.email)}"><span class="material-symbols-outlined" aria-hidden="true">mail</span>${esc(l.email)}</a>` : ''}
        ${l.website ? `<a href="${esc(l.website)}" target="_blank" rel="noopener"><span class="material-symbols-outlined" aria-hidden="true">language</span>${esc(host(l.website))}</a>` : ''}
      </p>
      ${owner && l.ownerName ? `<p class="lf-meta">Found by ${esc(l.ownerName)} · ${esc(relativeTime(l.createdAt))}</p>` : ''}
    </li>`;
  }

  function showUsage() {
    const s = state.settings;
    if (!s) return;
    $('lfUsage').textContent = `${s.usedToday} of ${s.dailyLimit} searches used today`;
    $('lfRun').disabled = state.running || s.usedToday >= s.dailyLimit;
    $('lfSummary').textContent = s.sources.google
      ? 'Find local businesses to call: say what kind and where. Uses Google Places, the map and the web.'
      : 'Find local businesses to call: say what kind and where. Uses the free map and web search, so many leads have no phone number yet.';
    const box = $('lfSettings');
    box.hidden = !s.canEdit;
    if (s.canEdit) {
      const f = $('lfSettingsForm');
      f.dailyLimit.value = s.dailyLimit;
      f.about.value = s.about || '';
    }
  }

  async function loadSettings() {
    try { state.settings = await leadsSettings(); showUsage(); } catch { /* the list still works */ }
  }

  async function loadSearches() {
    try {
      const { searches } = await leadsSearches();
      const sel = $('lfSearchFilter');
      const keep = state.searchId;
      sel.innerHTML = '<option value="">All searches</option>' + searches.map((s) => `<option value="${esc(s.id)}">${esc(`${s.what} in ${[s.area, s.where].filter(Boolean).join(', ')}`)} · ${esc(relativeTime(s.createdAt))}</option>`).join('');
      sel.value = searches.some((s) => s.id === keep) ? keep : '';
      state.searchId = sel.value;
    } catch { /* keep the old list */ }
  }

  async function loadLeads() {
    const list = $('lfLeads');
    try {
      const { leads, canSeeTeam } = await leadsList({ scope: state.scope, searchId: state.searchId });
      $('lfScope').hidden = !canSeeTeam;
      list.innerHTML = leads.map((l) => card(l, { owner: state.scope === 'team' })).join('');
      $('lfEmpty').hidden = leads.length > 0;
      $('lfListHead').textContent = state.scope === 'team' ? `Team leads (${leads.length})` : `Your leads (${leads.length})`;
    } catch (err) {
      list.innerHTML = '';
      $('lfEmpty').hidden = false;
      $('lfEmpty').textContent = err.message || 'The leads could not be loaded.';
    }
  }

  function showResult(r) {
    const box = $('lfResult');
    const where = r.area ? ` (${esc(r.area.split(',').slice(0, 2).join(','))})` : '';
    const noPhone = r.leads.filter((l) => !l.phone).length;
    box.innerHTML = `<p class="lf-result-line"><strong>${r.leads.length} new lead${r.leads.length === 1 ? '' : 's'}</strong> added from ${esc(String(r.search.found))} found${where}.
        ${r.already.length ? `${r.already.length} you already have.` : ''}
        ${noPhone ? `${noPhone} have no phone number yet.` : ''}</p>
      ${(r.notes || []).map((n) => `<p class="lf-note">${esc(n)}</p>`).join('')}
      ${r.already.length ? `<details class="lf-already"><summary>Already have (${r.already.length})</summary><ul class="lf-cards">${r.already.map((l) => card(l, { already: l.already })).join('')}</ul></details>` : ''}`;
    box.hidden = false;
  }

  $('lfForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.running) return;
    const f = e.currentTarget;
    const body = { what: f.what.value.trim(), where: f.where.value.trim(), area: f.area.value.trim(), note: f.note.value.trim() };
    const err = $('lfError');
    err.hidden = true;
    if (body.what.length < 2) { err.textContent = 'Say what kind of business, for example "textile shops".'; err.hidden = false; f.what.focus(); return; }
    if (body.where.length < 2) { err.textContent = 'Say where, for example "Coimbatore".'; err.hidden = false; f.where.focus(); return; }
    state.running = true;
    $('lfRun').disabled = true;
    $('lfRun').textContent = 'Searching…';
    const progress = $('lfProgress');
    progress.hidden = false;
    progress.textContent = 'Starting…';
    try {
      const r = await leadsSearch(body, { onProgress: (p) => { progress.textContent = p.message || ''; } });
      progress.hidden = true;
      showResult(r);
      state.scope = 'mine';
      state.searchId = r.search.id;
      root.querySelectorAll('#lfScope [data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === 'mine')));
      await loadSearches();
      $('lfSearchFilter').value = r.search.id;
      state.searchId = r.search.id;
      await loadLeads();
      toast(`${r.leads.length} new lead${r.leads.length === 1 ? '' : 's'} added`, 'success');
    } catch (error) {
      progress.hidden = true;
      err.textContent = error.message || 'The search failed.';
      err.hidden = false;
    } finally {
      state.running = false;
      $('lfRun').textContent = 'Find leads';
      await loadSettings();
    }
  });

  $('lfScope').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scope]');
    if (!b) return;
    state.scope = b.dataset.scope;
    root.querySelectorAll('#lfScope [data-scope]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    loadLeads();
  });
  $('lfSearchFilter').addEventListener('change', (e) => { state.searchId = e.target.value; loadLeads(); });

  $('lfSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    try {
      await leadsSaveSettings({ dailyLimit: Number(f.dailyLimit.value), about: f.about.value });
      toast('Lead finder settings saved', 'success');
      await loadSettings();
    } catch (err) { toast(err.message || 'The settings could not be saved', 'error'); }
  });

  async function onOpen() {
    await Promise.all([loadSettings(), loadSearches()]);
    await loadLeads();
    state.loaded = true;
  }

  return { onOpen };
}
