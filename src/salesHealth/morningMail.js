/**
 * The morning plan by email (docs/plan-morning-plan.md, stage 3).
 *
 * When the Executive Agent posts a morning plan in someone's Inbox (service.runAlerts), the same
 * text is queued here as an email to that person's login address. service.tick() calls run()
 * every minute to send what is queued, through the Gmail account connected for the daily report.
 *
 * It uses the daily email's log (store.addMail / claimMail / setMail) with its own keys, so a
 * restart or two servers during a deploy never send one email twice:
 *
 *   am:<userId>   the person's own plan       amt:<userId>  a manager's team plan
 *   waiting → sending → sent
 *                     → waiting   Gmail could not be reached: again in 5 minutes, 3 tries in all
 *                     → failed    given up (the plan is in the Inbox anyway)
 *                     → unclear   Gmail may have it: never sent again
 *   #am-notice                    admins were told about problems today (at most once a day)
 *   #am-nogmail                   admins were told that no Gmail account is connected (once a day)
 *
 * The email's text lives in one small document for today only, because the log has no room for it.
 */
const path = require('path');
const store = require('./store');
const sync = require('./sync');
const gmail = require('./reportMail');
const docstore = require('../db/docstore');
const { listUsers } = require('../auth/store');
const { localParts, prettyDate } = require('../executive/service');
const { addDays } = require('./score');

const TRIES = 3;
const RETRY_MS = 5 * 60 * 1000;
const STUCK_MS = 5 * 60 * 1000;
const KEEP_DAYS = 14;
const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

const isMorning = (key) => /^(am|amt):|^#am-/.test(String(key));
const DOC = (dataDir) => path.join(dataDir, 'sales-health', 'morning-mail.json');
const isAdmin = (u) => u.role === 'admin' || u.role === 'founder';

/* ---------------- the email ---------------- */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bold = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const plain = (s) => String(s).replace(/\*\*(.+?)\*\*/g, '$1');

/** The Inbox text (short markdown: **bold**, "- " lists) as an email. */
function toEmail(body, { subject, link }) {
  const lines = String(body).split('\n');
  const html = [];
  let list = false;
  for (const line of lines) {
    if (line.startsWith('- ')) {
      if (!list) { html.push('<ul style="margin:8px 0;padding-left:20px">'); list = true; }
      html.push(`<li style="margin:4px 0">${bold(line.slice(2))}</li>`);
      continue;
    }
    if (list) { html.push('</ul>'); list = false; }
    if (line.trim()) html.push(`<p style="margin:12px 0">${bold(line)}</p>`);
  }
  if (list) html.push('</ul>');
  if (link) html.push(`<p style="margin:16px 0"><a href="${esc(link)}">Open the Studio</a></p>`);
  return {
    subject,
    text: `${plain(body)}${link ? `\n\nOpen the Studio: ${link}` : ''}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">${html.join('\n')}</div>`,
  };
}

/* ---------------- queueing (from service.runAlerts) ---------------- */

function readDoc(dataDir, date) {
  const d = docstore.readJson(dataDir, DOC(dataDir), null);
  return d && d.date === date ? d : { date, mails: {} };
}

/**
 * Queue one plan. alertKey is the Inbox alert's key: "morning:<id>" or "team-morning:<id>".
 * Returns 'queued', 'no-gmail' or 'skipped' (no usable address, or already queued today).
 */
async function queue(dataDir, { date, alertKey, user, body, now = Date.now() }) {
  const [kind, id] = String(alertKey).split(':');
  const key = `${kind === 'team-morning' ? 'amt' : 'am'}:${id}`;
  const email = String(user.email || '').trim().toLowerCase();
  if (!ADDRESS.test(email)) return 'skipped';
  if (!gmail.connection(dataDir).connected) return 'no-gmail';
  const subject = kind === 'team-morning' ? `Team plan for ${prettyDate(date)}` : `Your plan for ${prettyDate(date)}`;
  const doc = readDoc(dataDir, date);
  doc.mails[key] = { subject, body };
  docstore.writeJson(dataDir, DOC(dataDir), doc);
  const added = await store.addMail(dataDir, { date, key, name: user.name || '', email, status: 'waiting', next_at: now });
  return added ? 'queued' : 'skipped';
}

/** Gmail is not connected: tell the admins once that day. */
async function noGmail(dataDir, date) {
  if (!(await store.addMail(dataDir, { date, key: '#am-nogmail', status: 'sent' }))) return;
  const body = `📧 **The morning plans of ${prettyDate(date)} went to the Inbox, but not by email.** No Gmail account is connected for the Studio's reports.\n\n**To fix it:** open Sales Health, then People and settings, then Daily email, and connect a Gmail account. This message comes once a day while the morning plans are on and no Gmail account is connected.`;
  for (const u of (await listUsers(dataDir)).filter(isAdmin)) await require('./service').postToUser(dataDir, u.id, body);
}

/* ---------------- sending (every minute) ---------------- */

async function deliver(dataDir, row, now) {
  const mail = readDoc(dataDir, row.date).mails[row.key];
  if (!mail) { await store.setMail(dataDir, row.date, row.key, { status: 'failed', error: 'The text of this email was lost.' }); return 'failed'; }
  try {
    await gmail.send(dataDir, { to: row.email, ...toEmail(mail.body, { subject: mail.subject, link: gmail.studioLink(dataDir) }) });
  } catch (err) {
    if (!err.kind) console.warn(`[morning-email] ${err.message}`);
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

/** Once nothing of the day is open: one Inbox message to the admins if some emails were not sent. */
async function notice(dataDir, date) {
  const rows = (await store.listMail(dataDir, date)).filter((r) => r.date === date && isMorning(r.key));
  if (rows.some((r) => r.status === 'waiting' || r.status === 'sending')) return;
  const bad = rows.filter((r) => ['failed', 'unclear'].includes(r.status) && !r.key.startsWith('#'));
  if (!bad.length) return;
  if (!(await store.addMail(dataDir, { date, key: '#am-notice', status: 'sent' }))) return;
  const why = [...new Set(bad.map((r) => r.error).filter(Boolean))].slice(0, 5);
  let body = `📧 **${bad.length === 1 ? 'One morning plan email' : `${bad.length} morning plan emails`} of ${prettyDate(date)} could not be confirmed as sent.** The plans are in each person's Inbox.\n\n${why.map((e) => `- ${e}`).join('\n')}\n\nNot confirmed: ${bad.slice(0, 20).map((r) => r.email).join(', ')}${bad.length > 20 ? ', …' : ''}.`;
  const c = gmail.connection(dataDir);
  if (!c.connected || c.problem) body += '\n\n**To fix it:** open Sales Health, then People and settings, then Daily email, and connect the Gmail account again.';
  for (const u of (await listUsers(dataDir)).filter(isAdmin)) await require('./service').postToUser(dataDir, u.id, body);
}

const closed = new Map(); // dataDir → yesterday, once it is finished

/** Runs every minute. Returns the keys it handled. */
async function run(dataDir, now = Date.now()) {
  const { date: today } = localParts(now, sync.zone(dataDir));
  const yesterday = addDays(today, -1);
  if (closed.get(dataDir) !== yesterday) {
    // Whatever was still open yesterday is not sent any more: its day has passed.
    for (const r of (await store.listMail(dataDir, yesterday)).filter((x) => x.date === yesterday && isMorning(x.key) && x.status === 'waiting')) {
      await store.setMail(dataDir, r.date, r.key, { status: 'failed', error: 'There was no time left to send it.' });
    }
    await notice(dataDir, yesterday);
    closed.set(dataDir, yesterday);
    await store.pruneMail(dataDir, addDays(today, -KEEP_DAYS));
  }
  const handled = [];
  for (const r of (await store.listMail(dataDir, today)).filter((x) => x.date === today && isMorning(x.key) && (x.status === 'waiting' || x.status === 'sending'))) {
    const row = await store.claimMail(dataDir, today, r.key, { now, stuckMs: STUCK_MS });
    if (!row) continue;
    handled.push(row.key);
    if (row.was === 'sending') await store.setMail(dataDir, today, row.key, { status: 'unclear', error: 'The Studio stopped while sending, so it is not known whether the email was sent.' });
    else await deliver(dataDir, row, now);
  }
  if (handled.length) await notice(dataDir, today);
  return handled;
}

module.exports = { queue, noGmail, run, toEmail, isMorning };
