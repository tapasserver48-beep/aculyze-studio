# Phase 05.2 D: WhatsApp (Meta Cloud API)

Status: **built and tested 2026-12-14, not committed yet.** Builds on stages
[A](phase-05.2a-customer-inbox.md), [B](phase-05.2b-ai-handoff.md) and [C](phase-05.2c-contacts-tags.md).
Plan: [plan-customer-inbox.md](plan-customer-inbox.md). Three ideas are adapted from wacrm (MIT):
the fail-closed webhook signature check, deduplicating messages by Meta's message id, and
delivery ticks that only move forward. The code is our own.

## What it does

- **One WhatsApp Business number per workspace.** The workspace's website assistant answers it,
  using the same knowledge, reply settings and hand-over rules as the widget.
  - The stage B gate now lives in `src/customerExecutive/aiTurn.js`, and the widget and WhatsApp
    both call it.
  - "Didn't know" answers no longer ask WhatsApp customers for their phone number, because we
    already have it.
- **Inbox › Customers** shows WhatsApp chats next to website chats:
  - a green WhatsApp mark on the row and in the header;
  - ticks on messages we send: ✓ sent, ✓✓ delivered, blue ✓✓ read, and "Not delivered: reason";
  - photos, voice notes, videos and files shown inline;
  - **📎 Attach** to send a photo, PDF, Office file, MP4 video or audio file, up to 16 MB.
- **The 24-hour rule.** A banner counts down how long free replies are still allowed.
  - In the last 2 hours, a waiting chat gets an "Xh left" tag and shows under the new **Expiring** filter.
  - After 24 hours the composer becomes a **template picker**. You choose an approved template,
    fill in its `{{1}}`… variables, see a live preview and send.
  - Internal notes still work. Free replies open again when the customer writes.
- **Customer Executive › WhatsApp tab** (workspace owner or admin):
  - Fields: phone number id, WhatsApp Business Account id, permanent token.
  - **Connect** checks the token and number with Meta before saving, and wrong values get a
    plain-English error.
  - **Test connection** and **Disconnect**.
  - The callback URL with a Copy button.
  - Checks that `WA_VERIFY_TOKEN` and `META_APP_SECRET` are set.
  - A template list fetched with **Fetch from Meta**. It marks which templates can be sent from
    here: approved ones without media headers or URL variables.
- **Contacts.** The number links to the stage C contact (phone in E.164), so a person who used both
  the widget and WhatsApp becomes one contact. The WhatsApp profile name fills a blank name.
- **Closed chats.** After a chat is closed, the customer's next message starts a **fresh** chat: the
  AI gets a fresh round, and the old chat stays under the contact's "Other chats".

## Security

| Concern | How it is handled |
|---|---|
| Fake webhooks | HMAC-SHA256 of the **raw body** with `META_APP_SECRET` (comma-separate several to rotate), compared in constant time. No secret set means every webhook is refused (503). The raw body parser for `/api/whatsapp/webhook` is mounted before `express.json` |
| Meta retries | Each message id (`wamid`) is stored once (a unique index, plus a check before insert). We answer Meta with 200 at once and do the work afterwards |
| Access token | AES-256-GCM with the integrations key, stored in `wa_accounts.token_enc`. It is never returned to the browser; to keep it, leave the field empty |
| Media | Files stay at Meta. `GET /api/customer-inbox/messages/:id/media` checks access to the chat, then follows only links on Meta hosts. It refuses files over 16 MB. Responses carry `nosniff` and a sandbox CSP, and only images, audio and video are shown inline (everything else downloads) |
| AI cost | The per-chat reply cap, Agent Controls, and a limit of 8 AI turns per sender per minute (`WA_AI_PER_MIN`) |
| Delivery ticks | Only move forward (sent → delivered → read). "failed" can replace only "sent" |
| Who changes the number | The workspace creator or an admin. A number can belong to only one workspace |

## Data (`src/customerExecutive/schema.js`)

- `wa_accounts`: workspace_id (unique), chatbot_id, phone_number_id (unique), waba_id,
  display_phone, verified_name, token_enc, last_webhook_at, templates_synced_at.
- `wa_templates`: account_id, name, language (unique together), category, status, body, components JSONB.
- `customer_conversations` adds `wa_account_id` and `external_user_id` (the customer's WhatsApp id).
- `customer_messages` adds `external_id` (wamid, unique), `status`, `kind`, `media` (JSONB:
  id, mime, filename, caption) and `error_text`.
- The schema repair now also drops `NOT NULL` from columns the current design marks as optional.
  Old databases had `customer_conversations.publish_key NOT NULL`, and a WhatsApp chat has no widget key.

## Code

`src/whatsapp/`:
- `graph.js`: Graph API client with friendly errors. `WA_GRAPH_BASE` and `WA_GRAPH_VERSION` override the defaults.
- `signature.js`: the signature and verify-token checks.
- `store.js`: accounts and templates.
- `send.js`: the 24h window, text, files and templates.
- `inbound.js`: webhook processing.
- `routes.js`: `/api/whatsapp`.

Front end: `public/js/whatsapp-settings.js`, plus additions in `customers-view.js`.

## Setting it up (your side)

1. In Meta for Developers, create an app with the **WhatsApp** product, linked to your Business account.
2. Under **WhatsApp › API setup**, copy the **Phone number id** and the **WhatsApp Business Account id**.
   Meta's free test number works for trying it out.
3. In Business settings › System users, create a **permanent token** with
   `whatsapp_business_messaging` and `whatsapp_business_management`.
4. On Render, set `META_APP_SECRET` (App settings › Basic › App secret) and `WA_VERIFY_TOKEN`
   (any long random string). Both are declared in `render.yaml` as dashboard-managed.
5. In Aculyze Studio, go to Customer Executive › WhatsApp, paste the ids and the token, and press **Connect**.
6. In Meta's WhatsApp › Configuration, set the callback URL to
   `https://aculyze-studio.onrender.com/api/whatsapp/webhook`, enter the verify token, and subscribe
   to the **messages** field.
7. Create templates in WhatsApp Manager, then press **Fetch from Meta**.

Meta charges for template messages. Replies inside the 24-hour window are free.

## Tests

- `test/whatsapp.test.js` (20 checks, against a mock Graph API):
  - the signature, including rotation and failing closed;
  - the verify handshake;
  - connect permissions, and that the token is not stored or returned in plain text;
  - inbound message → chat, contact and AI reply without `[n]` markers;
  - deduplication and forward-only ticks;
  - hand-over and the WhatsApp alert;
  - media placeholders;
  - staff replies and Meta refusals;
  - files and the media proxy, including access control;
  - template sync and sending, the 24h window and the expiring filter;
  - closed chat → fresh chat;
  - disconnect.
- `test/customer-pg.test.js`: the same store on Postgres (pg-mem), including the `NOT NULL` repair.
- The full `test/*.test.js` suite passes.

A browser run on a temp copy of the app, against a mock Graph server, passed with no console errors. It covered:

- A wrong token shows Meta's reason in plain words, and the right one connects.
- Four templates are fetched; two are sendable.
- A bad signature gets 401.
- An inbound text gets the "asked someone from our team" reply, and an inbound photo renders.
- The read ticks show.
- A staff reply goes out through Meta.
- After 25 hours the template picker appears. `follow_up` with "Priya" was previewed and sent.
- Note mode still works.

## Not in this stage

- Broadcasts (stage E).
- Templates with media headers or URL buttons, which are listed but can't be sent from here.
- Interactive buttons and lists sent by us.
- Reactions.
- Several numbers per workspace.
- Push alerts other than the Inbox DM.
