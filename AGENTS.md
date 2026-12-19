# AGENTS.md: guide for AI coding agents (OpenCode, Claude Code and others)

Read this file first, every session. It explains the product, how the code is laid out, the rules
the owner expects, where the work stands, and how to build new work (spec-driven).

Last updated: 19 Dec 2026.

---

## 1. What the product is

**Aculyze Studio** (package name `zara-ai`) is a web app where a company's people and its
**AI employees** work side by side.

- **Zara**: an AI copilot panel on every page. Chat, web answers with sources, Gmail and Calendar,
  documents, images, voice, memory.
- **AI employees**: Chief of Staff, Executive Agent, Customer Executive, Research Analyst, Sales
  Development Rep, Data Analyst, Meeting Prep and Deck Designer. Each one does real work on tasks.
- **Sales**: Sales Health (LMS activity, then scores, targets, alerts and a daily email), Sales
  Outreach, Customer Inbox (WhatsApp, broadcasts, pipeline).
- **Tasks**: My day / My team / Company views. People only; AI work lives on the Chief of Staff page.
- **Reliability**: an event log, a Reliability tab on Agent Controls, alerts and test questions.

The owner's manager has set the direction: **"Aculyze Sales Intelligence"**. That means
reliability first, then a common sales data model, deal health, ROI and a 30-day paid pilot. See
[docs/plan-improve-studio.md](docs/plan-improve-studio.md).

Live site: https://aculyze-studio.onrender.com. GitHub `main` deploys to Render automatically.

---

## 2. Tech stack

| Part | What |
|---|---|
| Server | Node.js (CommonJS), Express, `server.js` mounts every router under `/api/...` |
| Front end | Plain HTML, CSS and JavaScript. **No React, no build step.** One page: `public/index.html` |
| Database | Postgres on **Supabase** (`DATABASE_URL` = Session pooler string, set in the Render dashboard). With no `DATABASE_URL`, files in `data/` are used (local dev) |
| AI models | `src/services/ai/router.js`: `AI_PROVIDER=hybrid` = NVIDIA (cloud) first, LM Studio (local) as fallback |
| Tests | `npm test` runs `scripts/run-tests.js`: each `test/*.test.js` in its own process. `pg-mem` stands in for Postgres |
| CI | GitHub Action `.github/workflows/test.yml`, Node 22 on Ubuntu, runs on every push |
| Hosting | Render (`render.yaml`): web service only, `APP_TIMEZONE=Asia/Kolkata`. The free Render database expired on 18 Dec 2026 |
| Tracing | Langfuse (off unless `LANGFUSE_ENABLED=true` and keys are set) |

---

## 3. Where things are

```
server.js                 app setup, router mounts, schedulers started after listen
src/
  auth/                   users, sessions (7-day cookie), roles.js (founder, admin, manager, employee)
  db/pg.js, db/docstore.js   Postgres pool; docstore = JSON documents in table app_documents
  tasks/                  store.js (SQL), routes.js (API), access.js (who sees and gives which task)
  chiefOfStaff/           planning, delegation, staff monitor (monitor.js)
  employees/              AI employee registry (/api/employees)
  agents/, execution/     AI employee runtime (tool loop, outcomes)
  agentControls/          pause, limits per AI employee
  reliability/            events.js (event log), dashboard.js, alerts.js, questions.js
  salesHealth/            LMS sync, scores, targets, daily report email
  lms/                    client for the company LMS API (read-only)
  customerExecutive/      website chatbot, knowledge, BM25 retrieval
  customerInbox/, whatsapp/, broadcasts/, deals/   messaging and pipeline
  research/, sdr/, data/, meetings/, deck/, documents/, memory/   AI employee features
  leadFinder/             Lead finder: sources.js (OpenStreetMap, web, Google Places), govt.js (company register
                          on data.gov.in, with DATA_GOV_IN_KEY), store, service, routes;
                          businesses.js = our own business list (table lf_businesses); migrate.js;
                          agent/ = our own browsing agent (browser.js safe fetch, reader.js, ai.js, score.js, line.js)
  services/ai/            provider.js, nvidia.js, lmstudio.js, router.js, usage.js, structured.js
  integrations/           Google (Gmail, Calendar) tokens, encrypted
public/
  index.html              every page is a <section class="agent-view"> in this one file
  js/aculyze-studio.js    starts the page: sidebar, Zara panel open/close, page switching (setView),
                          starts every page script (about 650 lines)
  js/studio/              one file per area of the page: core.js (shared state, page elements,
                          toast, confirm box, helpers), zara.js, inbox.js, channels.js,
                          sales-agent.js, settings.js, auth.js, admin.js, apps.js,
                          sales-dashboard.js
  js/<page>-view.js       one script per page (tasks-view.js, my-day-view.js, chief-view.js, ...)
  css/ui.css              current design system: put NEW styles here
  css/theme-aurora.css    Aurora theme tokens (light and dark)
  sw.js                   service worker (offline cache)
test/                     one file per area, *.test.js
docs/                     plans, specs, to-do list (see section 7)
android-twa/              Android app wrapper (Bubblewrap TWA)
zara-pex/                 separate Next.js app, not part of this server
```

---

## 4. How to run and check

```bash
npm install --legacy-peer-deps
npm start                      # http://localhost:3000 (PORT to change)
npm test                       # all tests (about 2 minutes, 47 files)
npm test -- tasks              # only test files whose name contains "tasks"
TZ=UTC npm test                # run once in UTC too: CI runs in UTC
```

- Tests strip real API keys. They never call real models or outside services.
- A test file that covers both storages runs itself a second time with an env flag, so the same
  checks also run on pg-mem (Postgres).
- In route tests, the test app sets `req.user` from an `X-Test-User` header.
- For UI changes, check the page in a browser on a **copy** of the app: computer and phone sizes,
  light and dark theme, no script errors in the console.

---

## 5. Rules the owner expects (follow every time)

### Working with the owner
- Explain in **plain, simple words**. Short updates at each big step.
- **Commit and push only when the owner asks.** Each part or stage needs its own "yes".
- End a message that needs approval with the question in its own paragraph, naming the action
  and the target. For example: "Do you want me to commit stage 2 and push it to GitHub main?"
- **Don't make product decisions for the manager.** Plans are proposals. Ask when a choice is
  the owner's or the manager's.
- Big changes go in **stages**. One stage is built, tested, approved, pushed, and checked live
  before the next one starts.

### Git
- Never add these to git: `.agents/`, `.claude/`, `Aculyze Studio - What Your AI Can Do.docx`/`.pdf`,
  `powerpoint-deck-designer.zip`, `skills-lock.json`, `undefined/`, `.env`, `.env.example`
  (it holds a real key), `data/`.
- Add files by name, never `git add -A` or `git add .`.
- **Trap:** `.gitignore` has `test-*`, so a new file named `test-something.js` is silently left
  out. After each commit run `git show --stat HEAD` and check every new file is there; use
  `git add -f` for such files.
- After pushing, wait for the GitHub check (`gh run list`, `gh run watch`), then check that the
  live site serves the new version.

### Storage (Render wipes the disk on every deploy)
- Anything saved must go in a Postgres table or through `docstore.readJson/writeJson`. **Never**
  write a plain file under `data/`.
- Send JSONB values to Postgres as `JSON.stringify(...)`. Add a pg-mem test for any new store
  with JSONB columns.

### Security
- Any SQL `UPDATE ... SET` built from object keys must use a **whitelist of column names**. Never
  loop over `req.body` keys. This bug class has come back several times.
- Check permissions **on the server**, not only by hiding buttons. Roles are in `src/auth/roles.js`;
  task visibility is in `src/tasks/access.js`.
- Never print or commit API keys. The LMS key is in a local file outside the repo: ask the owner.
  Scripts may use it only for read-only GET requests to the LMS API.
- Keep the owner's private data (name, email, company) out of outside services.

### Design
- Plain HTML, CSS and JS. **No React** and no build tools.
- Calm Aurora theme: indigo primary, a colour for each AI employee (`--agent-*`), solid work screens.
- No text smaller than 12 px. Must work on a phone and in dark mode.
- New styles go in `public/css/ui.css`, using the existing tokens.
- Files in `public/js/studio/` must never import `aculyze-studio.js` (the page loads it with
  `?v=`, so an import without it would start a second copy of the app). They reach its
  functions through the stubs in `studio/core.js`. `test/frontend-imports.test.js` checks that
  every imported name exists.
- **When any file in `public/` changes:** raise the `?v=` number in `public/index.html` (now
  `20261231i`; format date plus letter) and the cache name in `public/sw.js` (now `aculyze-v30`).
  Otherwise users keep the old files.

### Model code
- Parse model JSON with `src/services/ai/structured.js` (`generateJson`), not ad hoc.
- Tag model calls with `usage.withSource(...)` so usage and traces know which feature made them.

---

## 6. Where the work stands (18 Dec 2026)

**Done and live**
- Phases 01 to 05 (AI employees, tasks engine, Zara, Customer Inbox, Sales Health, daily email,
  Astryx-style redesign).
- Phase 06 stage 1, reliability: tests and CI, event log, retries, Reliability dashboard, alerts,
  core workflows draft, test questions.
- Tasks redesign, all 4 stages: AI work moved to Chief of Staff; My day; My team and Company;
  server rules (employees give tasks only to themselves; managers to themselves and their direct
  team; admins and founders to anyone).

**Next: waiting on the manager** (see [docs/todo-next-session.md](docs/todo-next-session.md))
- Confirm [docs/core-workflows.md](docs/core-workflows.md), decide who writes test questions,
  confirm the stage order.
- Then Phase 06 **stage 2: clean-up**, and after that stages 3 to 9 in
  [docs/plan-improve-studio.md](docs/plan-improve-studio.md): many companies, common sales data
  model, deal health score, ROI dashboard, pilot onboarding, outside CRMs, positioning.

**Morning plan** ([docs/plan-morning-plan.md](docs/plan-morning-plan.md)): all 4 stages
live (stage 4 = `76169d7`). Employees get their calls target, follow-ups, month target and
tasks at 09:30 (Inbox and email), managers get a team plan at 09:45, and Tasks › My day has a "Today's sales"
card (`GET /api/sales-health/me/today`).

**Lead finder** ([docs/plan-lead-engine.md](docs/plan-lead-engine.md), 8 stages): stage 1 live
(page in Sales, `/api/leads`); stage 2a live: the browsing agent reads each new lead's own website; stage 2b built:
our own business list `lf_businesses`, AI line, LinkedIn links
(`src/leadFinder/agent/`); stage 2c live: the government company register as a source (`DATA_GOV_IN_KEY`); stage 3a built:
statuses, one owner, move (managers and admins), delete, do-not-contact, activity log, CSV. It opens only public addresses (checked when connecting, NAT64 unpacked)
and follows robots.txt. Never scrape LinkedIn, Google Maps pages, Justdial or IndiaMART.

Giving work to AI employees (Tasks, Ask, Automations) is for managers, admins and founders only;
the server enforces it.

**Open decisions for the owner:** open sign-up (anyone can make an account), no limit on wrong
passwords, sign-out doesn't end the 7-day session cookie.

---

## 7. Documents in `docs/`

| File | What |
|---|---|
| `todo-next-session.md` | **Start here.** What's done, what's next, checks, open decisions |
| `plan-improve-studio.md` | Phase 06 plan, following the manager's roadmap (9 stages) |
| `manager-workflows.md` | The manager's workflows for employee, manager and CEO |
| `core-workflows.md` | Draft: what each AI employee must do reliably |
| `plan-tasks-redesign.md` | Tasks redesign (done): a good example of a plan |
| `plan-morning-plan.md` | Morning plan for employees and managers (all 4 stages live) |
| `plan-split-studio-js.md` | Phase 06 stage 2 part 2: split `aculyze-studio.js` into `public/js/studio/` (done) |
| `plan-lead-finder.md` | Lead finder page: find local businesses (stage 1 built) |
| `plan-lead-engine.md` | Lead engine: the bigger Lead finder plan, 8 stages (stage 2a built) |
| `research-sellbird.md` | Research on Sellbird (AGPL: ideas only, no code) and suggested Lead finder stages 2 to 4 |
| `phase-*.md` | Older specs for each phase |
| `spec-template.md` | Template for new specs (see section 8) |

---

## 8. How to build new work: spec-driven development

Every feature follows the same path. Don't jump straight to code.

1. **Understand.** Read `docs/todo-next-session.md`, the plan for that area, and the code it touches.
2. **Interview, if anything is unclear.** Ask the owner short multiple-choice questions. Record the
   answers in the spec. Never guess a product decision.
3. **Write the spec** in `docs/` using [docs/spec-template.md](docs/spec-template.md). It covers:
   why, who uses it (by role), what it does, what it does NOT do, data and API changes,
   permissions, acceptance checks, and stages. Get the owner's OK.
4. **Write the acceptance checks as tests first** where you can (`test/<area>.test.js`). Cover
   each role (employee, manager, admin, founder) and both storages (files and pg-mem) when data
   is saved.
5. **Build one stage.** Keep server rules on the server. Follow section 5.
6. **Check it:**
   - `npm test` and `TZ=UTC npm test` all pass
   - a browser check on a copy, for each role, on computer and phone, light and dark
   - no console errors
   - the version raised if `public/` changed
7. **Report** in plain words: what changed, what the checks showed, anything the owner must do.
   Then ask for approval to commit and push.
8. **After approval:**
   - commit (named files only)
   - `git show --stat HEAD`
   - push
   - wait for the GitHub check
   - confirm the live site serves the new version
   - update `docs/todo-next-session.md`
9. Next stage only after the owner says so.

A spec is the source of truth. If the code must go against the spec, stop and ask. Then update
the spec first.

---

## 9. How to set a person's manager (Admin page)

Teams on Tasks (My team, Company) and on the Chief of Staff page come from each user's manager.
In the app this is the **"Reports to"** column. Only an admin or founder can change it.

1. Sign in as an admin or founder.
2. Open **Admin**. It is at the bottom of the left sidebar, near Settings.
3. The table shows **Name, Email, Role, Reports to, Added** for every user.
4. For each employee, choose their manager in **Reports to**. It saves straight away and shows
   a message such as "Asha now reports to Maya".
5. Do the same for each manager: their **Reports to** is the founder or their own boss.
6. Leave the founder on **Nobody**.

| Name | Role | Reports to |
|---|---|---|
| Owen | Founder | Nobody |
| Maya | **Manager** | Owen |
| Asha | Employee | Maya |
| Nia | Employee | Maya |

Rules to keep in mind:
- **The boss needs the Manager role.** The person others report to must be **Manager**, Admin
  or Founder in the **Role** column. An Employee who has people reporting to them still gets no
  My team tab and can't give them tasks.
- **One level only.** A manager reaches only their direct reports, not the people under them.
- **Reload after changes.** A manager with the app already open should reload the page to see
  their new team.
- **No one left out.** Anyone left on Nobody (except the founder) shows as "No manager" on the
  Company tab. Only admins and founders see their tasks.

For agents and scripts: the same field is `managerId`, set with `PATCH /api/auth/users/:id`
`{ "managerId": "<user id>" }` (or `null`) as an admin or founder. Server rules that use it live
in `src/tasks/access.js`.
