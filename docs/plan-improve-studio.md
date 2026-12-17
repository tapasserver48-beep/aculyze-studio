# Phase 06: Aculyze Sales Intelligence

Follows the manager's improvement roadmap for the Aculyze Sales Agent (17 Dec 2026), which has
six points: reliability, CRM integration, sales predictions, measurable ROI, onboarding and
positioning.

**Status:** plan only, updated on 17 Dec 2026. Nothing is built yet, and the order below is a
proposal for the manager to decide. Each stage is built, checked and put live separately, after
approval, like the Sales Health stages.

## Direction

- **One product:** Aculyze Sales Intelligence. "Turn your sales data into better sales decisions
  and actions." Connect. Understand. Predict. Act.
- **Lead with sales problems, not features:** follow-ups, targets, pipeline, stuck deals, scattered
  data and reports.
- **Reliability before new features:** new feature work is frozen until stage 1 is done.
- **Supporting features:** the other AI employees (Research, Sales Outreach, Data Analyst, Meeting
  Prep, Deck Designer, Zara) stay, but they are no longer the headline.
- **Paused:** the Travel Planner and new AI employees.

## Where the Studio stands, point by point

| Roadmap point | Already in the Studio | Missing |
|---|---|---|
| 1 Reliability | Writes to outside services need a person's approval. Research and the Customer Executive cite sources. Langfuse logging is built but switched off. 35 test files pass. | Tests do not run before going live (the Tasks bug reached the live site this way). No retries, no failure log, no reliability dashboard, no test questions with correct answers. |
| 2 CRM integration | The LMS connector: activity, leads and proposals, copied on a schedule with paging and error messages. | A common data model. Sales Health is built around the LMS's shape. The Customer Inbox has its own second deals pipeline. No Excel/CSV import of sales data, no other CRM. |
| 3 Predictions | Transparent rules, no AI model: a fixed chance per stage, forecasts labelled "estimate", a target probability only after 6 months of history. | A health score per deal with reasons. The LMS has no budget, decision-maker or expected close date. A sale is dated by its last edit, not the day it was won. |
| 4 ROI | 12 months of LMS history are copied, so a "before" baseline exists for LMS customers. The daily email and the Excel reports. | An ROI dashboard and a monthly value report. |
| 5 Onboarding | Targets, holidays, people and the LMS key are set up in the Studio's settings. | An onboarding checklist, templates and demo data. |
| 6 Positioning | Sales Health, the daily email, the advisor and the Customer Inbox are the strongest parts. | The product still presents itself as a set of AI employees. |

**Missing from the roadmap: serving many companies.** The Studio holds one company's data.
The Sales Health tables have no company column, and there is one LMS key per server. Selling it
as SaaS needs each customer's data kept fully apart. Stage 3 covers this.

## Stages (proposed order)

| Stage | What | Roadmap point | Size |
|---|---|---|---|
| 1 | Reliability foundation and dashboard | 1 | Large |
| 2 | Clean-up for safer changes | 1 | Medium |
| 3 | Many companies, data kept apart | (missing) | Large |
| 4 | Common sales data model: LMS and Excel/CSV | 2 | Large |
| 5 | Deal health score with reasons | 3 | Medium |
| 6 | ROI dashboard and monthly value report | 4 | Medium |
| 7 | Pilot onboarding: checklist, templates, demo data | 5 | Medium |
| 8 | External CRMs: Zoho, then HubSpot, then Salesforce and Dynamics | 2 | Large each |
| 9 | Positioning in the product | 6 | Small |

Stages 1 to 7 are enough for a first **30-day paid pilot** with an LMS or Excel customer. Stage 8
follows, driven by what pilot customers use. Stage 9 is small and can be done at any point.

### Stage 1: reliability foundation (roadmap point 1)

- **Tests before going live:** `npm test` runs every test file; GitHub runs it on every push;
  Render goes live only when the tests pass.
- **New tests for the risky parts:** Tasks on Postgres, login and sessions, the LMS client, Gmail
  token storage.
- **Core workflows written down:** for each agent, its core functions as short, numbered
  workflows. These are what the 95% target counts against.
- **Test questions:** 20 to 30 real customer questions per agent, with the correct answers,
  written by someone who knows the business. They are checked by hand at first.
- **Approved data only:** answers use the company's data and cite where it came from. When the
  data isn't there, the agent says so instead of guessing.
- **Retries and errors:** calls to the LMS, AI and Gmail retry with a pause; a final failure is
  recorded and shown, never silently lost.
- **A log of everything:** every task, answer, action, approval and failure, with time and
  source. Langfuse is switched on for the AI calls.
- **Checks on outside text:** text from web pages, emails and WhatsApp is marked, and agents never
  follow orders inside it. Long chats are shortened before they reach the AI.
- **Reliability dashboard for admins:** the six measures from the roadmap, over 7 and 30 days.

  | Measure | How it is counted |
  |---|---|
  | Answer accuracy | Correct answers / checked answers, from the test questions |
  | Task success rate | Tasks finished without error / tasks started |
  | Integration success | Successful copies / attempted copies, per connection |
  | Failed executions | Agent runs that ended in an error |
  | Response time | Time to first answer, median and slowest 5% |
  | Approval rate | Suggestions people accepted / suggestions shown |

- **Alerts:** an Inbox message to admins when the same thing fails twice in a row, at most once a
  day per problem.
- **Done when:** a failing test stops a deploy; at least 95% of the core workflows succeed in
  controlled testing; answer accuracy is shown separately.

### Stage 2: clean-up (roadmap point 1)

- **Remove unused files:** about 24 MB of pictures and videos, `public/js/app.js` and
  `public/css/cssbackup.css`, which no page uses.
- **Split the big page file:** `public/js/aculyze-studio.js` (8,200 lines) becomes one file per
  page.
- **No visible change,** checked in the browser on computer and phone after each part.

### Stage 3: many companies (missing from the roadmap)

- **Data kept apart:** every saved record belongs to one company, and every query is limited to
  the viewer's company.
- **Per-company settings:** connections, targets, holidays and settings belong to each company.
- **Existing data moves over:** today's data becomes the first company, without loss.
- **Tests that try to read another company's data** must fail.
- **Done when:** two test companies with the same people and deals never see each other's
  numbers.

### Stage 4: common sales data model (roadmap point 2)

- **One Aculyze model** for leads, contacts, accounts, opportunities, activities, products,
  targets and orders/revenue, with the fields from the roadmap.
- **A connector layer:** each source converts into the model. Sales Health, the advisor and the
  reports read only the model, never a CRM directly.
- **The LMS moves onto the model first,** then **Excel/CSV import**, the quickest way to serve a
  customer without a supported CRM.
- **The Customer Inbox deals:** a decision is needed on whether they join the model or stay
  separate.
- **Required for every connector:** field mapping, duplicate detection, a clear source of truth,
  scheduled and manual sync, retry, sync history with errors, and access by role.
- **Read-only first.** Two-way sync is the hardest part, and is added only where a customer needs
  it and allows it.
- **Acceptance test (from the roadmap):** a change to an opportunity in the source appears in
  Aculyze with its owner and history kept, its source and the last-sync time shown.

### Stage 5: deal health score with reasons (roadmap point 3)

- **A rules-based score per open deal,** 0 to 100, with the roadmap's starting weights:
  engagement 20%, stage 25%, budget 15%, decision-maker 15%, follow-up 15%, history 10%.
  These are starting weights, to be adjusted against the customer's own history.
- **Reasons and a next action** shown with every score, as in the roadmap example.
- **Three measures kept apart:** deal health score, closure probability and revenue forecast. Each
  is named and explained where it appears. The current "Target success probability" is
  renamed to make clear it's about the month's target.
- **The data has to exist first:** budget, decision-maker and expected close date must be
  recorded in the LMS or CRM. A factor without data counts as "unknown", never as a guess.
  The LMS also needs a "won on" date.
- **A trained prediction model comes later,** only when there is enough win and loss history, and
  only after testing by industry and stage. Until then everything is labelled as an estimate.

### Stage 6: ROI dashboard and value report (roadmap point 4)

- **Before and after:** follow-up time, leads without follow-up, proposal time, opportunity
  ageing, lead conversion and salesperson productivity. For LMS customers, the "before" comes
  from the 12 months already copied.
- **The five indicators:** hours saved, fewer overdue follow-ups, faster proposal response, better
  lead-to-opportunity conversion, revenue from neglected opportunities.
- **A monthly value report:** work done by AI, time saved with how it was calculated, follow-ups,
  deals at risk, actions accepted, and business results where they can be measured.
- **Measured results come first.** Fewer overdue follow-ups and less ageing can be measured
  directly. Hours saved is an estimate and is labelled as one. Verified money is never mixed with
  estimates.

### Stage 7: pilot onboarding (roadmap point 5)

- **By hand first:** the first pilot customers are onboarded with a written checklist that follows
  the roadmap's six steps (company, connect, map, check data, configure, test and activate).
- **Templates and demo data:** for manufacturing, distribution and IT services, with standard field
  mappings and sample workflows; demo data for trials.
- **Measure real onboarding times** before promising 1 to 3 working days.
- **The wizard comes later:** it is built once the steps that repeat across customers are known.

### Stage 8: external CRMs (roadmap point 2)

- **Zoho CRM first,** then HubSpot, then Salesforce and Dynamics 365, then generic REST and
  webhooks. Each one only converts its data into the stage 4 model.
- **Sign-in with OAuth** where the CRM offers it.
- **Order set by the pilots:** the order follows what pilot customers actually use.

### Stage 9: positioning in the product (roadmap point 6)

- **Name and words:** the Studio's name, home page and login speak of Sales Intelligence and the
  customer's problems.
- **Sales comes first:** the sales pages lead the menu, and the other AI employees move under one
  group.
- **No feature is removed.**

## What stays the same

- Plain HTML, CSS and JavaScript on Node, with no React.
- Each stage is approved before it's committed and pushed.
- Saved data stays in Postgres or the document store, never in files on Render.
- Every new SQL update lists its columns by name.
- Company names are never sent to the AI service.

## Open questions for the manager

1. Is the proposed order right? Should serving many companies (stage 3) come before the data
   model, or wait until a second customer is signed?
2. Which functions count as "core" for each agent, and who writes the test questions with the
   correct answers?
3. Who changes the LMS, for the "won on" date and the budget, decision-maker and close-date fields?
4. Should the Customer Inbox deals join the common data model, or stay separate?
5. Is there a first pilot customer, and do they use the LMS, Excel or another CRM?
6. What should customers be told about data privacy: where data is stored, what is sent to AI
   services, and the DPDP Act (India's personal data law)?
