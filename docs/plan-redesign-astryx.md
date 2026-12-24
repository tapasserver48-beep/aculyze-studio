# Redesign of Aculyze Studio with Astryx

Make the Studio easier to find your way around, comfortable on a phone, and
modern enough to show to clients. Every feature keeps working while screens are
changed one group at a time.

**Status:** stages 1 and 2 (frame, Home, Inbox, Tasks, Sales Health) are live (commit
24bf997). Stage 3 (Zara and the AI employees) is live (commit 6e27528). Stage 4 is built.
The Astryx skill is installed for this project.

## What Astryx is

Astryx is Meta's open source design system (MIT licence, in beta, version
0.7.26 here). Its components need React 19. The Studio is plain HTML and
JavaScript, so we use Astryx's **rules and page layouts**, not its components.
Nothing is added to `package.json` and the live site loads nothing from Astryx.
There is an experimental non-React build on npm (`vanilla-poc`); it is too early to rely on.

## Decisions

| Question | Decision |
|---|---|
| How to use Astryx | Its design in our own HTML and CSS, no React |
| Look | Aurora, made calmer: indigo and one colour per AI employee stay. Solid backgrounds on work screens, the aurora image only on Home and login |
| First screens | Home, Inbox, Tasks, Sales Health |
| Main problems to fix | Too crowded, poor on a phone, looks dated |

## What is wrong today

Checked on 16 Dec 2026: all 20 screens in the menu, at 1440 and 390 px wide, in the
dark theme, on a test copy without data.

| Problem | Where |
|---|---|
| 21 menu links in two groups; 18 of them sit under "Manage" | Every screen |
| The floating voice assistant covers menu links on desktop and content on a phone | Every screen |
| The page name is cut to one letter ("H...", "T...") | Phone, every screen |
| The Zara panel takes a quarter of the window, also when it is not used | Desktop, every screen |
| Four app cards squeezed side by side, with "Not configured" cut off | Phone, Apps |
| Pale text on the bright part of the aurora is hard to read | Subtitles on most screens |
| Home shows two advertising cards instead of the day's work | Home |
| Text smaller than 12 px: 99 pieces on Apps, 24 on Command Centre, 23 on Admin | 10 of 20 screens |
| 28 text sizes and 19 corner sizes in the main style file alone | Whole app |
| Most buttons and fields are under 40 px high, which is small for a finger | Phone, most screens |

## The new design

### Menu

| Group | Links |
|---|---|
| (top, no heading) | Home, Inbox, Tasks, Zara |
| Sales | Sales Health, Sales Agent, Sales Outreach |
| AI employees | Chief of Staff, Executive Agent, Customer Executive, Research Analyst, Data Analyst, Meeting Prep, Deck Designer |
| Tools | Automations, Agent Controls, Command Centre, Apps, Store, Planto |
| (bottom) | Settings, Admin |

- Groups open and close, and the Studio remembers which are open. Tools starts closed.
- Page permissions work as now. A group with no allowed pages is not shown.
- **Phone:** a bar at the bottom with Home, Inbox, Tasks, Sales Health and Menu.
  Menu opens the full list. Someone without access to a page gets no button for it.

### Frame

- **Top bar:** the page name in full, then search in the menu, theme, notifications
  and account. "Aculyze AI Studio /" goes from the phone's top bar.
- **Zara panel:** closed at first on work screens, opened with a button in the top bar.
  Your last choice is remembered, as now. Below 1024 px it opens over the page.
- **Voice assistant:** becomes a button in the top bar next to Zara. The greeting
  bubble that opens by itself goes. The voice assistant itself does not change.

### Building blocks (one set for the whole app)

| Part | Rule, from Astryx |
|---|---|
| Spacing | Steps of 4 px only: 4, 8, 12, 16, 20, 24, 32, 40, 48 |
| Corners | 8 px for buttons and fields, 12 px for cards and windows, round for labels and avatars |
| Text | Public Sans, 7 sizes, none under 12 px |
| Buttons | Main, normal, quiet, danger. One main button per area |
| Touch | At least 44 px high on touch screens; 36 px with a mouse |
| Lists of records | Rows, not a card for each item. Wide tables keep the name column in view on a phone |
| States | Every list has a loading, empty and error look, and the empty one says what to do next |
| Contrast | At least 4.5:1 for text, in light and dark |
| Movement | Short, and off for people who ask their device for less movement |

### The first four screens

| Screen | What changes | Astryx layout used as the guide |
|---|---|---|
| Home | Today: my open and late tasks, unread messages, my Sales Health score, then quick links to the AI employees. Only what the person may see | `dashboard-alert-rail` |
| Inbox | List and conversation side by side. On a phone, one at a time with a Back button. Same for the Customers tab | `messaging-shell` |
| Tasks | Filters in one row with a Filters button on a phone. Tasks as cards on a phone, table on desktop. Board keeps its columns | `table-filter`, `kanban-board` |
| Sales Health | Same content and numbers, with the new building blocks. Printing and Excel stay as they are | `dashboard-scorecard` |

## How it is built

- A new file, `public/css/ui.css`, loaded last, holds the sizes, spacing and
  building blocks. The current colour names (`--accent`, `--surface`, ...) stay, so
  screens that are not redesigned yet keep working.
- Element ids and the existing JavaScript stay. HTML is changed only where a layout needs it.
- When a screen is done, its old rules are deleted from the old style files, so the
  app gets lighter instead of carrying two designs.
- Home gets its numbers from the Tasks, Inbox and Sales Health data that already
  exists. No database change, and one slow part does not hold up the others.

## Stages

Each stage is tested and can go live on its own.

1. **Frame:** building blocks, menu, top bar, phone bar, calm backgrounds, Zara
   panel and voice button. **You see screenshots and approve the look before stage 2.**
2. **Daily work:** Home, Inbox (with customers, deals and broadcasts), Tasks, Sales Health.
3. **AI employees:** Zara chat, Sales Agent, Chief of Staff, Executive, Customer Executive,
   Research, Sales Outreach, Data, Meeting Prep, Deck Designer.
4. **The rest:** Automations, Agent Controls, Command Centre, Apps, Store, Settings,
   Admin, login. Then remove old styles that nothing uses.

### Built in stage 1

- `public/css/ui.css` (shared styles) and `public/js/shell.js` (menu groups, search, phone bar, Zara and voice buttons).
- The Zara panel opens by itself on the Zara and Sales Agent pages, because their
  conversations are in it. On a phone, only on the Zara page.
- The Voice button is hidden for people who may not use the Sales Agent. The Zara button
  stays for everyone: the server lets every signed-in person chat with Zara.
- Brought forward: app cards are no longer squeezed on a phone.

### Built in stage 2

- **Home** (`public/js/home-view.js`): own open tasks, unread messages, Sales Health and the
  AI employees the person may open. Managers also see the team's late tasks and who needs help.
- **Inbox:** tabs and search in one row for all three tabs. On a phone an open conversation
  fills the page. Contacts without messages no longer say "Just now".
- **Customers:** one badge per chat instead of three. Pipeline and Broadcasts no longer show
  the website statistics above them.
- **Tasks:** Filters button on a phone, all five board columns fit on a desktop, task codes
  only inside the task.
- **Sales Health:** same content, new buttons and sizes. Print and Excel unchanged.
- Text and corner sizes in `work.css` now follow the fixed steps, so the AI employee pages
  already use them too. The old Home styles are deleted.

### Built in stage 3

- **Zara page:** the chat list and the open chat sit side by side; on a phone, one at a time.
  New opens an empty chat with suggestions and saves it with the first message.
- **Replies stay in their own chat:** `chatOnScreen(conv)` guards every place a reply is drawn,
  so switching chats while Zara writes never mixes two chats.
- **AI employee pages:** one form, one saved list and one report style. Deleting always asks.
- **Sales Agent:** one colour for the charts, month names, exact numbers on hover.
- **Phone:** result tables become cards with column names (`labelCells` in `work-ui.js`);
  Sales tables and the data preview slide inside their own box.
- **Fixed from stage 1:** pin and delete icons of saved chats showed over other pages on a phone.
- `sw.js` cache is `aculyze-v3`, so no browser mixes old and new files.

### Built in stage 4

- **Automations, Agent Controls, Command Centre, Apps, Store, Settings, Admin** use the shared
  page heading, buttons, tables, switches and list rows. Tables become cards on a phone.
- **Apps:** three groups (Connected, Available, Coming soon). Disconnect asks first.
- **Settings:** six tabs with one list each. Compact mode and Animations now change something;
  before, no style used them.
- **Admin:** the form for a new person opens on demand, and every page has a readable name.
- **Login:** plain white card and an indigo button; the picture stays.
- **Fixed:** one email could be sent twice from the Gmail window, email subjects were put on the
  page as HTML, and the "Use this data" switch never showed the saved choice.
- **Command Centre** now says that daily sales reports are not sent yet. Only the address is saved.
- About 2,200 lines of old styles are deleted. `sw.js` cache is `aculyze-v4`.

### Stage 5: Lead finder (24 Dec 2026)

The Lead finder was built after stage 4, so it gets the same treatment (owner's request, with the
Astryx skill):

- **Search card:** "What kind" and "Where" lead the row; Area and Note fold away behind
  "Area and note (optional)" (Astryx progressive disclosure). The usage line and the one main
  button sit in the card's footer row.
- **Lead cards** follow the Astryx card with inner layout: a header (name, source, score), a body
  (address, contacts, decision-maker, AI line) and a tinted footer (status, next call; Take/Give
  in the pool), divided by hairlines. 12 px corners, 16 px gaps.
- **Empty state** says what to do next, with an icon.
- Controls follow `--control-h` (36 px, 44 px on touch): selects, CSV, Give to team, the
  settings summaries.

## Risks

| Risk | What we do |
|---|---|
| A new style breaks an old screen | Before and after screenshots of all screens at every stage, in both themes |
| People can't find a page in the new menu | The page names stay the same, and the menu gets a search box |
| Phones keep showing the old design | New version numbers on the files, and a new offline cache |
| The Android app looks wrong | It shows the live site, so no new APK is needed. Check the bottom bar on a real phone |
| Astryx changes, as it is in beta | We copy rules, not code, so an Astryx update cannot break the Studio |

## Done when

- Every page can be reached in two clicks or taps, with no link covered by anything.
- No page scrolls sideways at 360 px, and the page name is readable in full.
- No text under 12 px, text contrast of at least 4.5:1 in both themes, and every
  button can be reached and seen with the keyboard.
- All tests pass, and each changed screen is used in a browser as employee, manager
  and admin, with and without data.

## Not included

React, new features beyond the Home page, the Planto and Zara Pex sites, the website
chat widget, and the LMS.
