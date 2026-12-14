# Phase 05.2 A — Customer Inbox: website chats as a staff queue

Status: **built and tested 2026-12-14, not committed yet.** Plan: [plan-customer-inbox.md](plan-customer-inbox.md).
Ideas (filters, "waiting", handoff behaviour) adapted from [wacrm](https://github.com/ArnasDon/wacrm) (MIT); no wacrm code is run.

## What it does
- **Inbox › Customers** tab (next to Direct and Channels). It shows every website-widget chat from
  Customer Executive, including chats saved before this change.
- Filter chips with counts: All · Unread · **Waiting** (the customer spoke last and nobody answered
  yet, longest wait first) · Unassigned · Mine · Pending · Closed. There is also a search over name,
  email, phone, last message and chatbot.
- Thread view:
  - **Reply** goes to the visitor. **Internal note** is never shown to the visitor or the AI.
  - Status menu: open, pending, closed. A closed chat reopens when the customer writes again.
  - **Assign** menu: only people who have the Customer page.
  - **Pause AI / Resume AI**.
  - Every change leaves a grey system note in the thread.
- Contact panel: name, email and phone from the widget's lead form, plus chatbot, start time and
  assignee. On narrow screens the email also shows under the name.
- **When a person replies, the AI steps back.** The chat gets `ai_paused`, and an unowned chat is
  assigned to whoever replied. Assigning someone also pauses the AI. While it is paused, the widget
  saves the visitor's message, makes no AI call, and shows "A member of our team will reply here."
- **The widget receives human replies.** It polls about every 4s while open, 15s while closed and
  30s in a background tab. Replies show with the staff member's first name. A red count appears on
  the bubble when the panel is closed.

## Security
- **Visitor token:** the first `/converse` returns a random token, and only its SHA-256 is stored.
  - It is needed to continue a chat, to poll for replies, and to attach the transcript to a lead.
    An id alone now starts a **new** chat.
  - New conversation ids are a full UUID (they used to be 8 hex characters).
  - Chats saved before this change have no token, so the next visitor message starts a fresh chat.
- The token travels in the `X-Visitor-Token` header, never in the URL. The poll endpoint has its own
  rate limit per IP (`CUSTOMER_POLL_PER_MIN`, default 40).
- Staff API sits behind `requirePage('customer')`:
  - founder/admin see everything;
  - other users see chats of chatbots in workspaces they created, plus chats assigned to them.
  - Employees don't have the Customer page by default; an admin grants it.
- `updateConversation` whitelists its columns. Notes are filtered out of AI history, lead
  transcripts and the widget poll.

## Code
- `src/customerExecutive/schema.js`: new columns, added in place by the existing repair.
  - `customer_conversations`: channel, status, assigned_to, ai_paused, unread_count,
    last_inbound_at, last_reply_at, last_message_text, contact_name/email/phone, visitor_token_hash.
  - `customer_messages`: sender_id, sender_name. Roles are now user · assistant · agent · note.
- `src/customerExecutive/conversations.js`:
  - visitor token helpers;
  - `listMessages(…, { since, includeNotes })`, `toAiHistory`, `recordActivity`, `listInboxConversations`;
  - increasing message timestamps, so `since` polling never skips a message.
- `src/customerExecutive/routes.js`:
  - `/converse` handles the token and the AI pause;
  - `/leads` checks the token and fills the chat's contact;
  - new `GET /public/:key/conversations/:id/messages?since=`.
- `src/customerInbox/routes.js` → `/api/customer-inbox`: conversations, messages, reply/note, read,
  PATCH status/assignee/AI, assignees, unread.
- `public/js/customers-view.js`, `public/js/api.js` (customerInbox*), the tab and container in
  `public/index.html`, mode switching in `public/js/aculyze-studio.js`, styles in `public/css/work.css`.
  The layout uses container queries, so it fits beside the Zara panel.
- `public/widget/aculyze-chat.js`: token, polling, staff replies, new-message count.

## Tests
- `test/customer-inbox.test.js` (17, real HTTP, file backend):
  - token issue and hijack attempt;
  - polling needs the token;
  - access for owner, admin, teammate, denied user and anonymous user;
  - note privacy;
  - reply pauses the AI and reaches the widget;
  - no AI call while paused;
  - assign, bad status, injected keys, resume AI, reopen, lead contact, read.
- `test/customer-pg.test.js` +6 checks on pg-mem: column repair, activity counters, notes, `since`,
  whitelist update, list by assignee/chatbot/all.
- `test/customer-answers.test.js` updated to send the token, plus a check that an id alone no longer
  continues a chat.
- Full `test/*.test.js` suite passes.
- Browser end-to-end check on a temp copy of the app: widget → Customers tab → note → reply → widget
  receives it → handoff → waiting → pending. Checked in dark, light and mobile with no page errors.

## Next
Stage B: proper AI handoff triggers (customer asks for a person, "don't know", reply cap), staff
alerts, a reply-cap setting per chatbot, and a "✨ Draft reply" button.
