# Spec: Stage 0 security and deployment foundation

Status: draft
Phase / stage: Phase 06 / Stage 0

## Why

Aculyze Studio will first be used by the owner's sales company and later by
approximately five separate customer deployments. Before adding more
automation, each deployment needs predictable security controls, safer session
handling, visible failures and repeatable operational checks.

## Who uses it

| Role | What they need |
|---|---|
| Employee | A stable login and clear failure messages; no additional administration. |
| Manager | Reliable task, sales and AI workflow execution. |
| Admin / Founder | Safe user/session controls, AI pause capability and deployment health information. |

## What it does

- Restricts browser API access to explicitly configured origins.
- Adds standard security response headers without changing the existing UI.
- Adds bounded authentication-attempt protection.
- Adds server-side session invalidation while preserving the current cookie flow.
- Makes deployment configuration validation explicit at startup.
- Adds a documented per-company VPS setup, backup and restore checklist.
- Adds tests for authentication abuse controls, session invalidation, origin policy and configuration validation.
- Preserves the current separate-VPS-per-company operating model.

## What it does NOT do

- It does not build shared-database multi-tenancy.
- It does not redesign the UI.
- It does not change the LMS data model.
- It does not enable unrestricted autonomous external messaging.
- It does not select a final customer sign-up policy.
- It does not add a new dependency unless the existing implementation cannot meet the requirement safely.

## Decisions from the owner

| Question | Answer | Date |
|---|---|---|
| Product scope | Internal use first, future customer deployments later | 2026-12-25 |
| Deployment model | Separate VPS, database environment and AI keys per company | 2026-12-25 |
| Initial scale | Approximately 5 companies, 10 to 35 users per company | 2026-12-25 |
| AI data policy | Business data may be sent to configured external AI providers | 2026-12-25 |
| AI autonomy | Autonomous operation is desired, with safety controls | 2026-12-25 |
| Initial compliance target | Basic secure SaaS practices; enterprise controls later | 2026-12-25 |
| User creation | Public registration disabled; admins/founders create users | 2026-12-25 |
| Session control | Admins/founders can revoke all sessions for a selected user | 2026-12-25 |
| Browser origins | One configured official origin per client deployment | 2026-12-25 |
| Human approval | Required for email, WhatsApp/customer messages, calendar changes, and record deletion/modification | 2026-12-25 |

## Data

- Add a server-side session/revocation store using the existing Postgres/docstore abstraction, or document why the existing storage cannot safely support it.
- Do not store secrets in plain files under `data/`.
- Do not add customer data to a shared global table as part of this stage.

## API

| Method and path | Who may call it | What it returns or refuses |
|---|---|---|
| Existing authentication endpoints | Public with configured abuse controls | Existing response shapes preserved; repeated failures are bounded. |
| Existing authenticated endpoints | Authenticated users | Revoked sessions receive 401. |
| Existing admin controls | Admin / Founder | No permission expansion. |

No new public product API is planned for this stage.

## Screens

No new screen is planned. Existing errors should remain readable on desktop,
phone, light theme and dark theme. No text under 12 px.

## Permissions

- Existing server-side role and page permissions remain authoritative.
- Session revocation must apply before route authorization.
- No client-only security control is acceptable.
- AI pause controls remain restricted to the existing administrative roles.

## Acceptance checks

- [ ] A request from an unconfigured browser origin cannot use the authenticated API.
- [ ] Configured same-origin requests continue to work.
- [ ] Repeated failed logins are throttled without exposing whether an email exists.
- [ ] A logged-out or revoked session cannot access authenticated endpoints.
- [ ] A valid session continues to work until expiry or explicit revocation.
- [ ] Missing production-critical configuration is reported clearly at startup.
- [ ] Existing authorization tests continue to pass for employee, manager, admin and founder.
- [ ] Existing file-storage tests continue to pass.
- [ ] Existing pg-mem tests continue to pass where the changed store is covered.
- [ ] `npm test` passes in the normal environment and with `TZ=UTC`.
- [ ] No secrets are printed in test output or server responses.

## Stages

| Stage | What | Done when |
|---|---|---|
| 0.1 | Confirm open policy decisions and exact security scope | Owner approves this specification. |
| 0.2 | Add tests first for origin policy, auth throttling and session invalidation | New focused tests fail before implementation and pass afterward. |
| 0.3 | Implement the smallest safe server changes | Focused tests, full tests and UTC tests pass. |
| 0.4 | Review deployment checklist and operational limitations | Owner accepts the stage report; no commit or push without separate approval. |

## Open points

1. Exact invitation delivery method remains open: administrator-created credentials or email invitation.
2. Local and staging origin values remain environment-specific implementation details.
