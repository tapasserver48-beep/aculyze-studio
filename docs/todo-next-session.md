# To do: next session

Updated on 24 Dec 2026. Plan: [plan-improve-studio.md](plan-improve-studio.md) (Phase 06,
following the manager's roadmap). The manager's workflows by level:
[manager-workflows.md](manager-workflows.md).

## Sales Intelligence incremental stages

- [x] Stage 4.1: hardened Sales Intelligence LMS loading (live, `cdc93cc`)
- [x] Stage 4.2: dashboard filters and independent table pagination (live, `54ce445`)
- [x] Stage 4.3: grounded Sales Agent date queries, hot leads, open proposals and comparisons (live, `1a7a701`)
- [x] Stage 4.4: LMS-based next-action recommendations with confirmation-gated task creation (live, `ba65a1e`)
- [x] Stage 4.5: recommendation lifecycle, team assignment and duplicate-task protection (live, `1337c7b`)

### Phase 06 Stage 3: per-company deployment isolation

- [x] Stage 3.1: company identity, deployment configuration and LMS cache isolation (live, `1a0c313`)
- [x] Stage 3.2: production configuration health gate for company identity and HTTPS domain (live, `29c0249`)
- [x] Stage 3.3: admin deployment readiness checklist and recovery guidance (committed locally, not pushed)

## Done so far (all live)

| What | Commit |
|---|---|
| Sales Health dashboard, stages 1 to 4 (all 8 sections) | `2f24e1b`, `b95a1dc`, `c6fa4b7`, `a0fd786` |
| Phase 06 plan, following the manager's roadmap | `e5186c2` |
| 1a: `npm test` and a GitHub check on every push | `150bb43`, `21bd5de` |
| Two Node 22 fixes the check found (₹3.20L, report order) | `132ed84` |
| 1b: tests for Tasks, login, LMS and app tokens, with fixes | `8004ccf` |
| 1c: event log and one more try for app reads | `04f5b18` |
| 1d: Reliability tab on Agent Controls (six measures, connections, latest failures) and Inbox alerts to admins when the same thing fails twice in a row | `477b1d2` |
| 1e: core workflows draft for the manager, and test questions that make Answer accuracy | `5f9fde6`, `bd8dbc8` |
| Tasks redesign ([plan](plan-tasks-redesign.md)): AI work to Chief of Staff, My day, My team and Company, who sees and gives which tasks | `fd65df8`, `bc2a94a`, `77f4332`, `6069cdf` |
| AI usage day follows India time; Automations for managers and up only | `095d8f4`, `aeafcee` |
| AGENTS.md guide for OpenCode and other AI agents, and a spec template | `74b6aac`, `0414433` |
| Morning plan stages 1 to 3: employee plan 09:30, team plan 09:45, both also by email | `508ad38`, `7e676a0`, `0ef6920` |
| Database moved from Render (free plan expired) to Supabase | `1d90bc1` |

## First: set up the live site again (new Supabase database, 18 Dec)

The old Render database expired, so the live site started empty on Supabase. Only the admin
account exists. Do these on the live site:

- [ ] Admin page: add the people with their roles, and set each person's **Reports to**
  (AGENTS.md section 9)
- [ ] Sales Health › People and settings: run a sync, link each person to their LMS record, check
  targets (company sales value 750000), workdays and holidays
- [ ] Sales Health › People and settings › Workdays and alerts: Morning plan 09:30 and Morning team
  plan 09:45 are on
- [ ] Sales Health › People and settings › Daily email: connect the report Gmail again and turn the
  evening email on (the morning emails need it too)
- [ ] Each person: connect their own Gmail and Calendar in Apps, if they use them
- [ ] Render: delete the expired database `aculyze-studio-db` when sure nothing in it is needed
- [ ] Supabase free plan has **no automatic backups**: decide on Supabase Pro or regular exports
  once real data builds up

## Done: daily work plan, stages 1 to 4 (all live, 23 Dec)

Plan: [plan-daily-work.md](plan-daily-work.md) (owner interviewed 22–23 Dec). A daily loop:
assign → work → see completion, plus an evening recap by email.

- [x] Stage 1: gap fixes (live, `97232a9`)
- [x] Stage 2: target on a task — "12 of 30" with +1, `task_target_logs` (live, `1a5655b`, `ee48540`)
- [x] Stage 3: Sales Health merge, higher-wins rule for call counts (live, `bcfd672` via `baed064`)
- [x] Stage 4: daily completed-tasks email at 18:00 — task name + description, one per person
  per day, nobody gets an empty mail (live, `5e7ed96` via `baed064`; 10 tests)
- Lesson: the `source` column crash — `CREATE TABLE IF NOT EXISTS` never alters an existing
  table. New columns on existing tables need `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, and
  the pg-mem variant must actually run for schema changes (`npm test` runs it files-only today).

## Done: the morning plan (all 4 stages live)

Plan: [plan-morning-plan.md](plan-morning-plan.md) (owner interviewed 18 Dec, commit `53c4f2c`).
Employees get their morning plan at 09:30 (Inbox and email), managers a team plan at 09:45,
and Tasks › My day has a "Today's sales" card (calls, follow-ups, month) for people linked to
the LMS. The card shows only after the LMS links are set up again on the live site (see above).

- [x] Stage 1: employee morning plan in the Inbox, plus its settings row (live, `508ad38`)
- [x] Stage 2: manager team plan (live, `7e676a0`)
- [x] Stage 3: morning email (live, `0ef6920`)
- [x] Stage 4: "Today's sales" card on My day (live, `76169d7`)
- [x] Two messages at 09:30 (morning plan and overdue alert): the owner keeps both (19 Dec)
- Month numbers show ₹0 for everyone in December: expected. The team is not using the app for
  real sales yet; it goes to them for production in January 2027.

## Done: Phase 06 stage 2, clean-up

- [x] Part 1: removed 14 unused files, about 26 MB (live, `2858fdf`)
- [ ] Part 2: split `aculyze-studio.js` into one file per area, in 3 parts (2a, 2b, 2c):
  [plan-split-studio-js.md](plan-split-studio-js.md)
  - [x] 2a: core, settings, sign-in, Admin, Apps, old sales dashboard (live, `8487c9a`)
  - [x] 2b: Sales Agent, Inbox, channels (live, `2b5a586`)
  - [x] 2c: the Zara panel (live, `d7c779e`); `aculyze-studio.js` is now about 650 lines
- Stage 2 is done.

## Now: the Lead finder

The manager's idea, interview done 19 Dec: [plan-lead-finder.md](plan-lead-finder.md). The owner
said to start building on 19 Dec; the manager can still change the open points (defaults below).
Find local businesses with OpenStreetMap, free web search and AI reading their websites; a Leads
list with a fit score; send to Sales Outreach, the pipeline or CSV. Built after the clean-up.

- [x] Stage 1: search (OpenStreetMap + web search), Leads list, duplicates marked, page in Sales
  (built and checked 19 Dec; Google Places switches on by itself when `GOOGLE_PLACES_KEY` is set on Render)
- [x] Owner answered the Sellbird questions (19 Dec): all four signs, phone weighs most, calls
  first, read websites right after a search, one AI line, safe defaults for India's rules
- [ ] The owner said the plan was too small: the bigger plan is [plan-lead-engine.md](plan-lead-engine.md)
  (8 stages: own data index and website reader, one home for all leads with territories, call
  help, Lead Scout AI employee, visit map, watch and alert, results). Waiting for the owner's OK
- [x] Stage 2a: the browsing agent (safe browser, reader, AI helper with proof, score with
  reasons); built and checked 19 Dec
- [x] Stage 2b: our own business list (lf_businesses), the move of saved leads into it, the AI line,
  "Find on LinkedIn", the LinkedIn-from-search switch (off); built and checked 19 Dec
- [x] Stage 2c: the government company register (data.gov.in) as a source; built and checked 19 Dec
- [ ] Owner: get a free data.gov.in API key (sign up at data.gov.in, "My Account" › API key) and add
  `DATA_GOV_IN_KEY` on Render; until then the register is not asked
- [ ] Owner: the free web search returns junk; a Google Custom Search key (`GOOGLE_SEARCH_KEY`,
  `GOOGLE_SEARCH_CX` on Render) would let Lead finder find missing websites again
- [ ] Admin: write the "what we sell" note in Lead finder settings (the AI line uses it)
- [x] Sources upgrade, stage 1 (live, `42d270e`, 23 Dec): **Apify** as one more source in the same
  search — Google Maps places on the free plan ($5 a month, no card). Coverage test 23 Dec: 60 places
  from 3 searches → **85% phone, 62% website, 68% rated (avg 4.5★)**, $0.24 spent. Plan:
  [plan-lead-sources.md](plan-lead-sources.md). Tests + browser check passed (51 of 51, both TZs)
- [x] Owner added `APIFY_TOKEN` on Render (24 Dec); free cap 1,000 places/month, held in
  `lead-finder/apify-usage.json`. Each Apify actor has its own switch in the page's settings
- [x] Sources stage 2 (all live, 24 Dec): **2a** one switch per Apify actor, Google Maps on by
  default (`22e9dd6`); **2b** decision-maker contact from the lead's own website — ranked emails
  (the owner's own first, shared desks last), one `facts.decision` block with name/role/email/direct
  mobile, missed owner pages (Promoters) read too, "Decision-maker" line on the card (`4ab1def`,
  plan-lead-sources.md). Tests 52 of 52, both TZs. **Next:** Apollo API skipped for now (owner,
  24 Dec) — only the "Find in Apollo" button ships, see below
- [x] Lead finder redesign with Astryx rules (live, `8c70d02`, 24 Dec): search card with Area and
  Note folded away, cards with header/body/footer, empty state, 44 px controls on touch; plan note
  in plan-redesign-astryx.md stage 5
- [x] Apollo button + Lead finder simplification (built 24 Dec, awaiting push): "Find in Apollo"
  on each card (opens Apollo's own search; owner: skip the Apollo account for now, API path and
  scope — only when the website gave no email — documented in plan-lead-sources.md). Cards are
  lead info only: no status picker, no "More" menu, no "Give to team" (status still works in the
  Status filter and the CSV; note and next call show as plain info). Team pool section shows only
  when it has leads; pool cards keep Take/Give. `?v=20261231r` / `aculyze-v40`. Tests 52 of 52,
  both TZs; browser-checked desktop/phone, light/dark, 0 console errors
- [x] Stage 3a (live, `5749808`): working on leads (statuses, note and next call, one owner, move, delete,
  do-not-contact, activity log, CSV); built and checked 19 Dec
- [ ] Stage 3b: giving out — 3b-1 territories live (`af70033`, 21 Dec: managers set cities and kinds
  per person, panel on the Lead finder page); 3b-2 pool and giving out live (`592921d`, 22 Dec:
  25 new leads a day, Team pool with take/hand-out, "Give to team" by territory, W4.7 skips);
  next 3b-3 recycling (7-day no-action → pool + Inbox digest + 09:45 plan line, 90-day rest)
  — plan in plan-lead-engine.md
- [ ] Stage 3c: chatbot and Inbox leads join the list; Send to Sales Outreach; Add to the pipeline
- [ ] Someone at the company: confirm TRAI DND and DPDP Act rules before real use
- [ ] Manager: look at the plan; "what we sell" note (an admin writes it in the page's settings);
  daily limit (default 20 searches a person)

## Also next: waiting for the manager

Stage 1 (reliability) is built. What it needs from the manager before stage 2:

- [ ] Confirm or change the core workflows in [core-workflows.md](core-workflows.md)
- [ ] Decide who writes the test questions (20 to 30 per AI employee), then add them on
  Agent Controls › Reliability and mark the answers
- [ ] Confirm the order of stages in [plan-improve-studio.md](plan-improve-studio.md); stage 2 is the clean-up

## Checks for you

- [ ] Render: aculyze-studio, Settings, Build & Deploy, Auto-Deploy: **After CI Checks Pass**
- [ ] Sales Health: Targets > Company default > Sales value is 750000
- [ ] Sales Health: create one task from an advisor tip and find it on the Tasks page

## Open decisions (for you and the manager)

- [ ] Sign-up: anyone can create an account today (also with Google). Invitation only?
- [ ] A limit on wrong passwords, and ending sessions on sign-out (a copied cookie works 7 days)
- [ ] The questions at the end of [plan-improve-studio.md](plan-improve-studio.md) (order of stages, pilot customer, LMS changes)
- [ ] The questions at the end of [manager-workflows.md](manager-workflows.md) (step 6, discount limits, departments, lost-deal reasons, CEO role)

## Found, not yet fixed

Nothing open.

Closed (18 Dec): Automations are now for managers, admins and founders only, like Tasks and Ask.
Employees don't see the page, the server refuses them, and automations employees made earlier
are skipped (shown in their history) instead of running.

Checked and closed (18 Dec): AI token usage was thought to be wiped on each deploy. It is not: it
is saved in Postgres through the document store, now proven by a restart test. Its day now
starts at midnight in APP_TIMEZONE (India), not midnight UTC.

## To start the next session

Once the manager has answered, say: **"read docs/todo-next-session.md and start stage 2"**.
