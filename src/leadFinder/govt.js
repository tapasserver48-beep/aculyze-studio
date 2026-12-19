/**
 * Lead finder source "govt" (plan: docs/plan-lead-engine.md, stage 2c): the Government of India's
 * company register, "Registrars of Companies (RoC)-wise Company Master Data" on data.gov.in
 * (Open Government Data licence, India). About 37 lakh companies with CIN, registered office
 * address, type of work, capital and status. No phone numbers or emails: the browsing agent looks
 * for each company's website and phone afterwards.
 *
 * Only on when DATA_GOV_IN_KEY is set (a free key from data.gov.in). Only the search words go out
 * (state, type of work); never a person's details. The API cannot search inside an address, so
 * we ask for active companies of that state and type of work, newest first, and keep the ones
 * whose registered address names the town. Answers are cached for 7 days.
 */
const crypto = require('crypto');
const path = require('path');
const docstore = require('../db/docstore');

const API = 'https://api.data.gov.in/resource/4dbe5667-7b6b-41d7-82af-211562424d9a';
const CACHE_MS = 7 * 86400000;
const PAGE = 500;
const MAX_PAGES = 4;
const MAX_KEEP = 60;

// Type of work as the register writes it (checked 19 Dec 2026), and the words that mean it.
const CLASSES = [
  ['Manufacturing (Textiles)', /textile|garment|cloth|apparel|saree|sari|fabric|yarn|spinning|hosiery|knit|weav|loom|dyeing|silk|cotton|fashion|tailor/],
  ['Manufacturing (Food stuffs)', /food|bakery|bakeries|sweet|rice mill|oil mill|spice|dairy|masala|snack|flour|beverage|biscuit/],
  ['Manufacturing (Machinery and Equipments)', /machine|engineering|pump|motor|equipment|electrical|electronic|auto parts|automobile|foundry|tool|compressor|valve/],
  ['Manufacturing (Metals and Chemicals, and products thereof)', /chemical|metal|steel|iron|plastic|pharma|paint|fertili|polymer|rubber|aluminium|cement|glass/],
  ['Manufacturing (Paper and Paper products, Publishing, printingand reproduction of recorded media)', /paper|printing|printer|publish|packag|carton/],
  ['Manufacturing (Leather and products thereof)', /leather|shoe|footwear|tannery/],
  ['Manufacturing (Wood Products)', /wood|furniture|timber|plywood/],
  ['Construction', /construction|builder|contractor|civil|interior/],
  ['Real Estate and Renting', /real estate|property|properties|realty|rental/],
  ['Transport, storage and Communications', /transport|logistic|courier|travel|\btours?\b|cargo|shipping|warehouse|telecom/],
  ['Agriculture and Allied Activities', /farm|agri|poultry|seed|plantation|tea estate|fisher|organic/],
  ['Community, personal and Social Services', /hospital|clinic|school|college|education|academy|hotel|restaurant|salon|\bspa\b|\bgym|fitness|health|diagnostic|\blabs?\b/],
  ['Finance', /finance|nbfc|investment|chit|loan|fintech/],
  ['Insurance', /insurance/],
  ['Mining and Quarrying', /mining|quarry|granite|mineral/],
  ['Electricity, Gas and Water companies', /power|solar|energy|electricity|gas agency|water supply/],
  ['Business Services', /software|it company|it services|consult|marketing|advertis|agency|staffing|recruit|accountant|accounting|digital|\btech/],
  ['Trading', /trad|wholesale|distributor|dealer|shop|store|retail|supermarket|showroom|export|import/],
];

// State names as the register writes them (older spellings, "&" for "and").
const STATES = {
  'andhra pradesh': 'andhra pradesh', 'arunachal pradesh': 'arunachal pradesh', assam: 'assam', bihar: 'bihar',
  chhattisgarh: 'chattisgarh', chattisgarh: 'chattisgarh', goa: 'goa', gujarat: 'gujarat', haryana: 'haryana',
  'himachal pradesh': 'himachal pradesh', jharkhand: 'jharkhand', karnataka: 'karnataka', kerala: 'kerala',
  'madhya pradesh': 'madhya pradesh', maharashtra: 'maharashtra', manipur: 'manipur', meghalaya: 'meghalaya',
  mizoram: 'mizoram', nagaland: 'nagaland', odisha: 'orissa', orissa: 'orissa', punjab: 'punjab',
  rajasthan: 'rajasthan', sikkim: 'sikkim', 'tamil nadu': 'tamil nadu', telangana: 'telangana', tripura: 'tripura',
  'uttar pradesh': 'uttar pradesh', uttarakhand: 'uttarakhand', uttaranchal: 'uttarakhand', 'west bengal': 'west bengal',
  delhi: 'delhi', 'national capital territory of delhi': 'delhi', chandigarh: 'chandigarh',
  'jammu and kashmir': 'jammu & kashmir', 'jammu & kashmir': 'jammu & kashmir', ladakh: 'jammu & kashmir',
  puducherry: 'pondicherry', pondicherry: 'pondicherry',
  'dadra and nagar haveli and daman and diu': 'dadra & nagar haveli',
  'andaman and nicobar islands': 'andaman & nicobar islands', lakshadweep: 'lakshadweep',
};

// Towns with two names: either may be in the address.
const TOWN_NAMES = [
  ['tiruppur', 'tirupur'], ['bengaluru', 'bangalore'], ['chennai', 'madras'], ['mumbai', 'bombay'],
  ['kolkata', 'calcutta'], ['gurugram', 'gurgaon'], ['tiruchirappalli', 'trichy', 'tiruchirapalli'],
  ['kochi', 'cochin', 'ernakulam'], ['mysuru', 'mysore'], ['puducherry', 'pondicherry'],
  ['visakhapatnam', 'vizag'], ['vadodara', 'baroda'], ['thiruvananthapuram', 'trivandrum'],
  ['mangaluru', 'mangalore'], ['belagavi', 'belgaum'], ['kozhikode', 'calicut'], ['thoothukudi', 'tuticorin'],
  ['prayagraj', 'allahabad'], ['varanasi', 'banaras'], ['pune', 'poona'],
];

/** The register's type of work for "textile shops", or '' when none fits. */
function classFor(what) {
  const w = ` ${String(what || '').toLowerCase()} `;
  const hit = CLASSES.find(([, re]) => re.test(w));
  return hit ? hit[0] : '';
}

/** The register's state name, from what was typed ("Coimbatore, Tamil Nadu") or the map's place name. */
function stateFor(...texts) {
  for (const t of texts) {
    const parts = String(t || '').toLowerCase().split(',').map((s) => s.trim()).reverse();
    for (const p of parts) if (STATES[p]) return STATES[p];
  }
  return '';
}

/** The town and its other names, as lowercase words to look for in an address. */
function townWords(where, area) {
  const out = new Set();
  for (const t of [String(where || '').split(',')[0], area]) {
    const w = String(t || '').toLowerCase().trim();
    if (w.length < 3) continue;
    out.add(w);
    for (const names of TOWN_NAMES) if (names.includes(w)) names.forEach((n) => out.add(n));
  }
  return [...out];
}

function inTown(address, words) {
  const a = ` ${String(address || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  return words.some((w) => a.includes(` ${w.replace(/[^a-z0-9]+/g, ' ').trim()} `));
}

/** "SRI MURUGAN TEXTILES PRIVATE LIMITED" → "Sri Murugan Textiles Private Limited". */
function niceName(s) {
  return String(s || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\(Opc\)/g, '(OPC)').replace(/\bLlp\b/g, 'LLP').replace(/\s+/g, ' ').trim().slice(0, 160);
}

const money = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

function govtLead(r, town) {
  const name = niceName(r.CompanyName);
  const address = String(r.Registered_Office_Address || '').replace(/-India$/i, '').replace(/(\s*,)+\s*/g, ', ').replace(/\s+/g, ' ').trim();
  if (!name || !address || address === 'NA') return null;
  return {
    name, category: String(r.CompanyIndustrialClassification || '').replace(/^Manufacturing \((.+)\)$/, '$1 maker').slice(0, 60),
    address: address.slice(0, 240), city: town, phone: '', email: '', website: '',
    rating: null, ratingCount: null, lat: null, lon: null,
    source: 'govt', sourceRef: String(r.CIN || '').slice(0, 30),
    registry: {
      cin: String(r.CIN || '').slice(0, 30),
      since: /^\d{4}-\d{2}-\d{2}$/.test(r.CompanyRegistrationdate_date) ? r.CompanyRegistrationdate_date : '',
      paidUp: money(r.PaidupCapital), authorised: money(r.AuthorizedCapital),
      kind: String(r.CompanyIndustrialClassification || '').slice(0, 120),
      roc: String(r.CompanyROCcode || '').slice(0, 40),
      type: String(r.CompanyClass || '').slice(0, 20),
    },
  };
}

function cacheFile(dataDir, key) {
  return path.join(dataDir, 'lead-finder', 'cache', `${crypto.createHash('sha1').update(key).digest('hex')}.json`);
}

/**
 * Registered, active companies of this type in this town. Returns { leads, note }.
 * `areaName` is the map's full place name ("Coimbatore, …, Tamil Nadu, India"), if known.
 */
async function fromGovt({ dataDir, what, where, area, areaName = '', key, fetchImpl, now = Date.now() }) {
  const kind = classFor(what);
  const state = stateFor(where, areaName);
  if (!kind) return { leads: [], note: '' };
  if (!state) return { leads: [], note: 'The government company list needs the state: try "Town, State".' };
  const town = String(where).split(',')[0].trim();
  const words = townWords(where, area);
  const ck = `govt:${state}|${kind}|${words.join('/')}`;
  const hit = docstore.readJson(dataDir, cacheFile(dataDir, ck), null);
  if (hit && now - hit.at < CACHE_MS) return { leads: hit.value, note: '' };

  const keep = [];
  const seen = new Set();
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && page * PAGE < total && keep.length < MAX_KEEP; page++) {
    const q = `api-key=${encodeURIComponent(key)}&format=json&limit=${PAGE}&offset=${page * PAGE}`
      + `&filters[CompanyStateCode]=${encodeURIComponent(state)}&filters[CompanyStatus]=Active`
      + `&filters[CompanyIndustrialClassification]=${encodeURIComponent(kind)}&sort[CompanyRegistrationdate_date]=desc`;
    let r;
    try { r = await fetchImpl(`${API}?${q}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) }); }
    catch { if (page === 0) return { leads: [], note: 'The government company list did not answer this time.' }; break; }
    if (r.status === 429) { if (page === 0) return { leads: [], note: 'The government company list is busy. Try again in a few minutes.' }; break; }
    if (r.status === 401 || r.status === 403) return { leads: [], note: 'data.gov.in refused the key. Check DATA_GOV_IN_KEY.' };
    if (!r.ok) { if (page === 0) return { leads: [], note: `The government company list did not answer (${r.status}).` }; break; }
    const body = await r.json();
    total = Number(body.total) || 0;
    const records = body.records || [];
    for (const rec of records) {
      if (seen.has(rec.CIN) || !inTown(rec.Registered_Office_Address, words)) continue;
      const lead = govtLead(rec, town);
      if (lead) { seen.add(rec.CIN); keep.push(lead); }
      if (keep.length >= MAX_KEEP) break;
    }
    if (records.length < PAGE) break; // the last page (the free sample key gives only 10)
  }
  docstore.writeJson(dataDir, cacheFile(dataDir, ck), { at: now, value: keep });
  return { leads: keep, note: '' };
}

module.exports = { fromGovt, classFor, stateFor, townWords, inTown, niceName, govtLead, API };
