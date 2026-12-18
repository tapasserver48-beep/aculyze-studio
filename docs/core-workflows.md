# Core workflows of each AI employee (draft for the manager)

Draft written on 18 Dec 2026 from what the Studio does today. **Nothing here is decided.**
The manager confirms, removes or adds workflows. The confirmed list is what the roadmap's
"95% of core workflows succeed in controlled testing" counts against.

Plan: [plan-improve-studio.md](plan-improve-studio.md), stage 1. The workflows by level
(employee, manager, CEO) are in [manager-workflows.md](manager-workflows.md).

**How to read this:** each workflow is a short, numbered list of steps. "Counts as success"
says what has to happen for one run to count as a success. "Seen in" says where the Studio
already records it (Agent Controls › Reliability, from the event log).

---

## 1. Sales Agent (Sales Health and the LMS dashboard)

**W1.1 Daily copy of sales activity**
1. Every 15 minutes, copy calls, follow-ups, leads, proposals and sales from the LMS.
2. Update each person's scores against their targets.

Counts as success: the copy finishes, and the dashboard shows today's numbers.
Seen in: Integration success › Aculyze LMS.

**W1.2 Advice for a salesperson**
1. The salesperson opens Sales Health.
2. The Sales Advisor writes 3 to 5 tips from their own numbers.
3. The salesperson turns a tip into a task with one click.

Counts as success: the tips use the person's real numbers and the task is created.
Seen in: Failed executions (AI calls), Task success (tasks created).

**W1.3 Evening sales email**
1. At the set time, build the team's report for the day.
2. Send it from the connected Gmail to the chosen people.

Counts as success: the email arrives with the right numbers.
Seen in: Integration success › Daily sales email (Gmail).

## 2. Zara (the assistant in chat)

**W2.1 Answer a question from the connected apps**
1. The user asks, for example "any reply from Shah Retail?".
2. Zara reads Gmail, Calendar, Drive or the LMS.
3. Zara answers and says where the answer came from.

Counts as success: the answer is correct and uses the app's real data.
Seen in: Integration success (app actions), Response time.

**W2.2 Do something in an app, with approval**
1. The user asks Zara to send, create or change something.
2. Zara shows what it will do and waits for approval.
3. After approval it does it once.

Counts as success: nothing is done without approval, and the approved action works.
Seen in: Approval rate, Integration success.

## 3. Customer Executive (website chatbot)

**W3.1 Build a chatbot from the website**
1. Read the company website.
2. Turn its pages into a knowledge base.
3. Publish the chatbot after a person approves it.

Counts as success: the chatbot answers from the website's own pages.

**W3.2 Answer a customer**
1. A visitor asks a question on the website or on WhatsApp.
2. The chatbot answers only from the website and shows its sources.
3. If the website doesn't have the answer, it says so and asks for the visitor's contact details.

Counts as success: the answer is correct, or it honestly says it doesn't know.
Seen in: **Answer accuracy** (test questions), WhatsApp.

**W3.3 Pass a customer to a person**
1. The visitor asks for a person, or leaves their contact details.
2. The lead goes to the Customer Inbox and the team is told.

Counts as success: the lead is in the Inbox with the right details.

## 4. Executive Agent (team check-ins)

**W4.1 Daily check-in**
1. At the set time, ask each person for their numbers in the Inbox.
2. Read their replies and send a reminder to anyone who hasn't answered.
3. Send the manager a summary.

Counts as success: everyone is asked, and the summary matches the replies.

**W4.2 Alerts**
1. Tell people about problems in Sales Health, and tell admins when something fails twice in a row.

Counts as success: the alert arrives once, not repeated.

## 5. Chief of Staff (plans and delegation)

**W5.1 Plan and hand out work**
1. The user describes a goal.
2. The Chief of Staff writes a plan and splits it into tasks for AI employees and people.
3. A person approves the plan, the tasks are created, and a report follows.

Counts as success: the approved plan becomes tasks, and the AI employees' runs finish.
Seen in: Task success rate (AI employee runs).

## 6. Research Analyst

**W6.1 Research report**
1. The user gives a topic.
2. Search the web and read the sources.
3. Write a report in which every claim cites its source.

Counts as success: the report answers the question, and its sources are real and support it.

## 7. Sales Development Rep (outreach)

**W7.1 Outreach email**
1. The user names a company.
2. Research the company on the web.
3. Draft a personal email; it is sent only after the user approves it.

Counts as success: the draft is about the right company and is sent only after approval.
Seen in: Approval rate.

## 8. Data Analyst

**W8.1 Answer a question about a spreadsheet**
1. The user uploads a spreadsheet and asks a question.
2. Work out the figures from the data and draw a chart.

Counts as success: the figures are correct when checked against the spreadsheet.

## 9. Meeting Prep

**W9.1 Meeting briefing**
1. Read the next meetings from the calendar.
2. Research the other company or person.
3. Write a briefing to read before the meeting.

Counts as success: the briefing is for the right meeting and its facts are sourced.

## 10. Deck Designer

**W10.1 Presentation from a brief**
1. The user gives a brief and source material.
2. Write the slides and make an editable PowerPoint with charts.

Counts as success: the file opens in PowerPoint and follows the brief.

---

## Test questions with correct answers

Answer accuracy is measured with test questions on **Agent Controls › Reliability**:

1. Someone who knows the business writes a question and its correct answer, for one AI employee.
2. The question is put to the AI employee. The Customer Executive answers by itself. For the
   others, the person pastes the answer the AI employee gave.
3. A person marks the answer **Right** or **Wrong**.
4. Answer accuracy = right answers / checked answers, for the last 7 or 30 days.

The roadmap asks for 20 to 30 real customer questions per AI employee. The Customer
Executive (W3.2) and Zara (W2.1) answer questions most often, so they are the natural start.

## Questions for the manager

1. Are these the right core workflows? Which should be added or removed?
2. Who writes the test questions and their correct answers?
3. Which AI employees need test questions first?
4. Is "right or wrong" enough, or should an answer be allowed to be "partly right"?
