/**
 * Lead finder search (plan: docs/plan-lead-finder.md, stage 1): ask the sources, join the same
 * business found twice, mark the ones you already have, keep the best 25 and save the new ones.
 */
const store = require('./store');
const sources = require('./sources');
const crm = require('../customerInbox/crm');
const pg = require('../db/pg');
const businesses = require('./businesses');
const govt = require('./govt');
const apify = require('./apify');

const MAX_RESULTS = 25;

/** "Sri Lakshmi Textiles Pvt. Ltd." and "sri lakshmi textiles" are the same name. */
function nameKey(name) {
  return String(name || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(pvt|private|ltd|limited|llp|inc|co|company|the|m\/s)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
const phoneKey = (p) => { const n = crm.normPhone(p); return n ? n.replace(/^\+?91/, '').slice(-10) : ''; };
const hostKey = (w) => { try { return new URL(w).hostname.replace(/^www\./, ''); } catch { return ''; } };
const keysOf = (l) => [l.name && `n:${nameKey(l.name)}`, phoneKey(l.phone) && `p:${phoneKey(l.phone)}`, hostKey(l.website) && `w:${hostKey(l.website)}`, l.email && `e:${String(l.email).toLowerCase()}`].filter((k) => k && !/^n:$/.test(k));

/** Keys that say "this exact business": our list's id, phone, website, or name in the same town. */
const ownKeys = (l) => [
  l.businessId && `b:${l.businessId}`, phoneKey(l.phone) && `p:${phoneKey(l.phone)}`, hostKey(l.website) && `w:${hostKey(l.website)}`,
  nameKey(l.name) && `nc:${nameKey(l.name)}|${String(l.city || '').toLowerCase().trim()}`,
].filter(Boolean);

/** Joins leads that share a name, phone, website or email; the first source wins, gaps are filled. */
function merge(lists) {
  const out = [];
  const index = new Map();
  for (const lead of lists.flat()) {
    const keys = keysOf(lead);
    const hit = keys.map((k) => index.get(k)).find(Boolean);
    if (hit) {
      for (const f of ['category', 'address', 'city', 'phone', 'email', 'website', 'lat', 'lon', 'businessId', 'registry']) if (!hit[f] && lead[f]) hit[f] = lead[f];
      if (hit.rating == null && lead.rating != null) { hit.rating = lead.rating; hit.ratingCount = lead.ratingCount; }
      hit.sources = [...new Set([...(hit.sources || [hit.source]), ...(lead.sources || [lead.source])])];
      for (const k of keysOf(hit)) index.set(k, hit);
      continue;
    }
    const copy = { ...lead, sources: lead.sources ? [...lead.sources] : [lead.source] };
    out.push(copy);
    for (const k of keys) index.set(k, copy);
  }
  return out;
}

/** Most useful first: a phone number, then a website, then an address. */
const usefulness = (l) => (l.score != null ? l.score / 25 : 0) + (l.phone ? 4 : 0) + (l.website ? 2 : 0) + (l.address ? 1 : 0) + (l.rating != null ? 0.5 : 0) + (l.sources.length > 1 ? 0.5 : 0) + (l.registry ? 0.5 : 0);

/** Names, phones and emails of Customer Inbox contacts, for "Already have". */
async function contactKeys(dataDir) {
  try {
    let rows;
    if (pg.enabled()) rows = (await pg.query('SELECT name, email, phone FROM crm_contacts LIMIT 50000')).rows;
    else rows = await crm.listAllContacts(dataDir);
    const keys = new Set();
    for (const c of rows || []) for (const k of keysOf({ name: c.name, phone: c.phone, email: c.email })) keys.add(k);
    return keys;
  } catch { return new Set(); } // no contacts table yet: nothing to compare with
}

/**
 * Runs one search for `user`. Returns { search, leads, pooled, already, area, notes } —
 * `leads` are the ones added to their list, `pooled` the ones past their daily cap (stage 3b-2).
 * Throws an Error with a plain message when nothing could be searched.
 */
async function runSearch({ dataDir, user, what, where, area = '', note = '', people = [], searchProvider, fetchImpl = fetch, env = process.env, onProgress = () => {}, now = Date.now() }) {
  const notes = [];
  const lists = [];
  const counts = {};
  const key = env.GOOGLE_PLACES_KEY;

  // Our own list first (stage 2b): businesses found before for this kind and town, with what we
  // already know about them. It still works when the free map servers are busy.
  try {
    // Found only on the web before? It must still be about this search (older junk stays out).
    const known = (await businesses.findForSearch(dataDir, { what, where }))
      .filter((b) => (b.sources || []).some((s) => s !== 'web') || sources.relevant({ title: b.name, url: b.website, snippet: b.category }, { what, where, area }));
    if (known.length) {
      onProgress({ step: 'ours', message: `Found ${known.length} in our own list…` });
      lists.push(known.map(({ id, kinds, createdAt, updatedAt, ...b }) => ({ ...b, businessId: id, source: 'index', sources: ['index', ...(b.sources || [])] })));
      counts.index = known.length;
    }
  } catch (err) { notes.push('Our own list could not be read this time.'); }

  if (key) {
    onProgress({ step: 'google', message: 'Asking Google Places…' });
    try { const g = await sources.fromGoogle({ dataDir, what, where, area, note, key, fetchImpl, now }); lists.push(g); counts.google = g.length; }
    catch (err) { notes.push(err.message); }
  }
  onProgress({ step: 'map', message: 'Looking on the map (OpenStreetMap)…' });
  let mapArea = null;
  try {
    const m = await sources.fromOsm({ dataDir, what, where, area, fetchImpl, now });
    mapArea = m.area; lists.push(m.leads); counts.osm = m.leads.length;
  } catch (err) {
    if (!err.busy && /not found on the map|too big an area/.test(err.message)) throw err; // a wrong place: tell the person
    notes.push(err.message);
  }
  // The government company register (stage 2c), only with a data.gov.in key.
  if (env.DATA_GOV_IN_KEY) {
    onProgress({ step: 'govt', message: 'Checking the government company list…' });
    try {
      // The state comes from the place's full name; the place lookup works (and is cached) even
      // when the map's business list is busy.
      const areaName = mapArea ? mapArea.name : await sources.findArea({ dataDir, where, area, fetchImpl, now }).then((a) => a.name, () => '');
      const g = await govt.fromGovt({ dataDir, what, where, area, areaName, key: env.DATA_GOV_IN_KEY, fetchImpl, now });
      if (g.leads.length) { lists.push(g.leads); counts.govt = g.leads.length; }
      if (g.note) notes.push(g.note);
    } catch (err) { notes.push('The government company list could not be read this time.'); }
  }
  // Apify (plan: docs/plan-lead-sources.md, stage 1): Google Maps businesses on the free plan.
  // Only with APIFY_TOKEN and the actor's own switch on (option C, default per settings);
  // a failure or the month's cap is a note/skip, never a failed search.
  const apifyActors = store.getSettings(dataDir).apifyActors || {};
  if (env.APIFY_TOKEN && apifyActors.googleMaps) {
    onProgress({ step: 'apify', message: 'Asking Apify for Google Maps businesses…' });
    try {
      const a = await apify.fromApify({ dataDir, what, where, area, token: env.APIFY_TOKEN, fetchImpl, now });
      if (a.leads.length) { lists.push(a.leads); counts.apify = a.leads.length; }
      if (a.note) notes.push(a.note);
    } catch { notes.push('Apify could not be read this time.'); }
  }
  onProgress({ step: 'web', message: 'Searching the web for company websites…' });
  const web = await sources.fromWeb({ searchProvider, what, where, area, note });
  lists.push(web); counts.web = web.length;

  const merged = merge(lists);
  const town = String(where).split(',')[0].trim();
  for (const l of merged) if (!l.city) l.city = town;
  if (!merged.length) {
    const e = new Error(notes.length ? `No businesses found. ${notes.join(' ')}` : 'No businesses found. Try other words, for example "clothes shops" instead of "textile showrooms", or a bigger area.');
    e.empty = true;
    throw e;
  }
  onProgress({ step: 'compare', message: `Found ${merged.length}. Checking which ones you already have…` });
  // Everything found goes into our own list, so the next search starts with it.
  try {
    const saved = await businesses.upsertMany(dataDir, merged, { what, now });
    saved.forEach((b, i) => {
      const l = merged[i];
      l.businessId = b.id;
      // What we already know about this business comes with it (a newer reading wins).
      if (b.readAt && (!l.readAt || b.readAt > l.readAt)) for (const f of ['facts', 'readStatus', 'readAt', 'score', 'reasons']) if (b[f] !== undefined) l[f] = b[f];
      if (b.aiLine && !l.aiLine) { l.aiLine = b.aiLine; l.aiLineAt = b.aiLineAt; }
      for (const f of ['phone', 'email', 'website', 'address', 'registry']) if (!l[f] && b[f]) l[f] = b[f];
    });
  } catch (err) { notes.push('Our own list could not be updated this time.'); }
  // Stage 3a (W9): a business on the company do-not-contact list is never shown.
  const dnc = new Set(store.listDnc(dataDir).flatMap(ownKeys));
  const allowed = merged.filter((l) => !ownKeys(l).some((k) => dnc.has(k)));
  const blocked = merged.length - allowed.length;
  if (blocked) notes.push(`${blocked} on the do-not-contact list ${blocked === 1 ? 'was' : 'were'} left out.`);
  const mine = new Set(store.leadsOf(dataDir, user.id).flatMap(keysOf));
  // Stage 3a (W4 rule 6): one owner at a time; someone else's lead is shown as theirs.
  const others = new Map();
  for (const p of people) {
    if (p.id === user.id) continue;
    for (const l of store.leadsOf(dataDir, p.id)) for (const k of ownKeys(l)) if (!others.has(k)) others.set(k, p.name || 'someone else');
  }
  const contacts = await contactKeys(dataDir);
  const ranked = allowed.sort((a, b) => usefulness(b) - usefulness(a));
  const fresh = [], already = [];
  for (const l of ranked) {
    const ks = keysOf(l);
    const taken = ownKeys(l).map((k) => others.get(k)).find(Boolean);
    if (ks.some((k) => mine.has(k))) already.push({ ...l, already: 'list' });
    else if (taken) already.push({ ...l, already: 'other', ownerName: taken });
    else if (ks.some((k) => contacts.has(k))) already.push({ ...l, already: 'contacts' });
    else fresh.push(l);
  }
  const keep = fresh.slice(0, MAX_RESULTS);
  const saved = store.saveSearch(dataDir, user.id, { what, where, area, note, found: merged.length, already: already.length, sources: counts }, keep, now);
  store.countSearch(dataDir, user.id, now);
  return { search: saved.search, leads: saved.leads, pooled: saved.pooled, already: already.slice(0, MAX_RESULTS), area: mapArea && mapArea.name, notes };
}

module.exports = { runSearch, merge, nameKey, keysOf, ownKeys, phoneKey, MAX_RESULTS };
