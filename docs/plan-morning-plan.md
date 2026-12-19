# Plan: the morning plan

Status: **built**. Interview with the owner on 18 Dec 2026. Stages 1 to 3 are live (`508ad38`,
`7e676a0`, `0ef6920`); stage 4 was built on 19 Dec 2026.

## Why

Nobody tells an employee in the morning what their day looks like: how many calls to make, which
follow-ups are due or late, and how much of the month's target is left. Today:

| Time | To | What | Gap |
|---|---|---|---|
| 09:30 | Employee, Inbox | "N follow-ups are overdue" | Only when something is overdue |
| 15:00 | Employee, Inbox | "You logged N calls, target M" | Only when behind, and only mid-day |
| 18:30 | Manager, Inbox | Team summary | Evening: too late to change the day |
| 19:30 | Chosen people, email | Daily sales report | Evening |

The numbers already exist in Sales Health (from the LMS sync every 15 minutes). Only the morning
message and a screen for them are missing.

This covers steps 2, 8 and 10 of the manager's employee workflow and step 5 of the manager
workflow ([manager-workflows.md](manager-workflows.md)).

## Decisions from the owner (18 Dec 2026)

| Question | Answer |
|---|---|
| Time for employees | **09:30** (an admin can change it) |
| Where | **Inbox and email** |
| Morning team plan for managers | **Yes, at 09:45** |
| Today's 09:30 "overdue" message | **Keep it** (employees with overdue work get both) |
| What the plan includes | **Call target, follow-ups, month target, tasks for today** |
| "Today's sales" card on My day | **Yes** |
| Email to | **Employees and managers** |
| Days | **Working days only** (Sales Health working days and holidays; nobody on leave) |

## Who uses it

| Role | Gets |
|---|---|
| Employee | Own morning plan at 09:30 (Inbox and email); "Today's sales" card on My day |
| Manager | Own plan, if they have their own targets, and a team plan at 09:45 (Inbox and email) |
| Admin / Founder | The team plan for the whole company at 09:45; settings to turn each one on or off and set the time |

## What it does

### Employee morning plan (09:30)

One message from the Executive Agent, every working day, even when nothing is late:

> **Good morning, Asha. Your plan for Thursday 18 December:**
> - 📞 **Calls:** target 40 today
> - ⏰ **Follow-ups:** 2 overdue (do these first), 6 due today, 18 open in total
> - 🎯 **Month:** ₹3.2L of ₹7.5L done (43%, 52% expected by today). ₹4.3L left, about ₹28,000 a day
> - ✅ **Tasks:** 2 due today, 1 late
>
> Open Sales Health or My day for the details.

- A line with no data is left out. For example, a person with no money target gets no "Month" line.
- Numbers come from the latest LMS sync. If the sync is older than 2 hours, no plan is sent, so
  nobody is told wrong numbers. This is the same rule as today's alerts.

### Manager team plan (09:45)

> **Team plan for Thursday 18 December** (Maya's team, 4 people)
>
> - 160 calls planned. 9 follow-ups overdue, 21 due today
> - **Behind on the month:** Nia (31%, 52% expected)
> - Asha: 40 calls · 2 overdue, 6 due today · month 43%
> - Nia: 40 calls · 5 overdue, 7 due today · month 31%
> - ... (on leave today: Ravi)

- A manager's team is the people whose **Reports to** is that manager (see AGENTS.md section 9).
  Admins and founders get the whole company, grouped by team.

### Email

- The same plan goes by email to each person's login email. It is sent from the Gmail already
  connected for the evening report (People and settings › Daily email).
- It uses the same safe sending as the evening email: one row per person per day, so a restart
  never sends it twice, with 3 tries. If Gmail isn't connected, the plan still goes to the Inbox
  and admins see "Morning email not sent: Gmail is not connected".

### "Today's sales" card on My day

- A card at the top of Tasks › My day with the same four lines. Calls and follow-ups update with
  each LMS sync, for example "Calls 14 of 40".
- Shown only to people linked to an LMS employee with a target. Others see My day as today.
- As built (stage 4): three boxes, Calls (with a bar), Follow-ups and Month, plus an "Open Sales
  Health" link. The Tasks line is left out because My day already lists the tasks underneath.
  The card shows when the numbers were updated, and says so when they are more than 2 hours old.
  On a day off it says the targets are paused. It asks again every 5 minutes while open.
  Hidden for people with the Sales Health page blocked, and if Sales Health can't be reached.

### Settings (admins)

- Sales Health › Settings › Workdays and alerts gets two new rows, next to the existing three:
  **"Morning plan" (09:30)** and **"Morning team plan" (09:45)**. Each can be turned on or off
  and given a time.
- Both email and Inbox follow the same on/off.

## What it does NOT do

- No WhatsApp (not chosen; can be added later).
- No list of lead names: the LMS sync gives follow-up **counts**, not names. Names would need a
  new LMS call (a later step, with "Ask AI to rank today's leads").
- Doesn't change the LMS. Employees still log calls and update follow-ups there.
- No new targets: it uses the Sales Health targets already set.

## Data and API

- No new tables. Sent-once-per-day keys use the existing alert log (`morning:<user>`,
  `team-morning:<user>`) and the existing mail log for the emails.
- Settings: two new entries in `alerts` in the Sales Health settings document.
- New `GET /api/sales-health/me/today`: the signed-in person's own numbers for the My day card.
  It only ever returns the caller's own numbers.

## Permissions

- People get only their own plan. Managers get only their team (Reports to), and admins and
  founders get everyone.
- People with the Sales Health page blocked on the Admin page get no plan, as with today's alerts.

## Acceptance checks (tests first)

- [ ] An employee with no overdue work still gets a morning plan at 09:30 on a working day
- [ ] No plan on a holiday, a non-working day, or for someone on leave
- [ ] No plan when the last LMS sync is older than 2 hours
- [ ] Each plan is sent once a day, even after a restart
- [ ] The manager's team plan lists only their team; an admin's lists everyone
- [ ] The overdue alert at 09:30 still goes out as before
- [ ] The email goes to each person once; Gmail not connected means Inbox only plus an admin notice
- [x] `/me/today` returns only the caller's own numbers; `{ linked: false }` for someone with no
  LMS link; 403 when the Sales Health page is blocked
- [ ] Works on files and on pg-mem (Postgres)

## Stages

| Stage | What | Done when |
|---|---|---|
| 1 | Employee morning plan in the Inbox, plus its "Morning plan" settings row (the team row comes with stage 2) | Tests pass, owner approves, live |
| 2 | Manager team plan in the Inbox | Same |
| 3 | Morning email for employees and managers | Same, plus a real test email with the owner |
| 4 | "Today's sales" card on My day | Same, plus browser check on phone and computer |

## Open points

1. **Two messages at 09:30.** Employees with overdue work get the morning plan and the overdue
   alert at the same moment. You chose to keep both. Moving the overdue alert later (for example
   12:00, as a mid-day reminder) would avoid the double message. **Decided 19 Dec 2026: the
   owner keeps both at 09:30.**
2. **Links between Studio users and LMS employees.** A person gets a plan only if their Studio
   account is linked to their LMS employee record. An admin sets this link in Sales Health
   settings; the Studio suggests a match when the emails are the same. Check that everyone is
   linked.
3. **Gmail sending limits.** A normal Gmail account sends about 500 emails a day, and Google
   Workspace about 2,000. Fine for a team, but worth knowing for a large company.
4. **Leads to call today.** The manager's step 4 is "ask AI to prioritise today's leads". That
   needs lead names from the LMS and is a separate, later plan.
