/**
 * Lead finder page (plans: docs/plan-lead-finder.md stage 1, docs/plan-lead-engine.md stage 2a).
 * Say what kind of business and where; the server looks on OpenStreetMap, the web and (with a
 * key) Google Places, saves up to 25 new leads, then its browsing agent reads each lead's own
 * website while you watch: phone, WhatsApp, email, owner, social links, website quality, and a
 * score from 0 to 100 with the reasons. Managers can switch to their team's leads; admins also
 * see the settings.
 *
 * Stage 3a (docs/plan-lead-engine.md): one status per lead, a note and the next call, and a "More"
 * menu: move (managers and admins), do not contact, delete, history. A status filter and CSV.
 * Admins also see the company do-not-contact list. The server checks every change.
 *
 * Stage 3b (same plan): the Team and territories panel (managers), and stage 3b-2 — the team
 * pool anyone can take from, "Give to team" on a search's results, and "12 of 25 today" per
 * person. The server checks the daily cap, the territories and the skips.
 */
import {
  leadsSearch, leadsList, leadsSearches, leadsSettings, leadsSaveSettings, leadsCsvUrl, leadsUpdate, leadsMove,
  leadsDelete, leadsDoNotContact, leadsActivity, leadsDncList, leadsDncRemove, leadsTerritories, leadsSaveTerritory,
  leadsPool, leadsPoolTake, leadsPoolAssign, leadsDistribute,
} from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const SOURCE = { google: 'Google', osm: 'Map', web: 'Web', index: 'Our data', govt: 'Govt register', apify: 'Apify' };
const ALREADY = { list: 'In your leads', contacts: 'In Customer Inbox', other: "Someone else's lead" };
const STATUS = { new: 'New', called: 'Called', interested: 'Interested', demo: 'Demo', won: 'Won', lost: 'Lost', not_interested: 'Not interested' };
const ACTION = {
  status: 'changed the status', note: 'changed the note', move: 'moved it', delete: 'deleted it', dnc: 'marked do not contact',
  take: 'took it from the pool', assign: 'handed it out', give: 'gave it', pool: 'put it in the pool',
};
const POOL_WHY = { search: 'past the daily cap', cap: 'the receiver was at the daily cap', 'no-territory': 'no territory matched', recycle: 'no action for 7 days' };
const SOCIAL = { linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', x: 'X' };
const READ_NOTE = {
  blocked: "The website blocks robots, so it couldn't be read.",
  robots: 'The website asks robots not to read it.',
  unreachable: "The website couldn't be opened.",
  no_site: 'No website found.',
};

export function initLeadsView({ toast, confirm = async () => window.confirm('Are you sure?') }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-leads');
  if (!root) return { onOpen: () => {} };
  const state = { running: false, scope: 'mine', searchId: '', status: '', settings: null, leads: [], readIds: new Set(), moveTo: [], canSeeTeam: false,
    pool: [], cap: 25, poolGiven: 0, canAssign: false, poolPeople: [] };
  const when = (t) => new Date(t).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  /** "2026-12-22T10:00" for a datetime-local box, in this computer's time. */
  const localInput = (t) => { if (!t) return ''; const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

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
    // Stage 2b: the decision-maker's own contact, tied to their name (empty parts are skipped).
    if (f && f.decision && (f.decision.email || f.decision.phone)) {
      const d = f.decision;
      parts.push(`<p class="lf-contact lf-direct"><span class="material-symbols-outlined" aria-hidden="true">alternate_email</span><span class="lf-tag">Decision-maker</span>${d.email ? link(`mailto:${d.email}`, 'mail', d.email) : ''}${d.phone ? link(telHref(d.phone), 'call', d.phone) : ''}</p>`);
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

  function card(l, { already = null, owner = false, reading = false, pool = false } = {}) {
    const bits = [];
    if (l.category) bits.push(esc(l.category));
    if (l.rating != null) bits.push(`★ ${esc(String(l.rating))}${l.ratingCount ? ` (${esc(String(l.ratingCount))})` : ''}`);
    const sources = (l.sources || [l.source]).map((s) => SOURCE[s] || s).join(' + ');
    const f = l.facts || {};
    const wa = (f.whatsapp && f.whatsapp[0] && f.whatsapp[0].value) || (l.phone && /^\+91 [6-9]/.test(l.phone) ? l.phone : '');
    const morePhones = (f.phones || []).filter((p) => p.value !== l.phone).slice(0, 2);
    const body = [];
    if (bits.length) body.push(`<p class="lf-meta">${bits.join(' · ')}</p>`);
    if (l.address) body.push(`<p class="lf-meta">${esc(l.address)}</p>`);
    body.push(`<p class="lf-contact">
        ${l.phone ? link(telHref(l.phone), 'call', l.phone) : '<span class="lf-none">No phone yet</span>'}
        ${morePhones.map((p) => link(telHref(p.value), 'call', p.value)).join('')}
        ${wa ? link(waHref(wa), 'chat', 'WhatsApp', true) : ''}
        ${l.email ? link(`mailto:${l.email}`, 'mail', l.email) : ''}
        ${safeUrl(l.website) ? link(l.website, 'language', host(l.website), true) : ''}
      </p>`);
    body.push(reading ? '<p class="lf-reading">Reading the website…</p>' : already ? '' : details(l));
    if (owner && l.ownerName) body.push(`<p class="lf-meta">${l.movedAt ? 'Owner' : 'Found by'}: ${esc(l.ownerName)} · ${esc(relativeTime(l.createdAt))}</p>`);
    if (already === 'other' && l.ownerName) body.push(`<p class="lf-meta">${esc(l.ownerName)}'s lead</p>`);
    // Note and the "More" menu stay in the body; the status row is the card's footer.
    if (!pool && !already && !reading) body.push(workMenu(l));
    const foot = pool ? `<div class="lf-card-foot">${poolWork(l)}</div>`
      : already || reading ? '' : `<div class="lf-card-foot">${workStatus(l)}</div>`;
    return `<li class="lf-card${already ? ' is-already' : ''}" data-id="${esc(l.id || '')}">
      <div class="lf-card-head">
        <strong class="lf-name">${esc(l.name)}</strong>
        ${already ? `<span class="ex-chip is-muted">${esc(ALREADY[already] || 'Already have')}</span>` : `<span class="lf-head-right"><span class="lf-source">${esc(sources)}</span>${scoreBadge(l)}</span>`}
      </div>
      <div class="lf-card-body">${body.join('')}</div>
      ${foot}
    </li>`;
  }

  /** Waiting in the pool: why it is here, Take, and (managers) Give to one person. */
  function poolWork(l) {
    return `<div class="lf-pool-work">
        <span class="lf-meta">Waiting: ${esc(POOL_WHY[l.poolReason] || 'in the pool')} · ${esc(relativeTime(l.poolAt))}</span>
        <span class="lf-pool-actions">
          <button type="button" class="utility-primary" data-act="take">Take</button>
          ${state.canAssign ? `<label class="lf-select lf-pool-to">Give to <select data-act="poolTo">${state.poolPeople.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><button type="button" class="utility-secondary" data-act="assign">Give</button>` : ''}
        </span>
      </div>`;
  }

  /** Status and next call — the card's footer row. */
  function workStatus(l) {
    const opts = Object.entries(STATUS).map(([v, t]) => `<option value="${v}"${l.status === v ? ' selected' : ''}>${t}</option>`).join('');
    return `<div class="lf-work">
        <label class="lf-select lf-status">Status <select data-act="status" aria-label="Status of ${esc(l.name)}">${opts}</select></label>
        ${l.nextAt ? `<span class="lf-next"><span class="material-symbols-outlined" aria-hidden="true">event</span>Next call ${esc(when(l.nextAt))}</span>` : ''}
      </div>`;
  }

  /** Note and the "More" menu — inside the card's body (stage 3a). */
  function workMenu(l) {
    const others = state.moveTo.filter((p) => p.id !== l.ownerId);
    return `${l.note ? `<p class="lf-note-text">${esc(l.note)}</p>` : ''}
      <details class="lf-more">
        <summary>More</summary>
        <form class="lf-more-form" data-act="note">
          <label class="ex-field">Note <textarea name="note" rows="2" maxlength="1000">${esc(l.note || '')}</textarea></label>
          <label class="ex-field">Next call <input name="nextAt" type="datetime-local" value="${esc(localInput(l.nextAt))}"></label>
          <button type="submit" class="utility-secondary">Save</button>
        </form>
        ${others.length ? `<div class="lf-more-row"><label class="lf-select">Move to <select data-act="moveTo">${others.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><button type="button" class="utility-secondary" data-act="move">Move</button></div>` : ''}
        <div class="lf-more-row">
          <button type="button" class="utility-secondary" data-act="dnc">Do not contact</button>
          <button type="button" class="utility-secondary lf-danger" data-act="delete">Delete</button>
        </div>
        <details class="lf-history" data-act="history"><summary>History</summary><ul></ul></details>
      </details>`;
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
    $('lfUsage').textContent = `${s.usedToday} of ${s.dailyLimit} searches used today`
      + (s.apifyUsage ? ` · Apify ${s.apifyUsage.results} of ${s.apifyUsage.cap} free results this month` : '');
    $('lfRun').disabled = state.running || s.usedToday >= s.dailyLimit;
    // Apify is really in use only when the key is set AND its actor switch is on (option C).
    const apifyLive = !!(s.sources.apify && s.apifyActors && s.apifyActors.googleMaps);
    const used = [s.sources.google && 'Google Places', s.sources.govt && 'the government company list', apifyLive && 'Apify (Google Maps)', s.sources.google ? 'the map' : 'the free map', 'web search'].filter(Boolean);
    $('lfSummary').textContent = `Find local businesses to call. Uses ${used.slice(0, -1).join(', ')} and ${used[used.length - 1]}, then reads each business's own website for phone, WhatsApp and owner.`;
    $('lfCreditGovt').hidden = !s.sources.govt;
    $('lfCreditApify').hidden = !apifyLive;
    const box = $('lfSettings');
    box.hidden = !s.canEdit;
    if (s.canEdit) {
      const f = $('lfSettingsForm');
      f.dailyLimit.value = s.dailyLimit;
      f.about.value = s.about || '';
      f.linkedinFromSearch.checked = !!s.linkedinFromSearch;
      // Option C: one switch per Apify actor, only when the Apify key is set.
      const row = $('lfApifyActorRow');
      row.hidden = !s.sources.apify;
      f.apifyGoogleMaps.checked = !!(s.apifyActors && s.apifyActors.googleMaps);
      loadDnc();
    }
  }

  async function loadDnc() {
    const ul = $('lfDncList');
    try {
      const { entries } = await leadsDncList();
      ul.innerHTML = entries.length ? entries.map((e) => `<li data-id="${esc(e.id)}"><span><strong>${esc(e.name)}</strong><span>${esc([e.city, e.phone].filter(Boolean).join(' · '))}</span><span class="lf-meta">${esc([e.byName, relativeTime(e.at), e.reason].filter(Boolean).join(' · '))}</span></span><button type="button" class="utility-secondary" data-act="undnc">Remove</button></li>`).join('')
        : '<li class="lf-meta">Nobody on the list.</li>';
    } catch { ul.innerHTML = ''; }
  }

  async function loadSettings() {
    try { state.settings = await leadsSettings(); showUsage(); } catch { /* the list still works */ }
  }

  /* ---------- stage 3b: team and territories (managers and admins; the server checks) ---------- */

  function renderTeam(people) {
    $('lfTeamList').innerHTML = people.map((p) => `<li data-id="${esc(p.id)}">
      <span class="lf-team-who"><strong>${esc(p.name)}</strong><span class="lf-meta">${p.given ?? 0} of ${state.cap} new today · ${p.open} open lead${p.open === 1 ? '' : 's'}</span></span>
      <label class="ex-field">Cities and areas <input name="areas" type="text" maxlength="300" value="${esc(p.areas.join(', '))}" placeholder="Coimbatore, Tiruppur" autocomplete="off"></label>
      <label class="ex-field">Kinds of business <input name="kinds" type="text" maxlength="300" value="${esc(p.kinds.join(', '))}" placeholder="Optional — textile shops, printers" autocomplete="off"></label>
      <button type="button" class="utility-secondary" data-act="saveTerr">Save</button>
    </li>`).join('');
  }

  async function loadTeam() {
    try {
      const data = await leadsTerritories();
      if (data.cap) state.cap = data.cap;
      renderTeam(data.people || []);
      $('lfTeam').hidden = false;
    } catch { $('lfTeam').hidden = true; } // employees are refused by the server
  }

  /* ---------- stage 3b-2: the team pool (anyone can take; the server checks) ---------- */

  function renderPool() {
    const leads = state.pool;
    $('lfPoolCount').textContent = leads.length ? ` (${leads.length})` : '';
    $('lfPoolCap').textContent = `You have ${state.poolGiven} of ${state.cap} new leads today.`;
    $('lfPoolList').innerHTML = leads.length
      ? leads.map((l) => card(l, { pool: true })).join('')
      : '<li class="lf-meta lf-pool-none">Nothing waiting. Leads with no territory, past somebody\'s daily limit, or sent back at night wait here for the team.</li>';
  }

  async function loadPool() {
    try {
      const p = await leadsPool();
      state.pool = p.leads || [];
      if (p.cap) state.cap = p.cap;
      state.poolGiven = p.givenToday || 0;
      state.canAssign = !!p.canAssign;
      state.poolPeople = p.people || [];
      renderPool();
    } catch { /* the pool stays as it was */ }
  }

  $('lfPoolList').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const li = b.closest('li[data-id]');
    if (!li) return;
    const lead = state.pool.find((l) => l.id === li.dataset.id);
    if (!lead) return;
    b.disabled = true;
    try {
      if (b.dataset.act === 'take') {
        await leadsPoolTake(lead.id);
        toast(`${lead.name} is in your leads`, 'success');
      } else {
        const to = li.querySelector('select[data-act="poolTo"]').value;
        const { lead: given } = await leadsPoolAssign(lead.id, to);
        toast(`${lead.name} given to ${given.ownerName}`, 'success');
      }
      await Promise.all([loadPool(), loadLeads(), ...(state.canAssign ? [loadTeam()] : [])]);
    } catch (err) { toast(err.message || 'That did not work', 'error'); b.disabled = false; }
  });

  $('lfTeamList').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act="saveTerr"]');
    if (!b) return;
    const li = b.closest('li');
    const words = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
    b.disabled = true;
    try {
      await leadsSaveTerritory(li.dataset.id, words(li.querySelector('[name="areas"]').value), words(li.querySelector('[name="kinds"]').value));
      toast('Territory saved', 'success');
      await loadTeam();
    } catch (err) { toast(err.message || 'The territory could not be saved', 'error'); b.disabled = false; }
  });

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
      const q = { scope: state.scope, searchId: state.searchId, status: state.status };
      const { leads, canSeeTeam, moveTo } = await leadsList(q);
      $('lfScope').hidden = !canSeeTeam;
      state.canSeeTeam = !!canSeeTeam;
      state.moveTo = moveTo || [];
      $('lfCsv').href = leadsCsvUrl(q);
      state.leads = leads;
      renderList(readingIds);
      showGive();
    } catch (err) {
      state.leads = [];
      $('lfLeads').innerHTML = '';
      $('lfEmpty').hidden = false;
      $('lfEmpty').textContent = err.message || 'The leads could not be loaded.';
      showGive();
    }
  }

  /** "Give to team" (stage 3b-2): on one search's own results, for managers and admins. */
  function showGive() {
    const can = state.scope === 'mine' && !!state.searchId && state.canSeeTeam
      && state.leads.some((l) => l.searchId === state.searchId);
    $('lfGive').hidden = !can;
    $('lfGive').disabled = false;
  }

  function showResult(r) {
    const box = $('lfResult');
    const where = r.area ? ` (${esc(r.area.split(',').slice(0, 2).join(','))})` : '';
    const pooled = r.pooled || [];
    const head = r.leads.length
      ? `<strong>${r.leads.length} new lead${r.leads.length === 1 ? '' : 's'}</strong> added from ${esc(String(r.search.found))} found${where}.`
      : `<strong>Your ${state.cap}-a-day limit is reached</strong> — nothing new was added from ${esc(String(r.search.found))} found${where}.`;
    box.innerHTML = `<p class="lf-result-line">${head}
        ${pooled.length ? `<strong>${pooled.length}</strong> went to the team pool for someone to take.` : ''}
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
      const pooledN = (r.pooled || []).length;
      if (r.leads.length) toast(`${r.leads.length} new lead${r.leads.length === 1 ? '' : 's'} added`, 'success');
      else if (pooledN) toast(`${pooledN} lead${pooledN === 1 ? '' : 's'} went to the team pool`, 'success');
      else toast('Nothing new found', 'success');
    } catch (error) {
      progress.hidden = true;
      err.textContent = error.message || 'The search failed.';
      err.hidden = false;
      await listReady.catch(() => {});
      if (state.leads.length) renderList();
    } finally {
      state.running = false;
      $('lfRun').textContent = 'Find leads';
      await Promise.all([loadSettings(), loadPool()]);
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

  /** "8 to 3 people, 2 to the pool, 1 already in the pipeline" (stage 3b-2). */
  function giveLine(s) {
    const parts = [];
    if (s.given) parts.push(`${s.given} to ${s.people.length} ${s.people.length === 1 ? 'person' : 'people'}`);
    if (s.kept) parts.push(`${s.kept} stayed with you`);
    if (s.pool) parts.push(`${s.pool} to the pool`);
    if (s.pipeline) parts.push(`${s.pipeline} already in the pipeline`);
    if (s.dnc) parts.push(`${s.dnc} on the do-not-contact list`);
    return parts.join(', ') || 'nothing to give away';
  }

  $('lfGive').addEventListener('click', async () => {
    if (!state.searchId || state.running) return;
    const n = state.leads.filter((l) => l.searchId === state.searchId).length;
    const ok = await confirm({
      title: `Give ${n} lead${n === 1 ? '' : 's'} to the team?`,
      detail: 'Each lead goes to the person whose territory it is in; a tie goes to whoever has the fewest open leads. A lead with no territory, or when somebody is at their limit of 25 new leads a day, waits in the team pool. Businesses already in the Inbox or the pipeline stay with you.',
      okLabel: 'Give to team', cancelLabel: 'Keep them',
    });
    if (!ok) return;
    $('lfGive').disabled = true;
    try {
      const { summary } = await leadsDistribute(state.searchId);
      toast(`Given to the team: ${giveLine(summary)}`, 'success');
      await Promise.all([loadLeads(), loadPool(), loadTeam()]);
    } catch (err) { toast(err.message || 'The leads could not be given away', 'error'); }
    finally { $('lfGive').disabled = false; showGive(); }
  });

  $('lfStatusFilter').innerHTML = '<option value="">All</option>' + Object.entries(STATUS).map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  $('lfStatusFilter').addEventListener('change', (e) => { if (state.running) return; state.status = e.target.value; loadLeads(); });

  const leadOf = (el) => { const li = el.closest('#lfLeads > li'); return li && state.leads.find((l) => l.id === li.dataset.id); };
  /** Puts the changed lead back in the list (or takes it out). */
  function replaceLead(lead) {
    const i = state.leads.findIndex((l) => l.id === lead.id);
    if (i >= 0) state.leads[i] = { ...state.leads[i], ...lead };
    if (state.status && lead.status !== state.status) state.leads.splice(i, 1);
    renderList();
  }
  function dropLead(id) { state.leads = state.leads.filter((l) => l.id !== id); renderList(); }

  $('lfLeads').addEventListener('change', async (e) => {
    if (e.target.dataset.act !== 'status') return;
    const l = leadOf(e.target);
    if (!l) return;
    try {
      const { lead } = await leadsUpdate(l.id, { status: e.target.value });
      toast(`${l.name}: ${STATUS[lead.status]}`, 'success');
      replaceLead(lead);
    } catch (err) { toast(err.message || 'The status could not be saved', 'error'); e.target.value = l.status; }
  });

  $('lfLeads').addEventListener('submit', async (e) => {
    if (e.target.dataset.act !== 'note') return;
    e.preventDefault();
    const l = leadOf(e.target);
    if (!l) return;
    const f = e.target;
    const nextAt = f.nextAt.value ? new Date(f.nextAt.value).getTime() : null;
    try {
      const { lead } = await leadsUpdate(l.id, { note: f.note.value, nextAt });
      toast('Saved', 'success');
      replaceLead(lead);
    } catch (err) { toast(err.message || 'The note could not be saved', 'error'); }
  });

  $('lfLeads').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const l = leadOf(b);
    if (!l) return;
    try {
      if (b.dataset.act === 'move') {
        const to = b.closest('.lf-more-row').querySelector('select[data-act="moveTo"]').value;
        const { lead } = await leadsMove(l.id, to);
        toast(`${l.name} now belongs to ${lead.ownerName}`, 'success');
        if (state.scope === 'mine') dropLead(l.id); else replaceLead(lead);
      } else if (b.dataset.act === 'dnc') {
        const ok = await confirm({ title: `Never contact ${l.name}?`, detail: 'It goes on the company do-not-contact list and leaves your leads. Nobody will be offered it again. An admin can take it off the list.', okLabel: 'Do not contact', cancelLabel: 'Keep it' });
        if (!ok) return;
        await leadsDoNotContact(l.id);
        toast(`${l.name} is on the do-not-contact list`, 'success');
        dropLead(l.id);
      } else if (b.dataset.act === 'delete') {
        const ok = await confirm({ title: `Delete ${l.name}?`, detail: 'It leaves your leads. A later search may find it again; use "Do not contact" if they asked not to be called.', okLabel: 'Delete', cancelLabel: 'Keep it' });
        if (!ok) return;
        await leadsDelete(l.id);
        toast(`${l.name} deleted`, 'success');
        dropLead(l.id);
      }
    } catch (err) { toast(err.message || 'That did not work', 'error'); }
  });

  // History loads when it is opened.
  $('lfLeads').addEventListener('toggle', async (e) => {
    const d = e.target;
    if (!d.open || d.dataset.act !== 'history') return;
    const l = leadOf(d);
    const ul = d.querySelector('ul');
    ul.innerHTML = '<li class="lf-meta">Loading…</li>';
    try {
      const { entries } = await leadsActivity(l.id);
      ul.innerHTML = entries.length ? entries.map((x) => `<li><strong>${esc(x.byName || 'Someone')}</strong> ${esc(ACTION[x.action] || x.action)}${x.action === 'status' ? `: ${esc(STATUS[x.from] || x.from || '')} → ${esc(STATUS[x.to] || x.to || '')}` : x.action === 'move' ? `: ${esc(x.from || '')} → ${esc(x.to || '')}` : (x.action === 'assign' || x.action === 'give') && x.to ? ` to ${esc(x.to)}` : ''} <span class="lf-meta">${esc(relativeTime(x.at))}</span></li>`).join('')
        : '<li class="lf-meta">No changes yet.</li>';
    } catch (err) { ul.innerHTML = `<li class="lf-meta">${esc(err.message || 'Could not load')}</li>`; }
  }, true);

  $('lfDncList').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act="undnc"]');
    if (!b) return;
    const ok = await confirm({ title: 'Take this business off the list?', detail: 'It can be found and offered as a lead again.', okLabel: 'Take off', cancelLabel: 'Keep it' });
    if (!ok) return;
    try { await leadsDncRemove(b.closest('li').dataset.id); toast('Taken off the list', 'success'); loadDnc(); }
    catch (err) { toast(err.message || 'That did not work', 'error'); }
  });

  $('lfSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    try {
      await leadsSaveSettings({
        dailyLimit: Number(f.dailyLimit.value), about: f.about.value, linkedinFromSearch: f.linkedinFromSearch.checked,
        ...(state.settings && state.settings.sources.apify ? { apifyActors: { googleMaps: f.apifyGoogleMaps.checked } } : {}),
      });
      toast('Lead finder settings saved', 'success');
      await loadSettings();
    } catch (err) { toast(err.message || 'The settings could not be saved', 'error'); }
  });

  async function onOpen() {
    if (state.running) return;
    await Promise.all([loadSettings(), loadSearches(), loadTeam(), loadPool()]);
    await loadLeads();
  }

  return { onOpen };
}
