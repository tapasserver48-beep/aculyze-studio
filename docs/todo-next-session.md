# To do: next session

Updated on 18 Dec 2026. Plan: [plan-improve-studio.md](plan-improve-studio.md) (Phase 06,
following the manager's roadmap). The manager's workflows by level:
[manager-workflows.md](manager-workflows.md).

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

## Next: the morning plan (ready to start)

Plan: [plan-morning-plan.md](plan-morning-plan.md) (owner interviewed 18 Dec, commit `53c4f2c`).
Employees get their morning plan at 09:30 (Inbox and email), managers a team plan at 09:45,
and My day gets a "Today's sales" card.

- [x] Stage 1: employee morning plan in the Inbox, plus its settings row (live, `508ad38`)
- [x] Stage 2: manager team plan (live, `7e676a0`)
- [ ] Stage 3: morning email (built 18 Dec, waiting to go live)
- [ ] Stage 4: "Today's sales" card on My day
- [ ] Open point for you or the manager: two messages at 09:30 for people with overdue follow-ups

## Also next: waiting for the manager

Stage 1 (reliability) is built. What it needs from the manager before stage 2:

- [ ] Confirm or change the core workflows in [core-workflows.md](core-workflows.md)
- [ ] Decide who writes the test questions (20 to 30 per AI employee), then add them on
  Agent Controls › Reliability and mark the answers
- [ ] Confirm the order of stages in [plan-improve-studio.md](plan-improve-studio.md); stage 2 is the clean-up

## Checks for you

- [ ] Admin page: set each person's Manager, or managers see an empty team on Tasks and Chief of Staff

- [ ] Render: aculyze-studio, Settings, Build & Deploy, Auto-Deploy: **After CI Checks Pass**
- [ ] Sales Health: Targets > Company default > Sales value is 750000
- [ ] Sales Health: create one task from an advisor tip and find it on the Tasks page
- [ ] People and settings > Daily email shows Gmail as connected and the email as on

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

For the morning plan, say: **"read docs/plan-morning-plan.md and start stage 1"**.

Once the manager has answered, say: **"read docs/todo-next-session.md and start stage 2"**.
