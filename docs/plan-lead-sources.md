# Spec: Lead finder sources upgrade (Apify first, free)

Status: **approved by the owner** on 23 Dec 2026 ("okay" — including option C: each Apify
actor is its own switch, default off, the manager turns on only what is allowed).
Interview 23 Dec 2026.
Phase / stage: Sales, a new stage on top of [plan-lead-engine.md](plan-lead-engine.md)
(stages 1, 2a, 2b, 2c, 3a, 3b are live). This spec does not change those.

Copy of the template: [spec-template.md](spec-template.md).

## Why

The free sources find businesses but **few phone numbers (3 to 7%), no ratings and no reviews**
(coverage test, 19 Dec, in [plan-lead-finder.md](plan-lead-finder.md)). The owner wants a
"proper" source like **Apify** or **Apollo** to fix this, and wants **decision-maker email and
direct phone** — but with **no budget** ("we need a free one").

## Who uses it

| Role | What they need |
|---|---|
| Employee | The same search as today, but leads arrive with phone, website and rating |
| Manager | The same, plus know how much of the free allowance is used this month |
| Admin / Founder | Turn the source on/off (by setting one key on Render), see usage and cost |

## What it does

1. **One more source in the same search.** You type *what* and *where* exactly as today. Along
   with OpenStreetMap, web search and the government register, the app now also asks **Apify**
   for the same kind of businesses in that area. Results merge into the same list — same
   business from two sources stays **one lead**, with both sources kept.
2. **Apify runs on its free plan.** Free = **$0 a month with $5 of usage included every month**
   (no credit card). When the $5 runs out the Apify account pauses by itself until the next
   month — so **it can never surprise the owner with a bill**. The app shows a line under the
   search: *"Apify: 1,240 of ~5,000 free results used this month"*.
3. **What Apify adds:** shop name, **phone number**, address, website, **star rating and review
   count**, opening hours, map position — exactly the columns that are empty today.
4. **Switch on/off with one key:** `APIFY_TOKEN` on Render, like `GOOGLE_PLACES_KEY` and
   `DATA_GOV_IN_KEY`. With no key, nothing changes and nothing is called.
5. **Decision-maker email and direct phone (stage 2, after the gate below):** the owner's top
   wish. Two free paths, decided at the gate: strengthen our own website reader (already finds
   the owner's name from the company's own site), and **Apollo's free plan** (limited free
   credits; its API on the free plan must be checked at signup).

## What it does NOT do

- **No money is spent.** Only the free plan is used. No credit card is added to Apify. No
  pay-as-you-go. If the free allowance ends, the source simply sleeps until next month.
- **No LinkedIn, Justdial or IndiaMART scraping** — unchanged rule from
  [plan-lead-engine.md](plan-lead-engine.md).
- **No new search box, no separate "paid search".** Same search, one more source (owner's
  answer, 23 Dec).
- No automatic emails or WhatsApp to leads. A person still taps every message.
- No personal (non-company) data: decision-maker details come from the company's own website
  or from a licensed B2B database (Apollo), never from social-media scraping.
- Nothing is stored in plain files under `data/` (Render wipes the disk).

## Decisions from the owner

| Question | Answer | Date |
|---|---|---|
| What's missing most? | **Decision-maker email + direct phone** | 23 Dec 2026 |
| First source to build? | **Apify (Google Maps actors)** | 23 Dec 2026 |
| Budget? | **Free only** ("we need a free one") | 23 Dec 2026 |
| Where does it show? | **Same search, one more source** | 23 Dec 2026 |
| Google Maps rule (open point 1)? | **Option C approved by the manager** — each Apify actor its own switch, default off | 24 Dec 2026 |
| Stage 2 path (the gate)? | **Website reader first** — strengthen our own reader for owner name/email; Apollo after | 24 Dec 2026 |
| `APIFY_TOKEN` on Render? | **Set by the owner** | 24 Dec 2026 |
| Apollo account? | **Skip for now** — no Apollo account yet; the API path stays documented below for later | 24 Dec 2026 |
| Apollo scope (when it is enabled later)? | **Only when the website gave no email** — save the free credits | 24 Dec 2026 |
| "Find in Apollo" button on the card? | **Yes** — opens Apollo's own search in the employee's browser, like "Find on LinkedIn" | 24 Dec 2026 |

## Facts checked on 23 Dec 2026 (pricing pages)

| Service | Free | Paid | Note |
|---|---|---|---|
| **Apify** | **$0/month, $5 usage included**, full Store access, API; pauses when out; no card needed | Starter $19/mo (includes $19 usage), then pay-as-you-go | Google Maps actors charge per result (Store actors are typically ~$1 to $4 per 1,000 results); exact price of the chosen actor is checked in the coverage test |
| **Apollo** | Free plan exists and stays free (credits are limited, exact number **to confirm at signup**) | Basic and up, per seat; **API access is listed for higher/custom plans** — whether the free plan allows API calls must be checked at signup | Apollo's terms: the data is for **our own internal selling**, not for showing to our customers or reselling (that needs a partner agreement). Our use = the sales team calling, is internal use |
| **Google Places** (already built) | Google's monthly free credit covers a small volume | Then per call | The legal way to get Maps ratings; already switches on with `GOOGLE_PLACES_KEY` |

## ⚠ One rule conflict the manager must decide

[plan-lead-engine.md](plan-lead-engine.md) says: *"Google Maps data comes only through Google
Places; its web pages are never scraped."* **Apify's Google Maps actors read Google Maps pages.**
Three options:

| Option | What it means |
|---|---|
| **A. Allow the Apify Google Maps actor** | Owner's request as given. Apify's servers do the reading. Widely used, but it is still against Google's page terms — a risk to name openly, low for a small team, but it is the manager's call |
| **B. Keep the rule: Google Places only for Maps data** | Legal and clean. Google's free monthly credit covers a modest volume; Apify is then used only for actors that read sites which allow it |
| **C. Both, with a switch** | Apify Google Maps actor off by default; an admin can turn it on if the manager says yes |

**Proposed: C** — build the source so each actor is its own switch, default off, and the
manager turns on only what is allowed. Nothing is decided here for the manager.

## Data

- **No new tables.** Apify results become normal leads: merged into the existing per-person
  lists and the `lf_businesses` index by the same name/phone/website matching as the other
  sources, with `source: 'apify'` and `sourceRef` (actor + place id) on each fact.
- New fields on a lead come from the actor: `rating`, `ratingCount`, `openingHours` (already
  in the lead shape from stage 1), plus `sourceRef` for the actor run.
- **Usage:** its own file through the docstore, `lead-finder/apify-usage.json`:
  `{ month: 'YYYY-MM', results: 0 }` (amended 23 Dec: the existing `usage.json` is fully
  rewritten by `countSearch`, so a key added there would be lost). Reset on month change
  (APP_TIMEZONE, Asia/Kolkata). The displayed cost is `results × $0.004` (the free-plan price
  checked 23 Dec).
- **Key:** `APIFY_TOKEN` — an environment variable on Render only (dashboard, like
  `DATABASE_URL`). Never printed, never committed.
- JSONB values go as `JSON.stringify(...)`; updates use a whitelist of columns.

## API

| Method and path | Who may call it | What it returns or refuses |
|---|---|---|
| `POST /api/leads/search` (unchanged) | As today | Now also includes Apify results when the key is set |
| `GET /api/leads/settings` (extended) | Everyone (as today) | Adds `sources: { osm, web, govt, apify, googlePlaces }` (on/off by key) and `apifyUsage: { month, results, estimatedCost, capReached }` |
| `PUT /api/leads/settings` (unchanged) | Admins and founders | Still only the "what we sell" note and daily limit. **Sources are turned on/off by keys on Render, not from the page** |

No other new endpoints. A failed or out-of-budget Apify run must never fail the whole search:
the other sources still return.

## Screens

- **Lead finder page, unchanged search row.** Under it, one small line: which sources are on
  and the Apify usage this month (admins and founders see the numbers; everyone sees
  "Apify on/off").
- **Lead card:** a source chip (`Map`, `Web`, `Government`, `Apify`, `Google`) and the rating
  with review count when the Apify/Google source supplied it — "★ 4.3 (128 reviews)".
- Phone and dark mode, Aurora theme, text 12 px or larger. `public/` changes → bump `?v=` in
  `public/index.html` and the cache name in `public/sw.js`.
- Credit line where the data shows: "Business data: Apify" next to the existing
  "© OpenStreetMap contributors".

## Permissions

- The server checks `requirePage('leads')` as today; the Apify key is read only on the server.
- Lead visibility unchanged: own / direct team / everyone (as Tasks).
- The daily search limit per person is unchanged and is checked before any source runs.
- The Apify usage cap is enforced **on the server**: past the monthly cap the source is
  skipped silently for that search.

## Acceptance checks (tests first: `test/lead-finder-apify.test.js`)

- [ ] Given `APIFY_TOKEN` is set and a fake Apify answers, a search returns its businesses with
      phone, rating and rating count, merged with the OpenStreetMap results (one lead, both
      sources)
- [ ] Given no `APIFY_TOKEN`, no Apify request is made and the search works as today
- [ ] Given the monthly usage cap is reached (fake clock), Apify is skipped and the other
      sources still return
- [ ] Given the Apify run fails or times out, the search still returns the other sources' leads
      (no whole-search failure)
- [ ] Every Apify lead shows `source: 'apify'` and keeps its `sourceRef`
- [ ] The same shop found by OSM and Apify is stored once, with both sources
- [ ] Usage counting resets on the first day of the month (Asia/Kolkata)
- [ ] No real outside service is called in tests (fake fetch, fake Apify run)
- [ ] An employee sees the usage line only as on/off; admins see the numbers
- [ ] Works on pg-mem (Postgres) as well as files
- [ ] Daily search limit still enforced before any source runs

## Stages

| Stage | What | Done when |
|---|---|---|
| 0 | **Coverage test** (before building): owner creates the free Apify account (no card) and sets `APIFY_TOKEN` on Render; I run 3 real searches the team would do (textile shops Coimbatore, clinics Kochi, schools Chennai), check results, phone %, rating % and the price per 1,000 results against the $5/month free allowance; report the numbers | Owner and manager see the numbers and say go |
| 1 | **Apify source** in the same search: `src/leadFinder/apify.js` (pattern of `govt.js`), merge into the index, usage counter and line, source chip and rating on the card, tests, version bump | tests pass, browser check, owner approves, live |
| 2 | **Decision-maker contact:** at the gate — (a) stronger website reader for owner name/email, and/or (b) Apollo free plan (after checking its free API/credits at signup), as its own switch | manager's OK on which path, then tests, browser check, owner approves, live |

## Open points

1. ~~**The manager's yes on the Google Maps rule**~~ — **closed 24 Dec: option C approved.**
   Build each Apify actor as its own switch, default off; the manager turns on what is allowed.
2. **Who creates the Apify account** — done: owner created it, `APIFY_TOKEN` set on Render 24 Dec.
3. ~~**Which Google Maps actor**~~ — closed in stage 0: `compass~crawler-google-places`,
   $0.004 a place on the free plan.
4. **Apollo free plan:** decided in parts, 24 Dec. **What ships now:** the "Find in Apollo" button
   on each lead card — it opens Apollo's own people search in the employee's browser (no account
   or key on our side, same pattern as "Find on LinkedIn"). **What waits:** the automatic API
   path — the owner skips the Apollo account for now. Facts checked in Apollo's docs (17 Nov 2026
   version): all plans include at least basic API access; a free account must be registered with a
   **work email address** for people search/enrichment; people search costs **0 credits**,
   enrichment costs **1 credit for an email, +8 for a mobile number**; the free plan's monthly
   credit count is confirmed at signup. When it is enabled later, the scope is decided: **only
   when the website gave no email.**
5. **Apify's terms and the manager's comfort** with option A — named openly, never hidden.
