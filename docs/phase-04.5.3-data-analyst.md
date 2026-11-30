# Phase 04.5.3: Data Analyst (ask a spreadsheet questions)

The third new AI employee (04.5), on its own **Data Analyst** page. Upload a CSV or Excel file and ask questions in plain English; it answers with charts, KPIs and tables — and **every figure is computed from the real rows, never guessed by the model**.

## What people can do
- Open **Data Analyst**, drop a `.csv` / `.tsv` / `.xlsx` file (or choose one). The file is parsed in the browser.
- See the dataset bar (rows × columns), a collapsible preview with column types, and suggested questions.
- Ask a question (or click a suggestion). Each answer appears as a card with a short narrative plus the right visual: a **bar/line/pie chart**, a **KPI** number, or a **table**.

## The core principle: the AI plans, the engine computes
The model never does arithmetic. Given the question and the dataset's schema (column types + stats + a few sample rows), it returns a strict **plan**: which column to group by, which to aggregate, the aggregation (`sum/avg/count/min/max/median/distinct`), the chart type, any filters, sort and limit. A deterministic engine then runs that plan over the real rows. So numbers are always correct and traceable, and the model can't hallucinate a total.

- `src/data/engine.js`: profiles columns (type inference, coerces `"1,200"`, `"₹2,500"`, `"45%"`, `"1.2k"`), `normalizePlan` clamps the AI's plan to real columns and valid ops (unknown columns / ops dropped, limits capped), `runPlan` filters → groups → aggregates → sorts → limits.
- `src/data/planner.js`: builds the schema prompt, calls the AI for the plan, runs it. A defensive step sorts a "top/lowest N" table by the right number column if the model forgets.
- `src/data/store.js`: the uploaded rows live in **server memory for the session only** (not persisted — datasets can be large and sensitive, and are easy to re-upload). Keyed per user, capped (50k rows, 80 cols, 5 datasets/user), evicted after 2 hours or on restart.

## The AI employee
`AI-DATA-001` "Data Analyst" (created at boot), capabilities `data_analysis` + `reporting`, identity colour `--agent-data` (fuchsia). Managers, admins and founders get the page.

## API (`/api/data`, sign-in required)
| Method | Path | Purpose |
|---|---|---|
| POST | `/dataset` | Upload parsed rows → `{ datasetId, profile, suggestions }` |
| POST | `/analyze` | `{ datasetId, question }` → `{ answer, plan, result }` |
| DELETE | `/dataset/:id` | Drop the dataset |

## Front end
`public/js/data-view.js` parses CSV/TSV natively and XLSX via SheetJS (loaded from CDN on demand), renders charts with Chart.js (CDN, lazy), and keeps a Q&A history. Charts use the employee's fuchsia accent and read the theme's text/grid colours, so they work in light and dark.

## Tests
`node test/data.test.js` (10): profiling + number/date coercion, `normalizePlan` clamping, `runPlan` (group+sum sorted, kpi, count, filter, table, date ordering), suggestions, the planner (AI plan → deterministic result; schema sent; unreadable plan rejected), employee registration, and the routes (upload + analyze, per-user isolation, row/empty limits, sign-in). Browser check on a temporary app copy with the real model: upload a CSV, then bar / KPI (total = 19,900, computed exactly) / line / table answers, "top 3 by revenue" returns the real highest rows, "lowest-revenue rep" finds the true minimum — light and dark, desktop and mobile, no JS errors.

## Next in 04.5
Meeting prep — the last planned new AI employee, per `docs/plan-awesome-llm-apps.md`.
