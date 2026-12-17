# Phase 05.6: the Sales Health dashboard in 8 sections

Builds the dashboard from the agreed concept,
[concept-sales-health-dashboard.html](concept-sales-health-dashboard.html). Follows
[plan-sales-health.md](plan-sales-health.md) and [plan-sales-health-reports.md](plan-sales-health-reports.md).

**Status:** concept agreed and questions answered on 16 Dec 2026. Stage 1 is live since 16 Dec 2026. Stage 2 is live since 17 Dec 2026. Stage 3 is live since 17 Dec 2026. Stage 4 is built and checked on 17 Dec 2026, not yet live. Each stage is built, checked and
put live separately, after approval.

## Stages

| Stage | Sections | What it needs |
|---|---|---|
| 1 | 01 Overall health (score, target achieved), 02 Target and achievement, 06 Employee performance | A monthly sales target |
| 2 | 03 Leads and pipeline, 04 Closure prediction, 05 Opportunity ageing, and the forecast in 01 and 02 | LMS key with access to leads and sales; a chance per stage |
| 3 | 08 AI Sales Advisor | Stage 2 |
| 4 | 07 Revenue intelligence, and the success probability in 01 | Enough past sales in the LMS |

A section appears when its stage is live. There are no empty boxes before that.

## What changed since the concept

I checked the LMS code for this plan. Four things differ from the concept page:

1. **Sections 03 to 05 probably need no LMS change.** The LMS can already send leads and open
   proposals, with stage, value, owner and dates. I checked this in the copy of the LMS code on
   this computer. Stage 2 starts by checking the live LMS.
2. **The LMS has no "Negotiation" stage,** and no "New" or "Contacted" for leads. The dashboard
   uses the real LMS stages, listed under stage 2.
3. **Section 07 may have data sooner.** The Studio already copies 12 months of won sales. The
   chart can show every month that has sales in the LMS.
4. **A won deal leaves the open list at once.** When a customer accepts, the LMS marks the
   proposal as won. So "accepted but not yet won" does not exist.

## Who sees what

| Section | Employee | Manager | Admin |
|---|---|---|---|
| 01, 02 | Own numbers | Own team | Everyone |
| 03, 04, 05 | Own leads and deals | Own team | Everyone |
| 06 | Not shown | Own team | Everyone |
| 07 | Not shown | Own team | Everyone |
| 08 | Tips for own deals | Own team | Everyone |

The shared leaderboard stays on the page, below section 06, with the same rules as today.

---

## Stage 1: health, target and employees (01, 02, 06)

### 01 Overall sales health
- **Health score:** the average score of the people on the leaderboard who have a score this
  month. Below it are the averages of the three parts: activity, follow-ups on time, results.
- **Status:** 80 or more is On track, 50 to 79 is At risk, below 50 is Needs help. The limits are
  the same as today. "Watch" becomes "At risk" everywhere: page, Excel, print and daily email.
- **Target achieved:** won sales value this month / monthly target.

### 02 Target and achievement

| Number | How it is calculated | Concept example |
|---|---|---|
| Month target | Sum of the sales targets of the people on the leaderboard | 4 x ₹7.5L = ₹30L |
| Achieved | Won proposals this month, today included | ₹18.6L, 62% |
| To go | Target - achieved | ₹11.4L |
| Where the month should be | Target x workdays passed / workdays in the month | ₹30L x 19 / 27 = ₹21.1L |
| Today's target | (Target - achieved before today) / workdays left, today included | (₹30L - ₹17.68L) / 9 = ₹1.37L |

- The concept shows your manager's ₹1.36L for today's target. The exact sum gives ₹1.37L.
- Today's target does not move during the day.
- The chart shows achieved per day against the target pace. The forecast line follows in stage 2.
- Holidays, leave and start dates count as they do in the score. A changed target counts from
  the day it changed.

### 06 Individual employee performance
One row per person: achieved, target, progress, today, calls to appointments, leads to sales, sales status.

- **Sales status** compares achieved with where the person should be today: 80% or more is On
  track, 50 to 79% is At risk, below 50% is Needs help. The column is called "Sales status",
  because the health score also counts calls and follow-ups and can differ.
- **Two conversions.** In the LMS an appointment normally comes before the lead, so one
  percentage cannot cover both steps:
  - *Calls to appointments* = appointments / connected calls
  - *Leads to sales* = sales won / leads received. Stage 2 replaces it with the exact version.
- Under 10 calls or leads it shows "6 of 8" without a percent.
- Choosing a name opens that person's report. On a phone each person is a small card.

### Special cases
- **No sales target:** achieved is shown with "No target set". Admins get a link to Targets.
- **Some people without a target:** their sales count, and a line says how many have no target.
- **Target reached:** "Target reached" and the amount above it.
- **First day of the month:** the sales status starts after one full workday.
- **No workdays left:** today's target is hidden.

### Build
| Part | Change |
|---|---|
| `score.js` | Pure functions for month target, pace, today's target and team score |
| `service.js` | Month data for sections 01, 02 and 06, limited to what the viewer may see |
| `sales-health-view.js`, `ui.css` | The numbered sections, month chart, employee table and phone cards |
| `excel.js`, `reportEmail.js` | "At risk" instead of "Watch"; both conversions in Excel |

No new table, setting, library or LMS change. The sales target is entered in the Targets tab,
which already has the field. Until an admin saves it, ₹7.5L a person is used. Today's activity goals and next steps stay on each person's report.

---

## Stage 2: pipeline, closing and ageing (03, 04, 05)

### First step: check the live LMS
**Done on 17 Dec 2026:** the live LMS sends every field and the key has access. No upload is needed.

One read-only check of `/leads` and `/sales?status=open`. The LMS key needs `leads:read`, and
`sales:read` or `reports:read`. If the live LMS does not send these fields, a small upload is
needed, and I will say so before building further.

### What is copied
- **Every 15 minutes:** the leads and proposals that changed since the last copy.
- **Every night:** all of them, so records deleted in the LMS also disappear here.
- **Saved:** record number, owner, stage, temperature, value, dates and, for open deals, the
  company name.
- **Not saved:** requirement notes, phone numbers, emails and contact names. Notes come with the
  LMS answer and are dropped before saving.
- The company name is removed from the Studio when a deal closes.

Until now Sales Health copied only counts. Company names are new, and people see only the
deals of those they may open.

### 03 Lead and pipeline intelligence

| Bar | LMS source |
|---|---|
| Requirement collection | Open lead without a proposal |
| Demo | Open lead without a proposal, demo scheduled or done |
| Validated | Open lead without a proposal, validated |
| Proposal being prepared | Open proposal, with value |
| Proposal sent | Open proposal, with value |
| On hold | Proposal where the customer asked for more time, with value |

**Exact conversion:** of the leads created in this month and the two before, how many have a won
proposal today. Newer leads can still be won, and the page says so. The monthly "Leads to sales"
in section 06 stays as a quick figure.

### 04 Closure prediction
- `Expected this month = sum of (deal value x chance of its stage)`
- Admins set the chance per stage. Starter values: being prepared 20%, sent 40%, on hold 10%.
  Confirmed as a starting point.
- The table shows the largest open deals with company, value, stage and chance.
- Deals without a value are counted and listed, but add nothing to the sum.
- **Revenue forecast** = achieved + expected this month. It then appears in 01 and 02.
- After about 30 closed deals, the page shows how often deals were really won, so the chances can be corrected.

### 05 Opportunity ageing
- Open proposals in four groups: 0 to 7, 8 to 30, 31 to 60 and over 60 days, with the value.
- **Age** counts from the day the proposal was sent, or created if it is not sent yet.
- Choosing a bar lists the deals, with owner and age.
- "Days without an answer" is not available. The LMS does not send that date. It would need a
  small LMS change, which can come later.

### Build
Two new tables, for leads and proposals. The LMS allows 120 requests a minute; the nightly
copy stays below that. A failed copy keeps the last good numbers and shows their time.

---

## Stage 3: AI Sales Advisor (08)

- **Rules choose, AI writes.** Fixed rules find the deals and people and calculate every number.
  AI only turns them into one clear sentence. It cannot invent a deal or a figure.
- **Rules:** a large deal that is getting old; deals most likely to close this month; a person
  far behind target; many overdue follow-ups; a person without open deals.
- **At most 5 tips,** ordered by the money involved. High priority is shown in words.
- **Names stay in the Studio.** The AI service receives "Deal A" and "Person 1". The Studio puts
  the real names back afterwards.
- **AI not available, or slower than 12 seconds:** the same tips appear with standard sentences.
  AI wording that changes, adds or drops a name or a number is thrown away the same way.
- **Create task** opens a filled-in task: person, title, date. It is saved after confirming, in
  the existing Tasks page. The button then shows "Task created". When the person has no Studio
  account, the task goes to the manager or admin who created it.
- Tips are written once a day and when someone chooses "Refresh".

---

## Stage 4: revenue and success probability (07, 01)

- **Revenue per month:** up to 12 months, with the expected part for this month.
- **Sales won, average sale,** and the forecast against last month.
- **Target success probability:** for each past month, the Studio takes what was won after the
  same workday and adds it to today's result. The probability is the share of months that reach
  the target. Example: 3 of 8 past months would reach ₹30L, so about 38%.
- It needs **at least 6 full months with sales**. Before that the tile is not shown.
- The 62% in the concept is an example, not a calculation.

**As built (17 Dec 2026):**
- Numbers come from the daily copy, the same source as section 02, for the viewer's people only.
  Up to 11 past months and this one. A month the Studio holds only part of is left out.
- The sample starts at the first month with a sale, so months before the team used the LMS don't
  count. "After the same workday" uses the company's workdays and holidays.
- The probability sits in the forecast tile of section 01, so the row keeps four tiles. Employees see
  it for their own sales; section 07 is for managers and admins, as in the table above.
- Section 07 has the month so far (sales won, average sale, forecast against last month), the
  chart with "Still expected" on top of this month, and a table of the numbers per month.
- Managers and admins see the section numbers 01 to 08 once every section is on the page.

---

## Tests for every stage

- The concept's sums worked out by hand give the same numbers
- First and last workday, holidays, half-day leave, start date in the middle of a month
- An employee never receives team data; a manager never receives another team's people or deals
- Page, report and Excel show the same numbers
- Stage 2: a deal that moves to another person, closes, is deleted or has no value; the LMS fails halfway; notes are never saved
- Stage 3: no real name in what is sent to the AI service; AI not available; one task per tip
- Computer and phone, light and dark; 50 people and 12 months open in under 2 seconds

## Risks

- **Empty LMS.** On 15 Dec the live LMS had no calls for the last 30 days. The dashboard is only
  as good as what the team records. The existing notice about missing calls stays on top.
- **Deals without a value or with an old stage** make sections 04 and 05 wrong. The page shows
  how many deals have no value.
- **Sale date.** The LMS dates a sale by its last edit. Editing an old won proposal moves it to
  the current month. A real "won on" date needs a small LMS change.
- **Small numbers.** With few deals, the forecast and probability are rough. The page says "estimate".

## Decisions (16 Dec 2026)

| Question | Decision |
|---|---|
| Monthly sales target | ₹7.5L for each person, the same for everyone |
| Today's target | What is still needed per day |
| Conversion | Both: calls to appointments, and leads to sales |
| Company names | Shown by role, removed when a deal closes, never sent to the AI service |
| Chance per stage | Being prepared 20%, sent 40%, on hold 10% |
| A deal is too old | After 30 days |
