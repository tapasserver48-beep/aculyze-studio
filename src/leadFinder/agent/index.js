/**
 * The Lead finder's browsing agent (plan: docs/plan-lead-engine.md, "Our own browsing agent";
 * stage 2a). For each new lead, right after a search:
 *   1. Finder   no website yet? search "name + town" and take the site whose name matches
 *   2. Browser  open the home page safely (see browser.js)
 *   3. Reader   pick up to 5 more pages (contact, about, team, branches, careers) and pull facts
 *   4. AI       only if the rules found no owner or no "about": ask the model, proof required
 * Then the lead gets its facts, any missing phone or email, and a score with reasons.
 * Results per website are kept for 30 days, so the same site is not read twice in a month.
 */
const crypto = require('crypto');
const path = require('path');
const docstore = require('../../db/docstore');
const reader = require('./reader');
const { askAi } = require('./ai');
const { scoreLead } = require('./score');
const { SKIP_HOSTS } = require('../sources');

const SITE_CACHE_MS = 30 * 86400000;
const MAX_EXTRA_PAGES = 5;
const MAX_AI_PER_RUN = 8;
const MAX_LOOKUPS_PER_RUN = 10; // web searches for missing websites
const GENERIC = new Set(['the', 'and', 'shop', 'shops', 'store', 'stores', 'traders', 'trading', 'enterprises', 'enterprise', 'company', 'india', 'pvt', 'ltd', 'private', 'limited', 'textiles', 'textile', 'silks', 'silk', 'fabrics', 'garments', 'clinic', 'hospital', 'school', 'hotel', 'restaurant', 'agency', 'agencies', 'industries', 'services', 'solutions', 'group', 'sons', 'brothers', 'new', 'sri', 'shri', 'sree', 'om']);

const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const words = (s) => String(s || '').toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/** Does this search result belong to the business? Its site name or page title must carry the business's own name. */
function belongsTo(result, name) {
  const host = hostOf(result.url);
  if (!host || SKIP_HOSTS.test(host)) return false;
  const stem = host.split('.')[0].replace(/[^a-z0-9]/g, '');
  const ws = words(name);
  const special = ws.filter((w) => w.length >= 3 && !GENERIC.has(w));
  if (!special.length) return false;
  const glued = ws.join('');
  if (stem.includes(glued) || glued.includes(stem) && stem.length >= 6) return true;
  if (special.every((w) => stem.includes(w))) return true;
  const title = String(result.title || '').toLowerCase();
  return title.startsWith(ws.join(' ')) && special.some((w) => stem.includes(w.slice(0, 4)));
}

/** Finds a business's own website with one web search, or ''. */
async function findWebsite({ searchProvider, name, city }) {
  if (!searchProvider || !name) return '';
  let results = [];
  try { results = await searchProvider.search(`"${name}" ${city || ''}`.trim(), { count: 8 }); } catch { return ''; }
  const hit = (results || []).find((r) => belongsTo(r, name));
  if (!hit) return '';
  try { return new URL(hit.url).origin; } catch { return ''; }
}

const cacheFile = (dataDir, host) => path.join(dataDir, 'lead-finder', 'sites', `${crypto.createHash('sha1').update(host).digest('hex').slice(0, 20)}.json`);

/**
 * LinkedIn from search results (admin switch, off by default): one web search, and only what the
 * search engine itself shows (link, name, title) for LinkedIn company or people pages that carry
 * the business's own name. linkedin.com itself is never opened.
 */
async function linkedinFromSearch({ searchProvider, name, city }) {
  if (!searchProvider || !name) return [];
  let results = [];
  try { results = await searchProvider.search(`"${name}" ${city || ''} linkedin`.trim(), { count: 8 }); } catch { return []; }
  const special = words(name).filter((w) => w.length >= 3 && !GENERIC.has(w));
  if (!special.length) return [];
  const out = [];
  for (const r of results || []) {
    const m = String(r.url || '').match(/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/(company|in)\/[^/?#]+/i);
    if (!m) continue;
    const title = String(r.title || '').replace(/\s+/g, ' ').trim();
    if (!special.every((w) => title.toLowerCase().includes(w))) continue;
    out.push({ url: m[0].replace(/^https:\/\/[a-z]{2,3}\./i, 'https://www.'), kind: m[2].toLowerCase() === 'in' ? 'person' : 'company', title: title.slice(0, 160), note: 'from search results, not checked' });
    if (out.length >= 2) break;
  }
  return out;
}

/** Reads a website. Returns { status: 'read'|'blocked'|'robots'|'unreachable', website, facts }. */
async function readSite({ browser, website, name, llm = null, aiBudget = { left: 0 }, signal }) {
  const home = await browser.get(website);
  if (!home.ok) return { status: home.reason === 'blocked' ? 'blocked' : home.reason === 'robots' ? 'robots' : 'unreachable', website, facts: null };
  const first = reader.extract(home.html, home.url, name);
  const pages = [first];
  for (const url of reader.pickPages(first.links, home.url, MAX_EXTRA_PAGES)) {
    if (signal && signal.aborted) break;
    const r = await browser.get(url);
    if (r.ok) pages.push(reader.extract(r.html, r.url, name));
  }
  // Stage 2b: the usual pages named nobody? Read the pages that name people and were missed
  // (Promoters, Our Founder, The Team…) before deciding there is no owner.
  if (!pages.some((p) => p.owners.length) && !signal?.aborted) {
    for (const url of reader.pickOwnerPages(first.links, home.url, pages.map((p) => p.url))) {
      if (signal && signal.aborted) break;
      const r = await browser.get(url);
      if (r.ok) pages.push(reader.extract(r.html, r.url, name));
    }
  }

  const phones = new Map(), whatsapp = new Map(), emails = new Map(), people = new Map();
  const socials = {};
  let gst = null, address = '', geo = null, rating = null, about = null;
  for (const p of pages) {
    for (const x of p.phones) if (!phones.has(x.digits)) phones.set(x.digits, { value: x.value, kind: x.kind, source: p.url });
    for (const x of p.whatsapp) if (!whatsapp.has(x.digits)) whatsapp.set(x.digits, { value: x.value, source: p.url });
    for (const e of p.emails) if (!emails.has(e)) emails.set(e, { value: e, source: p.url });
    for (const o of p.owners) if (!people.has(o.name.toLowerCase())) people.set(o.name.toLowerCase(), { ...o, source: p.url });
    for (const [k, v] of Object.entries(p.socials)) if (!socials[k]) socials[k] = v;
    if (!gst && p.gst) gst = { value: p.gst, source: p.url };
    if (!address && p.address) address = p.address;
    if (!geo && p.geo) geo = p.geo;
    if (!rating && p.rating) rating = p.rating;
    if (!about && p.about) about = { text: p.about, source: p.url };
  }
  let owner = [...people.values()][0] || null;
  if ((!owner || !about) && llm && aiBudget.left > 0) {
    aiBudget.left--;
    try {
      const ai = await askAi({ llm, business: name, pages: pages.map((p) => ({ url: p.url, text: p.text })), signal });
      if (!owner && ai.owner) owner = ai.owner;
      if (!about && ai.about) about = ai.about;
    } catch { /* the AI is a helper: the rules' facts still count */ }
  }
  // Stage 2b: order the emails (the owner's own first, shared mailboxes last) and tie the
  // decision-maker's contacts together — their name, role, email and direct mobile with the
  // page each came from. A contact is never invented: no email or number means an empty string.
  const rankOf = (v) => reader.emailRank(v, owner ? owner.name : '', name);
  const ranked = [...emails.values()].sort((a, b) => rankOf(b.value) - rankOf(a.value));
  let decision = null;
  if (owner) {
    const ownPage = owner.source || new URL(home.url).origin;
    const phone = owner.phone || (phones.size ? [...phones.values()].find((p) => p.kind === 'mobile' && p.source === ownPage) : null)?.value || '';
    const email = owner.email || ranked.find((e) => reader.emailRank(e.value, owner.name, name) >= 2)?.value || '';
    decision = { name: owner.name, role: owner.role || '', email, phone, source: ownPage };
  }
  const mobileFirst = [...phones.values()].sort((a, b) => Number(b.kind === 'mobile') - Number(a.kind === 'mobile'));
  return {
    status: 'read',
    website: new URL(home.url).origin,
    facts: {
      phones: mobileFirst.slice(0, 5),
      whatsapp: [...whatsapp.values()].slice(0, 3),
      emails: ranked.slice(0, 5),
      owner,
      decision,
      people: [...people.values()].slice(0, 3),
      socials,
      gst,
      address,
      geo,
      rating,
      about,
      quality: reader.qualityOf(home.html, home.url),
      pages: pages.map((p) => p.url),
    },
  };
}

/**
 * Reads the websites of `leads` (3 at a time) and saves what it finds through `save(id, patch)`.
 * `onLead(updatedLead, done, total)` is called as each one finishes. Stops early when `isStopped()`.
 */
async function enrichLeads({ dataDir, leads, browser, searchProvider, llm = null, save, onLead = () => {}, isStopped = () => false, concurrency = 3, now = () => Date.now(), signal, linkedin = false }) {
  const aiBudget = { left: llm ? MAX_AI_PER_RUN : 0 };
  let lookups = MAX_LOOKUPS_PER_RUN;
  let linkedinLookups = linkedin ? MAX_LOOKUPS_PER_RUN : 0;
  let next = 0, done = 0;
  const total = leads.length;

  async function one(lead) {
    // Read in the last 30 days (our own list knew it): score it again, no web requests.
    if (lead.readAt && lead.readStatus && lead.readStatus !== 'not_read' && now() - lead.readAt < SITE_CACHE_MS) {
      const patch = {};
      const f0 = lead.facts || null;
      if (linkedinLookups > 0 && !(f0 && (f0.linkedinSearch || (f0.socials && f0.socials.linkedin)))) {
        linkedinLookups--;
        const found = await linkedinFromSearch({ searchProvider, name: lead.name, city: lead.city });
        if (found.length) patch.facts = { ...(f0 || {}), linkedinSearch: found };
      }
      const { score, reasons } = scoreLead({ ...lead, ...patch });
      Object.assign(patch, { score, reasons });
      return (await save(lead.id, patch)) || { ...lead, ...patch };
    }
    let website = lead.website || '';
    let looked = false;
    if (!website && lookups > 0 && searchProvider) { lookups--; looked = true; website = await findWebsite({ searchProvider, name: lead.name, city: lead.city }); }
    let result;
    if (!website) result = { status: looked ? 'no_site' : 'not_read', website: '', facts: null };
    else {
      const host = hostOf(website);
      const cached = host && docstore.readJson(dataDir, cacheFile(dataDir, host), null);
      if (cached && now() - cached.at < SITE_CACHE_MS && cached.result) result = cached.result;
      else {
        result = await readSite({ browser, website, name: lead.name, llm, aiBudget, signal });
        if (host && result.status !== 'unreachable') docstore.writeJson(dataDir, cacheFile(dataDir, host), { at: now(), result });
      }
    }
    let f = result.facts;
    if (linkedinLookups > 0 && !(f && f.socials && f.socials.linkedin)) {
      linkedinLookups--;
      const found = await linkedinFromSearch({ searchProvider, name: lead.name, city: lead.city });
      if (found.length) f = { ...(f || {}), linkedinSearch: found };
    }
    const patch = { readStatus: result.status, readAt: now(), facts: f };
    if (result.website) patch.website = result.website;
    if (!lead.phone && f) patch.phone = (f.phones[0] && f.phones[0].value) || (f.whatsapp[0] && f.whatsapp[0].value) || '';
    if (!lead.email && f && f.emails[0]) patch.email = f.emails[0].value;
    if (!lead.address && f && f.address) patch.address = f.address;
    const merged = { ...lead, ...patch };
    const { score, reasons } = scoreLead(merged);
    patch.score = score;
    patch.reasons = reasons;
    return (await save(lead.id, patch)) || { ...merged, score, reasons };
  }

  async function worker() {
    while (next < total && !isStopped()) {
      const lead = leads[next++];
      let updated;
      try { updated = await one(lead); } catch { updated = (await Promise.resolve(save(lead.id, { readStatus: 'unreachable', readAt: now() })).catch(() => null)) || lead; }
      done++;
      onLead(updated, done, total);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
  return { done, total };
}

module.exports = { enrichLeads, readSite, findWebsite, belongsTo, linkedinFromSearch };
