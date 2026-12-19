# Spec: split the big page file (Phase 06 stage 2, part 2)

Status: **approved** 19 Dec 2026. Part 2a live 19 Dec 2026 (`8487c9a`), part 2b live (`2b5a586`), part 2c built 19 Dec 2026.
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

## How part 2a was done (for 2b and 2c)

- A small script read the file with a JavaScript parser (acorn) and moved whole top-level
  statements by line range, so no code was retyped. Declarations got `export` in front; the
  statements that do work at start-up went, in order, into `startX()` functions, and
  `aculyze-studio.js` calls each one where its code used to be.
- `aculyze-studio.js` went from 8,237 to about 5,000 lines. New files: `core.js` 425,
  `settings.js` 564, `auth.js` 462, `admin.js` 535, `apps.js` 619, `sales-dashboard.js` 770.
- **Shared values** the moved files needed from the entry (state, els, inboxState, chatState,
  salesState, VIEW_META, aiDraft, aiEls, and the conversation caches with their small helpers)
  moved into `core.js`. For now `core.js` also holds the Zara conversation caches and thread
  helpers that were at the top of the file; they move to `zara.js` in part 2c.
- **Functions still in the entry** (toast, setView, showAppConfirm, the inbox helpers …) are
  reached through forwarding stubs in `core.js`; the entry registers the real ones with
  `registerStudioHooks({...})` as its first statement. A moved file never imports the entry.
- **Page objects** made at the end of the entry (homeView, customersView, memorySettingsView,
  salesHealthView) are read as `views.homeView` and so on; the entry fills `views` right after
  making them. This is the only change to the moved code besides `export`.
- None of the 12 values that get reassigned is written from another file (checked by the script).
- Checks: 150 page captures (3 roles, computer light and phone dark, 25 pages) gave the same
  text before and after, apart from times; screenshots differ only by those times. The same
  real actions (sign in and out, Admin role and Reports to, permissions, Settings, theme, Apps,
  Store dialog, daily tasks, old sales dashboard, Zara panel on a phone) gave identical results
  on the old and the new code. No script errors.

## How part 2b was done

- The same method, with a second script that also updates `core.js` and the 2a files: stubs for
  functions that now live in a studio file were removed (for example `refreshInbox`,
  `teardownChannels`), and the files that used them now import them straight from `inbox.js` or
  `channels.js`. New stubs were added for Zara helpers the Sales Agent and Inbox still use.
- `executiveView` joined the page objects in `views`.
- `aculyze-studio.js` is now about 2,300 lines. New files: `sales-agent.js` 289, `inbox.js` 1,415,
  `channels.js` 1,083. Inbox start-up work is in five start functions and channels in two,
  because their code sat in several places and the start order is kept exactly.
- Checks: the same real actions on the old and the new code gave identical results, now also
  for the Inbox (people list, a thread, sending, the bell, search) and channels (list, open, post,
  members, a new channel). A fresh capture of the old code and the new code, 150 pages, matched
  apart from server timing (automatic Inbox notes, AI token counts, AI wording of advice).

## How part 2c was done

- The Zara panel moved to `zara.js` (1,535 lines) with two start functions.
- The small helpers every area uses (`toast`, `showAppConfirm`, `timeAgo`, `generateConversationId`,
  `truncate`, `toMillis`, `updateCenterWorkspace`), the Zara and Sales Agent system prompts and
  the wide-screen check moved into `core.js`, so they are real functions there, not stubs.
- Only three stubs are left (`setView`, `setInboxFocus`, `openAnyTask`), for functions that belong
  to page switching in `aculyze-studio.js`.
- The Zara conversation caches and thread helpers stay in `core.js`: the shared `state` is built
  from them when the page loads, and `core.js` must not import any other studio file.
- `aculyze-studio.js` is now about 650 lines (from 8,237): the sidebar, opening and closing the
  Zara panel, page switching (`setView`) and starting the page scripts.
- Checks: the real actions, now also for Zara (send a message, the answer, the input clears, the
  conversation list, New chat, typing enables Send), gave identical results on the old and the
  new code. 145 of 150 page captures were identical; the other 5 differ only in AI token counts
  and the AI's wording of one advice title.

## Open points

1. **The old Sales Agent chat and the old sales dashboard.** Sales Health now covers most of what
   they did. Keep them (this plan), or remove them later? That would make the app smaller still.
   It's a product decision for the owner or the manager.
