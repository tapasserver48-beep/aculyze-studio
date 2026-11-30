# Phase 04.5.1: Research Analyst AI employee

The first of the new AI employees (04.5), on its own page like Executive and Customer Executive. It turns a research brief into a structured, cited report using the Stage C web-research engine, and saves reports so you can reopen and export them.

## What people can do
- Open **Research Analyst** in the sidebar, type a brief ("Compare the top CRM tools for small businesses in India, with pricing and WhatsApp support"), and click **Research & write report**.
- Watch it work: a live trail shows planning, each search, each page read, then the report streams in.
- The report has section headings, inline citation chips that link to the source, and a numbered sources list. It's **saved automatically** (when grounded).
- **Saved reports**: reopen any report, **export** it as PDF or Word (reuses the 04.3 document renderer), or delete it.

## The AI employee
`AI-RESEARCH-001` "Research Analyst", a built-in AI employee (created at boot alongside the other three), capabilities `web_research` + `reporting`, identity colour `--agent-research` (sky blue). Managers, admins and founders get the Research page. Delegating research as a task through the Chief of Staff is a planned follow-on (04.5.1b).

## How it works
- Reuses `deepResearch` (src/research/deepResearch.js) with `style: 'report'`: the writer produces a titled, sectioned Markdown report (300–600 words) with a "Bottom line", reads up to 8 pages, and still answers only from the retrieved passages with `[n]` citations. The report's title comes from the first `# ` heading, falling back to the brief.
- Reports are stored per user through the docstore (`research/<userId>.json`, so Postgres on Render), max 100, newest-first. Only the owner can see or change their reports.
- Export renders the saved report (title, brief, body, numbered sources) to PDF/Word via `src/documents/render.js`.

## API (`/api/research`, sign-in required)
| Method | Path | Purpose |
|---|---|---|
| POST | `/report` | Run a report (streamed progress/token/result); saves it when grounded |
| GET | `/reports` | List saved reports (summaries) |
| GET | `/reports/:id` | One full report |
| PATCH | `/reports/:id` | Rename |
| DELETE | `/reports/:id` | Delete |
| GET | `/reports/:id/export?format=pdf\|docx` | Download |

## Tests
`node test/research-reports.test.js` (7): employee registration, the store (save/list/get/rename/remove, per-user isolation, `toMarkdown`), and the routes (streamed run+save, list/get/rename/delete, per-user 404s, PDF export, sign-in/brief validation). Browser check on a temporary app copy with live search and the real model: the employee is created at boot, the page runs a report (~5s) with citations and sources, saves it, exports a PDF, reopens and deletes it — light and dark themes, desktop and mobile, no JS errors.

## 04.5.1b: research as a delegated task

The Research Analyst also runs through the task system, so research can be handed to it as work (from Tasks / "Run with AI", or a plan).

- New internal agent tool **`research__web`** (gated by the `web_research` capability, like the people tools): the running agent calls it with a plain-language query; it runs `deepResearch` (report style, up to 6 pages) and returns the cited findings + sources as the tool result. Read-only, no approval, logged on the task.
- The agent uses those findings and cites the sources in its `task__submit_result`, which lands in **under review** for a human to accept — the same approval model as every other AI employee.
- The web search provider is the no-browser `WebSearchProvider` (built once), so it works on Render. Tests can inject their own search provider and research model via `executeTask` options (`searchProvider`, `researchLlm`); production uses the built-in provider and the agent's own model.
- The Research Analyst's capabilities are `web_research` + `reporting` (no `task_management`), so it gets `research__web` and read tools but not the people/assignment tools.

Checked live: a task "Research the current RBI repo rate" assigned to the Research Analyst ran with the real NVIDIA model and live web search — it called `research__web`, then submitted a structured, cited result (5.50%, changed 7 October 2026, with rbi.org.in / BankBazaar / Wikipedia sources) in ~19s, left under review.

Tests: `node test/research-task.test.js` (3): the tool is offered only to `web_research` employees, a delegated task uses `research__web` and submits a cited result (under_review), and a search failure is reported to the model instead of inventing facts.

## Next in 04.5
Sales intelligence + email outreach, Travel Planner, Data analyst, Meeting prep — each its own AI employee with its own page, per `docs/plan-awesome-llm-apps.md`.
