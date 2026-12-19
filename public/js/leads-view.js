/**
 * Lead finder page (plans: docs/plan-lead-finder.md stage 1, docs/plan-lead-engine.md stage 2a).
 * Say what kind of business and where; the server looks on OpenStreetMap, the web and (with a
 * key) Google Places, saves up to 25 new leads, then its browsing agent reads each lead's own
 * website while you watch: phone, WhatsApp, email, owner, social links, website quality, and a
 * score from 0 to 100 with the reasons. Managers can switch to their team's leads; admins also
 * see the settings.
 */
import { leadsSearch, leadsList, leadsSearches, leadsSettings, leadsSaveSettings } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const SOURCE = { google: 'Google', osm: 'Map', web: 'Web', index: 'Our data', govt: 'Govt register' };
const ALREADY = { list: 'In your leads', contacts: 'In Customer Inbox' };
const SOCIAL = { linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', x: 'X' };
const READ_NOTE = {
  blocked: "The website blocks robots, so it couldn't be read.",
  robots: 'The website asks robots not to read it.',
  unreachable: "The website couldn't be opened.",
  no_site: 'No website found.',
};

export function initLeadsView({ toast }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-leads');
  if (!root) return { onOpen: () => {} };
  const state = { running: false, scope: 'mine', searchId: '', settings: null, leads: [], readIds: new Set() };

  const telHref = (p) => `tel:${String(p).replace(/[^\d+]/g, '')}`;
  const waHref = (p) => `https://wa.me/${String(p).replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}`;
  const host = (w) => { try { return new URL(w).hostname.replace(/^www\./, ''); } catch { return w; } };
  const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
  const link = (href, icon, label, external = false) => `<a href="${esc(href)}"${external ? ' target="_blank" rel="noopener"' : ''}><span class="material-symbols-outlined" aria-hidden="true">${icon}</span>${esc(label)}</a>`;

  /** Opens LinkedIn's own search in the employee's browser, under their own account. */
  function linkedinSearchUrl(l) {
    const owner = l.facts && l.facts.owner && l.facts.owner.name;
    const words = owner ? `${owner} ${l.name}` : `${l.name} ${l.city || ''}`.trim();
    return `https://www.linkedin.com/search/results/${owner ? 'people' : 'companies'}/?keywords=${encodeURIComponent(words)}`;
  }

  /** "Registered company since 2021 · paid-up ₹1 lakh · CIN U17…" from the government register. */
  function registryText(r) {
    const lakh = (n) => (n >= 1e7 ? `₹${+(n / 1e7).toFixed(1)} crore` : `₹${+(n / 1e5).toFixed(n < 1e5 ? 2 : 1)} lakh`);
    return [`Registered company${r.since ? ` since ${r.since.slice(0, 4)}` : ''}`, r.paidUp ? `paid-up ${lakh(r.paidUp)}` : '', `CIN ${r.cin}`].filter(Boolean).join(' · ');
  }

  function scoreBadge(l) {
    if (l.score == null) return '';
    const level = l.score >= 60 ? 'is-high' : l.score >= 35 ? 'is-mid' : 'is-low';
    return `<span class="lf-score ${level}" title="Lead score out of 100">${esc(String(l.score))}</span>`;
  }

  function details(l) {
    const f = l.facts;
    const parts = [];
    if (l.aiLine) parts.push(`<p class="lf-ai-line"><span class="lf-tag">AI</span><span>${esc(l.aiLine)}</span></p>`);
    if (l.registry && l.registry.cin) parts.push(`<p class="lf-meta lf-registry"><span class="material-symbols-outlined" aria-hidden="true">verified</span><span>${esc(registryText(l.registry))}</span></p>`);
    if (f && f.owner) {
      const src = safeUrl(f.owner.source);
      parts.push(`<p class="lf-owner"><span class="material-symbols-outlined" aria-hidden="true">person</span><span><strong>${esc(f.owner.name)}</strong>${f.owner.role ? `, ${esc(f.owner.role)}` : ''}${src ? ` · <a href="${esc(src)}" target="_blank" rel="noopener">source</a>` : ''}${f.owner.ai ? ' <span class="lf-tag">read by AI</span>' : ''}</span></p>`);
    }
    if (f && f.about && f.about.text) parts.push(`<p class="lf-about">${esc(f.about.text)}</p>`);
    if (f) {
      const chips = [];
      const q = f.quality;
      if (q && q.weak) {
        if (!q.https) chips.push('Not secure');
        if (!q.mobile) chips.push('Not made for phones');
        if (q.year != null && q.year < new Date().getFullYear() - 2) chips.push(`Updated ${q.year}`);
      }
      if (q && q.ordering) chips.push('Sells or books online');
      if (f.gst && f.gst.value) chips.push(`GST ${f.gst.value}`);
      if (chips.length) parts.push(`<p class="lf-chips">${chips.map((c) => `<span class="lf-tag">${esc(c)}</span>`).join('')}</p>`);
      const socials = Object.entries(f.socials || {}).filter(([, u]) => safeUrl(u));
      if (socials.length) parts.push(`<p class="lf-contact lf-socials">${socials.map(([k, u]) => link(u, 'link', SOCIAL[k] || k, true)).join('')}</p>`);
      for (const s of (f.linkedinSearch || []).filter((x) => safeUrl(x.url))) {
        parts.push(`<p class="lf-meta lf-li-search">${link(s.url, 'link', s.kind === 'person' ? 'LinkedIn person' : 'LinkedIn page', true)} <span>${esc(s.title)}</span> <span class="lf-tag">from search results, not checked</span></p>`);
      }
    }
    parts.push(`<p class="lf-contact lf-li-find">${link(linkedinSearchUrl(l), 'person_search', 'Find on LinkedIn', true)}</p>`);
    if (READ_NOTE[l.readStatus]) parts.push(`<p class="lf-meta">${esc(READ_NOTE[l.readStatus])}</p>`);
    if (l.reasons && l.reasons.length) {
      parts.push(`<details class="lf-why"><summary>Why ${esc(String(l.score))}?</summary><ul>${l.reasons.map((r) => `<li><span>${esc(r.text)}</span><span class="lf-pts">${r.points ? `+${esc(String(r.points))}` : '0'}</span></li>`).join('')}</ul></details>`);
    }
    return parts.join('');
  }

  function card(l, { already = null, owner = false, reading = false } = {}) {
    const bits = [];
    if (l.category) bits.push(esc(l.category));
    if (l.rating != null) bits.push(`★ ${esc(String(l.rating))}${l.ratingCount ? ` (${esc(String(l.ratingCount))})` : ''}`);
    const sources = (l.sources || [l.source]).map((s) => SOURCE[s] || s).join(' + ');
    const f = l.facts || {};
    const wa = (f.whatsapp && f.whatsapp[0] && f.whatsapp[0].value) || (l.phone && /^\+91 [6-9]/.test(l.phone) ? l.phone : '');
    const morePhones = (f.phones || []).filter((p) => p.value !== l.phone).slice(0, 2);
    return `<li class="lf-card${already ? ' is-already' : ''}" data-id="${esc(l.id || '')}">
      <div class="lf-card-head">
        <strong class="lf-name">${esc(l.name)}</strong>
        ${already ? `<span class="ex-chip is-muted">${esc(ALREADY[already] || 'Already have')}</span>` : `<span class="lf-head-right"><span class="lf-source">${esc(sources)}</span>${scoreBadge(l)}</span>`}
      </div>
      ${bits.length ? `<p class="lf-meta">${bits.join(' · ')}</p>` : ''}
      ${l.address ? `<p class="lf-meta">${esc(l.address)}</p>` : ''}
      <p class="lf-contact">
        ${l.phone ? link(telHref(l.phone), 'call', l.phone) : '<span class="lf-none">No phone yet</span>'}
        ${morePhones.map((p) => link(telHref(p.value), 'call', p.value)).join('')}
        ${wa ? link(waHref(wa), 'chat', 'WhatsApp', true) : ''}
        ${l.email ? link(`mailto:${l.email}`, 'mail', l.email) : ''}
        ${safeUrl(l.website) ? link(l.website, 'language', host(l.website), true) : ''}
      </p>
      ${reading ? '<p class="lf-reading">Reading the website…</p>' : already ? '' : details(l)}
      ${owner && l.ownerName ? `<p class="lf-meta">Found by ${esc(l.ownerName)} · ${esc(relativeTime(l.createdAt))}</p>` : ''}
    </li>`;
  }

  const byScore = (a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.createdAt || 0) - (a.createdAt || 0);

  function renderList(readingIds = new Set()) {
    const leads = [...state.leads].sort(byScore);
    $('lfLeads').innerHTML = leads.map((l) => card(l, { owner: state.scope === 'team', reading: readingIds.has(l.id) })).join('');
    $('lfEmpty').hidden = leads.length > 0;
    $('lfListHead').textContent = state.scope === 'team' ? `Team leads (${leads.length})` : `Your leads (${leads.length})`;
  }

  function showUsage() {
    const s = state.settings;
    if (!s) return;
    $('lfUsage').textContent = `${s.usedToday} of ${s.dailyLimit} searches used today`;
    $('lfRun').disabled = state.running || s.usedToday >= s.dailyLimit;
    const used = [s.sources.google && 'Google Places', s.sources.govt && 'the government company list', s.sources.google ? 'the map' : 'the free map', 'web search'].filter(Boolean);
    $('lfSummary').textContent = `Find local businesses to call. Uses ${used.slice(0, -1).join(', ')} and ${used[used.length - 1]}, then reads each business's own website for phone, WhatsApp and owner.`;
    $('lfCreditGovt').hidden = !s.sources.govt;
    const box = $('lfSettings');
    box.hidden = !s.canEdit;
    if (s.canEdit) {
      const f = $('lfSettingsForm');
      f.dailyLimit.value = s.dailyLimit;
      f.about.value = s.about || '';
      f.linkedinFromSearch.checked = !!s.linkedinFromSearch;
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

  async function loadLeads(readingIds) {
    try {
      const { leads, canSeeTeam } = await leadsList({ scope: state.scope, searchId: state.searchId });
      $('lfScope').hidden = !canSeeTeam;
      state.leads = leads;
      renderList(readingIds);
    } catch (err) {
      state.leads = [];
      $('lfLeads').innerHTML = '';
      $('lfEmpty').hidden = false;
      $('lfEmpty').textContent = err.message || 'The leads could not be loaded.';
    }
  }

  function showResult(r) {
    const box = $('lfResult');
    const where = r.area ? ` (${esc(r.area.split(',').slice(0, 2).join(','))})` : '';
    box.innerHTML = `<p class="lf-result-line"><strong>${r.leads.length} new lead${r.leads.length === 1 ? '' : 's'}</strong> added from ${esc(String(r.search.found))} found${where}.
        ${r.already.length ? `${r.already.length} you already have.` : ''}</p>
      <p class="lf-result-line" id="lfReadLine"></p>
      ${(r.notes || []).map((n) => `<p class="lf-note">${esc(n)}</p>`).join('')}
      ${r.already.length ? `<details class="lf-already"><summary>Already have (${r.already.length})</summary><ul class="lf-cards">${r.already.map((l) => card(l, { already: l.already })).join('')}</ul></details>` : ''}`;
    box.hidden = false;
  }

  /** One lead finished reading: swap its card in place (the list is sorted again at the end). */
  function updateLead(lead) {
    const i = state.leads.findIndex((l) => l.id === lead.id);
    if (i >= 0) state.leads[i] = { ...state.leads[i], ...lead };
    const el = root.querySelector(`#lfLeads > li[data-id="${CSS.escape(lead.id)}"]`);
    if (el) el.outerHTML = card(i >= 0 ? state.leads[i] : lead, { owner: state.scope === 'team' });
  }

  function readSummary() {
    const mine = state.leads.filter((l) => state.readIds.has(l.id));
    const phones = mine.filter((l) => l.phone).length;
    const owners = mine.filter((l) => l.facts && l.facts.owner).length;
    const wa = mine.filter((l) => l.facts && l.facts.whatsapp && l.facts.whatsapp.length).length;
    return `Websites read: ${phones} of ${mine.length} now have a phone number, ${owners} an owner's name, ${wa} a WhatsApp link.`;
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
    state.readIds = new Set();
    let listReady = Promise.resolve();
    try {
      const r = await leadsSearch(body, {
        onProgress: (p) => { progress.textContent = p.message || ''; },
        onResult: (res) => {
          showResult(res);
          state.scope = 'mine';
          root.querySelectorAll('#lfScope [data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === 'mine')));
          state.readIds = new Set(res.leads.map((l) => l.id));
          $('lfRun').textContent = 'Reading websites…';
          listReady = loadSearches().then(() => {
            $('lfSearchFilter').value = res.search.id;
            state.searchId = res.search.id;
            return loadLeads(new Set(state.readIds));
          });
        },
        onLead: (lead) => { listReady.then(() => updateLead(lead)); },
      });
      await listReady;
      progress.hidden = true;
      renderList();
      const line = $('lfReadLine');
      if (line && r.leads.length) line.textContent = readSummary();
      toast(`${r.leads.length} new lead${r.leads.length === 1 ? '' : 's'} added`, 'success');
    } catch (error) {
      progress.hidden = true;
      err.textContent = error.message || 'The search failed.';
      err.hidden = false;
      await listReady.catch(() => {});
      if (state.leads.length) renderList();
    } finally {
      state.running = false;
      $('lfRun').textContent = 'Find leads';
      await loadSettings();
    }
  });

  $('lfScope').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scope]');
    if (!b || state.running) return;
    state.scope = b.dataset.scope;
    root.querySelectorAll('#lfScope [data-scope]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    loadLeads();
  });
  $('lfSearchFilter').addEventListener('change', (e) => { if (state.running) return; state.searchId = e.target.value; loadLeads(); });

  $('lfSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    try {
      await leadsSaveSettings({ dailyLimit: Number(f.dailyLimit.value), about: f.about.value, linkedinFromSearch: f.linkedinFromSearch.checked });
      toast('Lead finder settings saved', 'success');
      await loadSettings();
    } catch (err) { toast(err.message || 'The settings could not be saved', 'error'); }
  });

  async function onOpen() {
    if (state.running) return;
    await Promise.all([loadSettings(), loadSearches()]);
    await loadLeads();
  }

  return { onOpen };
}
