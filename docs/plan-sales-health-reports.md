# Phase 05.4: Sales Health date reports

Choose any from-date and to-date, and see how each employee performed against
their target, and how everyone did overall. Builds on
[plan-sales-health.md](plan-sales-health.md).

**Status:** all three stages are built. No LMS upload is needed: the endpoint from 05.3
already accepts dates.

## Decisions

| Question | Decision |
|---|---|
| Overall tab | Ideal vs actual: ideal, actual, gap, % achieved, score |
| How far back | 12 months |
| Old targets | Each day is measured against the target in force on that day |
| Days off | Company holidays, and leave per person, are removed from the ideal |
| Breakdown | Automatic: by day, week or month depending on the length |
| Employees | Own report only, plus the same leaderboard for the chosen dates |
| Extras | Excel download, print / PDF, comparison with the previous period |

## What people will see

**Date picker** (on Overview and both new tabs): From and To, with shortcuts for
This week, This month, Last month, Last 3 months and This year. The dates stay
the same when switching tabs.

**Tab "Employee report"**: one person, the chosen dates.
- Score, status, and change against the previous period.
- A table with ideal, actual, gap and % achieved for calls, connected calls,
  appointments, proposals and sales value, plus follow-ups done on time.
- Calls against the ideal as a chart, and the same breakdown as a table.
- Workdays counted, and which holidays and leave days were left out.
- Employees open their own. Managers pick from their team, admins from everyone.

**Tab "Overall performance"** (managers and admins): everyone they may see.
- Team total: ideal, actual, % achieved.
- One row per person: workdays, ideal / actual / % for calls, connected calls,
  appointments, proposals and sales value, then score and status. Sortable.
- Choosing a name opens that person's Employee report with the same dates.

**Settings**: a holiday list (admins), leave per person (admins, and managers for
their own team), and an optional start date per person (admins).

## How the numbers work

| Number | Rule |
|---|---|
| Workday | A weekly workday that is not a company holiday |
| Counted day | A workday on which the person is not on leave. Half-day leave counts as half |
| Ideal, daily target | The target in force each day, added up over the counted days |
| Ideal, monthly target | Monthly target / workdays in that month, for each counted day |
| Gap | Actual minus ideal |
| % achieved | Actual / ideal. Can go above 100 here; the score still stops each number at 100 |
| Today | Counts by how much of the working day has passed |
| Previous period | The same number of calendar days just before the from-date |

**Example.** Target 30 calls a day, 1 to 15 December, 13 workdays, 1 holiday and 1
day of leave: 11 counted days, so the ideal is 330 calls. With 297 calls made, the
gap is -33 and 90% is achieved.

- **Breakdown:** up to 31 days by day, up to 92 days by week (Monday to Sunday),
  longer by month. A part week or part month shows only the chosen days.
- **Follow-ups:** "overdue now" counts only when the range includes today. The LMS
  does not keep how many were overdue on an earlier date.
- **Calls made on a day off** count as actual, with no ideal for that day.
- **New joiners:** without a start date, someone who joined in the middle of the
  range is measured for all of it. The start date fixes that.
- **Score change** compares both periods without "overdue now", because the earlier
  period has no such number.
- **No ideal** (target 0, or no counted days): shows "Not counted", never 0%.

## Data changes in Studio

| Change | Why |
|---|---|
| Copy 12 months from the LMS once, in 31-day steps | About 12 requests, well inside the LMS limit of 120 a minute. If it stops, it continues from where it was |
| Re-check all 12 months every Sunday night | The LMS dates a sale by its last edit. Editing an old sale moves it to a new day, and without this it would be counted twice |
| New table: target history (person or default, from-date, values) | Old periods keep their old target. Today's saved targets become the first entry |
| New tables: holidays, leave | Both removed from the ideal |
| Start date on the person | New joiners |

Saving a target applies from that day on. A second change on the same day replaces
the first. Days before the first company default use that first default. A
person's own target never reaches back: before it, the company default applies.

Scores on the current Overview follow the same new rules, so past scores there may
change slightly once holidays and leave are entered.

Alerts are also skipped on a company holiday and for anyone on leave that day.

## API

| Route | Who | Returns |
|---|---|---|
| `GET /overview?from=&to=` | everyone | as now, for the chosen dates |
| `GET /report/person/:id?from=&to=` | own, team, or admin | one employee report (`me` = your own) |
| `GET /report/overall?from=&to=` | managers and admins | team total and rows |
| `GET /report/overall.xlsx?from=&to=` | managers and admins | the overall report as an Excel file |
| `GET /calendar` | managers and admins | holidays, and leave of the people they manage |
| `PUT` `DELETE /holidays/:date` | admins | holiday list |
| `POST` `DELETE /leave` | own team, or admins | leave entries. Dates only, no reason is stored |

Checked on the server: real dates, from not after to, to not after today, at most
366 days, and not before the oldest copied day. A person outside the viewer's scope
gives "not found", the same as today.

## Excel and print

- **Excel** (managers and admins): sheet 1 is the overall table, sheet 2 the
  breakdown per person. Both state the dates and when the data was last updated.
  Names are written as plain text, so a name can never run as a formula.
- **Print / PDF:** the browser's print view of one employee report on a white A4
  page, without menus. "Save as PDF" in the print window makes the file.

## Problems and what happens

| Problem | What happens |
|---|---|
| The 12-month copy is still running | Dates before the copied part cannot be chosen; the page says from when data is ready |
| LMS stops answering during the copy | What arrived is kept; it continues at the next sync |
| Previous period is older than the history | "No earlier data to compare" |
| Previous period was 0 | Shows the plain change, not a percentage |
| Nobody logged calls in the range | The same notice as now, and no scores |
| A person left the company | Hidden, as now. Their history is kept |
| Overlapping leave entries | Refused with a clear message |

## Build order

Each stage is tested and can go live on its own.

1. **Foundation:** 12-month copy, weekly re-check, target history, holidays, leave
   and start dates, with the existing page using the new rules.
2. **Reports:** date picker, Employee report, Overall performance, comparison.
3. **Take-away:** Excel and print.

## Done when

- The example above gives exactly 330, -33 and 90% in a test, on files and on
  Postgres.
- A target change mid-range is measured with both targets.
- An employee cannot get another person's report, not even by typing the address.
- Existing links, targets and settings are unchanged after the update.
- A 12-month overall report for 50 people opens in under 2 seconds on test data.
- Checked in the browser as employee, manager and admin, on desktop and phone, in
  light and dark, and on paper.

## Not included

Incentive or salary calculation, approval of leave requests, and scheduled report
emails. Each can be added later on top of this.
