'use strict';

const path = require('path');
const docstore = require('../db/docstore');
const authStore = require('../auth/store');
const { sendMessage } = require('../inbox/store');
const { executiveAgent } = require('../executive/service');
const store = require('./store');
const { ownKeys } = require('./service');

const recycleFile = (dataDir) => path.join(dataDir, 'lead-finder', 'recycle.json');
const days = (n) => n * 86400000;
const localDate = (now = Date.now(), env = process.env) => new Intl.DateTimeFormat('en-CA', { timeZone: env.APP_TIMEZONE || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
const readState = (dataDir) => docstore.readJson(dataDir, recycleFile(dataDir), null) || {};
const writeState = (dataDir, value) => docstore.writeJson(dataDir, recycleFile(dataDir), value);

function shouldRecycle(lead, now) {
  const last = Number(lead.lastActionAt || lead.updatedAt || lead.createdAt || 0);
  const statusAt = Number(lead.statusAt || lead.updatedAt || lead.createdAt || 0);
  if ((lead.status === 'new' || lead.status === 'called') && now - last >= days(7)) return 'untouched';
  if ((lead.status === 'lost' || lead.status === 'not_interested') && now - statusAt >= days(90)) return 'rest';
  return '';
}

async function notifyManagers(dataDir, affected, date, now) {
  const users = await authStore.listUsers(dataDir);
  const byId = new Map(users.map((u) => [String(u.id), u]));
  const groups = new Map();
  for (const item of affected) {
    const owner = byId.get(String(item.ownerId));
    const managerId = owner && owner.managerId ? String(owner.managerId) : '';
    if (managerId) {
      if (!groups.has(managerId)) groups.set(managerId, []);
      groups.get(managerId).push(item);
    }
  }
  if (!groups.size) return { sent: 0, counts: {} };
  const agent = await executiveAgent(dataDir);
  if (!agent) return 0;
  let sent = 0;
  const counts = Object.fromEntries([...groups].map(([id, items]) => [id, items.length]));
  for (const [managerId, items] of groups) {
    const lines = items.slice(0, 30).map((x) => `- ${x.name} (${x.reason === 'rest' ? '90-day rest' : 'no action for 7 days'})`);
    const body = `♻️ **Lead recycling digest** (${date})\n\n${items.length} ${items.length === 1 ? 'lead has' : 'leads have'} returned to the team pool:\n${lines.join('\n')}${items.length > 30 ? `\n- and ${items.length - 30} more` : ''}\n\nPlease review the pool and hand out the leads where they fit.`;
    try {
      const result = await sendMessage(dataDir, { from: agent.id, fromName: agent.name, to: `usr-${managerId}`, toName: '', peerRole: agent.designation || 'Executive Agent', body, generated: true, ts: now });
      if (result) sent++;
    } catch (err) { console.warn(`[lead-recycle] Inbox digest failed: ${err.message}`); }
  }
  return { sent, counts };
}

async function runRecycle(dataDir, now = Date.now()) {
  const date = localDate(now);
  const state = readState(dataDir);
  if (state.lastRun === date) return { date, recycled: [], skippedDnc: 0, alreadyRan: true };
  const users = await authStore.listUsers(dataDir);
  const dnc = new Set(store.listDnc(dataDir).flatMap(ownKeys));
  const recycled = [];
  let skippedDnc = 0;
  for (const user of users.filter((u) => u.active !== false)) {
    for (const lead of store.leadsOf(dataDir, user.id)) {
      const reason = shouldRecycle(lead, now);
      if (!reason) continue;
      if (ownKeys(lead).some((key) => dnc.has(key))) { skippedDnc++; continue; }
      const moved = store.poolLead(dataDir, user.id, lead.id, 'recycle', now);
      if (!moved) continue;
      store.logActivity(dataDir, { by: 'lead-recycler', byName: 'Lead recycling', leadId: moved.id, leadName: moved.name, action: 'pool', from: user.name || user.email || user.id, to: 'team pool', note: reason === 'rest' ? '90-day rest' : 'no action for 7 days' }, now);
      recycled.push({ id: moved.id, name: moved.name, ownerId: user.id, reason });
    }
  }
  writeState(dataDir, { lastRun: date, recycled: recycled.length, skippedDnc, byManager: {}, updatedAt: now });
  const digests = await notifyManagers(dataDir, recycled, date, now);
  writeState(dataDir, { lastRun: date, recycled: recycled.length, skippedDnc, byManager: digests.counts, digests: digests.sent, updatedAt: now });
  return { date, recycled, skippedDnc, digests: digests.sent, alreadyRan: false };
}

function shouldRun(now = Date.now(), env = process.env) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: env.APP_TIMEZONE || 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return Number(map.hour) * 60 + Number(map.minute) >= 15;
}

function startRecycle(dataDir, { intervalMs = 60000 } = {}) {
  let busy = false;
  const tick = async () => {
    if (busy || !shouldRun()) return;
    busy = true;
    try { await runRecycle(dataDir); } catch (err) { console.warn(`[lead-recycle] failed: ${err.message}`); } finally { busy = false; }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return timer;
}

async function countFor(dataDir, userId, now = Date.now()) {
  const state = readState(dataDir);
  if (state.lastRun !== localDate(now) || !userId) return 0;
  const user = (await authStore.listUsers(dataDir)).find((u) => String(u.id) === String(userId));
  if (user && (user.role === 'admin' || user.role === 'founder')) return Object.values(state.byManager || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
  return Number(state.byManager && state.byManager[String(userId)]) || 0;
}

module.exports = { runRecycle, startRecycle, shouldRun, shouldRecycle, readState, countFor };
