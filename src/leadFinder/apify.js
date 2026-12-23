/**
 * Lead finder source "apify" (plan: docs/plan-lead-sources.md, stage 1): local businesses from
 * Google Maps through Apify's "compass/crawler-google-places" actor, on Apify's FREE plan
 * ($5 of usage a month, no card needed). It gives what the free sources miss — in the coverage
 * test of 23 Dec 2026: 85% of places had a phone number (the free map gives 3 to 7%), 62% a
 * website, and 68% a star rating with review count.
 *
 * Only on when APIFY_TOKEN is set (the owner's free Apify account, the key lives on Render like
 * GOOGLE_PLACES_KEY). The month's place count is kept in lead-finder/apify-usage.json; past the
 * cap the source is skipped until next month, so the free allowance can never turn into a bill
 * (Apify also hard-caps each run at the free $5). Any failure is a short note: the other sources
 * still run — one broken source never fails a whole search.
 *
 * Pricing checked 23 Dec 2026: $0.004 a place on the free plan (no add-ons), so the free $5 is
 * about 1,136 places with compute; the cap below keeps a margin.
 */
const path = require('path');
const docstore = require('../db/docstore');

const ACTOR = 'compass~crawler-google-places';
const API = 'https://api.apify.com/v2';
const MAX_PLACES = 25; // one search's worth (our own result cap is 25 too)
const MONTHLY_PLACES = 1000; // under the ~1,136 the free $5 covers, with margin
const PRICE_PER_PLACE = 0.004; // free-plan tier, no add-ons
const POLL_MS = 4000;
const RUN_TIMEOUT_MS = 160000; // 25 places take about 40 to 60 seconds
const DONE = ['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'];

/** The month in Asia/Kolkata, "YYYY-MM". */
function monthKey(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: process.env.APP_TIMEZONE || 'Asia/Kolkata', year: 'numeric', month: '2-digit' })
    .format(new Date(now));
}

const usageFile = (dataDir) => path.join(dataDir, 'lead-finder', 'apify-usage.json');

/** This month's Apify usage: { month, results, cap, capReached }. */
function usage(dataDir, now = Date.now()) {
  const month = monthKey(now);
  const u = docstore.readJson(dataDir, usageFile(dataDir), null);
  const results = u && u.month === month ? Number(u.results) || 0 : 0;
  return { month, results, cap: MONTHLY_PLACES, capReached: results >= MONTHLY_PLACES };
}

/** Add `n` places to this month's count (a new month starts at 0). */
function addUsage(dataDir, n, now = Date.now()) {
  const month = monthKey(now);
  const u = docstore.readJson(dataDir, usageFile(dataDir), null);
  const results = (u && u.month === month ? Number(u.results) || 0 : 0) + n;
  docstore.writeJson(dataDir, usageFile(dataDir), { month, results });
  return { month, results, cap: MONTHLY_PLACES, capReached: results >= MONTHLY_PLACES };
}

const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

/** One Google Maps place as a lead, in the same shape as the other sources. */
function apifyLead(r, town) {
  const name = clean(r.title, 160);
  if (!name || r.permanentlyClosed) return null;
  const cats = Array.isArray(r.categories) ? r.categories : [];
  const address = clean(r.address, 240)
    || [r.street, r.city, r.state, r.postalCode].filter(Boolean).join(', ');
  const score = typeof r.totalScore === 'number' ? r.totalScore : null;
  const reviews = Number.isFinite(r.reviewsCount) ? r.reviewsCount : null;
  return {
    name,
    category: clean(cats[0] || r.categoryName, 60),
    address: address.slice(0, 240),
    city: town,
    phone: clean(r.phone || r.phoneUnformatted, 40),
    email: '',
    website: clean(r.website, 300),
    rating: score,
    ratingCount: reviews,
    lat: r.location && typeof r.location.lat === 'number' ? r.location.lat : null,
    lon: r.location && typeof r.location.lng === 'number' ? r.location.lng : null,
    source: 'apify',
    sourceRef: clean(r.placeId, 60),
  };
}

/**
 * Google Maps businesses for "what in where" through Apify. Returns { leads, note }.
 * Skipped silently when the month's free allowance is used up; a refused token, a failed run or
 * a slow run is a note, never a thrown error.
 */
async function fromApify({
  dataDir, what, where, area = '', token, fetchImpl = fetch, now = Date.now(),
  timeoutMs = RUN_TIMEOUT_MS, pollMs = POLL_MS,
}) {
  if (!token) return { leads: [], note: '' };
  if (usage(dataDir, now).capReached) return { leads: [], note: '' };

  const query = `${what} in ${where}${area ? `, ${area}` : ''}`;
  const auth = `token=${encodeURIComponent(token)}`;
  let run;
  try {
    const r = await fetchImpl(`${API}/acts/${ACTOR}/runs?${auth}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        searchStringsArray: [query],
        maxCrawledPlacesPerSearch: MAX_PLACES,
        language: 'en',
        maxImagesPerPlace: 0, // no image add-on: only places, phone, rating
        maxReviewsPerPlace: 0, // the rating summary comes with the place for free
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (r.status === 401 || r.status === 403) return { leads: [], note: 'Apify refused the token. Check APIFY_TOKEN.' };
    if (!r.ok) return { leads: [], note: 'Apify did not answer this time.' };
    run = (await r.json()).data;
  } catch { return { leads: [], note: 'Apify did not answer this time.' }; }

  const t0 = Date.now();
  while (run && !DONE.includes(run.status) && Date.now() - t0 < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    try {
      const r = await fetchImpl(`${API}/actor-runs/${run.id}?${auth}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) break;
      run = (await r.json()).data;
    } catch { break; }
  }
  if (!run || run.status !== 'SUCCEEDED') {
    // Stop a still-running run so it cannot keep spending the free allowance.
    if (run && !['FAILED', 'TIMED-OUT', 'ABORTED'].includes(run.status)) {
      try { await fetchImpl(`${API}/actor-runs/${run.id}/abort?${auth}`, { method: 'POST', signal: AbortSignal.timeout(15000) }); } catch { /* it stops by itself */ }
    }
    return { leads: [], note: 'Apify could not finish this search this time.' };
  }

  let items;
  try {
    const r = await fetchImpl(`${API}/datasets/${run.defaultDatasetId}/items?${auth}&clean=true&format=json&limit=${MAX_PLACES}`, {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) return { leads: [], note: 'Apify results could not be read this time.' };
    items = await r.json();
  } catch { return { leads: [], note: 'Apify results could not be read this time.' }; }

  const town = String(where).split(',')[0].trim();
  const leads = (Array.isArray(items) ? items : []).map((r) => apifyLead(r, town)).filter(Boolean);
  if (leads.length) addUsage(dataDir, leads.length, now);
  return { leads, note: '' };
}

module.exports = { fromApify, usage, addUsage, apifyLead, monthKey, ACTOR, API, MAX_PLACES, MONTHLY_PLACES, PRICE_PER_PLACE };
