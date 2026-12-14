/**
 * /api/customer-inbox — the staff side of customer conversations (Phase 05.2 A).
 *
 * Website-widget chats (Customer Executive) land here as a shared queue that a
 * person can read, answer, assign, close and annotate. Filters and the
 * "waiting" idea are adapted from wacrm (MIT, github.com/ArnasDon/wacrm).
 *
 * Who sees what (behind the `customer` page permission):
 *   - founder / admin: every conversation
 *   - anyone else: conversations of chatbots in workspaces they created, plus
 *     any conversation assigned to them
 *
 *   GET   /conversations?filter=&q=        list + counts
 *   GET   /conversations/:id/messages?since=
 *   POST  /conversations/:id/messages      { body, note }  reply or internal note
 *   POST  /conversations/:id/draft         AI-suggested reply (staff sends it)
 *   POST  /conversations/:id/read
 *   PATCH /conversations/:id               { status, assignedTo, aiPaused }
 *   GET   /assignees                       people who can be assigned
 *   GET   /unread                          { unread } for the tab badge
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const conversations = require('../customerExecutive/conversations');
const { listWorkspaces } = require('../customerExecutive/store');
const { listChatbots, getChatbotById, replySettings } = require('../customerExecutive/chatbots');
const { listUsers } = require('../auth/store');
const { answerVisitor } = require('../customerExecutive/answer');
const { REASONS } = require('../customerExecutive/handoff');
const usage = require('../services/ai/usage');
const agentControls = require('../agentControls/store');

const CUSTOMER_EMPLOYEE_CODE = 'AI-CUSTOMER-001';

const STATUSES = ['open', 'pending', 'closed'];
const FILTERS = ['all', 'handoff', 'unread', 'waiting', 'unassigned', 'mine', 'open', 'pending', 'closed'];
const MAX_BODY = 2000;

function isAdmin(user) {
  return ['founder', 'admin'].includes(user && user.role);
}

/** The customer spoke last and nobody (AI or person) has answered yet. */
function isWaiting(c) {
  if (c.status === 'closed' || !c.last_inbound_at) return false;
  return !c.last_reply_at || Number(c.last_reply_at) < Number(c.last_inbound_at);
}

function applyFilter(list, filter, me) {
  switch (filter) {
    case 'handoff': return list.filter((c) => c.status !== 'closed' && c.handoff_reason);
    case 'unread': return list.filter((c) => Number(c.unread_count) > 0);
    case 'waiting':
      // Longest-waiting first, like a support queue.
      return list.filter(isWaiting).sort((a, b) => Number(a.last_inbound_at) - Number(b.last_inbound_at));
    case 'unassigned': return list.filter((c) => c.status !== 'closed' && !c.assigned_to);
    case 'mine': return list.filter((c) => c.assigned_to === me && c.status !== 'closed');
    case 'open': case 'pending': case 'closed': return list.filter((c) => c.status === filter);
    default: return list;
  }
}

function createCustomerInboxRouter({ dataDir, llm = null }) {
  const router = express.Router();
  router.use(requirePage('customer'));

  /** Chatbots this user owns (id → { name, autoReply, replyCap }); admins get every chatbot. */
  async function myChatbots(user) {
    const workspaces = await listWorkspaces(dataDir, isAdmin(user) ? {} : { creatorId: user.id });
    const map = new Map();
    for (const w of workspaces) {
      for (const b of await listChatbots(dataDir, w.id)) {
        map.set(String(b.id), { name: b.name || 'Website chat', ...replySettings(b) });
      }
    }
    return map;
  }
  const botName = (bots, id) => (bots.get(String(id)) || {}).name || 'Website chat';

  async function userNames() {
    try {
      const users = await listUsers(dataDir);
      return new Map(users.map((u) => [String(u.id), u.name || u.email || 'Teammate']));
    } catch {
      return new Map();
    }
  }

  async function visibleConversations(user) {
    const bots = await myChatbots(user);
    const list = await conversations.listInboxConversations(dataDir, {
      all: isAdmin(user), chatbotIds: [...bots.keys()], userId: String(user.id),
    });
    return { list: list.map(normalize), bots };
  }

  /** Load one conversation and check this user may see it. */
  async function loadOwned(user, id) {
    const conv = await conversations.getConversation(dataDir, String(id || ''));
    if (!conv) return null;
    if (isAdmin(user) || conv.assigned_to === String(user.id)) return normalize(conv);
    const bots = await myChatbots(user);
    return bots.has(String(conv.chatbot_id)) ? normalize(conv) : null;
  }

  /** Rows written before 05.2 have no inbox columns: give them sane defaults. */
  function normalize(c) {
    return {
      ...c,
      channel: c.channel || 'web',
      status: STATUSES.includes(c.status) ? c.status : 'open',
      assigned_to: c.assigned_to || null,
      ai_paused: c.ai_paused === true || c.ai_paused === 'true',
      unread_count: Number(c.unread_count) || 0,
      ai_reply_count: Number(c.ai_reply_count) || 0,
      handoff_reason: REASONS[c.handoff_reason] ? c.handoff_reason : null,
    };
  }

  function toWire(c, bots, names) {
    const bot = bots.get(String(c.chatbot_id)) || { autoReply: true, replyCap: 8 };
    return {
      id: c.id,
      channel: c.channel,
      chatbotId: c.chatbot_id,
      chatbotName: botName(bots, c.chatbot_id),
      handoffReason: c.handoff_reason,
      handoffLabel: c.handoff_reason ? REASONS[c.handoff_reason].label : null,
      aiReplies: c.ai_reply_count,
      replyCap: bot.replyCap,
      autoReply: bot.autoReply,
      status: c.status,
      assignedTo: c.assigned_to,
      assignedName: c.assigned_to ? (names.get(String(c.assigned_to)) || 'Teammate') : null,
      aiPaused: c.ai_paused,
      unread: c.unread_count,
      waiting: isWaiting(c),
      lastInboundAt: Number(c.last_inbound_at) || null,
      lastReplyAt: Number(c.last_reply_at) || null,
      lastActivity: Number(c.last_activity) || Number(c.started_at) || null,
      startedAt: Number(c.started_at) || null,
      preview: c.last_message_text || '',
      contact: { name: c.contact_name || null, email: c.contact_email || null, phone: c.contact_phone || null },
    };
  }

  function wireMessage(m) {
    return {
      id: m.id,
      role: m.role,
      content: m.content,
      at: Number(m.created_at),
      senderId: m.sender_id || null,
      senderName: m.sender_name || null,
    };
  }

  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    console.error('[customer-inbox]', e.message);
    res.status(500).json({ error: 'Something went wrong loading customer chats.' });
  });

  router.get('/conversations', wrap(async (req, res) => {
    const me = String(req.user.id);
    const filter = FILTERS.includes(req.query.filter) ? req.query.filter : 'all';
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
    const [{ list, bots }, names] = await Promise.all([visibleConversations(req.user), userNames()]);

    // Counts are over everything visible, so every filter chip can show one.
    const counts = {};
    for (const f of FILTERS) counts[f] = applyFilter(list, f, me).length;

    let rows = applyFilter(list, filter, me);
    if (q) {
      rows = rows.filter((c) => [c.contact_name, c.contact_email, c.contact_phone, c.last_message_text, botName(bots, c.chatbot_id)]
        .some((v) => v && String(v).toLowerCase().includes(q)));
    }
    res.json({
      conversations: rows.slice(0, 200).map((c) => toWire(c, bots, names)),
      counts,
      unread: list.reduce((n, c) => n + (c.status === 'closed' ? 0 : c.unread_count), 0),
      me,
    });
  }));

  router.get('/unread', wrap(async (req, res) => {
    const { list } = await visibleConversations(req.user);
    res.json({ unread: list.reduce((n, c) => n + (c.status === 'closed' ? 0 : c.unread_count), 0) });
  }));

  router.get('/assignees', wrap(async (req, res) => {
    const users = await listUsers(dataDir);
    res.json({
      assignees: users
        .filter((u) => !u.pages || u.pages.customer !== false)
        .map((u) => ({ id: String(u.id), name: u.name || u.email, role: u.role })),
    });
  }));

  router.get('/conversations/:id/messages', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const since = Math.max(0, Number(req.query.since) || 0);
    const msgs = await conversations.listMessages(dataDir, conv.id, { since, includeNotes: true });
    const [bots, names] = await Promise.all([myChatbots(req.user), userNames()]);
    res.json({ conversation: toWire(conv, bots, names), messages: msgs.map(wireMessage) });
  }));

  router.post('/conversations/:id/messages', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const body = String((req.body && req.body.body) || '').trim();
    const note = !!(req.body && req.body.note);
    if (!body) return res.status(400).json({ error: 'Write a message first.' });
    if (body.length > MAX_BODY) return res.status(400).json({ error: `Messages can be at most ${MAX_BODY} characters.` });

    const me = String(req.user.id);
    const msg = await conversations.addMessage(dataDir, {
      conversationId: conv.id,
      role: note ? 'note' : 'agent',
      content: body,
      senderId: me,
      senderName: req.user.name || req.user.email || 'Team',
    });
    if (note) {
      await conversations.recordActivity(dataDir, conv.id, { kind: 'note', at: msg.created_at });
    } else {
      await conversations.recordActivity(dataDir, conv.id, { kind: 'reply', text: body, at: msg.created_at });
      // A person answered: the AI steps back, and an unowned chat becomes theirs.
      // The handoff is dealt with, so its "needs you" flag clears.
      const patch = { ai_paused: true, unread_count: 0, handoff_reason: null };
      if (!conv.assigned_to) patch.assigned_to = me;
      if (conv.status === 'closed') patch.status = 'open';
      await conversations.updateConversation(dataDir, conv.id, patch);
    }
    res.status(201).json({ message: wireMessage(msg) });
  }));

  // AI-suggested reply from the chatbot's website knowledge. Nothing is sent:
  // the text goes into the composer for a person to check and send.
  router.post('/conversations/:id/draft', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    if (!llm) return res.status(503).json({ error: 'No AI model is connected.' });
    const msgs = await conversations.listMessages(dataDir, conv.id);
    let at = -1;
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { at = i; break; }
    if (at < 0) return res.status(400).json({ error: 'There is no customer message to answer yet.' });
    const chatbot = await getChatbotById(dataDir, conv.chatbot_id);
    if (!chatbot) return res.status(404).json({ error: 'This chat\'s chatbot was deleted.' });

    let emp = null;
    try { emp = await require('../employees/store').findByCode(dataDir, CUSTOMER_EMPLOYEE_CODE); } catch { emp = null; }
    if (emp) {
      const gate = agentControls.canRun(dataDir, emp);
      if (!gate.allowed) return res.status(429).json({ error: gate.reason });
    }

    const result = await usage.withSource(`emp:${CUSTOMER_EMPLOYEE_CODE}`, () => answerVisitor({
      dataDir, chatbot, llm,
      message: msgs[at].content,
      history: conversations.toAiHistory(msgs.slice(0, at)),
    }));
    if (!result.grounded) {
      return res.json({ draft: '', grounded: false, sources: [], hint: "Your website knowledge doesn't cover this question, so write this reply yourself." });
    }
    // Citation markers mean nothing in a chat bubble from a person; keep the links for staff.
    const draft = String(result.answer).replace(/\s*\[\d+\]/g, '').replace(/[ \t]+\n/g, '\n').trim();
    res.json({ draft, grounded: true, sources: (result.sources || []).map((s) => ({ url: s.url, title: s.title })) });
  }));

  router.post('/conversations/:id/read', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    if (conv.unread_count) await conversations.updateConversation(dataDir, conv.id, { unread_count: 0 });
    res.json({ ok: true });
  }));

  router.patch('/conversations/:id', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const b = req.body || {};
    const patch = {};
    const events = [];
    const actor = req.user.name || req.user.email || 'Someone';

    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'Unknown status.' });
      if (b.status !== conv.status) { patch.status = b.status; events.push(`${actor} marked this ${b.status}`); }
      if (b.status === 'closed' && conv.handoff_reason) patch.handoff_reason = null;
    }
    if (b.assignedTo !== undefined) {
      const next = b.assignedTo ? String(b.assignedTo) : null;
      if (next) {
        const users = await listUsers(dataDir);
        const target = users.find((u) => String(u.id) === next);
        if (!target || (target.pages && target.pages.customer === false)) {
          return res.status(400).json({ error: 'That person cannot handle customer chats.' });
        }
        if (next !== conv.assigned_to) {
          patch.assigned_to = next;
          // A person now owns the chat, so the AI stops answering it.
          if (!conv.ai_paused && b.aiPaused === undefined) patch.ai_paused = true;
          events.push(next === String(req.user.id) ? `${actor} took this chat` : `${actor} assigned this to ${target.name || target.email}`);
        }
      } else if (conv.assigned_to) {
        patch.assigned_to = null;
        events.push(`${actor} unassigned this chat`);
      }
    }
    if (b.aiPaused !== undefined) {
      const paused = !!b.aiPaused;
      if (paused !== conv.ai_paused) {
        patch.ai_paused = paused;
        events.push(paused ? `${actor} paused the AI` : `${actor} turned the AI back on`);
      }
      // Resuming starts a fresh round: the reply limit counts again from zero.
      if (!paused) { patch.ai_reply_count = 0; patch.handoff_reason = null; }
    }
    if (!Object.keys(patch).length) return res.json({ ok: true, changed: false });

    await conversations.updateConversation(dataDir, conv.id, patch);
    // Leave a trail in the thread (internal only — never shown to the visitor).
    for (const text of events) {
      await conversations.addMessage(dataDir, {
        conversationId: conv.id, role: 'note', content: text,
        senderId: 'system', senderName: 'System',
      });
    }
    res.json({ ok: true, changed: true });
  }));

  return router;
}

module.exports = { createCustomerInboxRouter, isWaiting, applyFilter, FILTERS };
