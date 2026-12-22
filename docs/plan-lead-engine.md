# Spec: Lead engine (Lead finder, the bigger plan)

Status: **approved by the owner** on 19 Dec 2026 ("commit and push the plan and start stage 2").
Stage 2a (the browsing agent) built 19 Dec: on a real search (textile shops, Coimbatore), leads
with a phone number went from 4 of 25 to 14 of 25; 7 got a WhatsApp link and 2 an owner's name.
Stage 2b (our own business list) built 19 Dec: every search adds what it finds; the next search
starts from the list (also when the map servers are busy) and does not read a website again
within 30 days; one AI line per lead; "Find on LinkedIn"; the LinkedIn-from-search switch (off).
Found on 19 Dec: the free web search returns junk (adult sites, pages about "0.0.0.0") for
business searches. Lead finder now drops web results that aren't about the search, but web
search can't find missing websites until a Google Custom Search key is set
(`GOOGLE_SEARCH_KEY`, `GOOGLE_SEARCH_CX`).
Stage 3 is built in three parts (19 Dec): **3a** working on leads (statuses, note and next call,
one owner, moving, delete, do-not-contact, activity log, CSV), built 19 Dec; **3b** territories,
giving out, the team pool, use it or lose it — the owner answered the open questions on
21 Dec 2026 (see "Stage 3b: giving out" below), build starts; **3c** chatbot and Inbox leads,
Send to Sales Outreach, Add to the pipeline. 3a keeps each person's leads in their own saved list (a lead has
one owner there; moving takes it out of one list and into the other); the `lf_leads` table can
come with 3b if the pool needs it — decided 21 Dec: **not needed**, the pool is a company
document like the do-not-contact list. The do-not-contact list and the activity log are company
documents (`lead-finder/dnc.json`, `lead-finder/activity.json`) instead of `lf_dnc`/`lf_activity`.
Stage 2c (the government company register) built 19 Dec at the owner's request: see source 4
below. On by itself when `DATA_GOV_IN_KEY` is set on Render (a free key from data.gov.in).
It replaces stages 2 to 4 of
[plan-lead-finder.md](plan-lead-finder.md). Stage 1 of that plan (search, Leads list, page in
Sales) is live (`42e002a`) and stays.
Phase / stage: Sales. A big plan: 8 stages. Each stage is built, tested, approved and live
before the next one starts.

## Why

The owner said stage 1 was "too low an idea": a search box and a list. The team needs a full
**lead-to-sale engine**:

- the AI hunts every day;
- each employee gets "who to call today, and why";
- calls, visits and follow-ups are helped and recorded;
- managers see which leads turn into money and where to hunt next.

The owner also wants **our own data**, built from many free sources, mainly company websites.
We must not depend on one product, such as Google Maps.

## Who uses it

| Role | What they get |
|---|---|
| Employee | Today's best calls on My day, a call brief, one-tap call notes, follow-up steps, a visit map and route |
| Manager | Territories, lead ownership, big background hunts, the team's results, where to hunt next |
| Admin / founder | Everything, plus settings: what we sell, data sources, limits, the do-not-contact list |
| Lead Scout (new AI employee) | Hunts at night in each person's territory, reads websites, watches saved leads |

## What it does

### A. Our own data: the business index

One **company-wide index of businesses** that grows with every search and every night's hunt.
It belongs to us, and the same business is never stored twice.

- **Sources, each one a plug-in** (any one can be off or fail; the rest still work):
  1. OpenStreetMap (free, live now).
  2. Web search on several engines (free), to find business websites by kind and town.
  3. **Our own website reader** (free, the most valuable). For each business website it reads
     the home, contact, about, team and careers pages. It finds:
     - phone, WhatsApp, email and address;
     - the owner or manager, with their role;
     - LinkedIn, Facebook and Instagram links shown on the site;
     - what the business does, number of branches, hiring, and website quality (no site,
       old site, no online booking or ordering).
     It respects `robots.txt`, reads slowly, opens only public addresses, and keeps the source
     page for every fact.
  4. Open government data (free): company master data published by the government (company
     name, type, registered address, date started). **Checked 19 Dec 2026:** the RoC-wise Company
     Master Data on data.gov.in exists and is updated monthly, but covers only registered
     companies (Pvt Ltd, LLP), not the sole owners most local shops are, and needs a free
     data.gov.in key. **Built as stage 2c** (owner asked, 19 Dec), `src/leadFinder/govt.js`:
     - Switches on with `DATA_GOV_IN_KEY`. The public sample key gives only 10 records a call
       and is soon rate-limited, so it is not used.
     - The kind of business is turned into the register's "type of work" (for example
       "Textile shops" = "Manufacturing (Textiles)"); kinds with no match are not asked.
     - The state comes from what was typed ("Town, State") or the map's place name, written as
       the register writes it ("orissa", "jammu & kashmir", "pondicherry").
     - It asks for active companies of that state and type of work, newest first, 4 pages of 500
       at most. The register can't search inside an address, so we keep those whose registered
       address names the town (also its other name: Tiruppur/Tirupur, Bengaluru/Bangalore).
       The newest companies (the last few months) have no address yet and are left out.
     - Each lead keeps a `registry` record: CIN, registration date, paid-up and authorised
       capital, type of work, RoC office. The card shows "Registered company since 2021 ·
       paid-up ₹1 lakh · CIN …". "Why" lists it with 0 points (the score weights are the
       owner's). The browsing agent then looks for its website and phone.
     - Only the state, the type of work and the key are sent. Answers are cached 7 days.
       Credit on the page: data.gov.in, Ministry of Corporate Affairs (Open Government Data
       licence).
  5. Google Places (optional, already built): switches on with `GOOGLE_PLACES_KEY`.
- **Same business from many sources = one record.** Name, phone and website are matched, and
  each fact keeps its source and date.
- **Fresh data:** each business is re-read every 30 days, or sooner when it is watched (see F).

### B. Score and reasons

A score from 0 to 100, with the reasons written out:
- phone 35;
- owner's name 25;
- no website or a weak one 20;
- busy and well reviewed 20.

It is worked out by rules, and the reasons show in plain words. On top, the AI writes **one
short line** per lead using the admin's "what we sell" note.

### C. One home for all leads, with ownership and territories

- Leads from Lead finder, the website chatbot (Customer Executive) and Customer Inbox are all in
  **one list with one status**: new, called, interested, demo, won, lost, not interested.
- **Territories:** the manager gives each person cities or areas, and kinds of business if
  wanted.
- **Ownership:** a lead belongs to one person. Others see "Asha's lead" and can't take it. A
  manager can move leads between people in their team.
- **Do-not-contact list**, company-wide. Anyone can delete a lead.

### D. Help on every call

- **Call brief** before the call: what the business does, why it's a good fit, what to say
  first, likely objections and answers. It is built from the facts we hold, with the AI
  writing the words.
- **Call notes** after the call: tap a result (no answer, call back, interested, demo booked,
  not interested), then add a short note.
- A **follow-up task** is made in Tasks › My day, with the right date.
- **Follow-up steps** (a cadence) per lead, for example: call, then a WhatsApp template the
  next day, then an email after 3 days. Each step waits for the employee's tap; nothing is sent
  by itself.

### E. Lead Scout, a new AI employee

- Hunts **every night** in each person's territory and kinds of business, within the daily
  limits.
- At 09:30, the morning plan and My day show **"Today's 10 best calls"** for each person, with
  the reason for each.
- **Big hunts in the background:** one job covers many towns (for example "textile shops in all
  tier-2 towns in Tamil Nadu"). It finds hundreds of leads while people work, with progress
  shown and no duplicates.
- Its work shows on the Chief of Staff page, like the other AI employees.

### F. Watch and alert; find more like my best

- **Watch:** saved leads are re-checked weekly: a new branch, a new or changed website, hiring,
  a rating jump. The lead's owner gets an alert: "call them now, here's why".
- **Find more like my best:** looks at won deals (pipeline, and LMS sales if they can be
  matched) and learns their kind of business, size and place. Then it hunts for similar ones.

### G. Field visit map

- Leads on a map (OpenStreetMap, with the credit shown).
- **"Plan my visits today":** pick leads near you, or let it pick the best nearby ones. It puts
  them in a sensible order and opens the route in Google Maps on the phone, for navigation
  only. No paid route service.
- After each visit: the same one-tap notes as for calls.

### H. Results: what converts, and lead-to-revenue

- A funnel per person, per source and per kind of business: found, called, interested, demo,
  won, and rupees.
- **"Where to hunt next":** the kinds of business and areas with the best results.
- It ties into the Phase 06 ROI dashboard.

## Our own browsing agent (the owner's "own data" program)

The owner's words: *"we make our own program, a structured agent, for browsing and scraping
the details on the internet: LinkedIn, websites, maps"*. It is **our own code** in Node, inside
our server. There is no outside scraping product and no monthly fee. It has four parts, each with
a clear job:

| Part | Job | How |
|---|---|---|
| **1. Finder** | Finds businesses and their websites | Map (OpenStreetMap), web search on several engines, Google Places if the key is set. A business with no website gets a search for "name + town", and the site whose name matches the business is chosen (directories and social sites are skipped) |
| **2. Browser** | Opens web pages safely and politely | Plain web requests (no heavy browser at first, to stay within Render's memory). Public addresses only (every address and redirect is checked), follows `robots.txt`, 1 page a second per site, at most 1.5 MB a page, an honest name (`AculyzeStudio-LeadFinder`) |
| **3. Reader** | Picks the right pages and pulls out the facts | Per site: the home page plus up to 5 of contact, about, team, branches and careers (found from the site's own menu). Rules, no AI: Indian phone numbers (+91, mobiles starting 6 to 9, landlines with STD code), WhatsApp links, emails (including "name [at] site [dot] com"), LinkedIn, Facebook, Instagram and YouTube links, the business's own schema.org data (phone, address, map position, founder), the owner's name next to a role (Proprietor, Founder, Managing Director, CEO, Owner, Partner), the GST number shown on the site, and website quality (secure, works on phones, copyright year, online ordering or booking) |
| **4. AI helper** | Only where the rules find nothing | Our NVIDIA model reads the trimmed page text and returns *what the business does* and *the owner and role*, each with the **exact words from the page** as proof. If the proof is not on the page, the answer is thrown away (no made-up facts) |

**Maps:** OpenStreetMap is read directly (free, allowed). Google Maps data comes only through
Google Places (key needed); its web pages are never scraped. The visit map (stage 6) shows
OpenStreetMap.

**LinkedIn, two safe ways** (the agent never opens linkedin.com by itself and never signs in):
1. **Links from the company's own website** (always on).
2. **LinkedIn from search results** (an admin switch, **off** until the India rules check). The
   agent searches the web for "company name + LinkedIn" and keeps only what the **search
   engine itself shows**: the page link, the name and the title, for example "Ravi Kumar, Owner,
   Kovai Silks | LinkedIn". It is marked "from search results, not checked".
3. Plus the **"Find on LinkedIn"** button for the employee, in their own browser.

**Speed and limits:**
- About 25 sites a search, 3 at a time, so about 1 to 2 minutes.
- Progress shows live ("reading 7 of 25").
- Pages are cached for 30 days, so a repeat search is quick and polite.
- A site that blocks robots ("are you a robot?" pages) is marked "couldn't read" and not retried
  that day.

**Later, if needed:** a real headless browser (Playwright) for sites that show nothing without
JavaScript. It would run as a separate worker, because it needs more memory than our web server
has.

## Workflows

How the engine runs day to day, step by step. Numbers marked *(proposed)* are defaults for the
owner to confirm or change; an admin can change them later in settings.

### W1. The life of a lead

```mermaid
flowchart LR
  F[Found] --> R[Read: website and sources] --> S[Scored] --> A[Given to a person]
  A --> C[Called or visited]
  C -->|no answer| C
  C -->|call back| C
  C -->|interested| I[Interested] --> D[Demo] --> W[Won]
  D --> L[Lost]
  I --> L
  C -->|not interested| N[Not interested]
  C -->|do not call| X[Do-not-contact]
  A -->|no action in 7 days| P[Back to the pool]
  N -->|after 90 days| P
  L -->|after 90 days| P
  P --> A
```

| Step | What happens | Who |
|---|---|---|
| 1. Found | A search, a nightly hunt or a big hunt finds the business. If it is already in the index, nothing is added: only new facts are joined in | Person or Lead Scout |
| 2. Read | The website reader reads its own site; other sources fill the gaps; every fact keeps its source page | Lead Scout |
| 3. Scored | Score 0 to 100 with reasons, plus one AI line | rules + AI |
| 4. Given | It goes to the person whose territory it is in (W4). Searched by hand: to the person who searched | rules |
| 5. Worked | Called or visited; each try is recorded with one tap (W2, W3) | employee |
| 6. Moved on | Interested, demo, won; or lost, not interested, do-not-contact | employee |
| 7. Recycled | Untouched leads and old "no" leads go back to the pool to be given again (W4) | rules |

### W2. An employee's day

1. **09:30**: the morning plan (Inbox and email) and **Tasks › My day** show:
   - **today's 10 best calls**, *(proposed: 10)*: new leads with the highest score first, then
     call-backs that are due;
   - follow-ups due today;
   - the reason for each one, in one line.
2. The employee opens a lead and reads the **call brief**: what they do, why they fit, what to say
   first, likely objections.
3. **Call** with one tap (the phone app opens). **WhatsApp** is a second button.
4. After the call, **one tap** for the result:

   | Result | What the app does next |
   |---|---|
   | No answer | Try again the next working day; after **3 tries** *(proposed)*, step 2 of the follow-up steps (WhatsApp template) is suggested |
   | Call back | Asks "when?", then makes a task on My day for that time |
   | Interested | Status Interested; offers to book a demo (task with the date) and to Add to the pipeline |
   | Demo booked | Task on the demo day; the deal goes to the pipeline |
   | Not interested | Asks for a short reason (price, has one, not now, other); the lead rests for **90 days** *(proposed)* |
   | Wrong number or closed | The fact is marked wrong; the lead goes back to be read again |
   | Do not call | Added to the company do-not-contact list at once; never offered again |

5. **Follow-up steps** run on their own timer, but **each message waits for the employee's tap**.
   *(Proposed)* default steps:
   - day 0: call;
   - day 1: WhatsApp template;
   - day 3: call;
   - day 5: email;
   - day 10: last call.
6. **Evening**: the day's calls, results and new interested leads feed the evening Sales Health
   email and the manager's view.

### W3. A field visit day

1. In the morning the employee opens the **map** and presses **Plan my visits today**.
2. The app picks up to **8 leads** *(proposed)* near the start point: the best score first, plus
   any call-backs nearby. It puts them in a sensible order.
3. **Open route** sends the stops to Google Maps on the phone, for navigation only.
4. At each stop: **Check in** (time and place), then the same one-tap result as for calls.
5. Leads that weren't visited stay on the list for the next visit day.

### W4. How leads are given out

1. **Territory first:** a lead goes to the person whose areas, and kinds of business if set,
   match it.
2. **Two people share a territory:** the one with the fewest open leads gets it (fair share).
3. **No territory matches:** it waits in the **team pool**; the manager hands it out, or anyone
   in the team takes it.
4. **A daily cap per person** *(proposed: 25 new leads a day)*, so nobody gets more than they
   can call.
5. **Use it or lose it:** a new lead with no action in **7 days** *(proposed)* goes back to the
   pool, and the manager is told.
6. **One owner at a time:** others see "Asha's lead" and can't take it. Only the manager (or an
   admin) moves it.
7. **Leads that already exist:** a business already in Customer Inbox or the pipeline belongs
   to whoever owns it there. It is not given out again.

### W5. A manager's week

1. **Monday:** check the team's territories and kinds of business. Start a **big hunt** if a
   territory is running low. The app warns when a person has fewer than 3 days of new leads.
2. **Daily (09:45 team plan):**
   - calls made against the target;
   - leads not touched in 7 days;
   - new interested leads and demos booked.
3. **Any time:** move leads between people, take back leads from someone on leave, and look at
   any lead's history (every call, visit and note).
4. **Friday:** the **Results** page:
   - the funnel per person, per source and per kind of business;
   - won rupees;
   - **where to hunt next** (the kinds and areas with the best results);
   - **find more like our best**, started from there.

### W6. Lead Scout's night

1. **01:00** *(proposed)*: for each territory running low, hunt for new businesses (searches
   per person within the daily limit).
2. Read the websites of new businesses, and re-read those older than 30 days.
3. **Watch list:** re-check watched leads. When something changes (new branch, new website,
   hiring, rating jump), make an alert for the lead's owner: "call them now: they opened a
   second shop".
4. Score, give out (W4), and prepare **today's 10 best calls** for each person.
5. Write a short night report on the Chief of Staff page: how many found, read, given out and
   alerted, and any source that failed.
6. **Limits:** stop at the nightly budget; a busy source is skipped and tried again the next
   night; it never uses a paid source without a key and an admin's budget.

### W7. A big hunt

1. A manager or admin picks **kinds of business + places** (many towns, or a district or state)
   and a **maximum number of leads**.
2. The app shows an **estimate** first: how many searches, how long, and the cost if a paid
   source is on.
3. It runs in the background, town by town. Progress shows on the page, and it can be paused or
   stopped.
4. When it is done: a summary (found, new, already had), and the leads go through W4.

### W8. "Find more like my best"

1. Takes the **won deals** (pipeline; the LMS too if it can be matched) from the last 12 months.
2. Finds what they have in common: kind of business, town size, signals (website, reviews,
   branches).
3. Shows the pattern in plain words: "Most of your wins are textile wholesalers with 2 or more
   branches in tier-2 towns".
4. The manager presses **Hunt for these**, and it runs as a big hunt (W7).

### W9. Safety on every step

- Before giving out or suggesting any lead, the **do-not-contact list** is checked.
- Every message (WhatsApp, email) is **tapped by a person**.
- Every fact shows **where it came from**; a fact we're unsure of says "guess".
- Anyone can **delete** a lead or a fact. A business asking to be removed is deleted, and kept
  only as a do-not-contact entry.
- An activity log records who changed what (status, owner, deletes).

## LinkedIn, and other sites we will not scrape

The owner asked for LinkedIn. What we can and can't do:

- **We do:**
  - keep the LinkedIn link a company shows on its own website;
  - add a **"Find on LinkedIn"** button that opens a LinkedIn search for the company or the
    owner's name in the employee's own browser, under their own account, as a person would.
  - If the company buys LinkedIn Sales Navigator, employees can use it next to Lead finder.
- **The agent also may**, when an admin switches it on, keep what search engines show about
  LinkedIn pages (see "Our own browsing agent").
- **We don't** run a robot that opens or reads LinkedIn itself. LinkedIn's terms forbid it, it blocks the
  accounts and addresses involved, and it has taken scrapers to court. It would also put
  people's personal data in our hands without their knowledge (the DPDP Act).
- **The same goes for** Google Maps pages, Justdial and IndiaMART: their terms forbid scraping.
  Google's legal way is Google Places (optional, already built).
- **Company websites are fine to read** politely (respecting `robots.txt`). That is why they
  are the heart of our own data, as the owner said: "websites are best for us".

## What it does NOT do

- No automatic sending. Every WhatsApp or email is tapped by a person.
- No AI voice calls.
- No scraping of LinkedIn, Google Maps, Justdial or IndiaMART (see above).
- No writing into the company LMS. Its API is read-only for us. Calls and notes live in Aculyze
  Studio; LMS numbers are only read and matched.
- No buying of contact lists.

## Decisions from the owner

| Question | Answer | Date |
|---|---|---|
| Size of the plan | Bigger: "not enough features, too low an idea" | 19 Dec 2026 |
| AI hunting | Lead Scout AI employee, find more like my best, watch and alert | 19 Dec 2026 |
| Help to sell | Call brief and notes, follow-up steps, field visit map, one home for all leads | 19 Dec 2026 |
| Managers | Territories and ownership, big background hunts, learn what converts, lead-to-revenue | 19 Dec 2026 |
| Data | "We make our own": not one product; web and company websites are best; LinkedIn wanted (handled as above) | 19 Dec 2026 |
| Score | Phone 35, owner's name 25, no or weak website 20, reviews 20; rules plus one AI line | 19 Dec 2026 |
| Reach by | Phone call first | 19 Dec 2026 |
| India's rules | Safe defaults now (public facts only, do-not-contact list, delete); confirmed before real use | 19 Dec 2026 |
| Ask Zara | Not chosen for now | 19 Dec 2026 |
| Hand-searched leads | The person who searched keeps them (W1 step 4) | 21 Dec 2026 |
| Manager/admin search | Own list first, then one "Give to team" button distributes by territory and fair share | 21 Dec 2026 |
| Team pool | Anyone on the team can take; the manager can also hand out (W4.3) | 21 Dec 2026 |
| Daily cap | 25 new leads a person a day (W4.4) | 21 Dec 2026 |
| Cap reached | Extra leads wait in the pool until tomorrow | 21 Dec 2026 |
| Use it or lose it | 7 days no action → pool; the manager gets an Inbox alert and a line in the 09:45 team plan | 21 Dec 2026 |
| 90-day rest | 90 days after "not interested" or "lost", the lead rests, then returns to the pool | 21 Dec 2026 |
| Rule W4.7 (Inbox/pipeline) | Built in 3b: a business already in the pipeline or Inbox is not given out again | 21 Dec 2026 |

## Data

All in Postgres, with files used for local development, as for the rest of the app. JSONB values
are sent as `JSON.stringify(...)`, and every table gets pg-mem tests.

| Table | What |
|---|---|
| `lf_businesses` | The index: one row a business (name, kind, address, lat/lon, phones, emails, website, socials, owner, signals, score, sources, last read). **Built in 2b.** Each fact keeps its source page and date inside the row's `data` (JSONB), so no separate facts table is needed |
| `lf_leads` | A business given to a person: owner, status, territory, next step, dates |
| `lf_activity` | Calls, visits, notes and step results (who, when, result) |
| `lf_territories` | Person → areas and kinds of business |
| `lf_jobs` | Background hunts and nightly runs: progress and counts |
| `lf_dnc` | The do-not-contact list |

Stage 1's per-person documents move into these tables in stage 2, and nothing is lost.

## API (main parts)

| Route | Who | What |
|---|---|---|
| `GET /api/leads` | by role (own, team, all) | List with filters: status, score, territory, source |
| `PATCH /api/leads/:id` | owner, their manager, admin | Status, next step, owner (manager only); a whitelist of fields |
| `POST /api/leads/:id/activity` | owner | Call or visit result and note; makes the follow-up task |
| `GET /api/leads/:id/brief` | owner, manager, admin | The call brief |
| `POST /api/leads/jobs` | manager, admin | Start a big hunt |
| `GET/PUT /api/leads/territories` | manager (own team), admin | Territories |
| `GET /api/leads/today` | everyone | Today's best calls |
| `GET /api/leads/results` | manager (team), admin | Funnel and "where to hunt next" |

## Permissions

Server checks, as in `src/tasks/access.js`:
- employees see and change only their own leads;
- managers see their direct team;
- admins and founders see everyone.

Territories, moving leads and big hunts are for managers and up. Settings and the do-not-contact
list are for admins and founders; anyone can add a business to do-not-contact.

## Stages

| Stage | What | Workflows | Size |
|---|---|---|---|
| 1 | Search, Leads list, page in Sales | | **live** |
| 2a | **The browsing agent:** Finder (website lookup), safe Browser, Reader rules, AI helper with proof, live progress; facts, score and reasons shown on each lead | W1 steps 2 and 3, W9 | large |
| 2b | **The business index:** tables, merge of sources, a move of the stage 1 leads into the tables, the AI line, LinkedIn links and the "Find on LinkedIn" button, the LinkedIn-from-search switch (off), a check of open government data | W1 step 1, W9 | large |
| 2c | **Government company register** (data.gov.in RoC Company Master Data) as a source, with `DATA_GOV_IN_KEY` | W1 step 1 | small |
| 3a | **Working on leads:** 7 statuses, note and next call, one owner (others see "Asha's lead"), managers and admins move leads, delete, do-not-contact (never found again), activity log, CSV, status filter | W1 steps 5 and 6, W4 rule 6, W9 | medium |
| 3b | **Giving out:** territories, fair share, the team pool, daily cap, use it or lose it (7 days), 90-day rest | W1 step 4 and 7, W4 | medium |
| 3c | **Joined up:** chatbot and Inbox leads in the list, Send to Sales Outreach, Add to the pipeline | W1, W2 | medium |
| 3 | **One home for all leads (3a + 3b + 3c):** chatbot and Inbox leads join, statuses, ownership, territories, giving out leads, back to the pool, do-not-contact, delete, CSV, Send to Sales Outreach, Add to the pipeline | W1 steps 4 to 7, W4, W9 | large |
| 4 | **Help on every call:** the call brief, one-tap call results, follow-up tasks on My day, follow-up steps (call, WhatsApp template, email) with approval | W2 | medium |
| 5 | **Lead Scout:** the new AI employee, nightly hunts per territory, "Today's 10 best calls" in the 09:30 plan and on My day, big background hunts, the manager's daily view | W5 (daily), W6, W7 | large |
| 6 | **Field visit map:** the map, "Plan my visits today", check-in, visit results | W3 | medium |
| 7 | **Watch and alert, and find more like my best** | W6 step 3, W8 | medium |
| 8 | **Results:** the funnel per person, source and kind; where to hunt next; the tie-in to the ROI dashboard | W5 (Friday) | medium |

## Stage 3b: giving out — decided 21 Dec 2026 (owner interview)

Built in three parts, each tested before the next: **3b-1 territories** (live, `af70033`),
**3b-2 pool and giving out** (live, `592921d`, 22 Dec), **3b-3 recycling**. Answers from the
owner are in the decisions table above.

### How a lead is given out (the order)

1. **Own search** (hand search): the searcher keeps the leads, as today, up to their daily cap
   of **25 new leads a day** (India time). Leads past the cap wait in the pool until tomorrow.
2. **"Give to team"** (managers and admins, only on their own search results): each lead is
   matched to a **territory**; ties go to the person with the **fewest open leads** (open =
   status new or called); no match or the cap is full → the **team pool**.
3. **Team pool**: anyone on the team can take a lead (cap checked); the manager can hand one
   out to any person on their team. Every take and hand-out is written to the activity log.
4. **W4.7 and the do-not-contact list**: at every give-out (distribute, take, hand-out,
   nightly re-give) a lead whose phone matches an open pipeline deal's contact, or an Inbox
   conversation's contact, is **skipped** ("already exists"); a business on the do-not-contact
   list is never given out. A person's own hand-search results are not affected.
5. **Use it or lose it**: a lead with status new or called and **no action for 7 days** goes
   back to the pool at night; the owner's manager gets **one Inbox digest alert** and the
   **09:45 team plan** gets a line with the count.
6. **90-day rest**: status lost or not-interested for **90 days** → back to the pool; when it
   is given out again its status starts at "new".

### Storage (documents through the docstore, as in 3a; no new tables)

| File | What |
|---|---|
| `lead-finder/territories.json` | `{ byUser: { <userId>: { areas: [], kinds: [] } } }` — cities/areas and optional kinds of business per person |
| `lead-finder/pool.json` | `{ entries: [Lead + { poolReason, poolAt }] }` — leads with no owner |
| `lead-finder/recycle.json` | `{ lastRun: "YYYY-MM-DD" }` — the nightly job's marker |

New fields on a lead: `givenAt` (when it was given to this person; the daily cap counts
today's, in `APP_TIMEZONE`), `lastActionAt` (any status, note, next-call or activity change),
`statusAt` (when the status last changed; the 90-day rest counts from it).

### API

| Route | Who | What |
|---|---|---|
| `GET /api/leads/territories` | manager (own team), admin | Areas and kinds per person |
| `PUT /api/leads/territories` | manager (own team), admin | Set areas and kinds for one person (whitelisted fields) |
| `GET /api/leads/pool` | any team member | The unowned leads |
| `POST /api/leads/pool/:id/take` | team member, under the cap | Take a lead from the pool |
| `POST /api/leads/pool/:id/assign` | manager, admin | Hand a pool lead to a person on the team |
| `POST /api/leads/distribute` | manager, admin | "Give to team": distribute one search's results by territory |

### UI (Lead finder page, `public/js/leads-view.js`)

- **Pool** section with Take (team) and Assign (managers) buttons.
- **Team and territories** panel (managers and admins): areas and kinds per person, and
  "12 of 25 today" per person.
- **Give to team** button on search results (managers and admins), with a summary:
  "8 to 3 people, 2 to the pool, 1 already in the pipeline".

### Nightly job and the team plan

- `startRecycle(dataDir)`: once a day (after 00:15 India time) it returns untouched leads
  (7 days) and rested leads (90 days) to the pool, writes the activity log, and sends one
  Inbox digest per manager who is affected. Same interval-check pattern as the reliability
  alerts. Never touches do-not-contact businesses.
- The 09:45 team plan (`src/salesHealth/morning.js`) gains one line: "N leads had no action
  in 7 days and went back to the pool last night".

### Tests (`test/lead-finder-giveout.test.js`, files and pg-mem like the other lead tests)

Territories set/get and permissions (employee 403, manager own team only, admin anyone);
territory match (city, kinds, empty kinds); fair share on a tie; the cap of 25 with a fake
clock and the reset next day; pool see/take/assign with cap and team checks; distribute with
territory, tie, cap, no-match and W4.7 skips; do-not-contact never given out; the 7-day
recycle with the digest alert; the 90-day rest and the reset to "new"; activity log entries
for take, hand-out and recycle; the team plan line.

### Not in 3b

Lead Scout and nightly hunts (stage 5), call brief and follow-up steps (stage 4), chatbot and
Inbox leads joining the list and Send to Outreach (3c), the low-territory warning (stage 5),
the map (stage 6), results and funnel (stage 8).


- The same business found by two sources, or twice, is one record, with both sources listed.
- The website reader never opens a local or private address and follows `robots.txt`.
- Every phone, email and name keeps the page it came from.
- No two people own the same lead; an employee can't change another person's lead (the server
  refuses).
- A business on the do-not-contact list is never shown as a new lead to anyone.
- Nothing is sent without a person's tap.
- Lead Scout stays within the daily limits and never runs a paid source without a key and a
  budget set by an admin.
- All checks run on files and on pg-mem, with fake outside services in tests.

## Open points

0. **Proposed numbers** in the workflows, to confirm or change:
   - 10 best calls a day;
   - 3 tries before WhatsApp;
   - a 90-day rest after "not interested" or "lost";
   - 7 days before an untouched lead goes back to the pool;
   - 25 new leads a person a day;
   - 8 visits a day;
   - follow-up steps on days 0, 1, 3, 5 and 10;
   - Lead Scout at 01:00;
   - websites re-read every 30 days.
1. **"What we sell" note:** an admin writes it. It drives the AI line, the call brief and
   "find more like my best".
2. **Territories:** who sets them first, and which cities each person covers.
3. **LMS matching:** can LMS leads or sales be matched to our leads by phone number, to get real
   rupees into the results (stage 8)? The LMS API is read-only, and its lead details are private.
4. **Follow-up steps:** which WhatsApp templates are approved for first messages to businesses.
5. **India's rules:** someone at the company confirms TRAI DND and the DPDP Act before real use.
6. **Running cost:** nightly hunts and website reading run on our Render server. If they get big,
   a paid Render plan or a separate worker may be needed (checked in stage 5).
