# Phase 05.2 C: Contacts, tags and quick replies

Status: **built and tested 2026-12-14, not committed yet.** Builds on [stage A](phase-05.2a-customer-inbox.md)
and [stage B](phase-05.2b-ai-handoff.md). Plan: [plan-customer-inbox.md](plan-customer-inbox.md).
The contacts, tags and quick-replies ideas come from wacrm (MIT). They are rewritten in Node; no wacrm code is used.

## What staff see

In **Inbox › Customers**, the right-hand panel is now a contact card. When the Inbox is narrower
than 1,100px (for example with the Zara panel open), the card is hidden behind a **Contact** button
in the chat header and opens as a drawer with a close button.

- **Contact.** Shows name, email, phone, company and notes.
  - **Edit contact** opens a form.
  - For an anonymous chat, **+ Add contact** creates a contact. If the email or phone already
    belongs to a contact, the chat is linked to that contact instead.
- **Tags.** Coloured chips with × to remove. **+ Add tag** suggests the workspace's existing tags,
  and a new name creates a new tag. Tags show on list rows (up to two) and are searchable. The
  **All tags** dropdown in the toolbar filters the list.
- **Other chats.** Earlier chats from the same contact. Click one to open it.
- **Contact form.** Consent records from the widget's lead form that match the contact's email or phone.
- **Merge a duplicate.** Search, pick, confirm. The other contact's chats and tags move over, its
  blank fields fill the gaps, and it is deleted. If an edit would give a contact an email or phone
  that another contact already has, the save is refused (409) and a **Merge them** button is offered.
- **Quick replies.**
  - Type `/` in the reply box, or click **⚡ Quick replies**, to open the picker.
  - Keys: ↑/↓ to move, Enter or Tab to insert, Esc to close.
  - Placeholders `{{first_name}}`, `{{name}}`, `{{company}}` and `{{agent}}` are filled when the
    reply is inserted. First name falls back to "there".
  - Managers edit the list under **Quick replies › Manage** in the panel.

Also fixed: the 3-second thread poll no longer moves the cursor out of the reply box while someone types.

## Who can do what

All of these are per workspace, the one the chatbot belongs to.

| Action | Who |
|---|---|
| See and edit contacts, add and remove tags, use quick replies | Anyone who can see a chat in that workspace (workspace creator, admin or founder, or someone with a chat assigned there) |
| Merge contacts, delete tags, create, edit and delete quick replies | Workspace creator, admin or founder |

## Data

New tables live in `src/customerExecutive/schema.js`, Postgres or JSON files:

- `crm_contacts`: workspace_id, name, email, phone, company, notes.
- `crm_tags` and `crm_contact_tags`: the second has a unique index on (contact_id, tag_id).
- `crm_quick_replies`: shortcut, body, created_by.

`customer_conversations.contact_id` links a chat to a contact.

- **Matching.** Emails are lowercased. Phones are reduced to digits, keeping a leading `+`
  (`00` becomes `+`), and must be 6–15 digits. A visitor is matched by email first, then by phone.
- **Linking.**
  - When a visitor submits the lead form, their chat is linked to the matching contact, or to a new one.
  - Existing contact fields are never overwritten; only blanks are filled.
  - Chats from before this stage are linked the first time the panel opens.
- **Tags.** Names are unique per workspace, case-insensitive. Colours come from a fixed palette and
  are checked as `#rrggbb` in the browser before use.
- **Quick-reply shortcuts.** Lowercase `a-z 0-9 _ -`, unique per workspace.
- **Updates.** Every update whitelists its columns (see the security audit).

Code: `src/customerInbox/crm.js` (store) and `src/customerInbox/routes.js` (API).

## API (all under /api/customer-inbox, page permission `customer`)

| Method and path | Purpose |
|---|---|
| `GET /conversations?tag=` | List; now includes `tags` for the filter and `contact.tags` per row |
| `GET /conversations/:id/crm` | Everything the panel needs |
| `POST /conversations/:id/contact` | Add a contact to an anonymous chat (409 if one is already linked) |
| `PATCH /contacts/:id` | Edit (409 + `duplicateId` on an email or phone clash) |
| `GET /contacts?workspaceId&q` | Search (for merge) |
| `POST /contacts/:id/merge` | `{ otherId }`, manage only |
| `POST /contacts/:id/tags`, `DELETE /contacts/:id/tags/:tagId` | Add (`{tagId}` or `{name}`) and remove |
| `DELETE /tags/:id` | Delete a tag everywhere, manage only (no button yet) |
| `GET/POST /quick-replies`, `PATCH/DELETE /quick-replies/:id` | Read for users; writing is manage only |

## Tests

- `test/customer-crm.test.js` (19 checks): normalising, matching, merge, tags, quick replies,
  permissions and the HTTP routes.
- `test/customer-pg.test.js`: the same store on pg-mem (Postgres SQL).
- The full `test/*.test.js` suite passes.

A browser run on a temp copy of the app passed with no console errors. It checked:

- A lead becomes a contact.
- Editing a contact.
- Adding two tags.
- Creating `/hours`, then inserting it with `/ho` + Enter. The visitor received
  "Hi Priya, Owen Founder here…".
- The reply box kept focus through a poll.
- The tag filter works (1 row for VIP, 2 rows for all tags).
- An anonymous chat links to the existing contact by email, and Other chats shows 1.
- The narrow-layout drawer opens and closes.

## Not in this stage

- WhatsApp message templates (stage D).
- A full contacts directory page.
- Bulk tagging.
- A tag-delete button.
- Custom tag colours.
