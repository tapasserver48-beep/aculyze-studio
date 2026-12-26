# Spec: Lead Finder 3c integrations and handoff

Status: approved by owner on 2026-12-26

## Confirmed behavior

- Import website chatbot leads only when explicit consent is true.
- Import Customer Inbox contacts only when they have an email or phone and an
  active conversation.
- Keep an existing employee/manager owner when the source has one; otherwise
  place the lead in Team Pool.
- Match by source record first, then normalized email or phone; never create a
  duplicate lead.
- Send to Sales Outreach creates an editable draft only.
- Add to pipeline creates a first-stage deal in the source workspace's default
  Sales pipeline; it never sends a message or changes lead status automatically.

## Security

Server-side Lead Finder visibility is checked before either handoff. External
source records are copied only as permitted contact data, and source IDs are
kept for traceability. No external service is contacted by the import job.

## Acceptance checks

- Consentless website submissions are excluded.
- Closed/empty Inbox conversations are excluded.
- Existing source records are idempotent on repeated sync.
- Email and phone duplicates are not added twice.
- Unowned imported records appear in Team Pool.
- Assigned Inbox records keep their owner.
- Outreach creates a draft and does not send.
- Pipeline handoff creates one linked first-stage deal and does not change lead status.
- An unauthorized user cannot hand off another person's lead.
