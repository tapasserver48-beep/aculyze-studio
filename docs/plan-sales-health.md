# Phase 05.3: Sales Health

A page where each salesperson sees how they are doing, the team sees a named
leaderboard, and managers see who needs help. Every number comes from the LMS
activity log; nothing is typed in twice.

## Decisions

| Question | Decision |
|---|---|
| Where calls are recorded | In the LMS (Call Records) |
| How Studio gets them | One new read-only LMS endpoint, counts only. No customer names, phone numbers or notes |
| Who sees what | Named leaderboard for everyone. Managers see their team in detail, admins see everyone |
| Targets | Set per person in Studio, starting from a company default |
| Linking accounts | An admin links each Studio user to an LMS person. Matching emails are suggested |
| Score | Activity 40%, discipline 30%, results 30% |
| Refresh | Every 15 minutes, plus a nightly re-check of the last 35 days |
| Alerts | Overdue follow-ups, behind target, manager daily summary |

## How data flows

    LMS call records, follow-ups, appointments, proposals
      -> GET /api/v1/activity/daily   (counts per person per day)
      -> Studio sync, every 15 minutes
      -> Studio tables (Postgres on Render)
      -> score, page and alerts

The page always reads Studio's own copy, so it opens fast and still works when
the LMS is down. It shows how old the data is.

**Sync windows.** First run: 90 days. Every 15 minutes: the last 2 days. First
run after 02:00: the last 35 days, which picks up late edits and deletions. A
fetched range replaces what was stored for that range.

## What is counted

| Number | Meaning |
|---|---|
| Calls | Call records on that day |
| Connected | Calls whose outcome is not "no answer", "switched off" or "not reachable" |
| Follow-ups on time | Follow-ups completed on or before their due date |
| Appointments, proposals | Created that day by that person |
| Sales | Proposals marked won, dated by when they were last updated |

These match the LMS's own dashboard.

## Score (0 to 100)

| Part | Weight | Measured by |
|---|---|---|
| Activity | 40 | calls 25, connected calls 15 |
| Discipline | 30 | on-time follow-ups / (completed + overdue now) |
| Results | 30 | appointments 10, proposals 10, sales value 10 |

- Each number is compared with what was expected **by now**: only workdays count,
  and today counts by how much of the working day has passed.
- Each number stops at 100%, so many calls cannot hide missed follow-ups.
- A target of 0, or no follow-ups at all, removes that number and the rest is
  re-weighted to 100.
- 80 or more is On track, 50 to 79 is Watch, below 50 is Needs help.
- No score is shown for Today, before one full workday has passed, or when nobody
  on the team logged anything in the period. That last case is a logging gap,
  not poor performance.
- Current targets are applied to past periods too. Target history is not kept.

**Starter targets, to be confirmed by an admin:** 30 calls a day, 12 connected a
day, 15 appointments a month, 8 proposals a month, sales value 0 (not counted).

## Who can see what (checked on the server)

| | Own details | Leaderboard | Others' details | Set targets | Link people, settings |
|---|---|---|---|---|---|
| Employee | yes | rank, name, score, calls, appointments | no | no | no |
| Manager | yes | same | own team | own team | no |
| Admin, founder | yes | same | everyone | everyone and the default | yes |

A manager's team is everyone who reports to them in Studio, plus everyone who
reports to them in the LMS once the manager is linked. An employee who is not
linked yet sees a short "ask an admin to link you" message and no leaderboard.

## Alerts (Inbox, so the bell lights up)

| Alert | Default time | Sent to | When |
|---|---|---|---|
| Overdue follow-ups | 09:30 | the person | at least one is overdue |
| Behind target | 15:00 | the person | calls below 60% of the pace for that time |
| Team summary | 18:30 | the manager | they have at least one team member |

Workdays only, once a day each, and skipped when the data is more than 2 hours
old. Admins can change the times or switch each one off. "Behind target" is also
skipped when nobody has logged a call for 7 days.

## When something goes wrong

| Problem | What happens |
|---|---|
| LMS is down | Last data stays visible with its age; sync retries every 15 minutes |
| New endpoint not uploaded | Admins see "The LMS needs the activity update" |
| Key missing or without permission | Admins see what the key needs |
| LMS sends an empty staff list | Treated as an error; stored people are kept |
| Person leaves | Hidden from the board; their history is kept |
| Two syncs at once | The second waits for the first one's result |

## Going live

1. **LMS.** Upload these three files to the same paths under
   `/home/u490077269/domains/aculyze.in/Aculyze-LM/laravel-app/`, keeping a copy
   of the two that already exist there:
   - `app/Http/Controllers/Api/V1/ActivityController.php` (new)
   - `routes/api.php` (changed)
   - `resources/views/filament/pages/api-documentation.blade.php` (changed)

   Then clear the LMS cache the usual way (the `clear-cache.php` step in the LMS
   `changes.md`) and delete that file again. No database change is needed.
2. **Key.** The LMS API key needs `lms:read` and `reports:read`.
   `employees:read` is also needed for email suggestions.
3. **Studio.** Deploy. The tables create themselves. Either `LMS_API_KEY` on the
   server or an admin's saved Aculyze LMS connection is used.
4. **Admin.** On Sales Health: press Sync now, link people, confirm the targets.

**To undo:** switch the page off for a person in Admin, or restore the two LMS
files. Studio never writes to the LMS.

## Code

| File | Job |
|---|---|
| `src/salesHealth/store.js` | Tables, or a file without a database |
| `src/salesHealth/sync.js` | Fetch from the LMS, schedule, status |
| `src/salesHealth/score.js` | Periods, expected amounts, score, tips (no storage) |
| `src/salesHealth/service.js` | Who may see whom, page data, alerts, clock |
| `src/salesHealth/routes.js` | `/api/sales-health` |
| `public/js/sales-health-view.js` | The page |
