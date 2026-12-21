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
 *
 *   Lead   = { id, ownerId, searchId, name, category, address, city, phone, email, website,
 *              rating, ratingCount, lat, lon, source, sourceRef, status, createdAt, updatedAt,
 *              readStatus, readAt, facts, score, reasons,   (from the browsing agent, stage 2a)
 *              businessId, sources, aiLine, aiLineAt }      (stage 2b: our own business list)
 *              registry: { cin, since, paidUp, authorised, kind, roc, type }  (stage 2c: govt register)
 *              note, nextAt, movedAt                    (stage 3a: work on the lead)
 *   Search = { id, what, where, area, note, found, added, already, sources, createdAt }
 *   Dnc    = { id, name, city, phone, website, businessId, reason, by, byName, at }
 *   Act    = { id, at, by, byName, leadId, leadName, action, from, to, note }
 *            action: status | note | move | delete | dnc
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
const DEFAULT_SETTINGS = { dailyLimit: 20, about: '', linkedinFromSearch: false };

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

/** Saves one search and its new leads. Oldest leads and searches drop off past the limits. */
function saveSearch(dataDir, userId, search, leads, now = Date.now()) {
  const doc = read(dataDir, userId);
  const searchId = `ls-${crypto.randomUUID().slice(0, 10)}`;
  const s = {
    id: searchId,
    what: String(search.what || '').slice(0, 80), where: String(search.where || '').slice(0, 80),
    area: String(search.area || '').slice(0, 80), note: String(search.note || '').slice(0, 200),
    found: Number(search.found) || 0, added: leads.length, already: Number(search.already) || 0,
    sources: search.sources || {}, createdAt: now,
  };
  const saved = leads.map((l) => ({
    id: `lead-${crypto.randomUUID().slice(0, 10)}`, ownerId: userId, searchId,
    name: l.name, category: l.category || '', address: l.address || '', city: l.city || '',
    phone: l.phone || '', email: l.email || '', website: l.website || '',
    rating: l.rating == null ? null : l.rating, ratingCount: l.ratingCount == null ? null : l.ratingCount,
    lat: l.lat == null ? null : l.lat, lon: l.lon == null ? null : l.lon,
    source: l.source, sourceRef: l.sourceRef || '', status: 'new', createdAt: now, updatedAt: now,
    // Stage 2b: the business in our own list, and anything already known about it.
    ...(l.businessId ? { businessId: l.businessId } : {}),
    ...(Array.isArray(l.sources) ? { sources: l.sources.slice(0, 6) } : {}),
    ...Object.fromEntries(['facts', 'readStatus', 'readAt', 'score', 'reasons', 'aiLine', 'aiLineAt', 'registry'].filter((k) => l[k] !== undefined && l[k] !== null).map((k) => [k, l[k]])),
  }));
  doc.searches.push(s);
  doc.leads.push(...saved);
  doc.searches = doc.searches.slice(-MAX_SEARCHES);
  doc.leads = doc.leads.slice(-MAX_LEADS);
  write(dataDir, userId, doc);
  return { search: s, leads: saved };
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

/* ---------- settings (admins) ---------- */
const settingsFile = (dataDir) => path.join(dataDir, 'lead-finder', 'settings.json');
function getSettings(dataDir) {
  const s = docstore.readJson(dataDir, settingsFile(dataDir), null) || {};
  return {
    ...DEFAULT_SETTINGS,
    ...(Number.isInteger(s.dailyLimit) ? { dailyLimit: s.dailyLimit } : {}),
    ...(typeof s.about === 'string' ? { about: s.about } : {}),
    ...(typeof s.linkedinFromSearch === 'boolean' ? { linkedinFromSearch: s.linkedinFromSearch } : {}),
  };
}
/** What the browsing agent may change on a lead (stage 2a). Anything else in `patch` is ignored. */
const AGENT_FIELDS = ['website', 'phone', 'email', 'address', 'facts', 'score', 'reasons', 'readStatus', 'readAt', 'aiLine', 'aiLineAt', 'businessId'];
function updateLead(dataDir, userId, leadId, patch, now = Date.now()) {
  const doc = read(dataDir, userId);
  const lead = doc.leads.find((l) => l.id === leadId);
  if (!lead) return null;
  for (const k of AGENT_FIELDS) if (patch && patch[k] !== undefined) lead[k] = patch[k];
  lead.updatedAt = now;
  write(dataDir, userId, doc);
  return lead;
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
  if (changes.length) { lead.updatedAt = now; write(dataDir, ownerId, doc); }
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
  Object.assign(lead, { ownerId: toId, movedAt: now, updatedAt: now });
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

module.exports = { updateWork, moveLead, deleteLead, listDnc, addDnc, removeDnc, logActivity, activityOf, listActivity,
  getTerritories, saveTerritory, countOpen,
  saveSearch, updateLead, AGENT_FIELDS, leadsOf, searchesOf, usedToday, countSearch, getSettings, saveSettings, todayKey, STATUSES, MAX_LEADS, DEFAULT_SETTINGS };
