# Spec: task workflow gap fixes (Stage 1)

Status: **draft** — implementing to fix the gaps mapped in `docs/task-workflow.md`
Builds on: [task-workflow.md](task-workflow.md), [plan-daily-work.md](plan-daily-work.md)

## Why

The task system has a gap between the role definitions in `src/auth/roles.js` and the
actual server-side rules in `src/tasks/access.js` and `routes.js`. Four specific issues:

1. **Stale role table** – `ROLES.employee.canCreate = false` contradicts reality (employees CAN create tasks for themselves via quick-add).
2. **Dead AI-task client code** – `public/js/api.js` has `GET /api/tasks/ai?` and `X-AI-Employee-Id` handling
   that the server no longer supports.
3. **Chief plan status** – `executing` and `completed` statuses are defined in `src/chiefOfStaff/plans.js`
   but never set by code.
4. **Missing 09:45 task line** – the manager's morning plan has no task count; it should show
   "✅ Tasks: N done of M assigned today".

## What it does NOT do

- Does NOT change task permissions (those live in `access.js`).
- Does NOT add write-back to Lead Management.
- Does NOT change the task status transition table.

## Data

No new tables. No changes to `docs/` or `public/` except the fix itself.

## API

No new endpoints. Extends:
- `GET /api/sales-health/me/today` – already includes calls/follow-ups/month; adds `tasks: { assigned, done, late }`.
- `GET /api/tasks/summary` – already has `overdue`; Manager's 09:45 plan consumes it.

## Permissions

Server rules unchanged (see `src/tasks/access.js:16-46`):
- Employees: see own + given, create self-only
- Managers: see own + team + given, create self+team, give to AI

## Acceptance checks

- [ ] `docs/task-workflow.md` states "employees *can* create tasks" (updated).
- [ ] Running `npm test` passes (no dead code path errors).
- [ ] The 09:45 manager morning plan shows "Tasks: X done of Y assigned".
- [ ] Manager can set plan status from 'approved' to 'executing' via Chief page.
- [ ] Works on pg-mem and files storage.

## Stages

| Stage | What | Done when |
|---|---|---|
| 1 | Fix role table, remove dead client code, set Chief plan status, add 09:45 task line | tests pass, browser check, owner approves, live |

## Open points

1. **Owner:** Should the 09:45 task line show "Tasks done of assigned" or "Open tasks"? (Plan assumes done vs assigned to show completion.)
2. **Team:** When 100% of target tasks are done, should My day show something different?