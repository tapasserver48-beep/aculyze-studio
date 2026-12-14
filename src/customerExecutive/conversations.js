/**
 * Conversation History — tracks chatbot visitor interactions for analytics
 * and compliance with consent requirements.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pg = require('../db/pg');

// Full UUID: a conversation id is shown to the visitor, so it must not be guessable.
function generateConversationId() {
  return 'conv-' + crypto.randomUUID().replace(/-/g, '');
}

/** A fresh secret the widget keeps; only its hash is stored. */
function newVisitorToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function hashVisitorToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

/** Constant-time check of a visitor token against a conversation. */
function visitorTokenMatches(conv, token) {
  if (!conv || !conv.visitor_token_hash || !token) return false;
  const a = Buffer.from(String(conv.visitor_token_hash), 'hex');
  const b = Buffer.from(hashVisitorToken(token), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Message roles. Notes are staff-only and never reach the visitor or the AI. */
const ROLES = ['user', 'assistant', 'agent', 'note'];

function generateMessageId() {
  return 'msg-' + crypto.randomUUID().substring(0, 8);
}

const CUSTOMER_DATA_DIR = (dataDir) => path.join(dataDir || '.', 'data', 'customer');
const conversationsFile = (dataDir) => path.join(CUSTOMER_DATA_DIR(dataDir), 'customer_conversations.json');

function readConversations(dataDir) {
  try {
    const content = fs.readFileSync(conversationsFile(dataDir), 'utf8');
    return JSON.parse(content).items || [];
  } catch {
    return [];
  }
}

function writeConversations(dataDir, items) {
  const file = conversationsFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

async function ensureSchema() {
  // One definition for all Customer Executive tables (creates + repairs): ./schema.js
  if (pg.enabled()) return require('./schema').ensureAll();
  if (!pg.enabled()) {
    const file = conversationsFile(process.env.ACULYZE_DATA_DIR);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ items: [] }, null, 2), 'utf8');
    }
    return;
  }

  await pg.query(`
    CREATE TABLE IF NOT EXISTS customer_conversations (
      id TEXT PRIMARY KEY,
      chatbot_id TEXT NOT NULL REFERENCES customer_chatbots(id) ON DELETE CASCADE,
      publish_key TEXT NOT NULL,
      visitor_id TEXT,
      started_at BIGINT NOT NULL,
      last_activity BIGINT NOT NULL
    )
  `);
  await pg.query('CREATE INDEX IF NOT EXISTS customer_conversations_chatbot_idx ON customer_conversations (chatbot_id)');
  await pg.query('CREATE INDEX IF NOT EXISTS customer_conversations_visitor_idx ON customer_conversations (visitor_id)');

  await pg.query(`
    CREATE TABLE IF NOT EXISTS customer_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES customer_conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      source_refs JSONB,
      tokens INTEGER,
      created_at BIGINT NOT NULL
    )
  `);
  await pg.query('CREATE INDEX IF NOT EXISTS customer_messages_conversation_idx ON customer_messages (conversation_id)');
}

async function createConversation(dataDir, { chatbotId, publishKey, visitorId, visitorTokenHash, channel, waAccountId, externalUserId, contactName, contactPhone }) {
  const now = Date.now();
  const id = generateConversationId();

  const conv = {
    id,
    chatbot_id: chatbotId,
    publish_key: publishKey,
    visitor_id: visitorId || null,
    started_at: now,
    last_activity: now,
    channel: channel || 'web',
    status: 'open',
    assigned_to: null,
    ai_paused: false,
    unread_count: 0,
    last_inbound_at: null,
    last_reply_at: null,
    last_message_text: null,
    contact_name: contactName || null,
    contact_email: null,
    contact_phone: contactPhone || null,
    visitor_token_hash: visitorTokenHash || null,
    wa_account_id: waAccountId || null,
    external_user_id: externalUserId || null,
  };

  if (pg.enabled()) {
    const { rows } = await pg.query(
      `INSERT INTO customer_conversations
         (id, chatbot_id, publish_key, visitor_id, started_at, last_activity, channel, status, ai_paused, unread_count, visitor_token_hash,
          wa_account_id, external_user_id, contact_name, contact_phone)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'open',false,0,$8,$9,$10,$11,$12) RETURNING *`,
      [id, chatbotId, publishKey || null, visitorId || null, now, now, conv.channel, conv.visitor_token_hash,
       conv.wa_account_id, conv.external_user_id, conv.contact_name, conv.contact_phone]
    );
    return rows[0];
  }

  const items = readConversations(dataDir);
  items.push(conv);
  writeConversations(dataDir, items);
  return conv;
}

async function getConversation(dataDir, id) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM customer_conversations WHERE id = $1', [id]);
    return rows[0] || null;
  }
  return readConversations(dataDir).find(c => c.id === id) || null;
}

async function listConversations(dataDir, filters = {}) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM customer_conversations WHERE chatbot_id = $1 ORDER BY last_activity DESC LIMIT 100', [filters.chatbotId]);
    return rows;
  }
  const all = readConversations(dataDir);
  return all
    .filter(c => !filters.chatbotId || c.chatbot_id === filters.chatbotId)
    .filter(c => !filters.visitorId || c.visitor_id === filters.visitorId)
    .sort((a, b) => b.last_activity - a.last_activity)
    .slice(0, 100);
}

// Whitelisted columns only (column names are never taken from the caller).
const CONVERSATION_UPDATABLE = [
  'last_activity', 'publish_key', 'visitor_id',
  'status', 'assigned_to', 'ai_paused', 'unread_count',
  'last_inbound_at', 'last_reply_at', 'last_message_text',
  'contact_name', 'contact_email', 'contact_phone', 'visitor_token_hash',
  'ai_reply_count', 'handoff_reason', 'contact_id',
];

async function updateConversation(dataDir, conversationId, updates) {
  const clean = {};
  for (const [k, v] of Object.entries(updates || {})) {
    if (CONVERSATION_UPDATABLE.includes(k) && v !== undefined) clean[k] = v;
  }
  if (pg.enabled()) {
    const fields = [];
    const params = [];
    for (const [k, v] of Object.entries(clean)) {
      params.push(v);
      fields.push(`${k} = $${params.length}`);
    }
    if (!fields.length) return getConversation(dataDir, conversationId);
    params.push(conversationId);
    const result = await pg.query(
      `UPDATE customer_conversations SET ${fields.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params
    );
    return result.rows[0] || null;
  }

  const items = readConversations(dataDir);
  const at = items.findIndex(c => c.id === conversationId);
  if (at === -1) return null;
  items[at] = { ...items[at], ...clean };
  writeConversations(dataDir, items);
  return items[at];
}

// ---------- Messages ----------
const messagesFile = (dataDir) => path.join(CUSTOMER_DATA_DIR(dataDir), 'customer_messages.json');

function readMessages(dataDir) {
  try {
    const content = fs.readFileSync(messagesFile(dataDir), 'utf8');
    return JSON.parse(content).items || [];
  } catch {
    return [];
  }
}

function writeMessages(dataDir, items) {
  const file = messagesFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

let lastMessageTs = 0;
/** Strictly increasing timestamps so `since` polling never skips a message. */
function nextTs() {
  const now = Date.now();
  lastMessageTs = now > lastMessageTs ? now : lastMessageTs + 1;
  return lastMessageTs;
}

const DELIVERY = ['sent', 'delivered', 'read', 'failed'];
const KINDS = ['text', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'template', 'unsupported'];

async function addMessage(dataDir, { conversationId, role, content, sourceRefs, tokens, senderId, senderName, externalId, status, kind, media, errorText }) {
  if (!ROLES.includes(role)) throw new Error(`Unknown message role: ${role}`);
  const now = nextTs();
  const id = generateMessageId();

  const message = {
    id,
    conversation_id: conversationId,
    role,
    content,
    source_refs: sourceRefs || null,
    tokens: tokens == null ? null : tokens,
    created_at: now,
    sender_id: senderId || null,
    sender_name: senderName || null,
    external_id: externalId || null,
    status: DELIVERY.includes(status) ? status : null,
    kind: KINDS.includes(kind) ? kind : null,
    media: media || null,
    error_text: errorText ? String(errorText).slice(0, 300) : null,
  };

  if (pg.enabled()) {
    const { rows } = await pg.query(
      `INSERT INTO customer_messages (id, conversation_id, role, content, source_refs, tokens, created_at, sender_id, sender_name,
         external_id, status, kind, media, error_text)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [id, conversationId, role, content, sourceRefs ? JSON.stringify(sourceRefs) : null, message.tokens, now,
       message.sender_id, message.sender_name, message.external_id, message.status, message.kind,
       message.media ? JSON.stringify(message.media) : null, message.error_text]
    );
    return rows[0];
  }

  const items = readMessages(dataDir);
  items.push(message);
  writeMessages(dataDir, items);
  return message;
}

/**
 * Messages of one conversation, oldest first.
 * Internal notes are left out unless `includeNotes` is set: every caller that
 * feeds the AI or the visitor (history, lead transcript) must never see them.
 */
async function listMessages(dataDir, conversationId, { since = 0, includeNotes = false } = {}) {
  let rows;
  if (pg.enabled()) {
    ({ rows } = await pg.query(
      `SELECT id, role, content, tokens, created_at, sender_id, sender_name, source_refs, external_id, status, kind, media, error_text
         FROM customer_messages WHERE conversation_id = $1 AND created_at > $2 ORDER BY created_at ASC`,
      [conversationId, Number(since) || 0]
    ));
  } else {
    rows = readMessages(dataDir)
      .filter(m => m.conversation_id === conversationId && Number(m.created_at) > (Number(since) || 0))
      .sort((a, b) => a.created_at - b.created_at);
  }
  return includeNotes ? rows : rows.filter((m) => m.role !== 'note');
}

async function getMessage(dataDir, id) {
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM customer_messages WHERE id = $1', [id]);
    return rows[0] || null;
  }
  return readMessages(dataDir).find((m) => m.id === id) || null;
}

async function getMessageByExternalId(dataDir, externalId) {
  if (!externalId) return null;
  if (pg.enabled()) {
    const { rows } = await pg.query('SELECT * FROM customer_messages WHERE external_id = $1', [externalId]);
    return rows[0] || null;
  }
  return readMessages(dataDir).find((m) => m.external_id === externalId) || null;
}

/**
 * Delivery ticks from WhatsApp only move forward: sent → delivered → read.
 * "failed" can replace sent (Meta reports it after accepting), never delivered/read.
 * Returns the updated message, or null when nothing changed.
 */
const RANK = { sent: 1, delivered: 2, read: 3 };
function deliveryMovesForward(current, next) {
  if (!DELIVERY.includes(next) || current === next) return false;
  if (next === 'failed') return !current || current === 'sent';
  if (current === 'failed') return false;
  return (RANK[next] || 0) > (RANK[current] || 0);
}
async function updateDelivery(dataDir, externalId, status, errorText) {
  const m = await getMessageByExternalId(dataDir, externalId);
  if (!m || !deliveryMovesForward(m.status, status)) return null;
  const err = status === 'failed' ? String(errorText || 'Not delivered').slice(0, 300) : null;
  if (pg.enabled()) {
    const { rows } = await pg.query('UPDATE customer_messages SET status = $1, error_text = $2 WHERE id = $3 RETURNING *', [status, err, m.id]);
    return rows[0] || null;
  }
  const items = readMessages(dataDir);
  const at = items.findIndex((x) => x.id === m.id);
  items[at] = { ...items[at], status, error_text: err };
  writeMessages(dataDir, items);
  return items[at];
}

/** The latest chat with this WhatsApp customer on this number (any status: closed ones reopen). */
async function findWhatsAppConversation(dataDir, waAccountId, externalUserId) {
  if (pg.enabled()) {
    const { rows } = await pg.query(
      `SELECT * FROM customer_conversations WHERE wa_account_id = $1 AND external_user_id = $2
        ORDER BY last_activity DESC LIMIT 1`, [waAccountId, externalUserId]);
    return rows[0] || null;
  }
  return readConversations(dataDir)
    .filter((c) => c.wa_account_id === waAccountId && c.external_user_id === externalUserId)
    .sort((a, b) => Number(b.last_activity) - Number(a.last_activity))[0] || null;
}

/** History for the AI: staff replies read as the assistant's side, notes never appear. */
function toAiHistory(messages) {
  return (messages || [])
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'agent')
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content }));
}

/**
 * Bump a conversation's inbox counters after a message.
 *   kind 'inbound' — the customer wrote: unread +1, reopens a closed chat
 *   kind 'reply'   — AI or staff answered
 *   kind 'note'    — internal note: only the preview time moves
 */
async function recordActivity(dataDir, conversationId, { kind, text, at }) {
  const ts = Number(at) || Date.now();
  const preview = String(text || '').replace(/\s+/g, ' ').slice(0, 200);
  if (pg.enabled()) {
    if (kind === 'inbound') {
      await pg.query(
        `UPDATE customer_conversations
            SET unread_count = COALESCE(unread_count, 0) + 1, last_inbound_at = $2, last_activity = $2,
                last_message_text = $3, status = CASE WHEN status = 'closed' THEN 'open' ELSE COALESCE(status, 'open') END
          WHERE id = $1`,
        [conversationId, ts, preview]
      );
    } else if (kind === 'reply') {
      await pg.query(
        'UPDATE customer_conversations SET last_reply_at = $2, last_activity = $2, last_message_text = $3 WHERE id = $1',
        [conversationId, ts, preview]
      );
    } else {
      await pg.query('UPDATE customer_conversations SET last_activity = $2 WHERE id = $1', [conversationId, ts]);
    }
    return;
  }
  const items = readConversations(dataDir);
  const c = items.find((x) => x.id === conversationId);
  if (!c) return;
  c.last_activity = ts;
  if (kind === 'inbound') {
    c.unread_count = (Number(c.unread_count) || 0) + 1;
    c.last_inbound_at = ts;
    c.last_message_text = preview;
    if (!c.status || c.status === 'closed') c.status = 'open';
  } else if (kind === 'reply') {
    c.last_reply_at = ts;
    c.last_message_text = preview;
  }
  writeConversations(dataDir, items);
}

/** One more AI reply on this chat (counts toward the chatbot's reply cap). */
async function incrementAiReplies(dataDir, conversationId) {
  if (pg.enabled()) {
    await pg.query('UPDATE customer_conversations SET ai_reply_count = COALESCE(ai_reply_count, 0) + 1 WHERE id = $1', [conversationId]);
    return;
  }
  const items = readConversations(dataDir);
  const c = items.find((x) => x.id === conversationId);
  if (!c) return;
  c.ai_reply_count = (Number(c.ai_reply_count) || 0) + 1;
  writeConversations(dataDir, items);
}

/** Chats of one CRM contact, newest first (stage C). */
async function listByContact(dataDir, contactId) {
  if (pg.enabled()) {
    const { rows } = await pg.query(
      'SELECT * FROM customer_conversations WHERE contact_id = $1 ORDER BY last_activity DESC LIMIT 50', [contactId]);
    return rows;
  }
  return readConversations(dataDir)
    .filter((c) => c.contact_id === contactId)
    .sort((a, b) => (Number(b.last_activity) || 0) - (Number(a.last_activity) || 0))
    .slice(0, 50);
}

/** Move every chat of one contact to another (contact merge). */
async function reassignContact(dataDir, fromId, toId) {
  if (pg.enabled()) {
    await pg.query('UPDATE customer_conversations SET contact_id = $1 WHERE contact_id = $2', [toId, fromId]);
    return;
  }
  const items = readConversations(dataDir);
  let changed = false;
  for (const c of items) if (c.contact_id === fromId) { c.contact_id = toId; changed = true; }
  if (changed) writeConversations(dataDir, items);
}

/**
 * Conversations for the staff inbox.
 *   all: true            — founder/admin: every conversation
 *   chatbotIds + userId  — conversations of my chatbots, or assigned to me
 */
async function listInboxConversations(dataDir, { all = false, chatbotIds = [], userId = null, limit = 300 } = {}) {
  const ids = (chatbotIds || []).map(String);
  if (pg.enabled()) {
    let rows;
    if (all) {
      ({ rows } = await pg.query(
        'SELECT * FROM customer_conversations ORDER BY last_activity DESC LIMIT $1', [limit]));
    } else {
      // One numbered placeholder per chatbot id (values stay parameterised).
      const params = [userId == null ? '' : String(userId), limit, ...ids];
      const inList = ids.map((_, i) => `$${i + 3}`).join(', ');
      ({ rows } = await pg.query(
        `SELECT * FROM customer_conversations
          WHERE assigned_to = $1${ids.length ? ` OR chatbot_id IN (${inList})` : ''}
          ORDER BY last_activity DESC LIMIT $2`,
        params));
    }
    return rows;
  }
  return readConversations(dataDir)
    .filter((c) => all || ids.includes(String(c.chatbot_id)) || (userId != null && c.assigned_to === String(userId)))
    .sort((a, b) => (Number(b.last_activity) || 0) - (Number(a.last_activity) || 0))
    .slice(0, limit);
}

module.exports = {
  getMessage, getMessageByExternalId, updateDelivery, deliveryMovesForward, findWhatsAppConversation, DELIVERY,
  generateConversationId,
  generateMessageId,
  ensureSchema,
  createConversation,
  getConversation,
  listConversations,
  updateConversation,
  addMessage,
  listMessages,
  toAiHistory,
  recordActivity,
  incrementAiReplies,
  listInboxConversations,
  listByContact,
  reassignContact,
  newVisitorToken,
  hashVisitorToken,
  visitorTokenMatches,
  ROLES,
};