# To do: next session

Updated on 17 Dec 2026. Full plan: [plan-sales-health-targets.md](plan-sales-health-targets.md).

## Done so far (all live)

| What | Commit |
|---|---|
| Daily sales email: report, settings, preview | `e5dddb1` |
| Daily sales email: sending through one Gmail account | `5cf5c58` |
| Cleaner Daily email settings | `77317b2` |
| Sales Health dashboard, stage 1: health, target, employees | `2f24e1b` |
| Sales Health dashboard, stage 2: pipeline, closing, ageing, forecast | `b95a1dc` |
| Sales Health dashboard, stage 3: AI Sales Advisor | `c6fa4b7` |

## First: check stage 1 in the Studio

- [ ] Sales Health > Overview shows the new sections. Reload once if it looks old.
- [ ] Targets > Company default > Sales value is 750000. If not, enter it and choose Save.
- [ ] "This month" matches the won sales in the LMS.
- [ ] People and settings > Daily email still shows Gmail as connected and the email as on.
      An earlier screenshot showed "Not connected" and "Off".
- [x] The LMS API key has `leads:read`, and `sales:read` or `reports:read`. Stage 2 needs both.

## Stage 2 (pipeline, closing, ageing, forecast)

- [x] Read-only check of the live LMS: all fields are there, no upload needed
- [x] Copy leads and proposals; pipeline, closure prediction, ageing, forecast, chance per stage
- [x] Tests, and a check on computer and phone
- [x] Approval to commit and go live
- [ ] After going live: Sales Health > Overview shows the new sections

## Stage 3 (AI Sales Advisor)

- [x] Rules pick up to 5 tips; AI only rewords them, without real names; plain sentences as fallback
- [x] "Create task" puts a task on the Tasks page, once per tip
- [x] Fixed on the way: creating a task failed in Postgres (the live database)
- [x] Tests, and a check on computer and phone
- [x] Approval to commit and go live (`c6fa4b7`)
- [ ] After going live: create one task from a tip and find it on the Tasks page

## Stage 4 (revenue per month, success probability)

- [x] Section 07: sales won, average sale, forecast against last month, chart and table per month
- [x] Target success probability in section 01, after 6 full months with sales
- [x] Section numbers 01 to 08 for managers and admins once every section is there
- [x] Tests, and a check on computer and phone
- [ ] Approval to commit and go live
- [ ] After going live: section 07 shows the months the LMS has sales for

## Later

- [ ] Nothing planned yet. The 8-section dashboard is complete with stage 4.

## Decisions already made

- Sales target: ₹7.5L a month for each person, the same for everyone
- Today's target: what is still needed per day
- Conversion: both calls to appointments, and leads to sales
- Company names: shown by role, removed when a deal closes, never sent to the AI service
- Chance of closing: being prepared 20%, sent 40%, on hold 10%
- A deal is too old after 30 days

## To start the next session

Say: **"read docs/todo-next-session.md"**
