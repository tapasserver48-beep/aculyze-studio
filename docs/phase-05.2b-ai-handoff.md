# Phase 05.2 B — AI → human handoff for website chats

Status: **built and tested 2026-12-14, not committed yet.** Builds on [stage A](phase-05.2a-customer-inbox.md).
Plan: [plan-customer-inbox.md](plan-customer-inbox.md). The idea of a deterministic handoff note,
written without an extra AI call, is adapted from wacrm (MIT).

## When the AI hands a chat to the team

| Reason | When | AI after |
|---|---|---|
| Asked for a person | The visitor asks for a person, e.g. "talk to a human", "real person please", "connect me with an agent", "someone from your team", "call me back" | paused |
| Reply limit reached | The AI already sent N replies in this chat (N set per chatbot, default 8) | paused |
| Auto-reply is off | The chatbot is set to never answer by itself | paused |
| AI unavailable | Agent Controls paused the Customer Executive, or it hit its daily token limit | paused |
| AI didn't know | The website knowledge doesn't cover the question | **keeps answering** other questions, but the chat is flagged |

The person detector is deliberately strict:
- **It fires on:** clear requests to talk to a person.
- **It ignores:** "Is this a bot?", "No need for a human", "HR software for human resources",
  "who is the manager", "your agent software".

On each handover:
- The chat is tagged with the reason and shows under the **Needs you** filter.
- A grey note goes into the thread, for example: "🤖 Handed to the team: asked for a person (after
  1 AI reply). The AI is paused for this chat. Last message: “…”".
- The visitor sees "Of course. I've passed your chat to our team…". If no email or phone is known
  yet, the contact form opens too.
- **One alert** goes to the assignee, or else the chatbot's owner. It is an Inbox message from the
  Customer Executive AI employee, so it shows in Direct and on the bell.
  - It is not repeated while the chat stays flagged.
  - It is sent again if an "AI didn't know" flag later becomes a pause, because then the AI has stopped.
- The hand-over message does not count as a reply, so the chat stays **Waiting** until a person answers.

## What clears it
- **A staff reply** clears the flag (and pauses the AI, as in stage A).
- **Closing** the chat clears the flag.
- **Resume AI** clears the flag and resets the reply count to 0.

## Staff tools
- **✨ Draft reply** (Reply mode):
  - The AI writes an answer to the latest customer message from the chatbot's website knowledge and
    puts it in the composer. Nothing is sent.
  - Citation markers are removed, and a "Based on:" line links the pages it used.
  - If the knowledge doesn't cover the question, it says so instead of guessing.
  - Drafts follow the Agent Controls pause and limits.
- The banner says what the AI is doing, for example "AI is answering this chat (3 of 8 replies)" or
  "AI handed this chat to your team: asked for a person".
- The contact panel shows AI replies (x of N) and the handover reason.

## Settings
In **Customer Executive › Assistant settings**:
- "Answer visitors automatically" (on by default);
- "Hand the chat to a person after N AI replies" (1–50, default 8).

They are stored as `customer_chatbots.auto_reply` and `reply_cap`, added in place by the schema repair.

## Cost and controls
Website answers and drafts run as the Customer Executive (`usage.withSource('emp:AI-CUSTOMER-001')`).
They show under that AI employee in Agent Controls, and its pause and daily token limit apply.

## Code
- `src/customerExecutive/handoff.js`: `REASONS`, `wantsHuman`, `handoffNote`, `visitorText`, `alertText`.
- `src/customerExecutive/routes.js`: the reply gate in `/converse`, `handOff()`, `alertTeam()`,
  usage billing, and `PUT /chatbots/:id` accepting `autoReply` and `replyCap`.
- `src/customerExecutive/chatbots.js`: `auto_reply`/`reply_cap` (whitelisted), `getChatbotById`, `replySettings`.
- `src/customerExecutive/conversations.js`: `ai_reply_count`, `handoff_reason`, `incrementAiReplies`.
- `src/customerInbox/routes.js`: `handoff` filter, reason fields, clearing rules,
  `POST /conversations/:id/draft` (the router now gets `llm`).
- UI: `public/js/customers-view.js`, `public/js/customer-view.js` plus the settings form in
  `public/index.html`, `public/css/work.css`. The widget shows the hand-over text and offers the
  contact form.

## Tests
- `test/customer-handoff.test.js` (13): detection, note text, billing source, each handoff reason,
  a single alert and the escalation alert, the Needs-you and Waiting filters, clearing and reset,
  settings validation, Agent Controls pause (drafts included), draft output and the no-knowledge hint.
- `test/customer-pg.test.js` +2 checks for the new columns on pg-mem.
- Full `test/*.test.js` suite passes.
- Browser end-to-end check on a temp copy of the app: an unknown question is flagged, "talk to a
  real person" hands the chat over, the alert arrives in Direct and on the bell, Needs you shows 1,
  the banner and notes are correct, the draft hint appears, and the settings save. No page errors.
  No AI model runs on this machine, so the probe used the "don't know" path. Grounded drafts are
  covered by the unit tests.

## Next
Stage C: contacts (one record per customer across web and WhatsApp), tags, and quick replies.
