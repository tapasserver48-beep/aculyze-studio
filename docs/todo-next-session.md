# To do: next session

Updated on 17 Dec 2026. Plan: [plan-improve-studio.md](plan-improve-studio.md) (Phase 06,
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

## Next: part 1d, reliability dashboard and alerts

- [ ] An admin page that reads the event log (`src/reliability/events.js`, `events.list`)
- [ ] The six measures from the roadmap, over 7 and 30 days:
  - answer accuracy (from the test questions, part 1e; empty until then)
  - task success rate
  - integration success (LMS copies, Gmail, WhatsApp)
  - failed executions (agent runs, actions, server errors)
  - response time (median and slowest 5%)
  - approval rate
- [ ] A list of recent failures with a short reason
- [ ] An Inbox alert to admins when the same thing fails twice in a row, at most once a day per problem
- [ ] Tests, a check on computer and phone, then approval to go live

## After that: part 1e

- [ ] Draft each agent's core workflows as short numbered lists, for the manager to confirm
- [ ] A format for test questions with correct answers, and a way to run them and count right answers
- [ ] Use [manager-workflows.md](manager-workflows.md) to choose the core workflows

## Checks for you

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

- AI token usage per day is kept in a file (`data/ai-usage.json`). Render wipes it on every deploy,
  so agent token limits restart from zero after each update. Move it to the database.

## To start the next session

Say: **"read docs/todo-next-session.md and start part 1d"**
