# Phase 05.2 E: WhatsApp broadcasts

Status: **built and tested 2026-12-14, not committed yet.** Builds on stages
[C](phase-05.2c-contacts-tags.md) (contacts and tags) and [D](phase-05.2d-whatsapp.md) (WhatsApp).
Plan: [plan-customer-inbox.md](plan-customer-inbox.md). The idea of broadcasts that track each
recipient comes from wacrm (MIT). The code is our own.

The same change also ships the **focus-workspace redesign** of Inbox › Customers (see the end).

## What it does

- **Customer Executive › Broadcasts tab** (workspace owner or admin):
  - a list of broadcasts with their status, how many people were reached, read and replied;
  - **New broadcast**:
    - a name;
    - an approved template (only ones we can send: approved, no media header, no link variables);
    - each `{{n}}` filled from *First name*, *Full name*, *Company* or *Fixed text*, with a
      fallback ("there") when a contact has no value;
    - a live preview;
    - tags (contacts with **any** ticked tag; none ticked means everyone who agreed);
    - a live count of who gets it, plus "Why not the others";
    - Now or Later (up to 30 days ahead).
    A confirmation warns that messages can't be taken back and that Meta charges per template.
  - **Detail**: counts (Waiting, Sent, Delivered, Read, Replied, Failed, Skipped), one row per
    person with the exact text they got and any error, and **Stop sending**.
- **Who gets it** (`src/broadcasts/audience.js`). Only contacts who **agreed** to WhatsApp messages.
  These are left out and counted:
  - not asked yet;
  - opted out;
  - no phone;
  - a phone without a `+country code` (we won't guess the country);
  - a second contact with the same number.
  A contact missing a variable with no fallback is listed as *Skipped*.
- **Consent** (`crm_contacts.wa_opt_in`: `in`, `out` or empty):
  - The Inbox contact panel shows a **WhatsApp updates** box when the contact has a phone:
    "They agreed" (with a confirmation) or "Mark as opted out". Who marked it, and when, is kept.
  - A customer who sends **STOP**, **STOP ALL**, **UNSUBSCRIBE** or **OPT OUT** as the whole
    message is opted out, tagged `opted-out`, sent a confirmation and left a staff note. The AI
    doesn't answer.
  - **START**, **UNSTOP**, **SUBSCRIBE** or **OPT IN** opts them back in and removes the tag.
  - "Cancel" is deliberately *not* a keyword, because customers use it about orders.
  - Website lead-form consent is **not** treated as WhatsApp consent.
  - Merging contacts: an opt-out on either one wins.
- **Sending** (`src/broadcasts/worker.js`), started in `server.js`:
  - A ticker (every `BROADCAST_TICK_MS`, 5 s) sends due broadcasts at `BROADCAST_PER_SEC`
    (default 5 a second). Everything is in the database, so a restart carries on.
  - Consent is checked again just before each message, so a STOP after the broadcast was made
    still counts.
  - Meta rate limits (4, 80007, 130429, 131056) and network errors leave the person waiting for
    the next tick.
  - Number-level errors (token, permissions, template gone) stop the whole broadcast with the
    reason. A disconnected number does the same.
  - Other errors mark only that person *Failed*.
- **Webhooks**:
  - Delivery statuses for broadcast messages update the recipient. They only move forward:
    sent → delivered → read → replied.
  - A customer writing back within 7 days marks their latest broadcast as **Replied** and adds a
    note in the chat ("Replied to the broadcast …"), so staff know what they're answering.
- Broadcast messages are **not** copied into chats: that would flood the Inbox. The chat starts
  when the customer replies.

## API

`/api/broadcasts` (page `customer`; owner or admin only):

| Method | Path | |
|---|---|---|
| GET | `/?workspaceId=` | broadcasts with counts, sendable templates, tags, `hasWhatsApp` |
| GET | `/audience?workspaceId=&tagIds=a,b` | counts: matched, sendable and each reason for leaving people out |
| POST | `/` | `{ workspaceId, name, templateId, tagIds, vars: [{source, text}], scheduledAt? }` |
| GET | `/:id` | broadcast, counts, recipients (with rendered text) |
| POST | `/:id/cancel` | 409 when already finished |

`POST /api/customer-inbox/contacts/:id/opt-in` `{ optIn: true|false|null, source? }` is open to
anyone who can open the contact. Opting in needs a phone.

Limits: `BROADCAST_MAX_RECIPIENTS` (10,000 per broadcast).

## Data

- `crm_contacts` gains `wa_opt_in`, `wa_opt_in_at` and `wa_opt_in_source`, added by the schema repair.
- `crm_broadcasts`: the template name, language and body are copied in, so re-fetching templates
  (which gives them new ids) doesn't break a scheduled broadcast. `var_map` and `tag_ids` are JSONB.
- `crm_broadcast_recipients`: frozen at creation (later tag changes don't move anyone in or
  out). `external_id` is the Meta wamid, with a unique index.

## Tests

- `test/broadcasts.test.js` (14 checks against a mock Graph API):
  - keywords;
  - number and variable rules;
  - audience counts;
  - permissions and validation;
  - throttled sending with the re-checked opt-out, rate-limit retry and an undeliverable number;
  - ticks;
  - replies;
  - STOP and START;
  - scheduling and cancel;
  - a disconnected number;
  - staff consent;
  - merge.
- `test/customer-pg.test.js`: 6 stage E checks on Postgres (pg-mem):
  - repaired columns;
  - audience;
  - JSONB;
  - a conditional status change with numbered IN placeholders;
  - forward-only ticks;
  - a reply found by phone and account;
  - many NULL wamids.
- Browser run on a copy of the app with a mock Meta:
  - mark Priya as agreed and tag her VIP;
  - create a broadcast with First name and fixed text;
  - the preview and audience count are right;
  - the template went out with `["Priya","A-1001"]`;
  - delivered, read and reply webhooks led to **Replied**;
  - Marco's STOP got the unsubscribe confirmation;
  - no horizontal overflow on a 390px phone;
  - no page errors.

## Inbox redesign (same change)

The user said the chat was too small, and chose the **focus workspace** layout:

- Inbox › Customers fills the page height. The Inbox header hides, and one slim bar holds:
  - the tabs;
  - **Needs you**;
  - a filter dropdown with counts;
  - search;
  - tags.
- A 264px list; the chat takes the rest. The contact panel is a drawer below 1240px and inline
  above it.
- Zara folds to its rail while you are in Customers, without saving that choice. Leaving brings it
  back.
- One status strip carries the AI state and the WhatsApp reply-window chip.
- The composer is a slim bar: mode on the left; quick replies, templates, attach and AI draft on
  the right; a growing text box; and an icon send button. Scroll position survives the polling.
- Phones: one column. With a chat open, the tabs bar and floating widgets hide so the reply box
  stays on screen.

At 1440px the message area grew from about 480×380 to 905×558.
