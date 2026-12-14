/**
 * Sends broadcasts in the background (Phase 05.2 E).
 *
 * A ticker (BROADCAST_TICK_MS, default 5 s) picks up due broadcasts and sends
 * their queued recipients at BROADCAST_PER_SEC (default 5) messages a second.
 * State lives in the database, so a restart simply carries on.
 *   - Opt-in is checked again just before each message (a STOP after the
 *     broadcast was created still counts).
 *   - Meta rate limits and network trouble: the recipient stays queued and
 *     the broadcast waits for the next tick.
 *   - Problems with the number itself (token, permissions, template) stop the
 *     whole broadcast as failed; recipients not reached stay "queued".
 */
const crm = require('../customerInbox/crm');
const waStore = require('../whatsapp/store');
const send = require('../whatsapp/send');
const store = require('./store');

const RETRY_CODES = [4, 80007, 130429, 131056];
const FATAL_CODES = [190, 10, 200, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 131031];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createBroadcastWorker({
  dataDir,
  perSec = Number(process.env.BROADCAST_PER_SEC) || 5,
  tickMs = Number(process.env.BROADCAST_TICK_MS) || 5000,
} = {}) {
  let timer = null;
  let running = null;
  const gap = Math.max(0, Math.round(1000 / Math.max(perSec, 0.1)));
  const batch = Math.max(1, Math.round((perSec * tickMs) / 1000));

  async function fail(b, message) {
    console.warn('[broadcasts]', b.id, 'failed:', message);
    await store.setBroadcastStatus(dataDir, b.id, 'failed', { from: ['scheduled', 'sending'], errorText: message });
  }

  async function runOne(b) {
    if (b.status === 'scheduled') {
      b = await store.setBroadcastStatus(dataDir, b.id, 'sending', { from: 'scheduled' });
      if (!b) return; // cancelled meanwhile
    }
    const account = await waStore.getAccount(dataDir, b.account_id);
    if (!account || account.workspace_id !== b.workspace_id) return fail(b, 'The WhatsApp number was disconnected.');
    const template = { name: b.template_name, language: b.language, body: b.body };

    const queued = await store.listRecipients(dataDir, b.id, { status: 'queued', limit: batch });
    if (!queued.length) {
      await store.setBroadcastStatus(dataDir, b.id, 'done', { from: 'sending' });
      return;
    }
    for (let i = 0; i < queued.length; i += 1) {
      const r = queued[i];
      if (i % 10 === 0 && i) {
        const fresh = await store.getBroadcast(dataDir, b.id);
        if (!fresh || fresh.status !== 'sending') return; // cancelled
      }
      const contact = await crm.getContact(dataDir, r.contact_id);
      if (!contact || contact.wa_opt_in !== 'in') {
        await store.updateRecipient(dataDir, r.id, { status: 'skipped', errorText: contact ? 'Opted out before sending' : 'Contact deleted' });
        continue;
      }
      try {
        const { wamid } = await send.sendTemplate(dataDir, account, { external_user_id: r.phone }, template, r.params);
        await store.updateRecipient(dataDir, r.id, { status: 'sent', externalId: wamid, sentAt: Date.now() });
      } catch (e) {
        if (RETRY_CODES.includes(e.code) || (!e.code && e.status === 502)) return; // try again next tick
        if (FATAL_CODES.includes(e.code)) return fail(b, e.message);
        await store.updateRecipient(dataDir, r.id, { status: 'failed', errorText: e.message || 'Not sent' });
      }
      if (gap && i < queued.length - 1) await sleep(gap);
    }
  }

  /** One pass over due broadcasts. Never throws; never overlaps itself. */
  function tick() {
    if (running) return running;
    running = (async () => {
      try {
        for (const b of await store.listDue(dataDir)) {
          try { await runOne(b); } catch (e) { console.error('[broadcasts]', b.id, e.message); }
        }
      } catch (e) {
        console.error('[broadcasts] tick failed:', e.message);
      }
    })().finally(() => { running = null; });
    return running;
  }

  function start() {
    if (timer) return;
    timer = setInterval(tick, tickMs);
    if (timer.unref) timer.unref();
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { tick, start, stop };
}

module.exports = { createBroadcastWorker, RETRY_CODES, FATAL_CODES };
