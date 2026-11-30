# Phase 04.6: Agent Controls

Now that there are seven AI employees doing real work, this adds the controls an admin needs: a per-agent dashboard, daily token (cost) limits, per-agent pause switches, a global stop switch, and the ability to stop a run in progress. Founders and admins only.

## What people can do
Open **Agent Controls** (founders/admins). You see:
- **A global bar**: "All AI employees — Running normally" with a **Pause all agents** button (and resume).
- **Running now**: any AI employee currently working, with a **Stop** button.
- **A card per AI employee**: today's token use (and a bar against its limit), last-7-days tokens and calls, a **daily token limit** input, a **pause** toggle, and a status chip (Active / Running / Paused / Limit reached). The page refreshes every few seconds.

## How it works
- **Per-agent usage** (`src/services/ai/usage.js`): the token accounting already billed every model call to a source via `AsyncLocalStorage`; it now accepts `emp:<EMPLOYEE_CODE>` as a source. The runtime wraps each agent run in `usage.withSource('emp:'+code, …)`, so every model call during the run — the tool loop, web research, everything — is billed to that employee. New `agents({days})` sums per-employee totals; `today()` (Command Centre) is unchanged. (Fixed along the way: `record()` with no explicit source now falls back to the active `withSource` context.)
- **Controls store** (`src/agentControls/store.js`): `agent-controls.json` via the docstore (Postgres on Render) holds the global `paused` flag and per-agent `{ paused, dailyTokenLimit }`. `canRun(dataDir, employee)` returns `{ allowed, reason, code }` for: global pause, agent pause, or today's tokens ≥ the daily limit.
- **The gate**: `executeTask` calls `canRun` right after resolving the employee. A blocked run returns `outcome: 'blocked'` with the reason and **does not touch the task** (no status change, no model call). This one chokepoint covers agent-route runs and automations.
- **Stop a run**: each run (`src/execution/runs.js`) now carries an `AbortController`; `cancel(id)` aborts it. The runtime's loop checks `signal.aborted` each round and returns `outcome: 'cancelled'`, leaving the task **blocked for review**. The agents route and automations pass the run's signal into `executeTask`.

## API (`/api/controls`, founder/admin only)
| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Dashboard: global pause, each AI employee with usage + config + status, and running runs |
| POST | `/pause-all` | `{ paused }` global stop switch |
| PATCH | `/agents/:id` | `{ paused?, dailyTokenLimit? }` |
| POST | `/runs/:id/stop` | Stop a running agent |

## Tests
`node test/agent-controls.test.js` (9): per-employee usage billing (and default billing still goes to `zara`), the `canRun` gate (default / global pause / agent pause / daily-limit), cancelling a run via the abort signal, the routes (dashboard with usage, founder/admin-only, pause-all, per-agent patch, stop), and an integration check that a paused agent's `executeTask` returns `blocked` without calling the model or changing the task. Browser check on a temporary app copy: a real research run billed ~6,800 tokens to the Research Analyst (shown live), set a daily limit, paused one agent, used the global pause — and a new run while paused came back `blocked` through the real HTTP path. Light and dark, desktop and mobile, no JS errors.

## What's left on the roadmap
The Travel Planner (`docs/plan-travel-planner.md`), and further 04.5 integrations from `docs/plan-awesome-llm-apps.md` (Slack/Notion, RAG upgrades, agent memory handoffs) as desired.
