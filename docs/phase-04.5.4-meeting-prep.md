# Phase 04.5.4: Meeting Prep (calendar + web research → briefs)

The fourth and final new AI employee (04.5), on its own **Meeting Prep** page. It turns an upcoming meeting into a concise, cited prep brief — what the other company does, recent developments, talking points, questions to ask, and a short checklist.

## What people can do
- Open **Meeting Prep**. If Google Calendar is connected, your next 2 weeks of meetings appear as cards — click one to fill the form (title, when, attendees, and a guessed company from attendee email domains). Otherwise, enter a meeting by hand.
- Click **Prepare brief**: it researches the other company live and writes the brief, streamed in with citation chips linking to sources.
- The brief is **saved automatically**. **Export** it as PDF or Word, reopen or delete saved briefs.

## The AI employee
`AI-MEETING-001` "Meeting Prep" (created at boot), capabilities `planning` (calendar read) + `web_research` + `reporting`, identity colour `--agent-meetings` (cyan). Managers, admins and founders get the page.

## How it works
- **Upcoming events**: `GET /api/meetings/upcoming` reads the user's Google Calendar through the existing integration (`calendar.list_events`), keyed by the same integration identity the rest of the app uses. It normalizes Google's events (title, start/end, location, attendees with self/resources removed). Not connected → `{ connected: false }` and the page just shows manual entry.
- **Brief**: `composeBrief` (src/meetings/brief.js) runs `deepResearch` (report style) on the company, then writes the brief in Markdown with set sections (At a glance / About / Recent developments / Talking points / Questions to ask / Before the meeting). Company facts are grounded only in the cited research; it never invents news or personal details about attendees. With no company named, it writes the brief from the meeting details alone, no web call.
- Briefs are stored per user via the docstore (`meetings/<userId>.json`, so Postgres on Render), max 100, owner-only. Export reuses the 04.3 document renderer.

## API (`/api/meetings`, sign-in required)
| Method | Path | Purpose |
|---|---|---|
| GET | `/upcoming` | Upcoming calendar events (or `connected:false`) |
| POST | `/brief` | Research + write (streamed), saves the brief |
| GET | `/briefs` | List |
| GET | `/briefs/:id` | One brief |
| PATCH | `/briefs/:id` | Rename |
| DELETE | `/briefs/:id` | Delete |
| GET | `/briefs/:id/export?format=pdf\|docx` | Download |

## Tests
`node test/meetings.test.js` (8): employee registration, `normalizeEvents` + `guessCompany` (self/resource attendees excluded, free-mail domains ignored), the store (save/list/get/rename/remove, per-user, `toMarkdown`), `composeBrief` (research + structured brief; and no-company → no web), and the routes (`/upcoming` returns `connected:false` when Calendar isn't connected, brief stream+save, briefs CRUD, PDF export, per-user, validation). Browser check on a temporary app copy with the real model and live search: the employee is created at boot, a manually-entered meeting produced a 5-section cited brief (~9s) with 18 citations and 3 sources, saved, exported a PDF, reopened — light and dark, desktop and mobile, no JS errors.

## 04.5 complete
All five planned new AI employees are built, each with its own page: **Research Analyst**, **Sales Development Rep**, **Data Analyst**, **Meeting Prep** (plus research-as-a-task). Next on the roadmap is 04.6 (controls: per-agent dashboard, cost limits, stop switch) and the Travel Planner from `docs/plan-travel-planner.md`.
