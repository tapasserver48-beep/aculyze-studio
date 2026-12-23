/**
 * The daily completed-tasks email (docs/plan-daily-work.md, stage 4).
 *
 * From 18:00 (the time in the settings doc) everyone with a usable address gets one
 * email a day listing the tasks THEY completed today: title and description. A person
 * who completed nothing gets no email at all.
 *
 * It uses the daily email's log (store.addMail / claimMail / setMail) with its own
 * keys, so a restart or two servers during a deploy never send one email twice:
 *
 *   tsk:<userId>   one person's own list
 *   waiting → sending → sent
 *                     → waiting   Gmail could not be reached: again in 5 minutes, 3 tries in all
 *                     → failed    given up
 *                     → unclear   Gmail may have it: never sent again
 *   #tsk-notice    admins were told about problems today (at most once a day)
 *   #tsk-nogmail   admins were told that no Gmail account is connected (once a day)
 *
 * A row is made only when there is something to send, so a quiet day leaves no rows.
 */
const path = require('path');
const store = require('./store');
const sync = require('./sync');
const gmail = require('./reportMail');
const docstore = require('../db/docstore');
const taskStore = require('../tasks/store');
const { listUsers } = require('../auth/store');
const { localParts, prettyDate } = require('../executive/service');
const { addDays } = require('./score');
const { toEmail } = require('./morningMail');

const TRIES = 3;
const RETRY_MS = 5 * 60 * 1000;
const STUCK_MS = 5 * 60 * 1000;
const KEEP_DAYS = 14;
const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** These keys are this email's own; the sales report and the morning plan ignore them. */
const isTasks = (key) => /^tsk:|^#tsk-/.test(String(key));
const isAdmin = (u) => u.role === 'admin' || u.role === 'founder';

const DOC = (dataDir) => path.join(dataDir, 'sales-health', 'tasks-email.json');

/** on defaults to true; the time is 18:00 until someone changes the document. */
function getSettings(dataDir) {
  const s = docstore.readJson(dataDir, DOC(dataDir), null) || {};
  return { on: s.on !== false, time: /^\d{1,2}:\d{2}$/.test(String(s.time || '')) ? s.time : '18:00' };
}
function saveSettings(dataDir, { on, time }) {
  const old = getSettings(dataDir);
  docstore.writeJson(dataDir, DOC(dataDir), { on: on === true, time: /^\d{1,2}:\d{2}$/.test(String(time || '')) ? time : old.time });
}

/* ---------------- the list ---------------- */

/** The tasks this person completed on `date` (app time zone), oldest first. */
async function completedThatDay(dataDir, userId, date, tz) {
  const all = await taskStore.listTasks(dataDir, { assignedTo: userId, employeeType: 'human', status: 'completed', limit: 500 });
  return all
    .filter((t) => t.completed_at && localParts(Number(t.completed_at), tz).date === date)
    .sort((a, b) => Number(a.completed_at) - Number(b.completed_at));
}

const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The email: each task one line — **title** — description. */
function build(dataDir, user, list, date) {
  const subject = `${list.length === 1 ? '1 task completed' : `${list.length} tasks completed`} — ${prettyDate(date)}`;
  const lines = [
    `Good evening, ${oneLine(user.name, 60) || 'there'}.`,
    '',
    list.length === 1 ? 'You completed 1 task today:' : `You completed ${list.length} tasks today:`,
    '',
  ];
  for (const t of list) {
    const title = oneLine(t.title, 200) || 'Untitled';
    const desc = oneLine(t.description, 280);
    lines.push(`- **${title}**${desc ? ` — ${desc}` : ''}`);
  }
  return toEmail(lines.join('\n'), { subject, link: gmail.studioLink(dataDir) });
}

/* ---------------- sending ---------------- */

async function deliver(dataDir, row, now) {
  try {
    const id = row.key.slice(4);
    const user = (await listUsers(dataDir)).find((u) => String(u.id) === String(id));
    if (!user) {
      await store.setMail(dataDir, row.date, row.key, { status: 'failed', error: 'This person no longer has an account.' });
      return 'failed';
    }
    const list = await completedThatDay(dataDir, id, row.date, sync.zone(dataDir));
    if (!list.length) {
      // Un-completed between queueing and sending: nothing worth an email.
      await store.setMail(dataDir, row.date, row.key, { status: 'skipped', error: '' });
      return 'skipped';
    }
    await gmail.send(dataDir, { to: row.email, ...build(dataDir, user, list, row.date) });
  } catch (err) {
    if (!err.kind) console.warn(`[tasks-email] ${err.message}`);
    const message = err.kind ? err.message : 'The email could not be made.';
    if ((err.kind === 'retry' || !err.kind) && row.tries < TRIES) {
      await store.setMail(dataDir, row.date, row.key, { status: 'waiting', error: message, next_at: now + RETRY_MS });
      return 'waiting';
    }
    const status = err.kind === 'unclear' ? 'unclear' : 'failed';
    await store.setMail(dataDir, row.date, row.key, { status, error: message });
    return status;
  }
  await store.setMail(dataDir, row.date, row.key, { status: 'sent', error: '' });
  return 'sent';
}

/* ---------------- telling the admins ---------------- */

const body = (text) => `📧 **${text}**`;

/** Gmail is not connected: tell the admins once that day. */
async function noGmail(dataDir, date) {
  if (!(await store.addMail(dataDir, { date, key: '#tsk-nogmail', status: 'sent' }))) return;
  const text = `${body(`The completed-tasks email of ${prettyDate(date)} went nowhere: no Gmail account is connected.`)}\n\n**To fix it:** open Sales Health, then People and settings, then Daily email, and connect a Gmail account.`;
  for (const u of (await listUsers(dataDir)).filter(isAdmin)) await require('./service').postToUser(dataDir, u.id, text);
}

/** Once nothing of the day is open: one Inbox message to the admins if some emails were not sent. */
async function notice(dataDir, date) {
  const rows = (await store.listMail(dataDir, date)).filter((r) => r.date === date && isTasks(r.key));
  if (rows.some((r) => r.status === 'waiting' || r.status === 'sending')) return;
  const bad = rows.filter((r) => ['failed', 'unclear'].includes(r.status) && !r.key.startsWith('#'));
  if (!bad.length) return;
  if (!(await store.addMail(dataDir, { date, key: '#tsk-notice', status: 'sent' }))) return;
  const why = [...new Set(bad.map((r) => r.error).filter(Boolean))].slice(0, 5);
  const text = `${body(`${bad.length === 1 ? 'One completed-tasks email' : `${bad.length} completed-tasks emails`} of ${prettyDate(date)} could not be confirmed as sent.`)}\n\n${why.map((e) => `- ${e}`).join('\n')}\n\nNot confirmed: ${bad.slice(0, 20).map((r) => r.email).join(', ')}${bad.length > 20 ? ', …' : ''}.`;
  for (const u of (await listUsers(dataDir)).filter(isAdmin)) await require('./service').postToUser(dataDir, u.id, text);
}

/* ---------------- the clock ---------------- */

const closed = new Map(); // dataDir → yesterday, once it is finished

/** Runs every minute. Returns the keys it handled. */
async function run(dataDir, now = Date.now()) {
  const tz = sync.zone(dataDir);
  const { date: today, hm } = localParts(now, tz);
  const yesterday = addDays(today, -1);
  if (closed.get(dataDir) !== yesterday) {
    // Whatever was still open yesterday is not sent any more: its day has passed.
    for (const r of (await store.listMail(dataDir, yesterday)).filter((x) => x.date === yesterday && isTasks(x.key) && (x.status === 'waiting' || x.status === 'sending'))) {
      const status = r.status === 'sending' ? 'unclear' : 'failed';
      const error = r.status === 'sending' ? 'The Studio stopped while sending, so it is not known whether the email was sent.' : 'There was no time left to send it.';
      await store.setMail(dataDir, r.date, r.key, { status, error });
    }
    await notice(dataDir, yesterday);
    closed.set(dataDir, yesterday);
    await store.pruneMail(dataDir, addDays(today, 1 - KEEP_DAYS));
  }

  const s = getSettings(dataDir);
  if (!s.on) {
    for (const r of (await store.listMail(dataDir, today)).filter((x) => x.date === today && isTasks(x.key) && x.status === 'waiting')) {
      await store.setMail(dataDir, r.date, r.key, { status: 'off', error: 'Sending was turned off.' });
    }
    return [];
  }
  if (hm < s.time) return [];

  // New rows only while Gmail is connected; rows that already wait are still tried
  // (deliver() reports the problem and the notice below tells the admins).
  const canSend = gmail.connection(dataDir).connected;
  if (!canSend) await noGmail(dataDir, today);

  const handled = [];
  if (canSend) {
    const known = new Set((await store.listMail(dataDir, today)).filter((r) => r.date === today && isTasks(r.key)).map((r) => r.key));
    for (const u of await listUsers(dataDir)) {
      const email = String(u.email || '').trim().toLowerCase();
      if (!ADDRESS.test(email)) continue;
      const key = `tsk:${u.id}`;
      if (known.has(key)) continue;
      if (!(await completedThatDay(dataDir, u.id, today, tz)).length) continue;
      if (await store.addMail(dataDir, { date: today, key, name: u.name || '', email, status: 'waiting', next_at: now })) known.add(key);
    }
  }

  const open = (await store.listMail(dataDir, today)).filter((r) => r.date === today && isTasks(r.key) && (r.status === 'waiting' || r.status === 'sending'));
  for (const r of open) {
    const row = await store.claimMail(dataDir, today, r.key, { now, stuckMs: STUCK_MS });
    if (!row) continue;
    handled.push(row.key);
    if (row.was === 'sending') await store.setMail(dataDir, today, row.key, { status: 'unclear', error: 'The Studio stopped while sending, so it is not known whether the email was sent.' });
    else await deliver(dataDir, row, now);
  }
  if (handled.length) await notice(dataDir, today);
  return handled;
}

module.exports = { run, isTasks, getSettings, saveSettings, completedThatDay, build };
