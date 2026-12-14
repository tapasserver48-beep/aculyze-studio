# Phase 05.2 F — Deals pipeline

Status: built 2026-12-14. Part of the Customer Inbox plan ([plan-customer-inbox.md](plan-customer-inbox.md)).
The idea comes from wacrm (MIT, github.com/ArnasDon/wacrm); the code is new.

## What people see

**Customer Executive › Pipeline** is a Kanban board of deals for the chosen business.

- Each business starts with one **Sales** pipeline. Its stages are New, Qualified, Proposal sent, Negotiation, Won and Lost.
- Each column shows how many deals it holds and their total value. Totals in different currencies are listed separately, e.g. "₹25K + $1,200".
- A card shows the deal name, the contact and company, the value and the expected close date, plus the owner's initials. A chat icon marks a deal linked to a chat.
  - An open deal past its close date gets an amber edge.
- The bar above the board shows:
  - the open value and number of open deals;
  - the value won this month;
  - search (deal, contact, company or email);
  - "Only mine";
  - New deal.
- **Moving deals:**
  - Drag a card to another column, or up and down within one.
  - Or open the deal and change its Stage. This also works with the keyboard (Tab to a card, Enter) and on phones.
  - Moving a deal to Won or Lost closes it and records when. Moving it back to an open stage reopens it.
- **The deal editor** has:
  - name, value and currency;
  - stage and expected close date;
  - contact, chosen by searching existing contacts;
  - owner and notes;
  - Delete, and Open chat, which jumps to that chat in Inbox › Customers.
- **Edit stages** (owner or admin only):
  - rename stages, add up to 12, reorder them with ↑ and ↓;
  - set each stage's type to Open, Won or Lost;
  - rename the pipeline or change its default currency;
  - add pipelines (up to 10), or delete an empty pipeline (a business keeps at least one).
  - A stage that still holds deals can't be removed.
  - Changing a stage's type to Won or Lost closes the deals in it; changing it back reopens them.
- The tab uses the full page width, and Zara folds away while it's open, as in Inbox › Customers. Zara comes back when you leave.
- On phones each column is 82% of the screen wide and snaps into place as you swipe.

**The contact panel** (Inbox › Customers › a chat) has a **Deals** section:

- It lists the contact's deals and any deal linked to this chat, each with a stage picker.
- **+ Deal** opens a short form. The name is prefilled with the company or contact name, and you add a value, currency, stage and pipeline (when there are several).
- The deal is linked to the chat and to its contact.

## Who may do what

The rules match the inbox (`src/customerInbox/access.js`, now shared by both):

- **Founder, admin or the workspace owner:** everything, including pipelines and stages.
- **Staff with a chat from that business assigned to them:**
  - see the board;
  - add, edit and move deals;
  - link a deal only to chats assigned to them;
  - delete only deals they created or own.
- **Anyone else:** 404.

## Storage

- Postgres tables are defined in `src/customerExecutive/schema.js`:
  - `crm_pipelines`: workspace, name, default currency, position.
  - `crm_pipeline_stages`: pipeline, name, `kind` (open, won or lost), position.
  - `crm_deals`: workspace, pipeline, stage, title, `value_cents`, currency, `expected_close` (YYYY-MM-DD), contact, conversation, owner, notes, `position` (order in the column), `closed_at`, created by, and the created and updated times.
- Without `DATABASE_URL` the same records are kept in `data/customer/crm_*.json`.
- **Default pipeline:** its ids are derived from the workspace id, and the insert uses `ON CONFLICT DO NOTHING`. If two first visits arrive at once, only one pipeline is created.
- **Values** are stored in cents (`BIGINT`), so totals don't pick up floating-point errors.
- **Order:** new deals go to the top of their column. A move renumbers only the target column.
- **Updates** whitelist their columns. `PATCH` can't change the stage, the workspace or the pipeline; stage changes go through `/move`, which checks the stage belongs to the deal's pipeline.
- **Merging contacts** moves the duplicate's deals to the kept contact.

## API — `/api/deals` (page permission `customer`)

| | |
|---|---|
| `GET /board?workspaceId=&pipelineId=` | pipelines, the chosen pipeline's deals, people, `canManage`, `me` |
| `GET /pipelines?workspaceId=` | pipelines with their stages |
| `POST /pipelines` · `PATCH /pipelines/:id` · `DELETE /pipelines/:id` | owner or admin |
| `PUT /pipelines/:id/stages` | `{ stages: [{ id?, name, kind }] }`, the new order (owner or admin) |
| `POST /` · `PATCH /:id` · `DELETE /:id` | deals |
| `POST /:id/move` | `{ stageId, index }` |

`GET /api/customer-inbox/conversations/:id/crm` now also returns `deals` and `dealPipelines`.

## Tests

- `test/deals.test.js` (13 checks):
  - the default pipeline is created once;
  - permissions;
  - validation;
  - link checks;
  - ordering, moves and closing;
  - stage editing;
  - more than one pipeline;
  - the contact panel;
  - merging;
  - delete rights.
- `test/customer-pg.test.js` gained 6 checks on Postgres (pg-mem):
  - `ON CONFLICT`;
  - `BIGINT` values;
  - moves;
  - whitelisted updates;
  - numbered `IN` counts;
  - reassigning on merge.
- Browser check with a fake Meta API:
  - add a deal from a WhatsApp chat's panel and change its stage;
  - add a deal on the board with a contact search, USD and an overdue date;
  - drag to Won (shows "won this month");
  - drag between columns;
  - edit stages: rename, add, reorder; a stage with deals can't be removed;
  - open a card with Enter, then Open chat;
  - the phone layout doesn't scroll sideways.
  - There were no page errors.

## Not built

- Sales Development Rep → deal from outreach replies. The plan marked it optional.
- Deal history (who moved what, when), beyond the `closed_at` and `updated_at` times.

## Also fixed

The stage E styles used `--muted` and `--primary`, which the theme never defines. They now use `--text-muted` and `--accent`, so muted text and links in Broadcasts get their intended colours.
