# Lead Finder table UI and cleanup

## Why

Lead Finder and Team Pool currently show large cards. Sales users need to scan many
businesses quickly, like a spreadsheet, and remove obsolete testing records.

## Users and permissions

- Every user who can see a lead can delete it after confirmation.
- This includes leads in the Team Pool.
- The server remains the authority for visibility and deletion.

## Scope

- Replace the main Lead Finder and Team Pool card lists with a compact, horizontally
  scrollable table.
- Show Business, Contact, City/source, Owner, Score, Status/activity and Actions.
- Keep existing search, filters, CSV export, pool take/assign and outreach/pipeline actions.
- Add a Delete button to every visible row.
- Delete is permanent and requires a confirmation dialog.
- Keep the existing plain HTML/CSS/JavaScript stack and Aurora theme.

## Not in this stage

- No bulk delete.
- No archive or undo workflow.
- No database migration.
- No new UI framework or Astryx runtime dependency.

## Acceptance checks

- Owned leads render as spreadsheet rows on desktop and remain usable in a horizontal
  scroll frame on smaller screens.
- Team Pool rows show Take, manager assignment where allowed, and Delete.
- Cancelled deletion leaves the row unchanged.
- Confirmed deletion removes an owned lead and a pool lead permanently and writes the
  existing activity log entry.
- Existing handoff, pool and lead tests continue to pass in file and pg-mem storage.
