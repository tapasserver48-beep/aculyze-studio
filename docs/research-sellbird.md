# Research: Sellbird, and what it means for Lead finder

Status: research note, 19 Dec 2026. The owner answered the questions in section 9 the same day;
the answers are in [plan-lead-finder.md](plan-lead-finder.md) ("Second interview").
Repo: github.com/ethanplusai/sellbird (about 12,000 stars, Python, updated daily).

## 1. What Sellbird is

An open-source tool for **one person** who sells by **cold email**, mostly in the US. It runs on
your own computer and does six steps:

1. **Find companies**: free from OpenStreetMap, or from paid sources (about $0.37 for 1,000).
2. **Learn why they'd buy**: reads each company's own website for "buying signals", such as no
   online booking, running Google ads, or hiring for a role. This step uses no AI and costs nothing.
3. **Find who decides**: the owner or manager named on the company's own pages, at most 2 per company.
4. **Check the email address**: marks each one verified, risky, guess or invalid.
5. **Write and send** emails. They wait for your approval unless you turn on autopilot.
6. **Handle replies**: drafts answers and honours "stop emailing me" at once.

Its first step is the same as our Lead finder plan: free OpenStreetMap first, paid sources later.
So it proves our idea works, and it shows how a careful team did the next steps.

## 2. Can we use its code? No, only its ideas

- From version 0.4 on, it uses the **AGPL licence**. If we put AGPL code inside Aculyze Studio
  and run it as a website, we would have to publish **all of Aculyze Studio's code**. So we must
  not copy its code.
- Older versions (0.3 and before, named "Harvey") are MIT, which would be allowed. But they are
  Python and we use Node, so we would rewrite them anyway.
- **Plan: learn from its ideas and write our own code.** That is allowed.

## 3. How it is different from us

| | Sellbird | Aculyze Studio |
|---|---|---|
| Who | one person, on their own computer | a sales team: employees, managers, founder |
| Main way to reach a lead | email | **phone calls** (the LMS counts calls), then WhatsApp and email |
| Country | mostly the US | India |
| AI | your own Claude or ChatGPT plan | our NVIDIA models |
| Sending | can send by itself (autopilot) | nothing goes out without a person's OK |

So we take the parts that find better leads and help a team. We leave out automatic sending.

## 4. What it would add for an employee

1. **More phone numbers.** Our coverage test found phones for only 4 of 135 textile shops on the
   map. Sellbird reads each company's **own website**: contact page, footer, about page. It finds
   the phone, a general email (info@, office@), the contact form and the owner's name. For us this
   also means **WhatsApp links**. This is our planned stage 2, and Sellbird shows how to do it well.
2. **"Why this lead" in plain words.** Each company gets a score from 0 to 100, with the reasons
   listed, for example: "right kind of business · owner named · phone found · no website".
   It is worked out by rules, not by AI, so it is free, fast and the same every time. AI can add
   one short sentence on top.
3. **The decision maker's name**, but only when the company's own site says it. That matches what
   the owner chose in the interview.
4. **Honest contact labels.** A found phone or email is marked "from their site", "guess" or
   "checked". A guess is never shown as a sure thing.
5. **A first message ready to send.** One click takes the lead to Sales Outreach, with what was
   found. It still needs the employee's approval (this is our planned stage 3).

## 5. What it would add for a manager

1. **Saved filters ("cohorts")**, for example "has phone AND no website AND textile". The manager
   sees the count straight away and hands that list to the team.
2. **A funnel per person**: leads found, then contacted, interested, meeting, deal. This fits the
   ROI dashboard in Phase 06.
3. **One company-wide "do not contact" list.** Someone who says "don't call us again" is never
   offered to anyone in the team again.
4. **Cost shown before a paid search runs**, plus the daily limit we already have.

## 6. Lessons for our code (small, worth doing)

- **Map servers.** Sellbird found that `overpass.private.coffee` is the **same machine** as
  `overpass.kumi.systems`. We list private.coffee as our third server. Swap it for kumi.systems,
  and check that `maps.mail.ru` holds the whole world map. A mirror with only part of the map
  answers "nothing found", which looks like a real empty market.
- **Never fill gaps with junk.** When the map can't answer a kind of business, say so plainly.
  Don't show offices that merely look similar. Our search by name words is fine, but we should
  label those results "matched by name".
- **Reading websites safely (stage 2, a must).** The server must open only public websites.
  It must refuse local and private addresses and check every redirect. Otherwise a bad link in
  map data could make our server open its own internal pages.
- **Spot "are you a robot?" pages** (Cloudflare and others) and mark the site "couldn't read",
  not "no details".

## 7. What we should NOT take

- Automatic sending (autopilot). Our rule stays: a person approves everything.
- AI voice calls. Sellbird refuses these too, for legal reasons.
- Scraping LinkedIn, Justdial, IndiaMART or other directories, whose terms forbid it.
- The desktop app and the "runs on your Claude plan" part.

## 8. Suggested changes to the Lead finder plan

| Stage | Before | Suggested |
|---|---|---|
| 1 (built, not pushed) | search, Leads list, page in Sales | the same, plus the map server swap and a "matched by name" label |
| 2 | read websites + AI score | read the company's **own site** for phone, WhatsApp, email, owner and contact form (safely); a **0–100 score with reasons** by rules, with AI writing one line |
| 3 | actions: status, Outreach, pipeline, CSV | the same, plus a company-wide **do-not-contact list** |
| 4 (new) | none | **for managers**: saved filters, hand out a list to the team, funnel numbers per person |

## 9. Questions for the owner and the manager

1. **Which buying signals matter for what Aculyze sells?** For example: no website, no online
   booking, hiring sales staff, running ads, a low Google rating. The answer sets the score.
2. **Calls first or email first?** This changes what stage 2 looks for first.
3. **Should we add stage 4 (manager tools)** to the plan now, or later?
4. **Rules for calling businesses in India** (TRAI's DND rules for business calls and messages,
   and the DPDP Act 2023 for personal data, such as an owner's name and mobile number): someone
   at the company should confirm what applies before we keep owners' details.
