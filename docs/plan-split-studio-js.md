# Spec: split the big page file (Phase 06 stage 2, part 2)

Status: **draft**, waiting for the owner's OK. Written 19 Dec 2026.
Phase / stage: Phase 06 stage 2 (clean-up), part 2. Part 1 (removing 14 unused files) is live
(`2858fdf`).

## Why

`public/js/aculyze-studio.js` is about 8,200 lines. It runs the Zara chat, the Inbox and
channels, sign-in, Admin, Settings, Apps and Gmail, the Store page and the old sales screens, all
in one file. Every change means searching through all of it, and a mistake in one part can
break another. Smaller files, one per area, make changes faster and safer, for people and for AI
agents.

## Who uses it

Developers and AI agents only. **Nobody using the app should see any difference.**

## What it does

Moves each area of the big file into its own file in a new folder, `public/js/studio/`. The code
inside is moved, not rewritten. `aculyze-studio.js` stays as the starting file: it loads the
others, switches between pages and starts the app.

| New file | What's in it | About |
|---|---|---|
| `studio/core.js` | Shared parts every area uses: page elements, shared state (signed-in person, active page), messages on screen (toast), the confirm box, small helpers | 600 lines |
| `studio/sales-dashboard.js` | The old sales dashboard with live LMS numbers | 760 |
| `studio/apps.js` | Apps (connect Gmail, Calendar and others) and the Gmail helpers | 600 |
| `studio/admin.js` | Admin: people, roles, Reports to, page permissions, AI employees; hiding pages a person may not open | 520 |
| `studio/settings.js` | Settings, plus the Store page, plans, daily tasks and token usage | 570 |
| `studio/auth.js` | Sign in, create account, first-time setup, sign out | 450 |
| `studio/sales-agent.js` | The Sales Agent chat (separate from Zara) | 280 |
| `studio/inbox.js` | Inbox direct messages, notifications bell, photos and voice notes, "AI drafts a message" | 1,600 |
| `studio/channels.js` | Channels, typing dots, read ticks, member picker | 1,100 |
| `studio/zara.js` | The Zara panel: conversations, documents, web research, answer actions, writing box, thinking indicator, attachments, voice | 1,900 |
| `aculyze-studio.js` (stays) | Loads the others, page switching, starts the page scripts, boots the app | 600 |

## What it does NOT do

- No new features, no design changes, no change to what any page shows or does.
- No change to `index.html` (apart from the version number), the styles or the server.
- No rewriting or "tidying" of the moved code beyond what moving needs. Behaviour stays the same,
  including small oddities, so the moves are easy to check.
- The old Sales Agent and sales dashboard stay. Both can still be opened. Removing them is a
  product decision (see Open points).

## How the moves are done safely

- **One area at a time.** Move it, run the checks, then the next.
- **Same start order.** Today the file sets up its buttons from top to bottom. Each new file
  gives a `start…()` function, and `aculyze-studio.js` calls them in the same order as today.
- **Shared values.** A few values are changed by more than one area (12 of them, for example the
  sales dashboard's state and the recording timer). Another file can't change a value it imports,
  so each one becomes a field of a shared object in `core.js` (`state.x` instead of `x`).
- **Before and after pictures.** Before the first move, the browser check saves screenshots and
  the visible text of every page, for each role, on computer and phone, in light and dark. After
  each move it saves them again and compares. Any difference is a bug.

## Checks

- [ ] `npm test` and `TZ=UTC npm test` pass
- [ ] New test `test/frontend-imports.test.js`: every name a page file imports really exists in the
  file it imports from. This catches the most likely mistake when splitting (a missing export)
  without a browser
- [ ] Browser check on a test copy, as founder, manager and employee, on computer and phone, in
  light and dark:
  - every page opens, with the same screenshots and text as before the split
  - no script errors and no missing files
  - real actions still work: sign in and out; send a Zara message; send an Inbox message with a
    photo; create a channel and post in it; change a role and a Reports to on Admin; save a
    setting; open Apps; switch theme; open and close the Zara panel on a phone
- [ ] The version is raised (`?v=` and the `sw.js` cache name), so phones fetch the new files

## Stages

Three parts, each with its own approval, push and live check:

| Part | What | Done when |
|---|---|---|
| 2a | `core.js`, then the quieter areas: sales dashboard, Apps, Admin, Settings, sign-in | checks pass, owner approves, live |
| 2b | The messaging areas: Sales Agent, Inbox, channels | same |
| 2c | The Zara panel (the biggest and busiest area, so it goes last, when the method is proven) | same |

## Open points

1. **The old Sales Agent chat and the old sales dashboard.** Sales Health now covers most of what
   they did. Keep them (this plan), or remove them later? That would make the app smaller still.
   It's a product decision for the owner or the manager.
