# Spec: Lead Finder 3b-3 recycling

Status: approved by owner on 2026-12-26
Phase: Lead Engine stage 3b-3

## Objective

Return leads that are no longer being worked to the team pool so the sales team
can use its daily capacity on fresh opportunities.

## Confirmed rules

- A lead with status `new` or `called` and no action for 7 full days returns to
  the pool with reason `recycle`.
- A lead with status `lost` or `not_interested` whose status has been unchanged
  for 90 full days returns to the pool with reason `recycle` and status resets to
  `new` when it is next assigned.
- Leads on the do-not-contact list are never recycled or redistributed.
- One Inbox digest is sent to each affected owner's manager per nightly run.
- The 09:45 team plan includes the number recycled last night when that number
  is greater than zero.
- The job runs once per app-timezone day after 00:15 and is safe to call every
  minute.

## Scope and exclusions

- Existing JSON/docstore storage is used; no new SQL table.
- Existing pool, activity and permission rules remain authoritative.
- No autonomous outreach is sent.
- No Lead Scout or new lead-hunting behavior is included.

## Acceptance checks

- Untouched `new` and `called` leads recycle at 7 days, but not before.
- `lost` and `not_interested` leads recycle at 90 days, but not before, and
  reset to `new` when taken from the pool.
- Active and recently worked leads remain with their owners.
- Do-not-contact leads remain with their owners and create no alert.
- Recycle activity entries include the reason and original owner.
- A manager receives one digest covering all affected leads in that run.
- Re-running the job for the same local date creates no duplicate pool entries,
  activity entries or Inbox digest.
- Scheduler integration does not block the main server tick if recycling fails.
- File-storage tests pass; no external services are called by the recycling test.
