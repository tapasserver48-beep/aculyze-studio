# Plan: a clearer Tasks page

Written on 18 Dec 2026, from an interview with the user. Nothing is built yet; each stage is
built, checked and approved on its own.

## Why

The Tasks page works, but it tries to do several jobs at once:

- An AI chat box ("Ask the Chief of Staff") sits on top of a to-do list.
- People's tasks and AI employees' tasks share one list and one form, though giving a task to an
  AI employee starts work and giving one to a person only records it.
- A salesperson opens a table with filters, a coloured bar and chips instead of "what do I do
  today". Finishing a task takes four steps (open, status, Done, Save).
- Managers are treated like admins: they see every task in the company and can give tasks to
  anyone.

## What the user chose

| Question | Answer |
|---|---|
| Who the page serves | All three levels, each with its own view |
| What is confusing | The "Ask the Chief of Staff" box; people and AI mixed |
| Link tasks to LMS leads | No, tasks stay general |
| Direction | A "My day" list |
| Where AI work goes | The Chief of Staff page; Tasks becomes people only |
| Statuses | Keep all six (To do, In progress, Blocked, In review, Done, Cancelled) |
| Founder view | One row per manager's team, with late counts; click to open the team |
| Who gives tasks to whom | Down the levels: employees to themselves, managers to themselves and their team, founders and admins to anyone |

Teams come from **Admin › user › Manager** (`managerId`), which already exists.

## Stages

### Stage 1: AI work moves to the Chief of Staff page

- The "Ask the Chief of Staff" box moves from Tasks to the Chief of Staff page.
- The Chief of Staff page gets an "AI employees' tasks" list: what each AI employee is working
  on, done or waiting for approval, with the same details as today.
- Tasks shows and creates tasks for people only. Existing AI tasks are not changed; they are
  shown on the Chief of Staff page instead.
- Done when: nothing about AI employees is left on Tasks, and no AI task is lost.

### Stage 2: "My day"

- Each person's own tasks, in groups: **Late**, **Today**, **This week**, **Later**, **No due date**.
- Each task has one-click buttons: **Start** (To do → In progress) and **Done**. The other
  statuses (Blocked, In review, Cancelled) stay in the task's details, as today.
- Done tasks go to a small "Done this week" list at the bottom.
- A quick "Add a task for myself" line at the top; the full form stays for more details.
- The coloured bar, chips, board and export are not on "My day".
- Done when: a salesperson on a phone sees today's work at once and finishes a task with one tap.

### Stage 3: "My team" and "Company"

- **My team** (managers): one block per person in their team with open and late counts, then
  their tasks. The table, board, filters, export and monthly report live here.
- **Company** (founders and admins): one row per manager's team: people, open, late, done this
  week. Click a team to open its "My team" view. People without a manager are listed as
  "No manager".
- Tabs on top of Tasks: **My day** for everyone, **My team** for managers, **Company** for
  founders and admins.

### Stage 4: Who sees and gives which tasks (server rules)

- Employees: give tasks only to themselves; see their own tasks and the ones they gave.
- Managers: give tasks to themselves and their team; see their own, their team's and the ones
  they gave. Today they see everything, so this is a real change for managers.
- Founders and admins: give and see everything, as today.
- The server enforces this, not only the page. Tests for each level.

## Open points

1. Do all users have their manager set in Admin? If not, "My team" and "Company" will be
   incomplete until they are.
2. Should a manager also see tasks of their team's team (two levels down)? This plan says
   only direct reports.
3. Stage 4 changes what managers can see. Should the manager confirm this first?
