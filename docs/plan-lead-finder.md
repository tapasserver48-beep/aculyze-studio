# Spec: Lead finder

Status: **approved by the owner** on 19 Dec 2026 ("move the Lead finder to development"); the
manager can still change the open points. Stage 1 built (search, Leads list, page in Sales).
Research on Sellbird, a similar open-source tool, and suggested changes to stages 2 to 4:
[research-sellbird.md](research-sellbird.md).
Phase / stage: new page in Sales. Built **after** Phase 06 stage 2 (clean-up), as the owner chose.

## Why

Salespeople spend hours finding new businesses to call: searching Google, copying phone numbers,
opening websites. The manager asked for a page that does this, like Apify: describe the
customers you want, get a list of businesses with their details, and act on it.

Today the Sales Development Rep researches **one** company you already know. The Lead finder
**discovers many companies you don't know yet**.

## Who uses it

| Role | What they need |
|---|---|
| Employee | Find leads in their area, keep their own list, send good ones to Sales Outreach or the pipeline |
| Manager | The same, plus see their team's leads and who is working on which |
| Admin / Founder | See everyone's leads, write the "what we sell" note used for scoring, set limits |

## What it does

1. **Search.** You type what and where, for example *"textile shops"* in *"Coimbatore"*. Optional:
   a smaller area (*"Gandhipuram"*) and a note (*"wholesale only"*).
2. **Find businesses** (up to 25 per search, about 1 to 3 minutes, with progress on screen):
   - **OpenStreetMap** lists the businesses of that kind in that area: name, address, phone,
     website, opening hours, where it has them.
   - **Web search** (the free search the app already has) finds more businesses and websites that
     the map is missing.
3. **Read each company's website** (home page plus a contact or about page, at most 3 pages).
   AI picks out: company email (info@, sales@), phone, what they do in one line, and the
   **decision maker's name and role, only when written on the company's own website**, with the
   page it came from.
4. **Score each lead**: *Good fit*, *Maybe* or *Poor fit*, with one line of reason, using the
   company's "what we sell" note (written once by an admin).
5. **Mark duplicates.** Businesses already in your Leads list or in Customer Inbox contacts show
   "Already have" and are not added twice.
6. **Leads list** on the page. Each lead has a status: *New*, *Contacted*, *Interested*,
   *Not interested*. Filter by search, status and score.
7. **Act on a lead:**
   - **Send to Sales Outreach:** the Sales Development Rep researches it and drafts an email
     (sending still needs a person's approval, as today).
   - **Add to the pipeline:** makes a contact and a deal in Customer Inbox.
   - **Export to Excel (CSV):** download the list, for example to load into the LMS.

## What it does NOT do

- **No ratings or review counts at first.** The free sources don't have them. They come only if a
  paid source (Google Places) is added later; the column shows "–" until then.
- No personal mobile numbers or personal emails. No people's details from LinkedIn, Facebook or
  other social sites. Only what a company publishes about itself on its own website.
- No copying from sites whose rules forbid it (Google Maps, JustDial, IndiaMART, LinkedIn).
- No sending of emails or WhatsApp messages by itself. A person always decides.
- No paid service runs unless a key is added: Google Places is built in but stays off until
  `GOOGLE_PLACES_KEY` is set (owner's decision after the coverage test). No Apify.
- No companies outside one search area per search (no "all of India" searches).

## Decisions from the owner

| Question | Answer | Date |
|---|---|---|
| Who are the leads? | Local businesses in a city or area | 19 Dec 2026 |
| Which details? | Name, address, phone; website and company email; rating and reviews; decision maker's name | 19 Dec 2026 |
| Where from? | Free: OpenStreetMap plus our web search plus AI reading websites | 19 Dec 2026 |
| After a lead is found? | Leads list, Send to Sales Outreach, Add to the pipeline, Export to CSV | 19 Dec 2026 |
| Who can use it? | Everyone in sales: own list; managers their team; admins and founders everyone | 19 Dec 2026 |
| Decision maker's name | Only if on the company's own website, name and role, with the source page | 19 Dec 2026 |
| Size and score | Up to 25 per search, with an AI fit score | 19 Dec 2026 |
| Where in the app? | New page "Lead finder" in the Sales group | 19 Dec 2026 |
| Duplicates | Marked "Already have", not added again | 19 Dec 2026 |
| Order | Clean-up (Phase 06 stage 2) first, then the Lead finder | 19 Dec 2026 |

Note: ratings and reviews were asked for, but free sources don't have them (see "What it does
NOT do"). The owner or manager can decide later to add Google Places for them.

**Coverage test, 19 Dec 2026** (OpenStreetMap, before building):

| Search | Businesses found | With phone | With website |
|---|---|---|---|
| Textile shops, Coimbatore | 135 | 4 (3%) | 8 (6%) |
| Clinics, Kochi | 200 | 13 (7%) | 11 (6%) |
| Schools, Chennai | the free server timed out | | |

OpenStreetMap knows many names and places but few phone numbers, and its free servers are often
busy (the main one refused, one mirror failed). **Owner's decision, 19 Dec 2026: free now, Google
later.** Stage 1 uses OpenStreetMap (with backup servers) and web search, and also includes a
Google Places source that switches on by itself when `GOOGLE_PLACES_KEY` is set on Render. With
the key, leads also get phone numbers, websites and ratings for most businesses.

**Second interview, 19 Dec 2026** (after the Sellbird research, [research-sellbird.md](research-sellbird.md)):

| Question | Answer |
|---|---|
| What makes a good lead? | All four: has a phone number, owner's name found, no website or a weak one, busy and well reviewed |
| Score weights (0 to 100) | Phone 35, owner's name 25, no or weak website 20, busy and well reviewed 20 (reviews only with the Google key). Rule-based, with the reasons written out |
| Reach by | **Phone call first**: stage 2 looks hardest for phone and WhatsApp numbers |
| When to read websites | Right after each search: leads show at once, details and score fill in while you watch |
| AI line | Yes: one short line per lead from our NVIDIA models and the admin's "what we sell" note; the score stays rule-based |
| Manager tools (saved filters, hand out a list, numbers per person) | New stage 4, built after stage 3 |
| India's rules (TRAI DND, DPDP Act 2023) | Safe defaults now: keep only what the company's own site shows publicly, a company-wide "do not contact" list, anyone can delete a lead. Someone at the company confirms the rules before real use |

## Data

- As built in stage 1: one docstore document per person, `lead-finder/leads/<userId>.json`
  `{ leads: [...], searches: [...] }` (like Sales Outreach), at most 2,000 leads and 200 searches
  each. This goes to Postgres through the docstore on Render. A lead has: id, ownerId, searchId,
  name, category, address, city, phone, email, website, rating, ratingCount, lat, lon, source
  (google, osm, web), sourceRef, status, createdAt, updatedAt; stages 2 and 3 add the
  description, contact name and role, score and links to Outreach and deals. If lists grow
  large, this can move to its own tables without changing the page.
- Search results from OpenStreetMap and Google are cached for 7 days
  (`lead-finder/cache/<hash>.json`), and the daily count is in `lead-finder/usage.json`.
- The "what we sell" note and the limits go in the docstore (`lead-finder/settings.json`).
- With no `DATABASE_URL` (local), the same data goes through the docstore, as other stores do.
- Updates use a whitelist of columns (status only, from the page). JSONB as `JSON.stringify`.
- **Deleting:** a lead can be deleted by its owner, their manager or an admin, and is then gone
  (no hidden copy). This matters for data protection requests.

## API

| Method and path | Who may call it | What it returns or refuses |
|---|---|---|
| `POST /api/leads/search` `{ what, where, area?, note? }` | Anyone with the Lead finder page | Starts a search; streams progress, then the leads. Refuses past the daily limit |
| `GET /api/leads?search=&status=&score=` | Same | Your leads; managers also their team's; admins everyone's |
| `GET /api/leads/searches` | Same | Your past searches |
| `PATCH /api/leads/:id` `{ status }` | Owner, their manager, admin | Status only |
| `DELETE /api/leads/:id` | Owner, their manager, admin | Removes it |
| `POST /api/leads/:id/outreach` | Owner, their manager, admin | Opens a Sales Outreach draft for it |
| `POST /api/leads/:id/deal` | Owner, their manager, admin | Makes a contact and a deal in Customer Inbox |
| `GET /api/leads/export.csv` | Same as the list | The same leads the person can see, as CSV |
| `GET/PUT /api/leads/settings` | GET everyone; PUT admins and founders | "What we sell" note, daily limit |

## Screens

- **Lead finder** page in the Sales group of the sidebar, with its own colour.
- Top: one search box row (*What*, *Where*, *Area*, *Note*, *Find leads*). A progress line while it
  runs ("Found 18 on the map, reading websites 7 of 18 …").
- Below: the Leads list as cards on a phone and a table on a computer: name, score chip with
  reason, phone (tap to call on a phone), email, website, contact name and role, status, and the
  three actions.
- Map data credit: "© OpenStreetMap contributors" under the list (their licence requires it).
- Phone and dark mode, text 12 px or larger, the Aurora theme.

## Permissions

- The server checks the page is allowed (`requirePage('leads')`), like other pages; admins can
  turn it off per person on the Admin page.
- Who sees which lead follows the same rules as Tasks (`src/tasks/access.js`): own, direct team
  for managers, everyone for admins and founders.
- A daily limit per person (proposed: 20 searches a day), so the free services and the AI are
  not overused.

## Being a good guest on free services

- OpenStreetMap's free servers ask for at most 1 request a second, a clear app name (no personal
  details) and caching. Searches are cached for 7 days. If the company grows, we can run our own
  copy or pay a provider.
- Website reading obeys each site's `robots.txt`, reads at most 3 pages a site, waits between
  pages and stops after 15 seconds a site.
- AI calls are tagged `usage.withSource('lead-finder')` and use `generateJson`.

## Acceptance checks

- [x] A search for a kind of business in a city returns up to 25 leads, saved to the list
- [x] A business already in my list or in Customer Inbox shows "Already have" and is not added again
- [ ] An email or a contact name is kept only if it is on the company's own website; the source page is saved
- [x] An employee sees only their own leads; a manager also their direct team's; an admin everyone's
- [ ] An employee cannot change or delete someone else's lead (server refuses)
- [ ] Status changes accept only the status field (whitelist)
- [x] The daily search limit is enforced on the server
- [ ] Send to Sales Outreach and Add to the pipeline create the right records and remember them on the lead
- [ ] CSV export contains only the leads that person can see
- [x] No real outside service is called in tests (fake map, fake search, fake websites)
- [x] Works on pg-mem (Postgres) as well as files

## Stages

**Replaced on 19 Dec 2026:** stages 2 onwards are now in the bigger plan,
[plan-lead-engine.md](plan-lead-engine.md). The table below is kept for history.


| Stage | What | Done when |
|---|---|---|
| 1 | Search with OpenStreetMap and web search, Leads list, duplicates marked, page in Sales | tests pass, browser check, owner approves, live |
| 2 | Read each company's own website safely right after a search (phone, WhatsApp, email, owner's name and role, contact form, website quality), the 0 to 100 score with reasons, and one AI line | same |
| 3 | Actions: status, Send to Sales Outreach, Add to the pipeline, Export to CSV, company-wide "do not contact" list, delete a lead | same |
| 4 | Manager tools: saved filters, hand a list to a team member, numbers per person (found, contacted, interested, meeting) | same |
| Later, optional | Google Places is built in (switches on with `GOOGLE_PLACES_KEY`); Apify or others only if there is a budget | the owner and manager decide |

## Improvement points and ideas to explore

Ideas beyond the first version, roughly from most to least useful. None are promised; each needs
the owner's or the manager's yes.

1. **Learn what a good customer looks like.** Once real deals are won (from January), compare new
   leads with the companies that bought, and use that for the fit score instead of only the
   written note. Fits the manager's roadmap (common sales data model, deal health).
2. **Hand out leads by area.** A manager splits a search's leads between team members; each one
   gets them on My day. Avoids two people calling the same shop.
3. **Leads on a map.** Show the list on a free OpenStreetMap map, so field staff can plan visits
   by street. Free to build (Leaflet library, no React needed).
4. **Saved searches that repeat.** "Every Monday, find new textile shops in Coimbatore" using
   Automations, telling you only about businesses that are new since last time.
5. **Leads into the LMS.** Today the app only reads the LMS. A CSV in the LMS's import format is
   the first step; sending leads straight into the LMS needs the LMS team to add that.
6. **Lead to money report.** Count found → contacted → interested → deal → won for each search and
   person. This feeds the ROI dashboard (Phase 06 stage 6): "the Lead finder brought ₹X".
7. **Do-not-contact list.** When a business says "don't contact us", one click blocks it from all
   future searches. Good practice under the DPDP Act 2023 and protects the company's name.
8. **Freshness check.** Once a month, check that saved leads' websites and phones still work, and
   mark closed businesses.
9. **WhatsApp first message.** Through Customer Inbox, only with approved templates and the
   WhatsApp rules on consent. Needs care: cold marketing messages can get the number blocked.
10. **Paid sources when there is a budget.** Google Places adds ratings, reviews and much better
    coverage in Indian towns. Apify has many ready scrapers but some break other sites' rules,
    so only its allowed ones should be used.

## Open points

1. **The manager's OK** on this plan, especially the limits on personal data and the "no ratings
   at first" point.
2. **"What we sell" note:** who writes it (one or two paragraphs about the products and the best
   customers)?
3. **Daily limit:** 20 searches a day per person, or another number?
4. **Coverage test:** before stage 1, try OpenStreetMap on 3 real searches the team would do
   (city plus kind of business) to see how many businesses it knows there. If coverage is poor,
   the manager may prefer to budget for Google Places early.
