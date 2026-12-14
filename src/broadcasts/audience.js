/**
 * Who a broadcast reaches (Phase 05.2 E).
 *
 * Contacts of the workspace that carry ANY of the chosen tags (no tags = all
 * contacts), minus everyone WhatsApp rules say we must not message:
 *   - no opt-in recorded (marketing on WhatsApp needs the customer's consent)
 *   - opted out (replied STOP, or staff marked it)
 *   - no phone, or a phone without a country code (+…): we can't guess it
 *   - the same number twice (one message per number)
 * Template variables are filled per contact from the variable map.
 */
const crm = require('../customerInbox/crm');

const SOURCES = ['first_name', 'name', 'company', 'text'];

/** "+91 98765 43210" → "919876543210"; numbers without "+" → null. */
function waNumber(phone) {
  const p = String(phone || '').trim();
  if (!p.startsWith('+')) return null;
  const d = p.replace(/\D/g, '');
  return /^\d{8,15}$/.test(d) ? d : null;
}

/** Clean what the browser sent: [{ source, text }] for {{1}}, {{2}}, … */
function cleanVarMap(raw, count) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const v = list[i] || {};
    const source = SOURCES.includes(v.source) ? v.source : 'text';
    const text = String(v.text == null ? '' : v.text).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (source === 'text' && !text) return { error: `Fill in {{${i + 1}}}.` };
    out.push({ source, text });
  }
  return { varMap: out };
}

/** One contact's variable values; `missing` names the first empty one. */
function paramsFor(contact, varMap) {
  const params = [];
  for (let i = 0; i < varMap.length; i += 1) {
    const { source, text } = varMap[i];
    let v = '';
    if (source === 'first_name') v = String(contact.name || '').trim().split(/\s+/)[0] || '';
    else if (source === 'name') v = String(contact.name || '').trim();
    else if (source === 'company') v = String(contact.company || '').trim();
    if (!v) v = text; // the fallback (or the fixed text)
    v = String(v).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!v) return { params, missing: i + 1 };
    params.push(v);
  }
  return { params };
}

/**
 * → { recipients: [{ contactId, phone, name, params, status?, errorText? }],
 *     counts: { matched, sendable, notOptedIn, optedOut, noPhone, noCountryCode, duplicate, missingVars } }
 * Recipients include `skipped` rows for missing variables, so the report shows them.
 */
async function buildAudience(dataDir, workspaceId, tagIds, varMap = []) {
  const all = await crm.listWorkspaceContacts(dataDir, workspaceId);
  let matched = all;
  const tags = (Array.isArray(tagIds) ? tagIds : []).map(String).filter(Boolean);
  if (tags.length) {
    const ids = new Set();
    for (const t of tags) for (const id of await crm.contactIdsWithTag(dataDir, t)) ids.add(id);
    matched = all.filter((c) => ids.has(c.id));
  }
  const counts = { matched: matched.length, sendable: 0, notOptedIn: 0, optedOut: 0, noPhone: 0, noCountryCode: 0, duplicate: 0, missingVars: 0 };
  const seen = new Set();
  const recipients = [];
  for (const c of matched) {
    if (c.wa_opt_in === 'out') { counts.optedOut += 1; continue; }
    if (c.wa_opt_in !== 'in') { counts.notOptedIn += 1; continue; }
    if (!c.phone) { counts.noPhone += 1; continue; }
    const phone = waNumber(c.phone);
    if (!phone) { counts.noCountryCode += 1; continue; }
    if (seen.has(phone)) { counts.duplicate += 1; continue; }
    seen.add(phone);
    const { params, missing } = paramsFor(c, varMap);
    if (missing) {
      counts.missingVars += 1;
      recipients.push({ contactId: c.id, phone, name: c.name || null, params, status: 'skipped', errorText: `No value for {{${missing}}}` });
      continue;
    }
    counts.sendable += 1;
    recipients.push({ contactId: c.id, phone, name: c.name || null, params });
  }
  return { recipients, counts };
}

module.exports = { SOURCES, waNumber, cleanVarMap, paramsFor, buildAudience };
