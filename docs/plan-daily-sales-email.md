# Phase 05.5: daily sales report by email

Every workday evening, managers get their team's sales numbers by email, and admins
get everyone's. Builds on [plan-sales-health.md](plan-sales-health.md) and
[plan-sales-health-reports.md](plan-sales-health-reports.md).

**Status:** stage 1 (report, settings, preview) is live since 16 Dec 2026. Stage 2 (sending) is built
and tested against a pretend Google. It starts switched off; a real test email is still needed.

## Decisions

| Question | Decision |
|---|---|
| Send from | One ordinary @gmail.com account, used only for reports |
| Receivers | Managers: their own team. Admins: everyone. Admins can add other addresses |
| When | Evening, about that same day |
| Content | Team totals against target, one row per person, needs attention, Excel attached |
| Gmail not working | The report goes to the Studio Inbox, and admins are told to reconnect |
| Days off | No email on weekly days off and company holidays |
| Nobody logged a call | The email is still sent and says so |
| Evening Inbox summary (18:30) | Stays as it is |

## Assumptions to correct if wrong

- Send time is **19:30** India time. An admin can change it.
- A manager on leave that day gets no email, as with the Inbox summary.
- People who may not open Sales Health get no email.
- Extra addresses get the **full company report**, the same as admins.

## The email

Subject: `Sales report, Wed 16 Dec: 212 calls, 84% of target`

1. **Totals:** calls, connected calls, appointments, proposals and sales value. Each with
   target, actual and percent.
2. **Needs attention:** people behind target, with overdue follow-ups, or with no calls.
   Left out when there is nobody.
3. **One row per person:** the same numbers, the score, and "on leave" where it applies.
4. A link to Sales Health, and the time the LMS was last read.
5. Attached: the Excel file that Sales Health already makes, for that day.

The numbers come from the existing report function, so the email, the page and the Excel
file always agree. If the LMS could not be read for 2 hours, the email says so at the top.

## Settings (admins)

In **Sales Health > People and settings**, a new part "Daily email":

- On or off, send time, and extra addresses. Off until an admin turns it on.
- The Gmail account: connect, reconnect, disconnect, and its state.
- **Send me a test:** sends today's report only to the admin who pressed it.
- The last 14 days: who it was sent to, how, and any error.

The "Daily sales report" box in Command Centre is removed. Its address was only ever kept
in one browser. If that browser has one, it is offered as an extra address, not added by itself.

## How it works

| Part | Rule |
|---|---|
| Clock | The Sales Health scheduler, which already runs every minute |
| Fresh numbers | Reads the LMS just before sending |
| Server was down | Sends up to 2 hours late. After that, the day is marked as missed |
| No double emails | Each receiver is recorded per day, before and after sending. If it is unclear whether Gmail accepted an email, it is not sent again |
| One failure | Tried 3 times. Other receivers still get theirs |
| Gmail broken | Inbox copy for managers and admins. One message a day to admins. Extra addresses cannot get a copy, and the log says so |
| Two servers | During a deploy two copies of the Studio can run. Each email is claimed in the database first, so only one copy sends it |
| Storage | Settings in the document store, the log in its own Postgres table (`sales_health_mail`). The Gmail key is encrypted like other connections |

**Privacy.** Each manager's email is made from only the people they may see. Everyone gets a
separate email, so no one sees the other addresses. Adding an extra address asks for
confirmation, because it sends names and sales numbers outside the Studio.

**Gmail permission.** The report account is a separate connection that may only *send*
email. It cannot read the mailbox. It belongs to the Studio, not to one person's login, so it
keeps working when someone leaves.

## The Google account

The Google app is in **Testing** today. Google ends those connections after 7 days. Moving it
to **In production** removes that limit. Without Google's review:

- Google shows an "unverified app" warning when an account is connected. It can be passed.
- At most 100 people can ever connect through this app, counted over its whole life.
- This also ends the 7-day limit for staff who connected their own Gmail or Calendar. They
  need to reconnect once.

Google still ends a connection when the account's password changes, when access is removed, or
after 6 months without use. The Inbox copy covers those days.

### For you, before stage 2

- [ ] Create the Gmail account and turn on 2-step verification
- [ ] Google Cloud > Google Auth Platform > Audience: **Publish app**
- [ ] Data access: add the permission `gmail.send`
- [ ] Clients: add the return address
      `https://aculyze-studio.onrender.com/api/integrations/reportmail/callback`
- [ ] Connect the account in the Studio, after stage 2 is live

## Stages

**Stage 1: the report.** Build the email for a person and a day, the settings, and a preview
on the page. Nothing is sent. *You check that the content and numbers are right.*

**Stage 2: sending.** The Gmail connection, attachments, the clock, the Inbox copy, the log
and the test button. The Command Centre box goes. *Starts switched off; you send yourself a
test before turning it on.*

Tests: a manager never gets another team's people; days off, holidays and leave; empty day;
old LMS numbers; restart in the middle of sending; expired Gmail; names containing HTML; no
double emails. Gmail is replaced by a test server, so one real test email by you is still needed.

## Risks

- **Empty reports.** On 15 Dec the live LMS had no calls in the last 30 days. Until staff log
  calls there, the email will say that every evening.
- **Targets.** The starter targets were never confirmed. Wrong targets make every percent wrong.
- **Spam folder.** The first emails from a new Gmail account may land there. Mark them as
  "not spam" once.
- **Late calls.** Calls logged after 19:30 are not in that day's email. The page shows them.

## Later, not in this plan

Emails to each salesperson, a weekly report, and sending from an address on your own domain.
Only the sending part would change for the last one.

Source for the Google rules, read on 16 Dec 2026:
<https://developers.google.com/identity/protocols/oauth2>,
<https://support.google.com/cloud/answer/7454865>
