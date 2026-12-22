# Task workflow — how it works today

Status: reference, written 22 Dec 2026 from the code (not from memory).
Source: `src/tasks/`, `src/auth/roles.js`, `src/chiefOfStaff/`, `src/agents/`,
`src/execution/`, `src/salesHealth/`, `public/js/tasks-view.js`, `public/js/my-day-view.js`.
If code and this document disagree, the code is right — update this file.

This is the "one place" map of the task workflow for employees, managers and AI
employees. The redesign plan is [plan-daily-work.md](plan-daily-work.md).

---

## 1. The life of a task

```
create → todo → in_progress → pending / under_review → completed
                                   (pending: waiting_for_info | awaiting_approval | blocked)
                                 cancelled (terminal)
```

- **Overdue** = not completed and past its due date. There is **no automatic
  reminder** at the due date (only the automations "overdue" trigger can start an
  AI task, once per task, if a manager turned it on).
- `completed` stamps `completed_at`; undoing clears it.
- Every create and status change is written to the reliability event log.
- Comments and an activity log sit on every task.

**Status rules differ by who moves it:**

| Who | Rules |
|---|---|
| AI employee | Strict transition table (`PATCH /api/tasks/:id/status`). `todo`→`in_progress`/`cancelled`; `in_progress`→`pending`/`under_review`/`completed`/`cancelled`; `pending`→`in_progress`/`under_review`/`cancelled`; `under_review`→`completed`/`pending`/`cancelled`. |
| Person | No transition check — any status to any status. My day's Start/Done/Undo and board drag-and-drop rely on this. |

## 2. Who may do what (server-enforced)

Team = one level only, from `managerId` ("Reports to" in Admin).

| Action | Employee | Manager | Admin / Founder |
|---|---|---|---|
| See tasks | own + ones they gave | own + direct team + ones they gave | everything |
| Create / assign a person | only to self | self + direct team | anyone |
| Give work to an AI employee | no | yes | yes |
| Edit: status, progress, description, pending reason | own tasks | own + team | all |
| Re-plan: title, priority, dates, assignee, deliverable | no | own + team | all |
| Delete | no | no | yes |
| Comments, activity | anyone who can see the task | same | yes |
| Monthly report | no | own + team | everyone |
| Run an AI employee on a task | only tasks they asked for | any AI task | any |
| Decide an AI approval | only the person who started the run | same | same |
| Chief of Staff plans, staff monitor, follow-ups | no | yes | yes |

## 3. The screens

**Tasks › My day** (everyone)
- Your own tasks grouped: **Late / Today / This week / Later / No due date**.
- One-tap **Start** (`todo`→`in_progress`), **Done** (→`completed`), **Undo** (→`todo`).
- Quick-add line: due = Today / Tomorrow / This week / No date, always assigned to self.
- **Waiting on others** = open tasks you gave away. **Done in the last 7 days**.
- **Today's sales** card: Calls / Follow-ups / Month (from Sales Health, `GET /api/sales-health/me/today`).

**Tasks › My team** (managers, admins, founders)
- One card per direct report: open / late / done-in-7-days; click to filter.
- Table or Board (drag between columns), search, filters, Excel/PDF export, monthly report.

**Tasks › Company** (admins, founders)
- One row per manager's team plus "No manager set".

**Task drawer** (anyone who can see the task)
- Employees can change only status and details — title, assignee, priority and due are
  locked with a hint that a manager can change them.
- Choosing `pending` asks "What is it waiting on?".
- AI tasks show a panel: **Run with AI**, live steps, approval card, **Accept result**
  or **Ask for changes**. Delete button for admins/founders only.

## 4. AI employees and tasks

- **Ask** (Chief of Staff page) or **"Make this a task"** on an Inbox message →
  an AI task is created and a run starts. Managers/admins/founders only.
- **Chief of Staff plan**: draft → human **Approve and create tasks** → tasks are
  created with dependencies. A draft never creates tasks by itself.
- During a run the AI can: submit a result (→ `under_review` + Inbox message with an
  "Open task" button), ask for info (→ `pending/waiting_for_info`), request approval
  (→ `pending/awaiting_approval`; only the initiator can approve), fail
  (→ `pending/blocked`), or create a **follow-up task for a person**.
- **A human always accepts or sends it back — the AI cannot complete its own work.**

## 5. The Chief of Staff watching over it

- Attention list = **overdue / blocked / stalled** (stalled = no update for 3+ days →
  "could use a check-in").
- It only **suggests** nudge or reassign; a human clicks to apply. Nothing nudges by
  itself.

## 6. Morning messages

| When | To whom | Task content |
|---|---|---|
| 09:30 | each employee (Inbox + email) | `✅ Tasks: 2 due today, 1 late` — their own open tasks with a due date |
| 09:45 | each manager | **no task counts at all** — calls, follow-ups, month %, behind list only |

The My day "Today's sales" card shows Calls / Follow-ups / Month — deliberately **no**
Tasks line (see `docs/plan-morning-plan.md`).

## 7. Where targets live (Sales Health)

- Company default: `STARTER_TARGETS = { calls_day: 30, connected_day: 12, … }`,
  admins can change the default.
- Per-person override: `PUT /api/sales-health/targets/:key` (managers: their team;
  admins: everyone), with history so past days keep their number.
- The daily call target in the 09:30 plan comes from this, scaled by presence.

## 8. Known gaps (decided to fix — see plan-daily-work.md)

1. Humans skip statuses freely; AI must follow the table (two regimes).
2. The 09:45 manager plan has **no task line** — managers are not told about overdue
   or stalled work in the morning.
3. "Check-in" means two different things: Chief monitor's 3-day stall nudge, and the
   Executive Agent's daily number collection.
4. Stale role table in `src/auth/roles.js` contradicts the real task rules (employees
   *can* create tasks; delete is admin/founder). Task code uses its own constants —
   behaviour is right, but there are two sources of truth.
5. Dead code: old AI-task endpoints in `public/js/api.js` the server no longer has.
6. Chief plans never move past "Approved" — `executing`/`completed` are never set.
