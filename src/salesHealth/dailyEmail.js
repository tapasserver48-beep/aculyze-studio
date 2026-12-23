/**
 * Sends the daily sales report (Phase 05.5). service.tick() calls run() every minute.
 *
 * Every receiver has one row per day in the mail log. A row is claimed before its email
 * is sent, so a restart, or two servers during a deploy, cannot send it twice:
 *
 *   waiting → sending → sent
 *                     → waiting   certainly not sent: again in a few minutes, 3 tries in all
 *                     → failed    gave up; managers and admins get a copy in their Inbox
 *                     → unclear   Gmail may have it: never sent again, also an Inbox copy
 *
 * Turning sending off ends waiting rows as "off".
 * Special rows: "#day" (missed, or nobody to send to), "#notice" (admins were told), "test:…".
 */
const store = require('./store');
const sync = require('./sync');
const service = require('./service');
const gmail = require('./reportMail');
const { minutes, addDays } = require('./score');
const { listUsers } = require('../auth/store');
const { localParts, prettyDate } = require('../executive/service');

const WINDOW_MIN = 120; // after a restart the email may still go out this late
const TRIES = 3;
const RETRY_MS = 5 * 60 * 1000;
const STUCK_MS = 5 * 60 * 1000;
const KEEP_DAYS = 14;
const EVERYONE = { id: 'extra', role: 'admin' }; // extra addresses get the company report
const isTest = (r) => r.key.startsWith('test:');
const isOpen = (r) => r.status === 'waiting' || r.status === 'sending';
// The morning plan emails share this log with their own keys (morningMail.js); they are not this email's rows.
const { isMorning } = require('./morningMail');
// The completed-tasks email (tasksEmail.js) also keeps rows in this log, with tsk: keys.
const { isTasks } = require('./tasksEmail');
const rowsOf = async (dataDir, date) => (await store.listMail(dataDir, date)).filter((r) => r.date === date && !isTest(r) && !isMorning(r.key) && !isTasks(r.key));

/* ---------------- when ---------------- */

/** Turning on or changing the time never sends an email for a moment that has already passed. */
function counts(dataDir, s, date) {
  const since = localParts(s.since, sync.zone(dataDir));
  return s.on && (since.date < date || (since.date === date && since.hm <= s.time));
}

/** The next evening an email goes out, or null. */
async function nextDate(dataDir, now = Date.now()) {
  const s = store.getDailyEmail(dataDir);
  if (!s.on) return null;
  const { date: today, hm } = localParts(now, sync.zone(dataDir));
  const past = hm > s.time || !counts(dataDir, s, today) || (await rowsOf(dataDir, today)).length;
  for (let i = past ? 1 : 0; i <= 60; i++) {
    const date = addDays(today, i);
    if (!(await service.dayOff(dataDir, date))) return date;
  }
  return null;
}

/* ---------------- who ---------------- */

async function receivers(dataDir, now) {
  const { list, anyone } = await service.reportReceivers(dataDir, now);
  const leads = new Set(list.map((r) => r.email.toLowerCase()));
  return [
    ...list.filter((r) => !r.skip).map((r) => ({ key: `user:${r.id}`, name: r.name, email: r.email })),
    ...(anyone ? store.getDailyEmail(dataDir).extra.filter((e) => !leads.has(e)).map((e) => ({ key: `mail:${e}`, name: '', email: e })) : []),
  ];
}

/** The person whose report this row is. Read again each time: roles and teams can change. */
const userOf = async (dataDir, row) => (row.key.startsWith('user:') ? service.leadById(dataDir, row.key.slice(5)) : EVERYONE);

/* ---------------- one email ---------------- */

async function build(dataDir, user, date, now) {
  const mail = await service.dailyEmail(dataDir, user, date, { link: gmail.studioLink(dataDir), now });
  return { subject: mail.subject, html: mail.html, text: mail.text, attachment: await service.dailyExcel(dataDir, user, date, now) };
}

async function inboxCopy(dataDir, row, now) {
  const user = await userOf(dataDir, row);
  if (!user || user === EVERYONE) return false;
  const { text } = await service.dailyEmail(dataDir, user, row.date, { link: '', now });
  const lines = text.split('\n').filter((l) => !l.startsWith('Open the Studio:'));
  let body = `📧 **${lines.shift()}**\n\nThe email with this report could not be confirmed as sent, so here is a copy.\n`;
  for (const l of lines) {
    if (body.length + l.length > 3600) { body += '\n…'; break; }
    body += `\n${l}`;
  }
  return service.postToUser(dataDir, user.id, `${body.trimEnd()}\n\nOpen Sales Health for the details.`);
}

/** The email is given up. The row is claimed, so only one server makes the copy. */
async function giveUp(dataDir, row, status, error, now) {
  const inbox = await inboxCopy(dataDir, row, now).catch((err) => { console.warn(`[daily-email] Inbox copy failed: ${err.message}`); return false; });
  await store.setMail(dataDir, row.date, row.key, { status, error, inbox });
}

async function deliver(dataDir, row, now, cache) {
  try {
    const user = await userOf(dataDir, row);
    if (!user) { await store.setMail(dataDir, row.date, row.key, { status: 'failed', error: 'This person is no longer a manager or admin.' }); return; }
    const who = service.isAdmin(user) ? 'everyone' : row.key;
    if (!cache.has(who)) cache.set(who, await build(dataDir, user, row.date, now));
    await gmail.send(dataDir, { to: row.email, ...cache.get(who) });
  } catch (err) {
    if (!err.kind) console.warn(`[daily-email] ${err.message}`);
    const message = err.kind ? err.message : 'The report could not be made.';
    if ((err.kind === 'retry' || !err.kind) && row.tries < TRIES) await store.setMail(dataDir, row.date, row.key, { status: 'waiting', error: message, next_at: now + RETRY_MS });
    else await giveUp(dataDir, row, err.kind === 'unclear' ? 'unclear' : 'failed', message, now);
    return;
  }
  await store.setMail(dataDir, row.date, row.key, { status: 'sent', error: '' });
}

/* ---------------- telling the admins ---------------- */

/** At most one message a day, once nothing of that day is open any more. */
async function notice(dataDir, date) {
  const rows = await rowsOf(dataDir, date);
  if (rows.some(isOpen)) return;
  const day = rows.find((r) => r.key === '#day' && r.status === 'missed');
  const bad = rows.filter((r) => ['failed', 'unclear'].includes(r.status) && !r.key.startsWith('#'));
  if (!day && !bad.length) return;
  if (!(await store.addMail(dataDir, { date, key: '#notice', status: 'sent' }))) return;
  let body;
  if (day) body = `📧 **The daily sales email of ${prettyDate(date)} was not sent.** ${day.error}`;
  else {
    const lost = bad.filter((r) => !r.inbox);
    const copies = bad.length - lost.length;
    const why = [...new Set(bad.map((r) => r.error).filter(Boolean))].slice(0, 5);
    body = `📧 **${bad.length === 1 ? 'One daily sales email' : `${bad.length} daily sales emails`} of ${prettyDate(date)} could not be confirmed as sent.**\n\n${why.map((e) => `- ${e}`).join('\n')}`;
    if (copies) body += `\n\n${copies === 1 ? 'One person' : `${copies} people`} got a copy in the Inbox instead.`;
    if (lost.length) body += `\n\nNo copy was made for: ${lost.slice(0, 20).map((r) => r.email).join(', ')}.`;
  }
  const c = gmail.connection(dataDir);
  if (!c.connected || c.problem) body += '\n\n**To fix it:** open Sales Health, then People and settings, then Daily email, and connect the Gmail account again.';
  for (const u of (await listUsers(dataDir)).filter(service.isAdmin)) await service.postToUser(dataDir, u.id, body);
}

/* ---------------- the clock ---------------- */

/** After the sending time: no more emails, only Inbox copies, or "missed". */
async function closeDay(dataDir, s, date, now) {
  const rows = await rowsOf(dataDir, date);
  if (!rows.length) {
    if (!counts(dataDir, s, date) || await service.dayOff(dataDir, date)) return;
    await store.addMail(dataDir, { date, key: '#day', status: 'missed', error: `The Studio was not running at ${s.time}, or in the two hours after it.` });
  }
  for (const r of rows.filter(isOpen)) {
    const row = await store.claimMail(dataDir, date, r.key, { now, stuckMs: STUCK_MS, any: true });
    if (row) await giveUp(dataDir, row, row.was === 'sending' ? 'unclear' : 'failed', row.error || 'There was no time left to send it.', now);
  }
  await notice(dataDir, date);
}

const checked = new Map(); // dataDir → yesterday's date, once it is finished

/** Runs every minute. Returns the keys that were handled. */
async function run(dataDir, now = Date.now(), { syncNow = sync.runSync } = {}) {
  const s = store.getDailyEmail(dataDir);
  if (!s.on) return [];
  const { date: today, hm } = localParts(now, sync.zone(dataDir));
  const yesterday = addDays(today, -1);
  if (checked.get(dataDir) !== yesterday) {
    await closeDay(dataDir, s, yesterday, now);
    if (!(await rowsOf(dataDir, yesterday)).some(isOpen)) { checked.set(dataDir, yesterday); await store.pruneMail(dataDir, addDays(today, 1 - KEEP_DAYS)); }
  }
  const late = minutes(hm) - minutes(s.time);
  if (late < 0) return [];
  if (late >= WINDOW_MIN) { await closeDay(dataDir, s, today, now); return []; }

  let rows = await rowsOf(dataDir, today);
  if (!rows.length) {
    if (!counts(dataDir, s, today) || await service.dayOff(dataDir, today)) return [];
    if (now - (store.getStatus(dataDir).lastSuccessAt || 0) > 60000) await syncNow(dataDir, { now }); // if this fails, the email says how old the numbers are
    const to = await receivers(dataDir, now);
    if (!to.length) { await store.addMail(dataDir, { date: today, key: '#day', status: 'nobody', error: 'There was nobody to send it to.' }); return []; }
    for (const r of to) await store.addMail(dataDir, { date: today, ...r, status: 'waiting', next_at: now });
    rows = await rowsOf(dataDir, today);
  }
  const handled = [];
  const cache = new Map();
  for (const r of rows.filter(isOpen)) {
    if (!store.getDailyEmail(dataDir).on) break; // turned off while sending
    const row = await store.claimMail(dataDir, today, r.key, { now, stuckMs: STUCK_MS });
    if (!row) continue;
    handled.push(row.key);
    if (row.was === 'sending') await giveUp(dataDir, row, 'unclear', 'The Studio stopped while sending, so it is not known whether the email was sent.', now);
    else await deliver(dataDir, row, now, cache);
  }
  if (handled.length) await notice(dataDir, today);
  return handled;
}

/** Sending was turned off: what still waits is not sent any more. */
async function cancel(dataDir, now = Date.now()) {
  const { date } = localParts(now, sync.zone(dataDir));
  for (const r of await store.listMail(dataDir, addDays(date, -1))) if (r.status === 'waiting' && !isMorning(r.key) && !isTasks(r.key)) await store.setMail(dataDir, r.date, r.key, { status: 'off', error: 'Sending was turned off.' });
}

/** Sends today's report to the admin who asked for it, and to nobody else. */
async function sendTest(dataDir, user, now = Date.now()) {
  const { date } = localParts(now, sync.zone(dataDir));
  const row = { date, key: `test:${now}`, name: user.name || '', email: user.email };
  try {
    const mail = await build(dataDir, user, date, now);
    await gmail.send(dataDir, { to: user.email, ...mail, subject: `Test: ${mail.subject}` });
  } catch (err) {
    if (!err.kind) throw err;
    await store.addMail(dataDir, { ...row, status: err.kind === 'unclear' ? 'unclear' : 'failed', error: err.message });
    throw Object.assign(err, { status: 502 });
  }
  await store.addMail(dataDir, { ...row, status: 'sent' });
}

/** The last 14 days for the page, newest first. */
async function log(dataDir, now = Date.now()) {
  const { date: today } = localParts(now, sync.zone(dataDir));
  const days = new Map();
  for (const r of await store.listMail(dataDir, addDays(today, 1 - KEEP_DAYS))) {
    if (r.key === '#notice' || isMorning(r.key) || isTasks(r.key)) continue;
    if (!days.has(r.date)) days.set(r.date, []);
    days.get(r.date).push({ kind: r.key === '#day' ? 'day' : r.key.split(':')[0], name: r.name, email: r.email, status: r.status, error: r.error, inbox: r.inbox, at: r.updated_at });
  }
  return [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([date, rows]) => ({ date, rows: rows.sort((a, b) => a.at - b.at) }));
}

module.exports = { run, cancel, sendTest, nextDate, log };
