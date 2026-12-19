/**
 * Lead finder storage (plan: docs/plan-lead-finder.md), through the docstore (Postgres on Render):
 *
 *   lead-finder/leads/<userId>.json  { leads: [Lead], searches: [Search] }   one per person
 *   lead-finder/usage.json           { date, counts: { userId: n } }          searches today
 *   lead-finder/settings.json        { dailyLimit, about }                    set by admins
 *
 *   Lead   = { id, ownerId, searchId, name, category, address, city, phone, email, website,
 *              rating, ratingCount, lat, lon, source, sourceRef, status, createdAt, updatedAt,
 *              readStatus, readAt, facts, score, reasons,   (from the browsing agent, stage 2a)
 *              businessId, sources, aiLine, aiLineAt }      (stage 2b: our own business list)
 *              registry: { cin, since, paidUp, authorised, kind, roc, type }  (stage 2c: govt register)
 *   Search = { id, what, where, area, note, found, added, already, sources, createdAt }
 */
const path = require('path');
const crypto = require('crypto');
const docstore = require('../db/docstore');

const MAX_LEADS = 2000;
const MAX_SEARCHES = 200;
const STATUSES = ['new', 'contacted', 'interested', 'not_interested'];
const DEFAULT_SETTINGS = { dailyLimit: 20, about: '', linkedinFromSearch: false };

const safe = (id) => {
  const s = String(id || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!s) throw new Error('A user is required.');
  return s;
};
const fileFor = (dataDir, userId) => path.join(dataDir, 'lead-finder', 'leads', `${safe(userId)}.json`);

function read(dataDir, userId) {
  const doc = docstore.readJson(dataDir, fileFor(dataDir, userId), null) || {};
  return { leads: Array.isArray(doc.leads) ? doc.leads : [], searches: Array.isArray(doc.searches) ? doc.searches : [] };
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

module.exports = { saveSearch, updateLead, AGENT_FIELDS, leadsOf, searchesOf, usedToday, countSearch, getSettings, saveSettings, todayKey, STATUSES, MAX_LEADS, DEFAULT_SETTINGS };
