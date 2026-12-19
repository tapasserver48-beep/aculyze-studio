/**
 * Our own business list (plan: docs/plan-lead-engine.md, part A, stage 2b): one company-wide
 * record per business, growing with every search. The same business found again, by any
 * source or person, is joined into its record: matched by phone number, website, or name in
 * the same town. Every fact keeps its source page and date (inside `data.facts`).
 *
 * Postgres: table lf_businesses (data is JSONB, sent as JSON.stringify). Files (local
 * development): the docstore document lead-finder/businesses.json, at most 10,000 businesses.
 *
 * Business = { id, name, category, address, city, phone, email, website, lat, lon, rating,
 *   ratingCount, sources: [], kinds: [search keys], facts, readStatus, readAt, score, reasons,
 *   aiLine, createdAt, updatedAt }
 */
const crypto = require('crypto');
const path = require('path');
const pg = require('../db/pg');
const docstore = require('../db/docstore');
const { normPhone } = require('../customerInbox/crm');

const MAX_FILE_BUSINESSES = 10000;
const FIELDS = ['name', 'category', 'address', 'city', 'phone', 'email', 'website', 'lat', 'lon', 'rating', 'ratingCount'];
const FACT_FIELDS = ['facts', 'readStatus', 'readAt', 'score', 'reasons', 'aiLine', 'aiLineAt'];

const nameKey = (name) => String(name || '').toLowerCase()
  .replace(/&/g, ' and ')
  .replace(/\b(pvt|private|ltd|limited|llp|inc|co|company|the|m\/s)\b\.?/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ').trim();
const cityKey = (city) => nameKey(String(city || '').split(',')[0]);
const kindKey = (what) => nameKey(what).replace(/\b(shop|store|showroom)s?\b/g, (m) => m.replace(/s$/, '')).trim();
const phoneKey = (p) => { const n = normPhone(p); return n ? n.replace(/^\+?91/, '').slice(-10) : ''; };
const hostKey = (w) => { try { return new URL(w).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

let schemaReady = null;
async function ensureSchema() {
  if (!pg.enabled()) return;
  if (!schemaReady) {
    schemaReady = (async () => {
      await pg.query(`CREATE TABLE IF NOT EXISTS lf_businesses (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL DEFAULT '',
        city_key TEXT NOT NULL DEFAULT '',
        phone_key TEXT NOT NULL DEFAULT '',
        host TEXT NOT NULL DEFAULT '',
        kinds TEXT NOT NULL DEFAULT '',
        data JSONB NOT NULL,
        read_at BIGINT,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )`);
      await pg.query('CREATE INDEX IF NOT EXISTS lf_businesses_phone ON lf_businesses (phone_key)');
      await pg.query('CREATE INDEX IF NOT EXISTS lf_businesses_host ON lf_businesses (host)');
      await pg.query('CREATE INDEX IF NOT EXISTS lf_businesses_city ON lf_businesses (city_key, name_key)');
    })().catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

/* ---------- files (local development) ---------- */
const fileOf = (dataDir) => path.join(dataDir, 'lead-finder', 'businesses.json');
const readAll = (dataDir) => (docstore.readJson(dataDir, fileOf(dataDir), null) || {}).businesses || [];
const writeAll = (dataDir, list) => docstore.writeJson(dataDir, fileOf(dataDir), { businesses: list.slice(-MAX_FILE_BUSINESSES) });

const keysOf = (b) => ({ name: nameKey(b.name), city: cityKey(b.city), phone: phoneKey(b.phone), host: hostKey(b.website) });

/** Joins `found` into `b`: gaps filled, sources and kinds added, newer facts win. */
function join(b, found, kind, now) {
  for (const f of FIELDS) if ((b[f] == null || b[f] === '') && found[f] != null && found[f] !== '') b[f] = found[f];
  b.sources = [...new Set([...(b.sources || []), ...(found.sources || (found.source ? [found.source] : []))])].filter((s) => s !== 'index');
  if (found.registry && (!b.registry || !b.registry.cin)) b.registry = found.registry; // the government register (stage 2c)
  if (kind) b.kinds = [...new Set([...(b.kinds || []), kind])].slice(-20);
  if (found.readAt && (!b.readAt || found.readAt >= b.readAt)) for (const f of FACT_FIELDS) if (found[f] !== undefined) b[f] = found[f];
  if (found.aiLine && found.aiLineAt && (!b.aiLineAt || found.aiLineAt >= b.aiLineAt)) { b.aiLine = found.aiLine; b.aiLineAt = found.aiLineAt; }
  b.updatedAt = now;
  return b;
}

function fresh(found, kind, now) {
  const b = { id: `biz-${crypto.randomUUID().slice(0, 12)}`, sources: [], kinds: [], createdAt: now, updatedAt: now };
  for (const f of FIELDS) b[f] = found[f] == null ? (f === 'lat' || f === 'lon' || f === 'rating' || f === 'ratingCount' ? null : '') : found[f];
  return join(b, found, kind, now);
}

const fromRow = (r) => ({ ...(typeof r.data === 'string' ? JSON.parse(r.data) : r.data), id: r.id });

async function matchPg(k) {
  const clauses = [], params = [];
  if (k.phone) { params.push(k.phone); clauses.push(`phone_key = $${params.length}`); }
  if (k.host) { params.push(k.host); clauses.push(`host = $${params.length}`); }
  if (k.name && k.city) { params.push(k.name, k.city); clauses.push(`(name_key = $${params.length - 1} AND city_key = $${params.length})`); }
  if (!clauses.length) return null;
  const { rows } = await pg.query(`SELECT id, data FROM lf_businesses WHERE ${clauses.join(' OR ')} ORDER BY created_at LIMIT 1`, params);
  return rows[0] ? fromRow(rows[0]) : null;
}

async function savePg(b) {
  const k = keysOf(b);
  await pg.query(
    `INSERT INTO lf_businesses (id, name, name_key, city_key, phone_key, host, kinds, data, read_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (id) DO UPDATE SET name = $2, name_key = $3, city_key = $4, phone_key = $5, host = $6, kinds = $7, data = $8, read_at = $9, updated_at = $11`,
    [b.id, b.name, k.name, k.city, k.phone, k.host, `|${(b.kinds || []).join('|')}|`, JSON.stringify(b), b.readAt || null, b.createdAt, b.updatedAt],
  );
}

const sameBusiness = (b, k) => {
  const bk = keysOf(b);
  return (k.phone && bk.phone === k.phone) || (k.host && bk.host === k.host) || (k.name && k.city && bk.name === k.name && bk.city === k.city);
};

/**
 * Adds or joins many businesses found by one search. `kind` is the search's kind key
 * (kindKey(what)). Returns the saved records, in the same order as `found`.
 */
async function upsertMany(dataDir, found, { what = '', now = Date.now() } = {}) {
  const kind = what ? kindKey(what) : '';
  const out = [];
  if (pg.enabled()) {
    await ensureSchema();
    for (const f of found) {
      const k = keysOf(f);
      const hit = f.businessId ? await getOne(dataDir, f.businessId) : await matchPg(k);
      const b = hit ? join(hit, f, kind, now) : fresh(f, kind, now);
      await savePg(b);
      out.push(b);
    }
    return out;
  }
  const all = readAll(dataDir);
  for (const f of found) {
    const k = keysOf(f);
    const hit = (f.businessId && all.find((b) => b.id === f.businessId)) || all.find((b) => sameBusiness(b, k));
    if (hit) out.push(join(hit, f, kind, now));
    else { const b = fresh(f, kind, now); all.push(b); out.push(b); }
  }
  writeAll(dataDir, all);
  return out;
}

async function getOne(dataDir, id) {
  if (pg.enabled()) {
    await ensureSchema();
    const { rows } = await pg.query('SELECT id, data FROM lf_businesses WHERE id = $1', [id]);
    return rows[0] ? fromRow(rows[0]) : null;
  }
  return readAll(dataDir).find((b) => b.id === id) || null;
}

/**
 * Businesses we already know for a search: same town, and either found before for the same
 * kind of business, or with the kind's words in their name or category.
 */
async function findForSearch(dataDir, { what, where, limit = 300 }) {
  const city = cityKey(where);
  if (!city) return [];
  const kind = kindKey(what);
  const words = kind.split(' ').filter((w) => w.length >= 4).map((w) => w.replace(/s$/, ''));
  let list;
  if (pg.enabled()) {
    await ensureSchema();
    list = (await pg.query('SELECT id, data FROM lf_businesses WHERE city_key = $1 ORDER BY updated_at DESC LIMIT 3000', [city])).rows.map(fromRow);
  } else list = readAll(dataDir).filter((b) => cityKey(b.city) === city);
  return list.filter((b) => (b.kinds || []).includes(kind)
    || words.some((w) => nameKey(b.name).includes(w) || nameKey(b.category).includes(w))).slice(0, limit);
}

async function count(dataDir) {
  if (pg.enabled()) { await ensureSchema(); return Number((await pg.query('SELECT COUNT(*) AS n FROM lf_businesses')).rows[0].n); }
  return readAll(dataDir).length;
}

module.exports = { ensureSchema, upsertMany, getOne, findForSearch, count, nameKey, cityKey, kindKey, phoneKey, hostKey };
