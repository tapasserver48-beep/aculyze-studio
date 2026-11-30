# Phase 04.5.2: Sales Development Rep (account research + email outreach)

The second new AI employee (04.5), on its own **Sales Outreach** page. It researches a prospect company on the web, drafts a personalized first-touch email grounded in that research, and lets you send it — only ever with your approval.

## What people can do
- Open **Sales Outreach**, enter a company (plus optional contact name, role, recipient email, your offer/goal, extra context and tone), and click **Research & draft email**.
- Watch it research the company live, then read the **account brief** (cited sources) and an **editable email** (to / subject / body).
- Edit the email, **Copy** it, **Save edits**, or **Create Gmail draft** / **Send email** — both go through the Gmail integration's approval dialog, so nothing leaves without a human OK.
- **Saved outreach** list: reopen or delete; each shows its status (Draft / Saved to Gmail drafts / Sent).

## The AI employee
`AI-SALES-001` "Sales Development Rep" (created at boot), capabilities `web_research` + `reporting` + `gmail_readwrite`, identity colour `--agent-sdr` (emerald). On the page it acts as the signed-in user: it reads and sends through that user's own Gmail connection, and only after the user confirms. Managers, admins and founders get the page.

## How it works
- `composeOutreach` (src/sdr/compose.js): runs `deepResearch` (report style) to build the account brief + sources, then a single grounded compose call that returns `{ subject, body }`. The email prompt requires it to reference one real detail from the brief, forbids invented numbers / case studies / mutual connections, and keeps it short with one soft CTA. `parseEmail` tolerates the model's JSON even when it contains literal newlines or quotes (which `JSON.parse` rejects), and never lets raw JSON leak into the body.
- Outreach is stored per user via the docstore (`sdr/<userId>.json`, so Postgres on Render), max 200, owner-only.
- **Sending** is not a server route here: the page calls the existing Gmail integration (`gmail.send_message` / `gmail.create_draft`), which returns a confirmation first and executes only on the second, confirmed call — the same approval UX as Zara's connected-app actions. If Gmail isn't connected, send/draft are disabled with a hint and you can still copy.

## API (`/api/sdr`, sign-in required)
| Method | Path | Purpose |
|---|---|---|
| POST | `/draft` | Research + draft (streamed), saves an outreach record |
| GET | `/outreach` | List saved outreach |
| GET | `/outreach/:id` | One record |
| PATCH | `/outreach/:id` | Edit email / recipient / status |
| DELETE | `/outreach/:id` | Delete |

## As a delegated task
Because the employee has `web_research` + `gmail_readwrite`, a task assigned to it runs with the `research__web` tool (04.5.1b) and Gmail draft/send tools — Gmail writes go through the runtime's approval step (Inbox notification), so a delegated "research X and draft outreach" task produces a drafted email that waits for human approval before anything is sent.

## Tests
`node test/sdr.test.js` (7): employee registration, `parseEmail` (strict JSON, newline-tolerant, no raw-JSON leak, plain fallback), the store (save/list/get/update email+to+status, per-user, remove), `composeOutreach` (research then grounded draft), and the routes (streamed draft+save, outreach CRUD, per-user 404s, sign-in/company validation). Browser check on a temporary app copy with live search and the real model: the employee is created at boot, the page researches a real company and drafts a grounded email (~8s), saves, reopens, deletes, and correctly disables Gmail send with a hint when Gmail isn't connected — light and dark, desktop and mobile, no JS errors.

## Next in 04.5
Data analyst (Excel/CSV questions + charts) and Meeting prep — each its own AI employee with its own page, per `docs/plan-awesome-llm-apps.md`.
