/**
 * Lead finder storage (plan: docs/plan-lead-finder.md), through the docstore (Postgres on Render):
 *
 *   lead-finder/leads/<userId>.json  { leads: [Lead], searches: [Search] }   one per person
 *   lead-finder/usage.json           { date, counts: { userId: n } }          searches today
 *   lead-finder/settings.json        { dailyLimit, about }                    set by admins
 *   lead-finder/dnc.json             { entries: [Dnc] }    company do-not-contact list (stage 3a)
 *   lead-finder/activity.json        { entries: [Act] }    who changed what (stage 3a)
 *   lead-finder/territories.json     { byUser: { <userId>: { areas, kinds, updatedAt } } }
 *                                    who covers which cities and kinds of business (stage 3b)
 *   lead-finder/pool.json            { entries: [Lead + { poolReason, poolAt }] } leads with no
 *                                    owner, waiting for the team (stage 3b-2)
 *
 *   Lead   = { id, ownerId, searchId, name, category, address, city, phone, email, website,
 *              rating, ratingCount, lat, lon, source, sourceRef, status, createdAt, updatedAt,
 *              readStatus, readAt, facts, score, reasons,   (from the browsing agent, stage 2a)
 *              businessId, sources, aiLine, aiLineAt }      (stage 2b: our own business list)
 *              registry: { cin, since, paidUp, authorised, kind, roc, type }  (stage 2c: govt register)
 *              note, nextAt, movedAt                    (stage 3a: work on the lead)
 *              givenAt, lastActionAt, statusAt          (stage 3b-2: the daily cap, recycling)
 *              poolReason, poolAt                       (only while it waits in the pool)
 *   Search = { id, what, where, area, note, found, added, pooled, already, sources, createdAt }
 *   Dnc    = { id, name, city, phone, website, businessId, reason, by, byName, at }
 *   Act    = { id, at, by, byName, leadId, leadName, action, from, to, note }
 *            action: status | note | move | delete | dnc | take | assign | give | pool
 */
const path = require('path');
const crypto = require('crypto');
const docstore = require('../db/docstore');

const MAX_LEADS = 2000;
const MAX_SEARCHES = 200;
// Stage 3a: one status for every lead (W1). "contacted" from stage 1 reads as "called".
const STATUSES = ['new', 'called', 'interested', 'demo', 'won', 'lost', 'not_interested'];
const OLD_STATUS = { contacted: 'called' };
const MAX_DNC = 5000;
const MAX_ACTIVITY = 5000;
const DEFAULT_SETTINGS = { dailyLimit: 20, about: '', linkedinFromSearch: false, apifyActors: { googleMaps: true } };
/** Which Apify actors may be switched, and their default (option C, manager approved 24 Dec 2026). */
const APIFY_ACTORS = ['googleMaps'];
// Stage 3b-2 (owner decision): a person gets at most 25 new leads a day, India time.
const DAILY_CAP = 25;
const MAX_POOL = 1000;
const POOL_REASONS = ['search', 'cap', 'no-territory', 'recycle', 'external'];

const safe = (id) => {
  const s = String(id || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!s) throw new Error('A user is required.');
  return s;
};
const fileFor = (dataDir, userId) => path.join(dataDir, 'lead-finder', 'leads', `${safe(userId)}.json`);

function read(dataDir, userId) {
  const doc = docstore.readJson(dataDir, fileFor(dataDir, userId), null) || {};
  const leads = Array.isArray(doc.leads) ? doc.leads : [];
  for (const l of leads) if (OLD_STATUS[l.status]) l.status = OLD_STATUS[l.status];
  return { leads, searches: Array.isArray(doc.searches) ? doc.searches : [] };
}
function write(dataDir, userId, doc) { docstore.writeJson(dataDir, fileFor(dataDir, userId), doc); }

/** One lead as it is saved from a search (shared by the person's list and the pool). */
function leadFields(l, searchId, ownerId, now) {
  return {
    id: `lead-${crypto.randomUUID().slice(0, 10)}`, ownerId, searchId,
    name: l.name, category: l.category || '', address: l.address || '', city: l.city || '',
    phone: l.phone || '', email: l.email || '', website: l.website || '',
    rating: l.rating == null ? null : l.rating, ratingCount: l.ratingCount == null ? null : l.ratingCount,
    lat: l.lat == null ? null : l.lat, lon: l.lon == null ? null : l.lon,
    source: l.source, sourceRef: l.sourceRef || '', status: 'new', createdAt: now, updatedAt: now,
    // Stage 2b: the business in our own list, and anything already known about it.
    ...(l.businessId ? { businessId: l.businessId } : {}),
    ...(Array.isArray(l.sources) ? { sources: l.sources.slice(0, 6) } : {}),
    ...Object.fromEntries(['facts', 'readStatus', 'readAt', 'score', 'reasons', 'aiLine', 'aiLineAt', 'registry'].filter((k) => l[k] !== undefined && l[k] !== null).map((k) => [k, l[k]])),
  };
}

/**
 * Saves one search and its new leads. Oldest leads and searches drop off past the limits.
 *
 * Stage 3b-2: a person keeps at most DAILY_CAP new leads a day (India time); anything past
 * that waits in the team pool with the same searchId, until somebody can take it.
 * Returns { search, leads, pooled }.
 */
function saveSearch(dataDir, userId, search, leads, now = Date.now()) {
  const room = Math.max(0, DAILY_CAP - countGivenToday(dataDir, userId, now));
  const mine = leads.slice(0, room);
  const pooled = leads.slice(room);
  const doc = read(dataDir, userId);
  const searchId = `ls-${crypto.randomUUID().slice(0, 10)}`;
  const s = {
    id: searchId,
    what: String(search.what || '').slice(0, 80), where: String(search.where || '').slice(0, 80),
    area: String(search.area || '').slice(0, 80), note: String(search.note || '').slice(0, 200),
    found: Number(search.found) || 0, added: mine.length, pooled: pooled.length, already: Number(search.already) || 0,
    sources: search.sources || {}, createdAt: now,
  };
  const saved = mine.map((l) => ({
    ...leadFields(l, searchId, userId, now),
    // Stage 3b-2: when this person got it (the daily cap counts today's), when they last worked
    // on it (the 7-day rule) and when the status last changed (the 90-day rest counts from it).
    givenAt: now, lastActionAt: now, statusAt: now,
  }));
  doc.searches.push(s);
  doc.leads.push(...saved);
  doc.searches = doc.searches.slice(-MAX_SEARCHES);
  doc.leads = doc.leads.slice(-MAX_LEADS);
  write(dataDir, userId, doc);
  const waiting = pooled.length ? addToPool(dataDir, pooled.map((l) => ({ ...leadFields(l, searchId, userId, now), statusAt: now })), { reason: 'search', at: now }) : [];
  return { search: s, leads: saved, pooled: waiting };
}

/** Add one consented external lead, preserving its source identity for idempotent imports. */
function saveImportedLead(dataDir, input, ownerId = null, now = Date.now()) {
  const lead = {
    ...leadFields({ ...input, source: input.source || 'external', sources: [input.source || 'external'] }, `external:${input.externalSource}`, ownerId, now),
    externalSource: String(input.externalSource || '').slice(0, 40), externalRef: String(input.externalRef || '').slice(0, 160),
    externalWorkspaceId: input.externalWorkspaceId ? String(input.externalWorkspaceId) : null,
    externalContactId: input.externalContactId ? String(input.externalContactId) : null,
    conversationId: input.conversationId ? String(input.conversationId) : null,
    facts: input.facts || {},
  };
  if (ownerId) {
    Object.assign(lead, { givenAt: now, lastActionAt: now, statusAt: now });
    const doc = read(dataDir, ownerId);
    doc.leads.push(lead);
    doc.leads = doc.leads.slice(-MAX_LEADS);
    write(dataDir, ownerId, doc);
    return lead;
  }
  return addToPool(dataDir, [lead], { reason: 'external', at: now })[0];
}

function leadsOf(dataDir, userId) { return read(dataDir, userId).leads; }
function searchesOf(dataDir, userId) { return read(dataDir, userId).searches.slice().sort((a, b) => b.createdAt - a.createdAt); }

/* ---------- daily count ---------- */
const usageFile = (dataDir) => path.join(dataDir, 'lead-finder', 'usage.json');
function todayKey(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: process.env.APP_TIMEZONE || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}
function usedToday(dataDir, userId, now = Date.now()) {
  const u = docstore.readJson(dataDir, usageFile(dataDir), null);
  return u && u.date === todayKey(now) ? Number((u.counts || {})[userId]) || 0 : 0;
}
function countSearch(dataDir, userId, now = Date.now()) {
  const date = todayKey(now);
  const u = docstore.readJson(dataDir, usageFile(dataDir), null);
  const counts = u && u.date === date ? { ...u.counts } : {};
  counts[userId] = (Number(counts[userId]) || 0) + 1;
  docstore.writeJson(dataDir, usageFile(dataDir), { date, counts });
  return counts[userId];
}

/** How many new leads a person got today (India time) — the daily cap counts these (stage 3b-2). */
function countGivenToday(dataDir, userId, now = Date.now()) {
  const today = todayKey(now);
  return read(dataDir, userId).leads.filter((l) => l.givenAt && todayKey(l.givenAt) === today).length;
}

/* ---------- settings (admins) ---------- */
const settingsFile = (dataDir) => path.join(dataDir, 'lead-finder', 'settings.json');
function getSettings(dataDir) {
  const s = docstore.readJson(dataDir, settingsFile(dataDir), null) || {};
  const actors = { ...DEFAULT_SETTINGS.apifyActors };
  if (s.apifyActors && typeof s.apifyActors === 'object') {
    for (const k of APIFY_ACTORS) if (typeof s.apifyActors[k] === 'boolean') actors[k] = s.apifyActors[k];
  }
  return {
    ...DEFAULT_SETTINGS,
    ...(Number.isInteger(s.dailyLimit) ? { dailyLimit: s.dailyLimit } : {}),
    ...(typeof s.about === 'string' ? { about: s.about } : {}),
    ...(typeof s.linkedinFromSearch === 'boolean' ? { linkedinFromSearch: s.linkedinFromSearch } : {}),
    apifyActors: actors,
  };
}
/** What the browsing agent may change on a lead (stage 2a). Anything else in `patch` is ignored. */
const AGENT_FIELDS = ['website', 'phone', 'email', 'address', 'facts', 'score', 'reasons', 'readStatus', 'readAt', 'aiLine', 'aiLineAt', 'businessId'];
function updateLead(dataDir, userId, leadId, patch, now = Date.now()) {
  const doc = read(dataDir, userId);
  const lead = doc.leads.find((l) => l.id === leadId);
  if (lead) {
    for (const k of AGENT_FIELDS) if (patch && patch[k] !== undefined) lead[k] = patch[k];
    lead.updatedAt = now;
    write(dataDir, userId, doc);
    return lead;
  }
  // Stage 3b-2: a lead past the daily cap waits in the pool — the website reader still learns
  // from it, and the facts travel with the lead to whoever takes it.
  return updatePoolLead(dataDir, leadId, patch, now);
}

/** Only these fields, checked; anything else in the body is ignored. */
function saveSettings(dataDir, body) {
  const cur = getSettings(dataDir);
  const next = { ...cur };
  if (body && body.dailyLimit !== undefined) {
    const n = Number(body.dailyLimit);
    if (!Number.isInteger(n) || n < 1 || n > 200) return { error: 'The daily limit must be a whole number from 1 to 200.' };
    next.dailyLimit = n;
  }
  if (body && body.about !== undefined) {
    if (typeof body.about !== 'string') return { error: 'The note must be text.' };
    next.about = body.about.trim().slice(0, 2000);
  }
  if (body && body.linkedinFromSearch !== undefined) {
    if (typeof body.linkedinFromSearch !== 'boolean') return { error: 'The LinkedIn switch must be on or off.' };
    next.linkedinFromSearch = body.linkedinFromSearch;
  }
  // Option C (manager approved 24 Dec 2026): each Apify actor its own switch, known keys only.
  if (body && body.apifyActors !== undefined) {
    if (!body.apifyActors || typeof body.apifyActors !== 'object' || Array.isArray(body.apifyActors)) return { error: 'The Apify switches must be on or off.' };
    const actors = { ...next.apifyActors };
    for (const k of Object.keys(body.apifyActors)) {
      if (!APIFY_ACTORS.includes(k)) continue; // unknown actor: ignored, never stored
      if (typeof body.apifyActors[k] !== 'boolean') return { error: 'The Apify switches must be on or off.' };
      actors[k] = body.apifyActors[k];
    }
    next.apifyActors = actors;
  }
  docstore.writeJson(dataDir, settingsFile(dataDir), next);
  return { settings: next };
}

/* ---------- stage 3a: work on a lead ---------- */

/**
 * What a person may change on a lead: status, note, next call. Checked; anything else in `body`
 * is ignored. Returns { lead, changes: [{ field, from, to }] } or { error } or null (no lead).
 */
function updateWork(dataDir, ownerId, leadId, body, now = Date.now()) {
  const doc = read(dataDir, ownerId);
  const lead = doc.leads.find((l) => l.id === leadId);
  if (!lead) return null;
  const next = {};
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return { error: `The status must be one of: ${STATUSES.join(', ')}.` };
    next.status = body.status;
  }
  if (body.note !== undefined) {
    if (typeof body.note !== 'string') return { error: 'The note must be text.' };
    next.note = body.note.trim().slice(0, 1000);
  }
  if (body.nextAt !== undefined) {
    const n = body.nextAt === null || body.nextAt === '' ? null : Number(body.nextAt);
    if (n !== null && (!Number.isFinite(n) || n < 0)) return { error: 'The next call must be a date.' };
    next.nextAt = n;
  }
  const changes = Object.entries(next).filter(([k, v]) => (lead[k] ?? null) !== v).map(([field, to]) => ({ field, from: lead[field] ?? null, to }));
  Object.assign(lead, next);
  if (changes.length) {
    lead.updatedAt = now;
    // Stage 3b-2: any work on the lead restarts the 7-day "use it or lose it" clock, and a
    // status change starts the 90-day rest clock.
    lead.lastActionAt = now;
    if (changes.some((c) => c.field === 'status')) lead.statusAt = now;
    write(dataDir, ownerId, doc);
  }
  return { lead, changes };
}

/** Moves a lead from one person's list to another's. Returns the moved lead or null. */
function moveLead(dataDir, fromId, toId, leadId, now = Date.now()) {
  if (fromId === toId) return null;
  const from = read(dataDir, fromId);
  const i = from.leads.findIndex((l) => l.id === leadId);
  if (i < 0) return null;
  const [lead] = from.leads.splice(i, 1);
  const to = read(dataDir, toId);
  // Stage 3b-2: a move gives it to somebody new — their daily cap counts it and their
  // 7-day clock starts now.
  Object.assign(lead, { ownerId: toId, movedAt: now, updatedAt: now, givenAt: now, lastActionAt: now });
  to.leads.push(lead);
  to.leads = to.leads.slice(-MAX_LEADS);
  write(dataDir, toId, to);
  write(dataDir, fromId, from);
  return lead;
}

function deleteLead(dataDir, ownerId, leadId) {
  const doc = read(dataDir, ownerId);
  const i = doc.leads.findIndex((l) => l.id === leadId);
  if (i < 0) return null;
  const [lead] = doc.leads.splice(i, 1);
  write(dataDir, ownerId, doc);
  return lead;
}

/* ---------- the company do-not-contact list ---------- */
const dncFile = (dataDir) => path.join(dataDir, 'lead-finder', 'dnc.json');
const listDnc = (dataDir) => ((docstore.readJson(dataDir, dncFile(dataDir), null) || {}).entries || []).slice();

function addDnc(dataDir, lead, { reason = '', by = '', byName = '' } = {}, now = Date.now()) {
  const entries = listDnc(dataDir);
  const entry = {
    id: `dnc-${crypto.randomUUID().slice(0, 10)}`,
    name: String(lead.name || '').slice(0, 160), city: String(lead.city || '').slice(0, 80),
    phone: String(lead.phone || '').slice(0, 40), website: String(lead.website || '').slice(0, 300),
    businessId: String(lead.businessId || '').slice(0, 40),
    reason: String(reason || '').trim().slice(0, 300), by, byName, at: now,
  };
  entries.push(entry);
  docstore.writeJson(dataDir, dncFile(dataDir), { entries: entries.slice(-MAX_DNC) });
  return entry;
}

function removeDnc(dataDir, id) {
  const entries = listDnc(dataDir);
  const i = entries.findIndex((e) => e.id === id);
  if (i < 0) return null;
  const [gone] = entries.splice(i, 1);
  docstore.writeJson(dataDir, dncFile(dataDir), { entries });
  return gone;
}

/* ---------- activity log ---------- */
const activityFile = (dataDir) => path.join(dataDir, 'lead-finder', 'activity.json');
const listActivity = (dataDir) => ((docstore.readJson(dataDir, activityFile(dataDir), null) || {}).entries || []).slice();

function logActivity(dataDir, entry, now = Date.now()) {
  const entries = listActivity(dataDir);
  const e = {
    id: `lfa-${crypto.randomUUID().slice(0, 10)}`, at: now,
    by: entry.by || '', byName: String(entry.byName || '').slice(0, 120),
    leadId: entry.leadId || '', leadName: String(entry.leadName || '').slice(0, 160),
    action: entry.action, from: entry.from ?? null, to: entry.to ?? null,
    ...(entry.note ? { note: String(entry.note).slice(0, 300) } : {}),
  };
  entries.push(e);
  docstore.writeJson(dataDir, activityFile(dataDir), { entries: entries.slice(-MAX_ACTIVITY) });
  return e;
}
const activityOf = (dataDir, leadId) => listActivity(dataDir).filter((e) => e.leadId === leadId).sort((a, b) => b.at - a.at);

/* ---------- stage 3b: territories (plan: docs/plan-lead-engine.md, W4 rules 1 to 3) ---------- */
const terrFile = (dataDir) => path.join(dataDir, 'lead-finder', 'territories.json');
const MAX_TERR = 12;      // areas or kinds per person
const MAX_TERR_LEN = 60;  // one area or kind

function getTerritories(dataDir) {
  const doc = docstore.readJson(dataDir, terrFile(dataDir), null) || {};
  const byUser = doc.byUser && typeof doc.byUser === 'object' && !Array.isArray(doc.byUser) ? doc.byUser : {};
  return { byUser };
}

/** One list of areas or kinds: trimmed, empty dropped, no repeats, capped. Returns [list, error]. */
function cleanWords(list) {
  if (!Array.isArray(list)) return [null, 'Areas and kinds must be a list of words.'];
  const out = [];
  for (const raw of list) {
    const v = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, MAX_TERR_LEN);
    if (!v) continue;
    if (!out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
    if (out.length > MAX_TERR) return [null, `Use at most ${MAX_TERR} entries.`];
  }
  return [out, null];
}

/**
 * Saves one person's areas and kinds of business. A whitelist: only those two fields of `body`
 * are read; anything else is ignored. Returns { territory } or { error }.
 */
function saveTerritory(dataDir, userId, body, now = Date.now()) {
  if (!userId) return { error: 'Choose a person.' };
  if (body.areas === undefined && body.kinds === undefined) return { error: 'Send areas or kinds.' };
  const { byUser } = getTerritories(dataDir);
  const cur = byUser[userId] || { areas: [], kinds: [] };
  let areas = cur.areas, kinds = cur.kinds;
  if (body.areas !== undefined) {
    const [list, err] = cleanWords(body.areas);
    if (err) return { error: err };
    areas = list;
  }
  if (body.kinds !== undefined) {
    const [list, err] = cleanWords(body.kinds);
    if (err) return { error: err };
    kinds = list;
  }
  const territory = { areas, kinds, updatedAt: now };
  byUser[userId] = territory;
  docstore.writeJson(dataDir, terrFile(dataDir), { byUser });
  return { territory };
}

/** How many leads a person still has to work (status new or called). Fair share counts these. */
function countOpen(dataDir, userId) {
  return leadsOf(dataDir, userId).filter((l) => l.status === 'new' || l.status === 'called').length;
}

/* ---------- stage 3b-2: the team pool (leads with no owner) ---------- */
const poolFile = (dataDir) => path.join(dataDir, 'lead-finder', 'pool.json');

function readPool(dataDir) {
  const doc = docstore.readJson(dataDir, poolFile(dataDir), null) || {};
  return Array.isArray(doc.entries) ? doc.entries : [];
}
function writePool(dataDir, entries) {
  docstore.writeJson(dataDir, poolFile(dataDir), { entries: entries.slice(-MAX_POOL) });
}
const reasonOf = (reason) => (POOL_REASONS.includes(reason) ? reason : 'search');

/** The unowned leads, newest first. */
function listPool(dataDir) {
  return readPool(dataDir).slice().sort((a, b) => (b.poolAt || 0) - (a.poolAt || 0));
}

/** Puts ownerless leads in the pool; they wait until somebody takes or hands them out. */
function addToPool(dataDir, leads, { reason = 'search', at = Date.now() } = {}) {
  if (!leads.length) return [];
  const entries = readPool(dataDir);
  const added = leads.map((l) => ({ ...l, ownerId: null, poolReason: reasonOf(reason), poolAt: at }));
  entries.push(...added);
  writePool(dataDir, entries);
  return added;
}

/** Takes a lead out of its owner's list and into the pool. Returns it, or null. */
function poolLead(dataDir, ownerId, leadId, reason, now = Date.now()) {
  const doc = read(dataDir, ownerId);
  const i = doc.leads.findIndex((l) => l.id === leadId);
  if (i < 0) return null;
  const [lead] = doc.leads.splice(i, 1);
  write(dataDir, ownerId, doc);
  lead.ownerId = null;
  lead.poolReason = reasonOf(reason);
  lead.poolAt = now;
  lead.updatedAt = now;
  if (reasonOf(reason) === 'recycle' && (lead.status === 'lost' || lead.status === 'not_interested')) lead.recycleReset = true;
  const entries = readPool(dataDir);
  entries.push(lead);
  writePool(dataDir, entries);
  return lead;
}

/** A pool lead becomes one person's: they own it now, and their day starts. Null if it is gone. */
function giveFromPool(dataDir, leadId, toId, now = Date.now()) {
  const entries = readPool(dataDir);
  const i = entries.findIndex((l) => l.id === leadId);
  if (i < 0) return null;
  const [lead] = entries.splice(i, 1);
  delete lead.poolReason;
  delete lead.poolAt;
  if ((lead.status === 'lost' || lead.status === 'not_interested') && lead.recycleReset) {
    lead.status = 'new';
    lead.statusAt = now;
    delete lead.recycleReset;
  }
  Object.assign(lead, { ownerId: toId, movedAt: now, givenAt: now, lastActionAt: now, updatedAt: now });
  writePool(dataDir, entries);
  const doc = read(dataDir, toId);
  doc.leads.push(lead);
  doc.leads = doc.leads.slice(-MAX_LEADS);
  write(dataDir, toId, doc);
  return lead;
}

/** Permanently remove an unowned lead from the team pool. */
function deletePoolLead(dataDir, leadId) {
  const entries = readPool(dataDir);
  const i = entries.findIndex((l) => l.id === leadId);
  if (i < 0) return null;
  const [lead] = entries.splice(i, 1);
  writePool(dataDir, entries);
  return lead;
}

/** The same patch as updateLead, for a lead sitting in the pool (the website reader's facts). */
function updatePoolLead(dataDir, leadId, patch, now = Date.now()) {
  const entries = readPool(dataDir);
  const lead = entries.find((l) => l.id === leadId);
  if (!lead) return null;
  for (const k of AGENT_FIELDS) if (patch && patch[k] !== undefined) lead[k] = patch[k];
  lead.updatedAt = now;
  writePool(dataDir, entries);
  return lead;
}

/** Save a handoff link on an owned or pooled lead; only internal link fields are accepted. */
function setHandoff(dataDir, ownerId, leadId, patch, now = Date.now()) {
  const allowed = ['outreachId', 'dealId'];
  const clean = Object.fromEntries(allowed.filter((k) => patch && patch[k]).map((k) => [k, String(patch[k]).slice(0, 160)]));
  const doc = ownerId ? read(dataDir, ownerId) : null;
  const lead = doc && doc.leads.find((l) => l.id === leadId);
  if (lead) { Object.assign(lead, clean, { updatedAt: now }); write(dataDir, ownerId, doc); return lead; }
  const pool = readPool(dataDir);
  const pooled = pool.find((l) => l.id === leadId);
  if (!pooled) return null;
  Object.assign(pooled, clean, { updatedAt: now });
  writePool(dataDir, pool);
  return pooled;
}

/* ---------- stage 3b-2: territory matching (docs/plan-lead-engine.md, W4 rules 1 to 3) ---------- */

/**
 * Does this person's territory cover the lead? The areas must match the town (or the address),
 * and the kinds of business, when the person set them, must match the lead's kind. No areas at
 * all = covers nothing: that person only gets leads through the pool or a hand-out.
 */
function coversTerritory(territory, lead) {
  const areas = territory && Array.isArray(territory.areas) ? territory.areas : [];
  const kinds = territory && Array.isArray(territory.kinds) ? territory.kinds : [];
  const city = String(lead.city || '').toLowerCase().trim();
  const where = `${lead.city || ''} ${lead.address || ''}`.toLowerCase();
  const inArea = areas.some((raw) => {
    const a = String(raw || '').toLowerCase().trim();
    if (!a) return false;
    return where.includes(a) || (!!city && a.includes(city));
  });
  if (!inArea) return false;
  if (!kinds.length) return true;
  const kind = String(lead.category || '').toLowerCase().trim();
  if (!kind) return false;
  return kinds.some((raw) => {
    const k = String(raw || '').toLowerCase().trim();
    return !!k && (kind.includes(k) || k.includes(kind));
  });
}

module.exports = { updateWork, moveLead, deleteLead, listDnc, addDnc, removeDnc, logActivity, activityOf, listActivity,
  getTerritories, saveTerritory, countOpen, countGivenToday, DAILY_CAP,
  listPool, addToPool, poolLead, giveFromPool, coversTerritory,
  saveSearch, saveImportedLead, updateLead, setHandoff, deletePoolLead, AGENT_FIELDS, leadsOf, searchesOf, usedToday, countSearch, getSettings, saveSettings, todayKey, STATUSES, MAX_LEADS, DEFAULT_SETTINGS, APIFY_ACTORS };
