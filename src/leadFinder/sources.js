/**
 * Lead finder (plan: docs/plan-lead-finder.md): where leads come from.
 *
 *   google  Google Places (Text Search). Only when GOOGLE_PLACES_KEY is set: phone, website and
 *           rating for most businesses. Off by default (owner's decision, 19 Dec 2026).
 *   osm     OpenStreetMap: Nominatim finds the area, Overpass lists the businesses in it. Free,
 *           allowed by its licence (credit "© OpenStreetMap contributors" on the page). Good
 *           for names and places, few phone numbers. The free servers are often busy, so
 *           several are tried in turn.
 *   web     The app's web search: company websites that the map does not know. Directories and
 *           social sites are skipped (their rules forbid copying, and they are not companies).
 *
 * Only the search words ("textile shops", "Coimbatore") are sent; never a person's details. The
 * map and Google answers are cached for 7 days. `fetchImpl` is passed in so tests never go out.
 */
const crypto = require('crypto');
const path = require('path');
const docstore = require('../db/docstore');

const UA = 'AculyzeStudio-LeadFinder/1.0 (+https://aculyze-studio.onrender.com)';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
// Free map servers, tried in order. Each must be its own machine and hold the whole world map
// (checked 19 Dec 2026: maps.mail.ru answers for India and the US; overpass.private.coffee is
// only another name for overpass.kumi.systems, so it is listed once, under its main name).
// A server holding part of the map would answer "nothing found", which looks like an empty market.
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const GOOGLE = 'https://places.googleapis.com/v1/places:searchText';
const CACHE_MS = 7 * 86400000;
const MAX_SPAN_DEG = 1.2; // about 130 km: a city or a district, not a state

/* ---------- cache (docstore, so it survives a deploy) ---------- */
function cacheFile(dataDir, key) {
  return path.join(dataDir, 'lead-finder', 'cache', `${crypto.createHash('sha1').update(key).digest('hex')}.json`);
}
function cached(dataDir, key, now) {
  const hit = docstore.readJson(dataDir, cacheFile(dataDir, key), null);
  return hit && now - hit.at < CACHE_MS ? hit.value : undefined;
}
function remember(dataDir, key, value, now) { docstore.writeJson(dataDir, cacheFile(dataDir, key), { at: now, value }); }

/* ---------- Nominatim asks for at most one request a second ---------- */
let nextNominatim = 0;
async function politeWait(now = Date.now()) {
  const wait = Math.max(0, nextNominatim - now);
  nextNominatim = Math.max(now, nextNominatim) + 1100;
  if (wait) await new Promise((r) => setTimeout(r, wait));
}

/** Finds the area to search in. Returns { name, south, north, west, east } or throws a plain message. */
async function findArea({ dataDir, where, area, fetchImpl, now = Date.now() }) {
  const q = [area, where].filter(Boolean).join(', ');
  const key = `nominatim:${q.toLowerCase()}`;
  let hit = cached(dataDir, key, now);
  if (hit === undefined) {
    await politeWait();
    const r = await fetchImpl(`${NOMINATIM}?format=jsonv2&limit=1&countrycodes=in&q=${encodeURIComponent(q)}`, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('The map service could not find places just now. Please try again in a minute.');
    const list = await r.json();
    hit = list && list[0] ? { name: list[0].display_name, box: list[0].boundingbox.map(Number) } : null;
    remember(dataDir, key, hit, now);
  }
  if (!hit) throw new Error(`"${q}" was not found on the map. Try a city or town name.`);
  const [south, north, west, east] = hit.box;
  if (north - south > MAX_SPAN_DEG || east - west > MAX_SPAN_DEG) throw new Error(`"${q}" is too big an area. Choose a city, a town or a part of a city.`);
  return { name: hit.name, south, north, west, east };
}

/* ---------- which map tags a search means ---------- */
const KINDS = [
  [/textile|fabric|saree|sari|cloth|garment|apparel|boutique|tailor|readymade/, ['["shop"~"^(fabric|clothes|textiles|boutique|tailor|sewing)$"]']],
  [/school|college|universit|institute|academy|coaching|tuition/, ['["amenity"~"^(school|college|university|kindergarten|training)$"]', '["office"="educational_institution"]']],
  [/clinic|hospital|doctor|dental|dentist|nursing|diagnostic|lab/, ['["amenity"~"^(clinic|doctors|hospital|dentist)$"]', '["healthcare"]']],
  [/pharma|chemist|medical shop|medical store|drug/, ['["amenity"="pharmacy"]', '["shop"="chemist"]']],
  [/restaurant|hotel|cafe|caf\u00e9|bakery|bakeries|catering|food|sweet/, ['["amenity"~"^(restaurant|cafe|fast_food)$"]', '["shop"~"^(bakery|confectionery|pastry)$"]', '["tourism"~"^(hotel|guest_house)$"]']],
  [/hardware|electrical|plumb|paint|sanitary|tiles|building material/, ['["shop"~"^(hardware|electrical|doityourself|paint|bathroom_furnishing|tiles|trade)$"]']],
  [/supermarket|grocery|groceries|provision|departmental|mart/, ['["shop"~"^(supermarket|convenience|general|department_store|grocery)$"]']],
  [/jewel/, ['["shop"="jewelry"]']],
  [/furniture|interior/, ['["shop"~"^(furniture|interior_decoration)$"]']],
  [/mobile|phone|electronic|computer|laptop/, ['["shop"~"^(mobile_phone|electronics|computer)$"]']],
  [/car|bike|auto|garage|showroom|tyre|two.wheeler/, ['["shop"~"^(car|motorcycle|car_repair|car_parts|tyres)$"]']],
  [/factory|factories|manufactur|industr|mill|works|plant/, ['["man_made"="works"]', '["industrial"]', '["craft"]']],
  [/office|company|companies|software|\bit\b|consult|agency|firm/, ['["office"~"^(company|it|consulting|advertising_agency|accountant|lawyer)$"]']],
  [/salon|beauty|spa|parlou?r/, ['["shop"~"^(hairdresser|beauty|cosmetics)$"]']],
  [/gym|fitness|yoga/, ['["leisure"="fitness_centre"]', '["sport"="yoga"]']],
  [/bank|finance|loan/, ['["amenity"="bank"]', '["office"="financial"]']],
  [/real estate|property|builder/, ['["office"="estate_agent"]']],
  [/printing|press|print/, ['["shop"~"^(copyshop|printing)$"]', '["craft"="printer"]']],
];
const STOP = new Set(['shop', 'shops', 'store', 'stores', 'and', 'the', 'for', 'with', 'near', 'best', 'top', 'company', 'companies', 'centre', 'center', 'services', 'service', 'dealers', 'dealer', 'wholesale', 'retail']);

/** Overpass filters for a search, by kind and by name words. */
function filtersFor(what) {
  const w = String(what || '').toLowerCase();
  const out = [];
  for (const [re, f] of KINDS) if (re.test(w)) out.push(...f.map((x) => `${x}["name"]`));
  const words = w.split(/[^a-z0-9]+/).filter((x) => x.length >= 4 && !STOP.has(x)).map((x) => x.replace(/(ies)$/, 'y').replace(/s$/, '')).slice(0, 3);
  for (const word of words) for (const kind of ['shop', 'office', 'craft', 'amenity', 'industrial']) out.push(`["name"~"${word.replace(/[^a-z0-9]/g, '')}",i]["${kind}"]`);
  return [...new Set(out)];
}

async function overpass({ dataDir, box, filters, fetchImpl, now = Date.now(), servers = OVERPASS }) {
  const b = `${box.south},${box.west},${box.north},${box.east}`;
  const q = `[out:json][timeout:25];(${filters.map((f) => `nwr${f}(${b});`).join('')});out center tags 300;`;
  const key = `overpass:${q}`;
  const hit = cached(dataDir, key, now);
  if (hit !== undefined) return hit;
  let last = 'no map server answered';
  for (const url of servers) {
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(35000) });
      const text = await r.text();
      if (!r.ok) { last = `${r.status}`; continue; }
      const json = JSON.parse(text);
      if (!Array.isArray(json.elements)) { last = 'unexpected answer'; continue; }
      remember(dataDir, key, json.elements, now);
      return json.elements;
    } catch (err) { last = err.name === 'TimeoutError' ? 'timed out' : 'unreadable answer'; }
  }
  const e = new Error(`The free map servers are busy (${last}). Try again in a few minutes.`);
  e.busy = true;
  throw e;
}

const first = (v) => String(v || '').split(';')[0].trim();
function websiteOf(v) {
  let s = first(v);
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href.replace(/\/$/, '') : ''; } catch { return ''; }
}
function osmLead(el, cityName) {
  const t = el.tags || {};
  const name = t.name || t['name:en'];
  if (!name) return null;
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  const address = t['addr:full'] || [street, t['addr:suburb'] || t['addr:neighbourhood'], t['addr:city'], t['addr:postcode']].filter(Boolean).join(', ');
  return {
    name: String(name).slice(0, 160),
    category: String(t.shop || t.amenity || t.office || t.craft || t.healthcare || t.tourism || t.industrial || t.man_made || '').replace(/_/g, ' ').slice(0, 60),
    address: address.slice(0, 240),
    city: String(t['addr:city'] || cityName || '').slice(0, 80),
    phone: first(t.phone || t['contact:phone'] || t['contact:mobile'] || t.mobile).slice(0, 40),
    email: first(t.email || t['contact:email']).slice(0, 120),
    website: websiteOf(t.website || t['contact:website'] || t.url),
    rating: null, ratingCount: null,
    lat: el.lat != null ? el.lat : el.center && el.center.lat,
    lon: el.lon != null ? el.lon : el.center && el.center.lon,
    source: 'osm', sourceRef: `${el.type}/${el.id}`,
  };
}

async function fromOsm({ dataDir, what, where, area, fetchImpl, now }) {
  const box = await findArea({ dataDir, where, area, fetchImpl, now });
  const filters = filtersFor(what);
  if (!filters.length) return { area: box, leads: [] };
  const els = await overpass({ dataDir, box, filters, fetchImpl, now });
  return { area: box, leads: els.map((e) => osmLead(e, where)).filter(Boolean) };
}

/* ---------- Google Places (only with a key) ---------- */
async function fromGoogle({ dataDir, what, where, area, note, key, fetchImpl, now = Date.now() }) {
  const textQuery = `${what}${note ? ` ${note}` : ''} in ${[area, where].filter(Boolean).join(', ')}`;
  const ck = `google:${textQuery.toLowerCase()}`;
  let places = cached(dataDir, ck, now);
  if (places === undefined) {
    const r = await fetchImpl(GOOGLE, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.location',
      },
      body: JSON.stringify({ textQuery, pageSize: 20, regionCode: 'IN', languageCode: 'en' }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      const e = new Error(r.status === 403 || r.status === 401 ? 'Google Places refused the key. Check GOOGLE_PLACES_KEY and that the Places API (New) is enabled.' : `Google Places did not answer (${r.status}).`);
      e.google = true;
      throw e;
    }
    places = (await r.json()).places || [];
    remember(dataDir, ck, places, now);
  }
  return places.map((p) => ({
    name: String((p.displayName && p.displayName.text) || '').slice(0, 160),
    category: String((p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || '').slice(0, 60),
    address: String(p.formattedAddress || '').slice(0, 240),
    city: where,
    phone: String(p.nationalPhoneNumber || p.internationalPhoneNumber || '').slice(0, 40),
    email: '',
    website: websiteOf(p.websiteUri),
    rating: typeof p.rating === 'number' ? p.rating : null,
    ratingCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : null,
    lat: p.location && p.location.latitude, lon: p.location && p.location.longitude,
    source: 'google', sourceRef: String(p.id || ''),
  })).filter((l) => l.name);
}

/* ---------- web search ---------- */
const SKIP_HOSTS = /(^|\.)(justdial|indiamart|tradeindia|sulekha|exportersindia|yellowpages|asklaila|grotal|getdistributors|google|facebook|instagram|linkedin|twitter|x|youtube|wikipedia|wikimapia|quora|reddit|yelp|tripadvisor|zomato|swiggy|practo|amazon|flipkart|olx|quikr|magicbricks|99acres|naukri|indeed|glassdoor|crunchbase|zaubacorp|tofler|falconebiz|blogspot|wordpress|medium|pinterest|threads|whatsapp|telegram|apple|bing|duckduckgo|mapquest|waze|openstreetmap|nearbuy|dial4trade|connect2india|india\.gov|gov|nic)\.[a-z.]+$/i;
const LISTING = /\b(top|best|list of|near me|\d+\s+(best|top)|directory|reviews? of|wholesalers in|manufacturers in|suppliers in|dealers in)\b/i;

function webLead(result, where) {
  let host;
  try { host = new URL(result.url).hostname.replace(/^www\./, ''); } catch { return null; }
  if (SKIP_HOSTS.test(host)) return null;
  const title = String(result.title || '').trim();
  if (!title || LISTING.test(title)) return null;
  const name = title.split(/\s+[|\u2013\u2014-]\s+|\s*:\s+/)[0].trim().slice(0, 120);
  if (name.length < 3 || PAGE_TITLE.test(name)) return null;
  return {
    name, category: '', address: '', city: where, phone: '', email: '',
    website: `https://${host}`, rating: null, ratingCount: null, lat: null, lon: null,
    source: 'web', sourceRef: String(result.url).slice(0, 300),
  };
}

const PAGE_TITLE = /^(home|home page|welcome|index|contact|contact us|about|about us|untitled|page not found|404)$/i;
const stem = (w) => w.toLowerCase().replace(/(ies)$/, 'y').replace(/(es|s)$/, '');

/** A web result counts only if it is about this search: the town, or a word of the kind, is in it. */
function relevant(result, { what, where, area }) {
  const text = `${result.title || ''} ${result.snippet || ''} ${result.url || ''}`.toLowerCase();
  const places = [where, area].join(' ').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4);
  const kinds = String(what).toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !STOP.has(w)).map(stem).filter((w) => w.length >= 4);
  return places.some((p) => text.includes(p)) || kinds.some((k) => text.includes(k));
}

async function fromWeb({ searchProvider, what, where, area, note }) {
  if (!searchProvider) return [];
  const place = [area, where].filter(Boolean).join(' ');
  const queries = [`${what} ${note || ''} in ${place} official website`.replace(/\s+/g, ' '), `${what} ${place} contact`];
  const out = [];
  for (const q of queries) {
    try { out.push(...(await searchProvider.search(q, { count: 10 }))); } catch { /* one query failing is fine */ }
  }
  return out.filter((r) => relevant(r, { what, where, area })).map((r) => webLead(r, where)).filter(Boolean);
}

module.exports = { relevant, SKIP_HOSTS, findArea, filtersFor, overpass, fromOsm, fromGoogle, fromWeb, osmLead, webLead, websiteOf, OVERPASS, UA };
