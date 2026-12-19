/**
 * Stage 2b, once: moves the businesses of leads saved before our own business list existed
 * into it, and links each lead to its business (lead.businessId). Safe to run again: a done
 * mark is kept in the docstore (lead-finder/index-meta.json), and joining is by phone, website
 * or name in the same town, so nothing is added twice.
 */
const path = require('path');
const docstore = require('../db/docstore');
const store = require('./store');
const businesses = require('./businesses');

const metaFile = (dataDir) => path.join(dataDir, 'lead-finder', 'index-meta.json');

/** userIds: everyone who may have saved leads. Returns { people, leads, done } or { skipped }. */
async function moveSavedLeads(dataDir, userIds, now = Date.now()) {
  const meta = docstore.readJson(dataDir, metaFile(dataDir), null) || {};
  if (meta.movedAt) return { skipped: true };
  let people = 0, leads = 0;
  for (const userId of userIds) {
    const mine = store.leadsOf(dataDir, userId).filter((l) => !l.businessId);
    if (!mine.length) continue;
    people++;
    const searches = new Map(store.searchesOf(dataDir, userId).map((s) => [s.id, s]));
    for (const lead of mine) {
      const s = searches.get(lead.searchId);
      const town = lead.city || (s ? String(s.where).split(',')[0].trim() : '');
      const [b] = await businesses.upsertMany(dataDir, [{ ...lead, city: town, sources: lead.sources || [lead.source] }], { what: s ? s.what : '', now });
      store.updateLead(dataDir, userId, lead.id, { businessId: b.id }, lead.updatedAt || now);
      leads++;
    }
  }
  docstore.writeJson(dataDir, metaFile(dataDir), { movedAt: now, people, leads });
  return { people, leads, done: true };
}

module.exports = { moveSavedLeads };
