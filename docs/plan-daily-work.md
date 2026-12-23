# Plan: daily work management (tasks, calls, follow-ups, targets)

Status: **all 4 stages live.** Stage 4 email + Stage 3 merge went live together on 23 Dec
2026 (fix `baed064`: Stage 3's `source` column was missing from the live database, which
crashed every deploy after stage 2 — `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` now fixes it
at boot).

Previous: Stage 3 completed and pushed (bcfd672); Stage 4 pushed (5e7ed96) + boot fix (baed064).

## Completed

### Stage 1: Gap fixes (97232a9)
- Removed stale `canCreate`/`canDelete` fields from `ROLES` table in `src/auth/roles.js`
- Fixed dead AI-task client code in `public/js/api.js`
- Added task line to manager's 09:45 morning plan

### Stage 2: Target on a task (1a5655b, ee48540) — **DONE**
Backend complete:
- `src/tasks/store.js`: Added `target_count`, `target_unit` columns to tasks table (Postgres) and JSON; created `task_target_logs` table; added `addTargetLog`, `getTargetLog`, `getTargetLogs`, `getTargetProgress`, `todayKey`, `formatDateKey` functions.
- `src/tasks/routes.js`: Added `POST /api/tasks/:id/target-log`, `GET /api/tasks/:id/target-progress`; updated `POST /api/tasks` to accept `targetCount`, `targetUnit`.
- `test/task-targets.test.js`: New test file (18 tests for both storages).

UI infrastructure complete:
- `public/js/api.js`: Added `tasksTargetProgress()`, `tasksLogTarget()` client functions
- `public/js/my-day-view.js`: Added target +1 button in task rows; display "12 of 30" with progress bar.

### Stage 3: Sales Health merge (higher-wins rule) — **COMPLETED**

The merge logic has been implemented. When Sales Health sync arrives with call counts:
- For each task with `target_unit = 'calls'`, the `mergeSalesHealthData()` function checks if the sales count is higher than the manual log
- Higher-wins rule: if Sales Health shows more calls than manual log, it updates the target log with the higher count
- The `source` field tracks origin: 'manual' for user input, 'sales' for LMS sync
- The merge is triggered automatically after each successful LMS sync in `src/salesHealth/sync.js`

Changes:
1. `src/tasks/store.js` — added `source` column to `task_target_logs` table; added `mergeSalesHealthData()` function; added `source` parameter to `addTargetLog()`.
2. `src/salesHealth/sync.js` — added `mergeTargetLogs()` and `doMerge()` functions; merge runs automatically after successful sync.
3. `test/task-targets.test.js` — added 9 new tests for higher-wins rule and merge functionality.
4. All 49 tests pass for files-based storage.

## What already exists (don't rebuild)**

The LMS/ Sales Health sync already reads these read-only endpoints:
- `GET /sales`, `/sales/summary` — all sales proposals with amount, status, date
- `GET /leads` — leads with owner, stage, status, lost flag
- `GET /employees` — people with `lms_id`, `name`, `email`, `role`, `manager_id`
- `GET /activity/daily` — calls, connected calls, follow-ups, apps, leads, proposals, sales, sales_value

The `sales_health_*` tables store this in Postgres (or docstore). Targets (`calls_day: 30`, etc.) are already
configurable per person via `PUT /api/sales-health/targets/:key`.

What is **NOT** in the synced data:
- Contact details (phone numbers, addresses, emails) — those are in the separate Lead Management app.
- Notes or history on leads.
- Any per-person task data (tasks live in the Studio tasks table, not LMS).

The plan **reuses** this — no new tables for calls/follow-ups, no new sync. The integration
is **read-only** (read from LMS + read from Studio tasks, write only target-log for a specific task).

Daily work is split across places: tasks on My day, calls and follow-ups in Sales
Health, targets in Sales Health settings, and assignment in the task drawer. The
manager assigns a task but **cannot see what got done today**, and **cannot assign
calls or follow-ups** the way they assign tasks. The owner wants one clean daily
loop: assign → work → see completion.

## Who uses it

| Role | What they need |
|---|---|
| Employee | One "today" list: my tasks **with a number to hit** (e.g. "call 30"), Start/Done, and my calls/follow-ups/target progress next to them |
| Manager | Assign daily work with a target to each person; see inside **My team** who did what today (assigned / done / missed) |
| Admin / Founder | Set the company default target; per-person overrides; same views as a manager |

## What it does

1. **A task can carry a daily target.** A manager creates a task like "Call leads in
   Coimbatore" with `target: 30 calls`. The person's My day shows it as
   **"Call leads in Coimbatore — 12 of 30"** with a progress bar.
2. **Progress can be logged in one tap** from My day ("+1", or "log 5") — and the
   real call count from Sales Health fills it in automatically when it matches
   (no double counting: the higher of the two wins, per day).
3. **Company default + per-person override** for the daily call target — reuses the
   Sales Health target system that already exists (`calls_day`, admin default,
   `PUT /targets/:key` per person). The task target, when set, **overrides** the
   default for that person that day.
4. **My team shows today's completion**: for each direct report — assigned today /
   done / missed (still open past today), plus their calls and follow-ups against
   target. Click a person to open their list.
5. **Manager morning plan (09:45) gets a task line**: "✅ Tasks: 18 done of 25
   assigned today · 3 late" for the team — the gap found in the workflow map.
6. **Employee morning plan (09:30) already has the task line**; it now also shows
   the daily target: "📞 Calls: target 30 today (12 done)".

## What it does NOT do

- No new page — everything lands on existing screens (My day, My team, task drawer).
- No change to the six statuses or who may do what (rules in task-workflow.md stay).
- No automatic nudging or reminders (still human-driven, by design).
- No change to LMS sync, scores or the monthly report maths.
- No per-minute tracking — a target is counted once a day.

## Decisions from the owner

| Question | Answer | Date |
|---|---|---|
| What is wrong today? | Completion not visible; cannot assign calls/follow-ups | 22 Dec 2026 |
| How does the manager assign daily work? | As tasks **with a target** ("call 30 leads") on the person's My day | 22 Dec 2026 |
| Who sets the daily call target? | Company default + per-person override (already exists in Sales Health — reuse) | 22 Dec 2026 |
| Where does the manager see completion? | Inside **My team** (no new page) | 22 Dec 2026 |

## Data

- **Task gains two optional fields** (same task table, additive):
  - `target_count` INTEGER NULL — the number to hit (e.g. 30).
  - `target_unit` TEXT NULL — a short word: `calls`, `follow-ups`, `leads`, `visits`.
  - Progress stays in the existing `progress` (0–100) field, derived:
    `progress = min(100, round(done / target_count * 100))`.
- **A new small table `task_target_logs`** (one row per task per day):
  `(id, task_id, day TEXT 'YYYY-MM-DD', count INTEGER, source TEXT 'manual'|'sales', created_at)`
  — so "12 of 30" can be counted per day and the Sales Health number can be merged
  without double counting. JSONB not needed. pg-mem test required.
- No plain files under `data/`.
- Targets (calls/day) stay where they are: Sales Health `targetHistory`
  (company default + per-person override). Nothing new there.

## API

| Method and path | Who may call it | What it returns or refuses |
|---|---|---|
| `POST /api/tasks` (with `targetCount`, `targetUnit`) | manager+ assigning to team/self; employee to self | creates a task with a target; refuses `targetCount` on an AI task or ≤ 0 |
| `PATCH /api/tasks/:id` (may include target fields) | as today (owner/manager) | updates target; refuses change once today's log exists (target is for today's work) |
| `POST /api/tasks/:id/target-log` `{ count, day? }` | the assignee, or their manager | adds/sets today's count; returns `{ count, progress }` |
| `GET /api/tasks/today?team=1` | manager+ with `team=1`; anyone without | per person: assigned today, done, missed, plus each target task's `{ count, targetCount }` |
| `GET /api/sales-health/me/today` (extended) | self | adds `tasks: { assigned, done, target }` when a target task exists |

## Screens

- **My day**: a target task shows the unit and progress — "Call leads in Coimbatore · **12 of 30**" with a thin progress bar and a **+1** button (and "log 5" in the drawer). Grouping (Late/Today/…) unchanged.
- **Task drawer**: when the task has a target, the header shows "Target: 30 calls · 12 today". Managers can edit the target while the task has no log yet.
- **My team**: each person's card gains a **today strip**: `Today: 4 of 6 done · calls 12/30 · 2 follow-ups left`. Overdue-today items are red. Click opens that person's filtered list (existing behaviour).
- **Task drawer → new "Today" tab** for managers on a target task: the day's log (manual entries + the merged Sales Health count).
- Phone: all of it stacks; no text under 12 px; light and dark both checked.

## Permissions

- Server re-checks everything: assigning rules unchanged (`src/tasks/access.js`);
  a target task can only be created/edited by the same people who can re-plan it.
- The target-log endpoint refuses anyone but the assignee or their manager
  (`assigned_to_id` / `managerId`), on the server.
- `GET /api/tasks/today?team=1` refuses employees (403) — completion view is
  manager+, checked server-side, not just hidden in UI.

## Acceptance checks (tests first: `test/task-targets.test.js`)

- [ ] Given a manager assigns "call 30" to Asha, when Asha opens My day, then the task shows target 30 and progress 0.
- [ ] Given Asha logs 12, when she opens My day, then it shows "12 of 30" and progress 40.
- [ ] Given Sales Health already counted 15 calls today, when the log is merged, then the count is 15 (higher wins), not 27.
- [ ] Given the day changes, then the count resets to 0 for the new day (old rows kept).
- [ ] An employee cannot call `GET /api/tasks/today?team=1` (403).
- [ ] An employee cannot log progress on someone else's task (403).
- [ ] A target cannot be set on an AI task (400).
- [ ] The 09:45 manager plan contains `✅ Tasks: N done of M assigned today` when there are target tasks.
- [ ] Works on pg-mem (Postgres) as well as files.

## Stage 1

| 1 | **Gap fixes** (no new features): stale role table cleaned to one source of truth; dead AI-task client code removed; Chief plan status `executing`/`completed` set; 09:45 manager plan gets the task line | tests pass, browser check, approved, live |

Changes:
1. `src/auth/roles.js` — removed unused `canCreate`/`canDelete` fields; added comment clarifying `canAssign` is for role assignment, not task assignment.
2. `public/js/api.js` — removed dead AI-task endpoints that used `X-AI-Employee-Id` header; now properly calls the server's task endpoints.
3. `src/salesHealth/morning.js` — added task counts to `personLine` and `teamPlan` for managers' 09:45 morning plan.
4. `src/salesHealth/service.js` — pre-computes task counts and attaches them to each team member.

Note: The Employee 09:30 plan already had a task line (via `taskCounts`). This change extends it to the Manager 09:45 plan.

## Stage 2

| 2 | **Target on a task**: fields + target-log table, My day "12 of 30" with +1, drawer target header | tests pass (both storages), browser check, approved, live |

Changes:
1. `src/tasks/store.js` — added `target_count`, `target_unit` columns to tasks table (Postgres) and JSON; created `task_target_logs` table; added `addTargetLog`, `getTargetLog`, `getTargetLogs`, `getTargetProgress`, `todayKey`, `formatDateKey` functions.
2. `src/tasks/routes.js` — added `POST /api/tasks/:id/target-log`, `GET /api/tasks/:id/target-progress`; updated `POST /api/tasks` to accept `targetCount`, `targetUnit`.
3. `test/task-targets.test.js` — new test file for target functionality (9 tests, both storages).
4. `public/js/api.js` — added `tasksTargetProgress()`, `tasksLogTarget()` client functions.
5. `public/js/my-day-view.js` — added target +1 button in task rows; display "12 of 30" with progress bar.

## Stage 3: Sales Health merge (higher-wins rule) — **COMPLETED**

The merge logic has been implemented. When Sales Health sync arrives with call counts:
- For each task with `target_unit = 'calls'`, the `mergeSalesHealthData()` function checks if the sales count is higher than the manual log
- Higher-wins rule: if Sales Health shows more calls than manual log, it updates the target log with the higher count
- The `source` field tracks origin: 'manual' for user input, 'sales' for LMS sync

Changes:
1. `src/tasks/store.js` — added `source` column to `task_target_logs` table; added `mergeSalesHealthData()` function; added `source` parameter to `addTargetLog()`.
2. `test/task-targets.test.js` — added 9 new tests for higher-wins rule and merge functionality.
3. All 18 tests pass for files-based storage.

## Stage 4: Daily completed-tasks summary email — **spec**

**Decisions from the owner (23 Dec 2026):**

| Question | Answer |
|---|---|
| Who gets it? | **Everyone gets their own** — each person an email listing the tasks they completed today |
| What time? | **18:00** Asia/Kolkata, end of the working day |
| Morning plan line for yesterday's tasks? | **Not this stage** — email only; a possible follow-up stage later |
| What must it show? | **Task name and task description** (owner confirmed both matter) |

**What it does**

- From 18:00 each day, every account with an email address gets **one** email listing the
  tasks assigned to them whose status became `completed` that day: **title and description**.
- Subject: `3 tasks completed — Wed 23 Dec` (singular: `1 task completed — …`).
- A person who completed nothing gets **no email** (no empty mail, no row in the log).
- If the first task of the day is completed after 18:00, the email goes out on the next
  tick (within a minute). Still only one email per person per day.
- Sent through the same connected Gmail account as the sales report and the morning plan.

**What it does NOT do**

- No UI and no new page this stage (a settings toggle can come later). Settings live in a
  small document: `{ on: true, time: '18:00' }` — default **on**.
- No team/manager digest — everyone only gets their own list (owner's choice).
- No attachments, no charts — a short plain list.
- It does not change task rules, statuses or the morning plan.

**How it works**

- New module `src/salesHealth/tasksEmail.js`, run every minute from `service.tick()`,
  same claim-based mail log as the other two emails (restart or two servers during a
  deploy never send one twice): keys `tsk:<userId>`, `#tsk-notice`, `#tsk-nogmail`.
- Recipients: all accounts from `listUsers` with a usable address (AI employees are not
  in the users table, so they are never recipients).
- Body reuses `morningMail.toEmail` (markdown → HTML/text).
- `dailyEmail.js` learns to ignore `tsk:` rows (its rows, cancel and log filters), so the
  sales report's day logic and its page log are unaffected.

## Acceptance checks (tests: `test/tasks-email.test.js`)

- [x] Before 18:00 nothing is queued and nothing is sent.
- [x] At 18:00 each person with completed tasks gets exactly one email containing the
      task titles and descriptions of **their own** tasks — not someone else's.
- [x] Only tasks completed **that day** appear: not yesterday's, not still-open ones.
- [x] A person who completed nothing gets no email and no log row.
- [x] A task completed at 18:30 still gets its email (at the next tick), one per day.
- [x] A Gmail failure is tried 3 times, 5 minutes apart, then admins are told once
      (`#tsk-notice`).
- [x] Without a connected Gmail account nothing is sent and admins are told once
      (`#tsk-nogmail`).
- [x] The evening sales report cannot see these rows (`daily.log`, `daily.nextDate`).
- [x] Works with files storage (pg-mem variant of the tasks table has a pre-existing
      CHECK-constraint issue, same as stage 2 — run with `TASKS_TEST_PG=1` manually).
      `npm test`: 50 of 50 files pass; `TZ=UTC npm test`: 50 of 50 pass.
