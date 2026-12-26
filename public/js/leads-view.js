/**
 * Lead finder page (plans: docs/plan-lead-finder.md stage 1, docs/plan-lead-engine.md stage 2a).
 * Say what kind of business and where; the server looks on OpenStreetMap, the web and (with a
 * key) Google Places, saves up to 25 new leads, then its browsing agent reads each lead's own
 * website while you watch: phone, WhatsApp, email, owner, social links, website quality, and a
 * score from 0 to 100 with the reasons. Managers can switch to their team's leads; admins also
 * see the settings.
 *
 * Owner's simplification (24 Dec 2026): a lead card shows lead information only — no status
 * picker, no "More" menu, no "Give to team". Status still exists in the background (the status
 * filter and the CSV export keep working). The team pool section shows only when it has leads;
 * its cards keep Take and Give. Admins still see the company do-not-contact list.
 *
 * Stage 3b (docs/plan-lead-engine.md): the Team and territories panel (managers), and stage
 * 3b-2 — the team pool anyone can take from. The server checks the daily cap, the territories
 * and the skips.
 */
import {
  leadsSearch, leadsList, leadsSearches, leadsSettings, leadsSaveSettings, leadsCsvUrl,
  leadsDncList, leadsDncRemove, leadsTerritories, leadsSaveTerritory,
  leadsPool, leadsPoolTake, leadsPoolAssign, leadsDelete,
  leadsSendToOutreach, leadsAddToPipeline,
} from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const SOURCE = { google: 'Google', osm: 'Map', web: 'Web', index: 'Our data', govt: 'Govt register', apify: 'Apify', website_chatbot: 'Website chat', customer_inbox: 'Customer Inbox' };
const ALREADY = { list: 'In your leads', contacts: 'In Customer Inbox', other: "Someone else's lead" };
const STATUS = { new: 'New', called: 'Called', interested: 'Interested', demo: 'Demo', won: 'Won', lost: 'Lost', not_interested: 'Not interested' };
const POOL_WHY = { search: 'past the daily cap', cap: 'the receiver was at the daily cap', 'no-territory': 'no territory matched', recycle: 'no action for 7 days', external: 'from a website or Inbox' };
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
  const state = { running: false, scope: 'mine', searchId: '', status: '', settings: null, leads: [], readIds: new Set(), canSeeTeam: false,
    pool: [], cap: 25, poolGiven: 0, canAssign: false, poolPeople: [] };
  const when = (t) => new Date(t).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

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

  /** Opens Apollo's own people search in the employee's browser, under their own account
   *  (plan-lead-sources.md, 24 Dec: the free path to a decision-maker's email). */
  function apolloSearchUrl(l) {
    const owner = l.facts && l.facts.owner && l.facts.owner.name;
    const words = owner ? `${owner} ${l.name}` : `${l.name} ${l.city || ''}`.trim();
    return `https://app.apollo.io/#/people?keywords=${encodeURIComponent(words)}`;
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
    parts.push(`<p class="lf-contact lf-li-find">${link(linkedinSearchUrl(l), 'person_search', 'Find on LinkedIn', true)}${link(apolloSearchUrl(l), 'contact_mail', 'Find in Apollo', true)}</p>`);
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
    // Owner's simplification (24 Dec): the card is lead info only — no status or More controls.
    // A saved note and next call are shown as plain information.
    if (l.note) body.push(`<p class="lf-note-text">${esc(l.note)}</p>`);
    if (l.nextAt) body.push(`<span class="lf-next"><span class="material-symbols-outlined" aria-hidden="true">event</span>Next call ${esc(when(l.nextAt))}</span>`);
    // Only the pool card keeps controls: Take, and Give (managers and admins).
    const foot = pool ? `<div class="lf-card-foot">${poolWork(l)}</div>` : (l.externalSource ? `<div class="lf-card-foot"><span class="lf-meta">${l.externalSource === 'chatbot' ? 'Website consent' : 'Customer Inbox'}</span><span class="lf-pool-actions"><button type="button" class="utility-secondary" data-act="outreach"${l.outreachId ? ' disabled' : ''}>${l.outreachId ? 'Draft created' : 'Send to Outreach'}</button><button type="button" class="utility-secondary" data-act="pipeline"${l.dealId ? ' disabled' : ''}>${l.dealId ? 'In pipeline' : 'Add to pipeline'}</button></span></div>` : '');
    return `<li class="lf-card${already ? ' is-already' : ''}" data-id="${esc(l.id || '')}">
      <div class="lf-card-head">
        <strong class="lf-name">${esc(l.name)}</strong>
        ${already ? `<span class="ex-chip is-muted">${esc(ALREADY[already] || 'Already have')}</span>` : `<span class="lf-head-right"><span class="lf-source">${esc(sources)}</span>${scoreBadge(l)}</span>`}
      </div>
      <div class="lf-card-body">${body.join('')}</div>
      ${foot}
    </li>`;
  }

  function tableCellLinks(l) {
    const f = l.facts || {};
    const phone = l.phone || (f.phones && f.phones[0] && f.phones[0].value);
    return `${phone ? link(telHref(phone), 'call', phone) : '<span class="lf-none">No phone</span>'}${l.email ? link(`mailto:${l.email}`, 'mail', l.email) : ''}`;
  }

  function tableRow(l, { pool = false } = {}) {
    const source = (l.sources || [l.source]).map((s) => SOURCE[s] || s).join(' + ');
    const ownerName = pool ? 'Team pool' : (l.ownerName || 'You');
    const status = STATUS[l.status] || 'New';
    const handoff = !pool && l.externalSource
      ? `<button type="button" class="utility-secondary lf-row-action" data-act="outreach"${l.outreachId ? ' disabled' : ''}>${l.outreachId ? 'Draft created' : 'Outreach draft'}</button><button type="button" class="utility-secondary lf-row-action" data-act="pipeline"${l.dealId ? ' disabled' : ''}>${l.dealId ? 'In pipeline' : 'Add to pipeline'}</button>`
      : '';
    const poolActions = pool ? `<button type="button" class="utility-primary lf-row-action" data-act="take">Take</button>${state.canAssign ? `<label class="lf-pool-to">Give to <select data-act="poolTo">${state.poolPeople.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><button type="button" class="utility-secondary lf-row-action" data-act="assign">Give</button>` : ''}` : '';
    return `<tr data-id="${esc(l.id || '')}">
      <td><strong class="lf-table-name">${esc(l.name)}</strong><span class="lf-table-sub">${esc(l.category || l.aiLine || '')}</span></td>
      <td class="lf-table-contact">${tableCellLinks(l)}</td>
      <td><span>${esc([l.city, l.area].filter(Boolean).join(', ') || '—')}</span><span class="lf-table-sub">${esc(source || '—')}</span></td>
      <td>${esc(ownerName)}${pool ? `<span class="lf-table-sub">${esc(POOL_WHY[l.poolReason] || 'Waiting')}</span>` : ''}</td>
      <td><span class="lf-score ${l.score >= 60 ? 'is-high' : l.score >= 35 ? 'is-mid' : ''}">${l.score == null ? '—' : esc(String(l.score))}</span></td>
      <td><span class="lf-status">${esc(status)}</span><span class="lf-table-sub">${esc(relativeTime(l.lastActionAt || l.updatedAt || l.createdAt))}</span></td>
      <td><div class="lf-row-actions">${poolActions}${handoff}<button type="button" class="utility-danger lf-row-action" data-act="delete">Delete</button></div></td>
    </tr>`;
  }

  function table(rows, { pool = false } = {}) {
    const label = pool ? 'Team pool' : 'Lead list';
    return `<div class="lf-table-wrap"><table class="lf-table" aria-label="${label}"><thead><tr><th>Business</th><th>Contact</th><th>City / source</th><th>Owner</th><th>Score</th><th>Status / activity</th><th>Actions</th></tr></thead><tbody>${rows.map((l) => tableRow(l, { pool })).join('')}</tbody></table></div>`;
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

  const byScore = (a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.createdAt || 0) - (a.createdAt || 0);

  function renderList(readingIds = new Set()) {
    const leads = [...state.leads].sort(byScore);
    $('lfLeads').innerHTML = leads.length ? table(leads) : '';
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
    // Owner's simplification: the pool section shows only when it actually has leads.
    $('lfPool').hidden = !leads.length;
    if (!leads.length) { $('lfPoolList').innerHTML = ''; return; }
    $('lfPoolCount').textContent = ` (${leads.length})`;
    $('lfPoolCap').textContent = `You have ${state.poolGiven} of ${state.cap} new leads today.`;
    $('lfPoolList').innerHTML = leads.length ? table(leads, { pool: true }) : '';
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

  async function deleteVisibleLead(lead, button) {
    const ok = await confirm({ title: `Delete ${lead.name}?`, detail: 'This permanently removes the lead from Lead Finder. This cannot be undone.', okLabel: 'Delete lead', cancelLabel: 'Keep lead' });
    if (!ok) return false;
    button.disabled = true;
    await leadsDelete(lead.id);
    return true;
  }

  $('lfPoolList').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const row = b.closest('tr[data-id]');
    if (!row) return;
    const lead = state.pool.find((l) => l.id === row.dataset.id);
    if (!lead) return;
    b.disabled = true;
    try {
      if (b.dataset.act === 'delete') {
        const deleted = await deleteVisibleLead(lead, b);
        if (!deleted) { b.disabled = false; return; }
        toast('Lead deleted', 'success');
      } else if (b.dataset.act === 'take') {
        await leadsPoolTake(lead.id);
        toast(`${lead.name} is in your leads`, 'success');
      } else {
        const to = row.querySelector('select[data-act="poolTo"]').value;
        const { lead: given } = await leadsPoolAssign(lead.id, to);
        toast(`${lead.name} given to ${given.ownerName}`, 'success');
      }
      await Promise.all([loadPool(), loadLeads(), ...(state.canAssign ? [loadTeam()] : [])]);
    } catch (err) { toast(err.message || 'That did not work', 'error'); b.disabled = false; }
  });

  $('lfLeads').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act="outreach"], button[data-act="pipeline"], button[data-act="delete"]');
    if (!b) return;
    const row = b.closest('tr[data-id]');
    const lead = state.leads.find((x) => x.id === row?.dataset.id);
    if (!lead) return;
    b.disabled = true;
    try {
      if (b.dataset.act === 'delete') {
        const deleted = await deleteVisibleLead(lead, b);
        if (!deleted) { b.disabled = false; return; }
        state.leads = state.leads.filter((x) => x.id !== lead.id);
        toast('Lead deleted', 'success');
        renderList();
      } else if (b.dataset.act === 'outreach') {
        const r = await leadsSendToOutreach(lead.id);
        lead.outreachId = r.record.id;
        toast(r.existing ? 'Outreach draft already exists' : 'Outreach draft created', 'success');
      } else {
        const r = await leadsAddToPipeline(lead.id);
        lead.dealId = r.deal?.id || r.dealId;
        toast(r.existing ? 'Lead is already in the pipeline' : 'Lead added to the pipeline', 'success');
      }
      renderList();
    } catch (err) { toast(err.message || 'That handoff did not work', 'error'); b.disabled = false; }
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
      const { leads, canSeeTeam } = await leadsList(q);
      $('lfScope').hidden = !canSeeTeam;
      state.canSeeTeam = !!canSeeTeam;
      $('lfCsv').href = leadsCsvUrl(q);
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
    const el = root.querySelector(`#lfLeads tbody > tr[data-id="${CSS.escape(lead.id)}"]`);
    if (el) el.outerHTML = tableRow(i >= 0 ? state.leads[i] : lead);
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

  $('lfStatusFilter').innerHTML = '<option value="">All</option>' + Object.entries(STATUS).map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  $('lfStatusFilter').addEventListener('change', (e) => { if (state.running) return; state.status = e.target.value; loadLeads(); });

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
