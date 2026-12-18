# Spec: <feature name>

Status: draft | approved by owner on <date> | built (commits ...)
Phase / stage: <e.g. Phase 06 stage 2>

Copy this file to `docs/plan-<feature>.md`, fill it in, and get the owner's OK before writing code.
See section 8 of [AGENTS.md](../AGENTS.md).

## Why
The problem in one or two sentences, from the user's point of view.

## Who uses it
| Role | What they need |
|---|---|
| Employee | |
| Manager | |
| Admin / Founder | |

## What it does
- Plain-language list of what the user can do and see.

## What it does NOT do
- Things that are out of scope on purpose (stops scope creep).

## Decisions from the owner
| Question | Answer | Date |
|---|---|---|
| | | |

## Data
- New tables or docstore keys. Columns and types. JSONB goes in as `JSON.stringify(...)`.
- Nothing goes in plain files under `data/` (Render wipes the disk).

## API
| Method and path | Who may call it | What it returns or refuses |
|---|---|---|
| | | |

## Screens
- Which page or section, and what's on it. Phone and dark mode notes. No text under 12 px.

## Permissions
- What the server checks for each role. Hiding a button is not enough.

## Acceptance checks
Write these as tests first, where possible.
- [ ] Given ..., when ..., then ...
- [ ] An employee cannot ...
- [ ] Works on pg-mem (Postgres) as well as files

## Stages
| Stage | What | Done when |
|---|---|---|
| 1 | | tests pass, browser check, owner approves, live |

## Open points
1. Questions still waiting for the owner or the manager.
