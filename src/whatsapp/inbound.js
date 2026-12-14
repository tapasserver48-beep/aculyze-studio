/**
 * Incoming WhatsApp webhooks → Customer Inbox (Phase 05.2 D).
 *
 * Handles Meta's "messages" change: customer messages and delivery statuses.
 *   - Idempotent: Meta retries, so a message is stored once per wamid.
 *   - A customer = one chat per number until it is closed; a message after
 *     closing starts a fresh chat (the AI gets a fresh round), and earlier
 *     chats stay under the contact's "Other chats".
 *   - The same AI gate as the website widget (../customerExecutive/aiTurn).
 *   - Delivery ticks only move forward (sent → delivered → read).
 */
const conversations = require('../customerExecutive/conversations');
const { getChatbotById } = require('../customerExecutive/chatbots');
const crm = require('../customerInbox/crm');
const store = require('./store');
const send = require('./send');
const broadcasts = require('../broadcasts/store');

const MEDIA_KINDS = ['image', 'document', 'audio', 'video', 'sticker'];
const LABEL = { image: '📷 Photo', document: '📄 Document', audio: '🎤 Voice message', video: '🎬 Video', sticker: 'Sticker' };
const AI_PER_MIN = Number(process.env.WA_AI_PER_MIN || 8);

/** Whole-message keywords for WhatsApp marketing consent (stage E). "Cancel" is left out: it usually means an order. */
const OPT_OUT_WORDS = /^(stop|stop all|unsubscribe|opt[ -]?out)$/;
const OPT_IN_WORDS = /^(start|unstop|subscribe|opt[ -]?in)$/;
function consentKeyword(text) {
  const t = String(text || '').trim().toLowerCase().replace(/[.!\s]+$/g, '').replace(/\s+/g, ' ');
  if (OPT_OUT_WORDS.test(t)) return 'out';
  if (OPT_IN_WORDS.test(t)) return 'in';
  return null;
}
const CONSENT_REPLY = {
  out: 'You\'re unsubscribed from our WhatsApp updates. Reply START any time to subscribe again.',
  in: 'You\'re subscribed to our WhatsApp updates. Reply STOP any time to unsubscribe.',
};

/** Meta's message object → what we store. AI answers only `text`. */
function parseMessage(msg) {
  const type = String(msg.type || '');
  if (type === 'text') return { kind: 'text', content: String((msg.text && msg.text.body) || '').slice(0, 4096), forAi: true };
  if (type === 'button') return { kind: 'text', content: String((msg.button && msg.button.text) || '').slice(0, 1000), forAi: true };
  if (type === 'interactive') {
    const i = msg.interactive || {};
    const r = i.button_reply || i.list_reply || {};
    return { kind: 'text', content: String(r.title || '').slice(0, 1000), forAi: true };
  }
  if (MEDIA_KINDS.includes(type)) {
    const m = msg[type] || {};
    const caption = m.caption ? String(m.caption).slice(0, 1024) : '';
    const filename = m.filename ? String(m.filename).slice(0, 240) : null;
    return {
      kind: type,
      content: caption || (filename ? `📄 ${filename}` : LABEL[type]),
      media: { id: String(m.id || ''), mime: String(m.mime_type || '').slice(0, 100), filename, caption: caption || null },
      forAi: false,
    };
  }
  if (type === 'location') {
    const l = msg.location || {};
    const place = [l.name, l.address].filter(Boolean).join(', ');
    return { kind: 'location', content: `📍 ${place || 'Location'} (${Number(l.latitude) || 0}, ${Number(l.longitude) || 0})`.slice(0, 500), forAi: false };
  }
  if (type === 'reaction') return null; // emoji reactions aren't messages
  return { kind: 'unsupported', content: 'This message type isn\'t shown here. Open WhatsApp on the business phone to see it.', forAi: false };
}

function createInboundHandler({ dataDir, aiTurn }) {
  const aiHits = new Map(); // sender → timestamps

  function aiLimited(key) {
    const now = Date.now();
    const recent = (aiHits.get(key) || []).filter((t) => now - t < 60000);
    if (recent.length >= AI_PER_MIN) return true;
    recent.push(now);
    aiHits.set(key, recent);
    if (aiHits.size > 5000) aiHits.delete(aiHits.keys().next().value);
    return false;
  }

  async function conversationFor(account, chatbot, from, profileName) {
    let conv = await conversations.findWhatsAppConversation(dataDir, account.id, from);
    if (conv && conv.status === 'closed') conv = null;
    if (!conv) {
      conv = await conversations.createConversation(dataDir, {
        chatbotId: chatbot.id, publishKey: chatbot.publish_key || null, channel: 'whatsapp',
        waAccountId: account.id, externalUserId: from, contactName: profileName || null, contactPhone: `+${from}`,
      });
    } else if (!conv.contact_name && profileName) {
      conv = await conversations.updateConversation(dataDir, conv.id, { contact_name: profileName });
    }
    if (!conv.contact_id) {
      const r = await crm.resolveContact(dataDir, account.workspace_id, { name: profileName, phone: `+${from}` }).catch(() => ({}));
      if (r && r.contact) conv = await conversations.updateConversation(dataDir, conv.id, { contact_id: r.contact.id });
    }
    return conv;
  }

  async function handleMessage(account, msg, names) {
    const from = String(msg.from || '').replace(/\D/g, '');
    if (!/^\d{6,15}$/.test(from) || !msg.id) return;
    if (await conversations.getMessageByExternalId(dataDir, String(msg.id))) return; // Meta retry
    const parsed = parseMessage(msg);
    if (!parsed) return;
    const chatbot = await getChatbotById(dataDir, account.chatbot_id);
    if (!chatbot) { console.warn('[whatsapp] number', account.id, 'has no chatbot; message dropped'); return; }

    let conv = await conversationFor(account, chatbot, from, names.get(from));
    let inbound;
    try {
      inbound = await conversations.addMessage(dataDir, {
        conversationId: conv.id, role: 'user', content: parsed.content || '(empty message)',
        externalId: String(msg.id), kind: parsed.kind, media: parsed.media || null,
      });
    } catch (e) {
      // Two deliveries of the same wamid at once: the unique index stops the second.
      if (await conversations.getMessageByExternalId(dataDir, String(msg.id))) return;
      throw e;
    }
    await conversations.recordActivity(dataDir, conv.id, { kind: 'inbound', text: parsed.content, at: inbound.created_at });
    conv = await conversations.getConversation(dataDir, conv.id);

    // A reply to a broadcast: count it, and tell staff what the customer is answering.
    const replied = await broadcasts.markReplied(dataDir, account.id, from).catch(() => null);
    if (replied) {
      await addNote(conv, `Replied to the broadcast "${replied.broadcast_name}".`);
    }

    // STOP / START: record consent, confirm, and keep the AI out of it.
    const consent = parsed.kind === 'text' ? consentKeyword(parsed.content) : null;
    if (consent && conv.contact_id) {
      await applyConsent(account, conv, consent, parsed.content);
      return;
    }

    if (!parsed.forAi || !parsed.content || aiLimited(`${account.id}:${from}`)) return;

    // The AI's words go out through WhatsApp; failures are kept on the message.
    const save = async (fields) => {
      const text = send.plainForWhatsApp(fields.content);
      let wamid = null;
      let errorText = null;
      try { wamid = await send.sendText(dataDir, account, conv, text); } catch (e) { errorText = e.message; }
      if (errorText) console.warn('[whatsapp] AI reply not delivered:', errorText);
      return conversations.addMessage(dataDir, {
        ...fields, content: text, kind: 'text', externalId: wamid, status: wamid ? 'sent' : 'failed', errorText,
      });
    };
    await aiTurn.respond({ chatbot, conv, message: parsed.content, save });
  }

  async function addNote(conv, text) {
    const note = await conversations.addMessage(dataDir, {
      conversationId: conv.id, role: 'note', content: text, senderId: 'system', senderName: 'System',
    });
    await conversations.recordActivity(dataDir, conv.id, { kind: 'note', at: note.created_at });
  }

  async function applyConsent(account, conv, state, word) {
    const source = `Replied "${String(word).trim().slice(0, 30)}" on WhatsApp`;
    await crm.setWaOptIn(dataDir, conv.contact_id, state, source);
    const tag = await crm.createTag(dataDir, account.workspace_id, { name: 'opted-out', color: '#64748b' }).catch(() => null);
    if (tag && tag.tag) {
      if (state === 'out') await crm.addTag(dataDir, conv.contact_id, tag.tag.id);
      else await crm.removeTag(dataDir, conv.contact_id, tag.tag.id);
    }
    const text = CONSENT_REPLY[state];
    let wamid = null;
    let errorText = null;
    try { wamid = await send.sendText(dataDir, account, conv, text); } catch (e) { errorText = e.message; }
    await conversations.addMessage(dataDir, {
      conversationId: conv.id, role: 'assistant', content: text, kind: 'text', externalId: wamid, status: wamid ? 'sent' : 'failed', errorText,
    });
    await addNote(conv, state === 'out'
      ? 'The customer opted out of WhatsApp broadcasts. They won\'t get any more.'
      : 'The customer opted in to WhatsApp broadcasts.');
  }

  async function handleStatus(st) {
    if (!st || !st.id || !st.status) return;
    const err = st.errors && st.errors[0];
    const errText = err ? (err.error_data && err.error_data.details) || err.title || err.message : null;
    const msg = await conversations.updateDelivery(dataDir, String(st.id), String(st.status), errText);
    // Not a chat message (or no change): maybe a broadcast message.
    if (!msg && !(await conversations.getMessageByExternalId(dataDir, String(st.id)))) {
      await broadcasts.updateRecipientDelivery(dataDir, String(st.id), String(st.status), errText);
    }
  }

  /** Process one verified webhook body. Errors are logged, never thrown. */
  async function process(body) {
    for (const entry of (body && Array.isArray(body.entry) ? body.entry : [])) {
      for (const change of (Array.isArray(entry.changes) ? entry.changes : [])) {
        if (change.field !== 'messages' || !change.value) continue;
        const value = change.value;
        const phoneNumberId = value.metadata && value.metadata.phone_number_id;
        const account = await store.getAccountByPhoneNumberId(dataDir, phoneNumberId).catch(() => null);
        if (!account) continue; // a number not connected here
        store.touchWebhook(dataDir, account.id).catch(() => {});
        const names = new Map((value.contacts || []).map((c) => [String(c.wa_id || '').replace(/\D/g, ''), c.profile && c.profile.name ? String(c.profile.name).slice(0, 100) : null]));
        for (const msg of (value.messages || []).slice(0, 50)) {
          try { await handleMessage(account, msg, names); } catch (e) { console.error('[whatsapp] inbound failed:', e.message); }
        }
        for (const st of (value.statuses || []).slice(0, 100)) {
          try { await handleStatus(st); } catch (e) { console.error('[whatsapp] status failed:', e.message); }
        }
      }
    }
  }

  return { process, parseMessage };
}

module.exports = { createInboundHandler, parseMessage, consentKeyword };
