# Plan — Customer Inbox (Phase 05.2), ideas from wacrm

Status: written 2026-12-14. **All stages (A–F) built** (see [phase-05.2a-customer-inbox.md](phase-05.2a-customer-inbox.md), [phase-05.2b-ai-handoff.md](phase-05.2b-ai-handoff.md), [phase-05.2c-contacts-tags.md](phase-05.2c-contacts-tags.md), [phase-05.2d-whatsapp.md](phase-05.2d-whatsapp.md), [phase-05.2e-broadcasts.md](phase-05.2e-broadcasts.md), [phase-05.2f-pipeline.md](phase-05.2f-pipeline.md)).

Source: [ArnasDon/wacrm](https://github.com/ArnasDon/wacrm), an MIT-licensed WhatsApp CRM
(~700 files, Next.js 16 + Supabase + TypeScript). The whole repo was surveyed. Like with
awesome-llm-apps, we **port ideas to our Node/Express app**. We do not run or copy wacrm itself,
because its stack (Next.js, Supabase auth, row-level security, TypeScript) does not fit ours.
Where a small piece of logic is adapted closely, the file credits "adapted from wacrm (MIT)".

## Decisions (agreed 2026-12-14)

| Question | Decision |
|---|---|
| Where | A new **Customers** tab in the Inbox, next to Direct and Channels. Internal team chat is not changed. |
| Channels | **Website chats first** (our Customer Executive widget). **WhatsApp later**, through Meta's official Cloud API. |
| AI role | **Auto-reply + human handoff.** Customer Executive answers from the knowledge base until a human takes over. |
| Extras | All of them: assign/status/notes, contacts + tags, quick replies + templates, broadcasts + pipeline. These are staged below. |

## What we have today

- **Inbox** (`src/inbox/`, `public/js/app.js`): internal Direct and Channels messages between staff
  and AI employees. Each message is copied into both people's boxes, and the client polls with
  `since`. It has no idea of a customer, a status or an assignee.
- **Customer Executive** (`src/customerExecutive/`): web widget → `/api/customer/public/:key/converse`
  → grounded AI answer with citations. When the AI doesn't know, it shows a lead form. Chats are saved
  in `customer_conversations` and `customer_messages` (role `user`/`assistant`), but **no person ever
  sees them live**, and the widget **cannot receive** a message it didn't ask for. It is request/response
  only, and its state is in `sessionStorage`.
- `customer_leads` holds name/email/phone with consent, linked to a conversation.

So the base is already there. What's missing is a human-facing queue, a way for a person to reply,
and the CRM layer around it.

## What we take from wacrm (ideas, ported to Node)

| wacrm piece | What we use |
|---|---|
| `lib/inbox/inbox-filters.ts` | Filters: all · unread · **waiting** (customer spoke last) · unassigned · mine · **expiring** (24h window closes within 2h, WhatsApp only) · open/pending/closed |
| `lib/ai/auto-reply.ts` | When the bot may answer: AI on, **no human assigned**, not paused after a handoff, **under the per-conversation reply cap**. It never throws into the request path. |
| `lib/ai/handoff.ts` | A **deterministic handoff note** with no extra LLM call: "🤖 AI handed off after 3 replies. Last message: “…”" |
| `components/inbox/*` | Three-pane layout: list → thread → contact sidebar. Also reply-quote, internal notes shown in a different style, quick-reply picker on `/`, template picker when the 24h window has closed |
| `lib/whatsapp/webhook-signature.ts` | HMAC-SHA256 check of `x-hub-signature-256` against the raw body. **Fails closed** with no secret, accepts several secrets, compares in constant time. |
| webhook route + `message-status.ts` | Idempotent inbound handling (dedupe by Meta's `wamid`). Status ticks only move forward: sent → delivered → read, never back. |
| `lib/conversations/reopen.ts` | A new customer message reopens a closed conversation |
| broadcasts + pipelines | Approved template + tag audience, per-recipient status; deals Kanban linked to a conversation |

We **skip**: Supabase/RLS, i18n, flows builder (we have Automations), MCP server, public API, Hostinger.

## Data model

We extend the Customer Executive tables in place, using the existing `schema.js` repair (ADD COLUMN),
so every widget chat already saved shows up in the new tab on day one. Everything is Postgres with
the same JSON-file fallback as today.

**`customer_conversations`, new columns:**
`channel` ('web' | 'whatsapp') · `contact_id` · `status` ('open' | 'pending' | 'closed') ·
`assigned_to` (account id) · `ai_paused` (bool) · `ai_reply_count` · `unread_count` ·
`last_inbound_at` · `last_reply_at` · `last_message_text` · `visitor_token_hash`

**`customer_messages`, new columns:**
`sender_type` ('customer' | 'ai' | 'agent' | 'note' | 'system') · `sender_id` · `status`
('sending' | 'sent' | 'delivered' | 'read' | 'failed') · `external_id` (wamid, unique) ·
`reply_to` · `attachments` JSONB. The old `role` values map to the new ones (user→customer,
assistant→ai). **Notes are never sent to the customer.**

**New tables:** `crm_contacts` (name, email, phone E.164, company, workspace) ·
`crm_contact_identities` (contact, channel, external id, so a web visitor and a WhatsApp number can
be one person) · `crm_tags`, `crm_contact_tags` · `crm_quick_replies`. Later stages add
`wa_accounts`, `wa_templates`, `crm_broadcasts`, `crm_broadcast_recipients`, `crm_pipelines`,
`crm_stages`, `crm_deals`.

Rules from earlier audits apply:
- Every update function **whitelists columns** and never loops over `req.body` keys.
- JSONB values are sent as `JSON.stringify` text.
- Each new store gets a **pg-mem test**.

## Stages

### A — Customers tab on website chats (foundation)
- Inbox gets a **Customers** tab, coloured `--agent-customer` (amber). Three panes: conversation list
  with filters and search → thread → contact panel. Unread badge on the tab.
- **Staff can reply** to a widget chat. The reply is saved as `sender_type: 'agent'` and **pauses
  the AI** for that conversation. A "Resume AI" button turns it back on.
- **The widget learns to receive messages.** A new endpoint
  `GET /api/customer/public/:key/conversations/:id/messages?since=` is polled about every 4s while
  the widget is open, with back-off when the tab is hidden. It shows "Priya (team)" on human replies.
  - **Security:** the first `/converse` returns a random **visitor token**, and only its hash is
    stored. Polling needs that token, so knowing a conversation id is not enough to read a chat.
    Polling has its own rate limit.
- Assign to me / a teammate. Status open → pending → closed. Internal **notes**. Filters:
  all, unread, waiting, unassigned, mine, closed. A closed chat **reopens** when the customer writes.
- Who sees what: the Customers tab follows the Customer Executive page permission and workspace
  ownership checks that exist today. An "agent" sees the shared queue; only founder/admin can change
  settings.

### B — AI auto-reply with human handoff
- `/converse` goes through one gate (same idea as wacrm's): the AI answers only when **auto-reply is
  on** for the chatbot, **no human is assigned**, `ai_paused` is false, and
  `ai_reply_count < cap` (default 8, set per chatbot).
- **Handoff** happens when:
  - the customer asks for a person (keywords plus a small intent check);
  - the grounded answer says "don't know";
  - the cap is reached.
- On handoff we set `ai_paused` and status `pending`, write the deterministic handoff note, tell the
  visitor "A teammate will reply here", and **notify staff** with the existing Inbox notification and
  browser push. Outside working hours we keep the lead form so nothing is lost.
- Per-chatbot setting: auto-reply on/off and reply cap. AI usage is tracked with
  `usage.withSource('emp:AI-CUSTOMER…')`, so Agent Controls limits and pause also apply.
- "✨ Draft reply" button for staff: the AI writes a suggestion into the composer and a human sends it.

### C — Contacts, tags, quick replies
- A contact is created or matched from a lead form (email/phone) or a WhatsApp number. Identities
  merge into one contact, with a "Merge contacts" action for duplicates. The contact panel shows tags,
  fields, notes, past conversations and the lead's consent record.
- Tags: create, colour, add from the thread, filter the list by tag. These tags are the broadcast
  audience in stage E.
- Quick replies: saved snippets, `/` picker in the composer, `{{name}}` filled in from the contact.

### D — WhatsApp (official Meta Cloud API)
- **Settings → WhatsApp:** phone number id, WABA id, and a permanent token, **encrypted** with the
  existing integrations key. "Test connection" calls the Graph API.
- **Webhook** `/api/whatsapp/webhook`:
  - GET: verify-token handshake.
  - POST: raw-body **HMAC check (fail closed)**; answer 200 fast and process afterwards.
  - Inbound messages are deduped by `wamid`, then find or create the contact and conversation
    (`channel: 'whatsapp'`), and run the same stage B AI gate.
  - Status callbacks update the ticks (forward-only).
- **Sending:** text, image, document, voice. Customer media is fetched through the Graph API by media
  id when someone opens it. We do not store files on disk, because Render wipes the disk on deploy.
  Small files are cached in Postgres.
- **24-hour rule:** free-form messages are allowed only within 24h of the customer's last message.
  After that the composer switches to **approved templates** (synced from Meta, with variables filled
  in). This adds the "expiring" filter.
- What you need to do first:
  - a Meta Business account and a Meta app with the WhatsApp product;
  - a phone number that is not on the WhatsApp phone app (Meta's free test number works for building);
  - a system-user token;
  - `META_APP_SECRET` and `WA_VERIFY_TOKEN` in Render env;
  - the webhook URL `https://aculyze-studio.onrender.com/api/whatsapp/webhook`.
- Cost: Meta bills template messages; replies inside the 24h window are free.

### E — Broadcasts
- Pick an approved template → audience (by tags) → fill variables per contact → send now or schedule.
  Sending is throttled and runs in the background (built as its own ticker, src/broadcasts/worker.js). Each
  recipient has a status: sent, delivered, read, replied, failed.
- Compliance: send **only to contacts with opt-in**. A **STOP** reply tags the contact
  `opted-out`, and they are excluded from then on.

### F — Pipeline (deals)
- Pipelines with stages, Kanban drag and drop, deal value and currency, expected close date, linked
  to a contact and conversation.
- "Create deal" from the thread; deal shown in the contact panel.
- The Sales Development Rep can create deals from replies to its outreach (optional, later).
- Built: Customer Executive › Pipeline tab (full width, Zara folds away), deals in the contact panel. The SDR link is not built.

## Order and size

| Stage | Depends on | Rough size |
|---|---|---|
| A Customers tab (web) | — | large (schema, UI, widget polling) |
| B AI handoff | A | medium |
| C Contacts/tags/quick replies | A | medium |
| D WhatsApp | A, B, C | large (+ your Meta setup) |
| E Broadcasts | C, D | medium |
| F Pipeline | C | medium |

Each stage is its own commit, with tests (pg-mem for stores, a webhook signature test, a gate/handoff
test), a check of both themes with Playwright, and a `docs/phase-05.2x-*.md` status file.

## Open points to decide later
- Should the AI also answer WhatsApp at night only, or always? (Default: always, same gate.)
- Do teammates without the Customer Executive permission see the tab at all? (Default: no.)
- Live updates: polling (same as the internal Inbox) for now. Server-sent events can come later if
  the polling load matters.
