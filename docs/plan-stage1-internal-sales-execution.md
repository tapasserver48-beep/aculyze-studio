# Spec: Internal sales execution scorecard

Status: approved by owner on 2026-12-26
Phase / stage: Phase 06 / Stage 1

## Why

Aculyze already assigns daily tasks, shows task progress, syncs LMS activity and
sends morning/evening messages. The internal team now needs one simple way to
see whether planned work was completed and whether that work is improving daily
sales execution.

The first success measure is more daily tasks completed.

## Who uses it

| Role | What they need |
|---|---|
| Employee | Their own daily completion, target progress and recent trend, with clear next action. |
| Manager | Direct reports' assigned, completed, overdue and target-progress numbers, plus people needing help. |
| Admin / Founder | Company-wide view, date range and exportable evidence for the internal pilot. |

## What it does

- Adds a scorecard using existing Tasks and Sales Health data.
- Shows daily assigned tasks, completed tasks, overdue tasks and completion rate.
- Shows target-task progress, including LMS call counts and manual target logs.
- Shows 7-day and 30-day trends for task completion and sales target progress.
- Shows managers which direct reports need attention, with reasons based on rules.
- Keeps employee data limited to the existing server-side visibility rules.
- Labels calculated productivity measures clearly as operational indicators, not causal proof of sales improvement.
- Allows an admin/founder to export the scorecard data for pilot review.

## What it does NOT do

- It does not change LMS calculations, Sales Health scoring or task permissions.
- It does not rank employees publicly by a new AI score.
- It does not use an AI model to decide performance ratings.
- It does not automatically penalize, message or reassign an employee.
- It does not claim that task completion alone caused revenue improvement.
- It does not build shared multi-company hosting.

## Decisions from the owner

| Question | Answer | Date |
|---|---|---|
| Product scope | Internal use first, followed by separate customer deployments | 2026-12-25 |
| Primary product order | Sales Health, Lead Finder, Customer Inbox/WhatsApp | 2026-12-25 |
| First data source | Existing company LMS | 2026-12-25 |
| First success measure | More daily tasks completed | 2026-12-25 |
| Initial team size | Approximately 25 salespeople in a 30–40 person company | 2026-12-25 |
| Scorecard location | Existing Sales Health page | 2026-12-26 |
| Completion rate | Completed by due date / assigned | 2026-12-26 |
| Manager detail | Named direct reports | 2026-12-26 |
| Export formats | CSV and Excel | 2026-12-26 |

## Data

No new table is required if existing task history and target logs can support the
selected date ranges. If an aggregate cache is needed for performance, it must
be stored in Postgres/docstore with an explicit company/deployment scope and a
rebuild path.

Required existing sources:

- Task assignment, status and completion timestamps.
- Task target logs and target units.
- Sales Health daily activity and target data.
- Existing manager relationships and access rules.

## API

| Method and path | Who may call it | What it returns or refuses |
|---|---|---|
| `GET /api/sales-execution/summary?from=&to=` | Authenticated user | Own summary; manager team summary; admin/founder company summary. |
| `GET /api/sales-execution/people/:id?from=&to=` | Self, permitted manager, admin/founder | A permitted person's daily and trend detail; others receive 403. |
| `GET /api/sales-execution/export?from=&to=` | Admin/founder | CSV/XLSX export of permitted company data. |

The final endpoint names may be adjusted to match existing Sales Health route
conventions before implementation.

## Screens

Preferred location: a new section inside the existing Sales Health page, or an
existing manager view if that avoids another navigation item.

It must support desktop and phone layouts, light and dark themes, keyboard
navigation and readable empty/error/loading states. No text under 12 px.

## Permissions

- Employee: own data only.
- Manager: own data and direct reports only.
- Admin/founder: all company data.
- Server-side permission checks are mandatory; hiding UI controls is not enough.
- No new permission override may grant access beyond the user's role hierarchy.

## Acceptance checks

- [ ] An employee sees only their own scorecard.
- [ ] A manager sees only direct reports and their own scorecard.
- [ ] An admin/founder sees all active company users permitted by existing rules.
- [ ] Completion rate is calculated from assigned and completed tasks using documented rules.
- [ ] Overdue tasks are counted consistently with the existing Tasks page.
- [ ] Target-task progress uses the existing higher-wins LMS/manual rule.
- [ ] 7-day and 30-day ranges use the company's configured timezone.
- [ ] Empty, missing and stale LMS data are labelled rather than converted into false zeros.
- [ ] Exported numbers match the on-screen numbers.
- [ ] A user cannot access another person's detail by changing an ID in the URL.
- [ ] Works with file storage and pg-mem where the changed store is covered.
- [ ] Existing task, Sales Health, authorization and morning-plan tests remain passing.
- [ ] Browser check passes on desktop and phone in light and dark themes.

## Stages

| Stage | What | Done when |
|---|---|---|
| 1.1 | Confirm metrics and date-range rules; write tests first | Owner approves the specification and metric definitions. |
| 1.2 | Build server summary/detail endpoints with permission tests | File/pg-mem tests pass and unauthorized reads fail. |
| 1.3 | Build the Sales Health scorecard UI | Browser, responsive and accessibility checks pass. |
| 1.4 | Add export and pilot measurement notes | Export matches the page and the owner accepts the pilot report. |

## Open points

No open product decisions remain for Stage 1.1.
