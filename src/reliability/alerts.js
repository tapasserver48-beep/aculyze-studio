/**
 * Reliability alerts (Phase 06 stage 1d): when the same thing fails twice in a row, every
 * admin gets one Inbox message from the Executive Agent. At most one message per problem
 * per day, so nobody is flooded. Checked every 5 minutes from the event log.
 *
 * A single failure is not reported: one blip is normal and the next try usually works.
 * App actions are left out: they fail for one person's own reasons (a missing connection,
 * a refused permission) and that person already sees the error.
 */
const path = require('path');
const events = require('./events');

const KINDS = ['sync', 'email', 'whatsapp', 'ai', 'http', 'agent'];
const CHECK_MS = 5 * 60 * 1000;
const fileOf = (dataDir) => path.join(dataDir, 'reliability-alerts.json');

/** Today's date where the company is. */
function today(now) {
  const tz = process.env.APP_TIMEZONE || 'Asia/Kolkata';
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now)); } catch { return new Date(now).toISOString().slice(0, 10); }
}
function clock(at) {
  const tz = process.env.APP_TIMEZONE || 'Asia/Kolkata';
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(at)); } catch { return ''; }
}

/** The problem in plain words. */
function describe(e) {
  if (e.kind === 'sync') return e.name === 'lms activity' ? 'Copying activity from the LMS' : 'Copying leads and proposals from the LMS';
  if (e.kind === 'email') return 'Sending the daily sales email';
  if (e.kind === 'whatsapp') return 'Sending WhatsApp messages';
  if (e.kind === 'ai') return 'AI answers';
  if (e.kind === 'agent') return `AI employee runs (${e.name})`;
  if (e.kind === 'http') return `The Studio page or action ${e.name}`;
  return e.name;
}

/** Problems: for each thing, the last two attempts in 24 hours both failed. Newest first. */
async function problems(now = Date.now()) {
  const lines = await events.list({ from: now - 86400000, to: now, limit: 20000 });
  const seen = new Map();
  for (const e of lines) {
    if (!KINDS.includes(e.kind)) continue;
    if (e.detail && e.detail.aborted) continue; // stopped by its own time limit on purpose
    const key = e.kind === 'ai' ? 'ai' : `${e.kind}|${e.name}`; // AI calls count as one service
    const list = seen.get(key) || [];
    if (list.length < 2) list.push(e);
    seen.set(key, list);
  }
  const out = [];
  for (const [key, [last, before]] of seen) {
    if (last && before && !last.ok && !before.ok) out.push({ key, last, text: describe(last) });
  }
  return out;
}

async function admins(dataDir) {
  const users = await require('../auth/store').listUsers(dataDir);
  return users.filter((u) => u.role === 'admin' || u.role === 'founder');
}

/** Send what is new today. Returns the keys alerted. Never throws. */
async function check(dataDir, now = Date.now()) {
  try {
    const docstore = require('../db/docstore');
    const date = today(now);
    const sent = docstore.readJson(dataDir, fileOf(dataDir), {});
    const done = new Set(sent.date === date ? sent.keys || [] : []);
    const fresh = (await problems(now)).filter((p) => !done.has(p.key));
    if (!fresh.length) return [];
    const { executiveAgent } = require('../executive/service');
    const { sendMessage } = require('../inbox/store');
    const agent = await executiveAgent(dataDir);
    if (!agent) return [];
    const people = await admins(dataDir);
    for (const p of fresh) {
      const body = [
        `${p.text} failed twice in a row. The last time was at ${clock(p.last.at)}.`,
        p.last.error ? `Reason: ${p.last.error}` : '',
        'Agent Controls › Reliability shows the details.',
      ].filter(Boolean).join('\n');
      for (const u of people) {
        try {
          await sendMessage(dataDir, { from: agent.id, fromName: agent.name, to: `usr-${u.id}`, toName: '', peerRole: agent.designation || 'Executive Agent', body, generated: true });
        } catch (err) { console.warn(`[reliability] alert not sent: ${String(err.message || err).slice(0, 160)}`); }
      }
      done.add(p.key);
    }
    docstore.writeJson(dataDir, fileOf(dataDir), { date, keys: [...done] });
    return fresh.map((p) => p.key);
  } catch (err) {
    console.warn(`[reliability] alert check failed: ${String((err && err.message) || err).slice(0, 160)}`);
    return [];
  }
}

function startScheduler(dataDir, { intervalMs = CHECK_MS } = {}) {
  const t = setInterval(() => { check(dataDir).catch(() => {}); }, intervalMs);
  if (t.unref) t.unref();
  return t;
}

module.exports = { problems, check, startScheduler, describe, KINDS };
