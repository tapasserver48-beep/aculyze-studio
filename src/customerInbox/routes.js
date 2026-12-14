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
 *
 * Stage C — contacts, tags, quick replies (per Customer Executive workspace):
 *   GET   /conversations/:id/crm           contact panel: contact, tags, history, consent, quick replies
 *   POST  /conversations/:id/contact       { name, email, phone, company } add/link a contact
 *   PATCH /contacts/:id                    edit name/email/phone/company/notes
 *   GET   /contacts?workspaceId=&q=        search (merge picker)
 *   POST  /contacts/:id/merge              { otherId }  (owner/admin)
 *   POST  /contacts/:id/tags               { tagId } or { name, color } (creates the tag)
 *   DELETE /contacts/:id/tags/:tagId
 *   DELETE /tags/:id                       (owner/admin)
 *   GET   /quick-replies?workspaceId=      POST /quick-replies   PATCH|DELETE /quick-replies/:id
 *   (stage F) /conversations/:id/crm also carries the contact's deals + pipelines; deals live at /api/deals
 *
 * Stage D — WhatsApp chats (channel 'whatsapp'):
 *   POST  /conversations/:id/messages      replies go out through Meta; only inside the 24h window
 *   POST  /conversations/:id/attachment    { name, mime, data (base64), caption } photo/file/voice
 *   GET   /conversations/:id/templates     approved templates of the chat's number
 *   POST  /conversations/:id/template      { templateId, params[] } (allowed after 24h)
 *   GET   /messages/:id/media              the customer's photo/file, fetched from Meta
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const conversations = require('../customerExecutive/conversations');
const { listWorkspaces, getWorkspace } = require('../customerExecutive/store');
const { listLeads } = require('../customerExecutive/leads');
const crm = require('./crm');
const { workspaceAccess: sharedWorkspaceAccess } = require('./access');
const deals = require('../deals/store');
const { listChatbots, getChatbotById, replySettings } = require('../customerExecutive/chatbots');
const { listUsers } = require('../auth/store');
const { answerVisitor } = require('../customerExecutive/answer');
const { REASONS } = require('../customerExecutive/handoff');
const usage = require('../services/ai/usage');
const agentControls = require('../agentControls/store');

const waStore = require('../whatsapp/store');
const waSend = require('../whatsapp/send');
const graph = require('../whatsapp/graph');

const CUSTOMER_EMPLOYEE_CODE = 'AI-CUSTOMER-001';

const STATUSES = ['open', 'pending', 'closed'];
const FILTERS = ['all', 'handoff', 'unread', 'waiting', 'expiring', 'unassigned', 'mine', 'open', 'pending', 'closed'];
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
    case 'expiring':
      // WhatsApp: the free-reply window closes within 2 hours and the customer is waiting.
      return list.filter((c) => c.channel === 'whatsapp' && c.status !== 'closed' && isWaiting(c) && waSend.windowExpiring(c))
        .sort((a, b) => Number(a.last_inbound_at) - Number(b.last_inbound_at));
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
        map.set(String(b.id), { name: b.name || 'Website chat', workspaceId: w.id, owned: true, ...replySettings(b) });
      }
    }
    return map;
  }

  /** Chats assigned to me from chatbots I don't own still need their chatbot's details. */
  async function fillBots(bots, list) {
    for (const c of list) {
      const id = String(c.chatbot_id);
      if (bots.has(id)) continue;
      const b = await getChatbotById(dataDir, id);
      bots.set(id, b ? { name: b.name || 'Website chat', workspaceId: b.workspace_id, owned: false, ...replySettings(b) }
        : { name: 'Website chat', workspaceId: null, owned: false, autoReply: true, replyCap: 8 });
    }
    return bots;
  }

  /** Contacts + their tags for a set of chats, for the list and thread. */
  async function crmMapsFor(list) {
    const ids = list.map((c) => c.contact_id).filter(Boolean);
    const [contacts, tags] = await Promise.all([crm.getContactsByIds(dataDir, ids), crm.tagsForContacts(dataDir, ids)]);
    return { contacts: new Map(contacts.map((c) => [c.id, c])), tags };
  }

  /**
   * What may this user do in a workspace?
   *   manage: founder/admin or the workspace creator (merge, delete tags, edit quick replies)
   *   use:    also anyone with a chat from that workspace assigned to them
   */
  const workspaceAccess = (user, workspaceId) => sharedWorkspaceAccess(dataDir, user, workspaceId);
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
    await fillBots(bots, list);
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

  /** A chat this user may open, plus its workspace and whether they manage it. */
  async function loadChatContext(user, id) {
    const conv = await loadOwned(user, id);
    if (!conv) return null;
    const bot = await getChatbotById(dataDir, conv.chatbot_id);
    const ws = bot ? await getWorkspace(dataDir, bot.workspace_id) : null;
    return { conv, bot, ws, manage: !!ws && (isAdmin(user) || ws.creator_id === user.id) };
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

  function wireContact(c, maps) {
    const rec = c.contact_id && maps ? maps.contacts.get(c.contact_id) : null;
    if (rec) {
      return { id: rec.id, name: rec.name || null, email: rec.email || null, phone: rec.phone || null, company: rec.company || null,
        tags: maps.tags.get(rec.id) || [] };
    }
    return { id: null, name: c.contact_name || null, email: c.contact_email || null, phone: c.contact_phone || null, company: null, tags: [] };
  }

  function toWire(c, bots, names, maps) {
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
      workspaceId: bot.workspaceId || null,
      contact: wireContact(c, maps),
      // WhatsApp: free-form replies are allowed until this time (then templates only).
      windowEndsAt: c.channel === 'whatsapp' ? waSend.windowEndsAt(c) : null,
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
      kind: m.kind || 'text',
      status: m.status || null, // WhatsApp delivery: sent | delivered | read | failed
      error: m.error_text || null,
      media: m.media && m.media.id
        ? { url: `/api/customer-inbox/messages/${encodeURIComponent(m.id)}/media`, mime: m.media.mime || null,
          filename: m.media.filename || null, caption: m.media.caption || null }
        : null,
    };
  }

  /** The connected number behind a WhatsApp chat, or an error for the staff member. */
  async function waAccountFor(conv) {
    if (conv.channel !== 'whatsapp') return { error: 'This is not a WhatsApp chat.', status: 400 };
    const account = await waStore.getAccount(dataDir, conv.wa_account_id);
    if (!account) return { error: 'This chat\'s WhatsApp number is no longer connected. Reconnect it on the Customer Executive page.', status: 409 };
    return { account };
  }

  /** After staff sent something: the AI steps back and the chat is theirs. */
  async function afterStaffReply(conv, me, msg, text) {
    await conversations.recordActivity(dataDir, conv.id, { kind: 'reply', text, at: msg.created_at });
    const patch = { ai_paused: true, unread_count: 0, handoff_reason: null };
    if (!conv.assigned_to) patch.assigned_to = me;
    if (conv.status === 'closed') patch.status = 'open';
    await conversations.updateConversation(dataDir, conv.id, patch);
  }

  const WINDOW_CLOSED = 'More than 24 hours have passed since the customer last wrote, so WhatsApp only allows an approved template now.';

  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    console.error('[customer-inbox]', e.message);
    res.status(500).json({ error: 'Something went wrong loading customer chats.' });
  });

  router.get('/conversations', wrap(async (req, res) => {
    const me = String(req.user.id);
    const filter = FILTERS.includes(req.query.filter) ? req.query.filter : 'all';
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
    const tagId = String(req.query.tag || '').slice(0, 60);
    const [{ list, bots }, names] = await Promise.all([visibleConversations(req.user), userNames()]);
    const maps = await crmMapsFor(list);

    // Counts are over everything visible, so every filter chip can show one.
    const counts = {};
    for (const f of FILTERS) counts[f] = applyFilter(list, f, me).length;

    let rows = applyFilter(list, filter, me);
    if (tagId) {
      const withTag = await crm.contactIdsWithTag(dataDir, tagId);
      rows = rows.filter((c) => c.contact_id && withTag.has(c.contact_id));
    }
    if (q) {
      rows = rows.filter((c) => {
        const ct = wireContact(c, maps);
        return [ct.name, ct.email, ct.phone, ct.company, c.contact_name, c.contact_email, c.last_message_text, botName(bots, c.chatbot_id),
          ...ct.tags.map((t) => t.name)].some((v) => v && String(v).toLowerCase().includes(q));
      });
    }
    // Tags of every workspace in view, for the tag filter.
    const wsIds = [...new Set([...bots.values()].map((b) => b.workspaceId).filter(Boolean))];
    const tags = [];
    for (const w of wsIds) for (const t of await crm.listTags(dataDir, w)) tags.push({ id: t.id, name: t.name, color: t.color, workspaceId: w });
    res.json({
      tags,
      conversations: rows.slice(0, 200).map((c) => toWire(c, bots, names, maps)),
      counts,
      unread: list.reduce((n, c) => n + (c.status === 'closed' ? 0 : c.unread_count), 0),
      hasWhatsApp: list.some((c) => c.channel === 'whatsapp'),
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
    await fillBots(bots, [conv]);
    res.json({ conversation: toWire(conv, bots, names, await crmMapsFor([conv])), messages: msgs.map(wireMessage) });
  }));

  router.post('/conversations/:id/messages', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const body = String((req.body && req.body.body) || '').trim();
    const note = !!(req.body && req.body.note);
    if (!body) return res.status(400).json({ error: 'Write a message first.' });
    if (body.length > MAX_BODY) return res.status(400).json({ error: `Messages can be at most ${MAX_BODY} characters.` });

    const me = String(req.user.id);
    // WhatsApp: deliver through Meta first; nothing is saved if Meta refuses,
    // so the text stays in the composer to try again.
    let delivery = {};
    if (!note && conv.channel === 'whatsapp') {
      const wa = await waAccountFor(conv);
      if (wa.error) return res.status(wa.status).json({ error: wa.error });
      if (!waSend.windowOpen(conv)) return res.status(409).json({ error: WINDOW_CLOSED, code: 'window_closed' });
      try {
        delivery = { externalId: await waSend.sendText(dataDir, wa.account, conv, body), status: 'sent', kind: 'text' };
      } catch (e) {
        return res.status(e.status === 400 ? 400 : 502).json({ error: e.message || 'WhatsApp did not accept the message.' });
      }
    }
    const msg = await conversations.addMessage(dataDir, {
      conversationId: conv.id,
      role: note ? 'note' : 'agent',
      content: body,
      senderId: me,
      senderName: req.user.name || req.user.email || 'Team',
      ...delivery,
    });
    if (note) {
      await conversations.recordActivity(dataDir, conv.id, { kind: 'note', at: msg.created_at });
    } else {
      // A person answered: the AI steps back, and an unowned chat becomes theirs.
      // The handoff is dealt with, so its "needs you" flag clears.
      await afterStaffReply(conv, me, msg, body);
    }
    res.status(201).json({ message: wireMessage(msg) });
  }));

  /* ================= Stage D — WhatsApp files, templates, media ================= */

  router.post('/conversations/:id/attachment', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const wa = await waAccountFor(conv);
    if (wa.error) return res.status(wa.status).json({ error: wa.error });
    if (!waSend.windowOpen(conv)) return res.status(409).json({ error: WINDOW_CLOSED, code: 'window_closed' });
    const b = req.body || {};
    const data = String(b.data || '');
    if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) return res.status(400).json({ error: 'Choose a file to send.' });
    if (data.length > Math.ceil(graph.MAX_MEDIA_BYTES / 3) * 4 + 8) return res.status(400).json({ error: 'Files can be at most 16 MB on WhatsApp.' });
    const buffer = Buffer.from(data, 'base64');
    const filename = String(b.name || 'file').replace(/[\r\n"\\/]/g, '_').slice(0, 120) || 'file';
    const caption = String(b.caption || '').trim().slice(0, 1024);
    let sent;
    try {
      sent = await waSend.sendFile(dataDir, wa.account, conv, { buffer, mime: String(b.mime || ''), filename, caption });
    } catch (e) {
      return res.status(e.status === 400 ? 400 : 502).json({ error: e.message || 'WhatsApp did not accept the file.' });
    }
    const label = { image: '📷 Photo', audio: '🎤 Voice message', video: '🎬 Video', document: `📄 ${filename}` }[sent.kind];
    const me = String(req.user.id);
    const msg = await conversations.addMessage(dataDir, {
      conversationId: conv.id, role: 'agent', content: caption || label,
      senderId: me, senderName: req.user.name || req.user.email || 'Team',
      externalId: sent.wamid, status: 'sent', kind: sent.kind,
      media: { id: sent.mediaId, mime: sent.mime, filename: sent.kind === 'document' ? filename : null, caption: caption || null },
    });
    await afterStaffReply(conv, me, msg, caption || label);
    res.status(201).json({ message: wireMessage(msg) });
  }));

  router.get('/conversations/:id/templates', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const wa = await waAccountFor(conv);
    if (wa.error) return res.status(wa.status).json({ error: wa.error });
    const list = (await waStore.listTemplates(dataDir, wa.account.id)).map(waStore.wireTemplate).filter((t) => t.sendable);
    res.json({ templates: list, syncedAt: Number(wa.account.templates_synced_at) || null });
  }));

  router.post('/conversations/:id/template', wrap(async (req, res) => {
    const conv = await loadOwned(req.user, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const wa = await waAccountFor(conv);
    if (wa.error) return res.status(wa.status).json({ error: wa.error });
    const b = req.body || {};
    const tpl = await waStore.getTemplate(dataDir, String(b.templateId || ''));
    if (!tpl || tpl.account_id !== wa.account.id) return res.status(404).json({ error: 'Template not found. Fetch templates again on the Customer Executive page.' });
    const wire = waStore.wireTemplate(tpl);
    if (!wire.sendable) return res.status(400).json({ error: 'Only approved text templates can be sent from here.' });
    let sent;
    try {
      sent = await waSend.sendTemplate(dataDir, wa.account, conv, tpl, b.params);
    } catch (e) {
      return res.status(e.status === 400 ? 400 : 502).json({ error: e.message || 'WhatsApp did not accept the template.' });
    }
    const me = String(req.user.id);
    const msg = await conversations.addMessage(dataDir, {
      conversationId: conv.id, role: 'agent', content: sent.text,
      senderId: me, senderName: req.user.name || req.user.email || 'Team',
      externalId: sent.wamid, status: 'sent', kind: 'template',
    });
    await afterStaffReply(conv, me, msg, sent.text);
    res.status(201).json({ message: wireMessage(msg) });
  }));

  // A customer's (or our) WhatsApp file. Meta keeps it; we fetch it when someone opens it.
  router.get('/messages/:id/media', wrap(async (req, res) => {
    const m = await conversations.getMessage(dataDir, String(req.params.id || ''));
    const media = m && (typeof m.media === 'string' ? JSON.parse(m.media) : m.media);
    if (!m || !media || !media.id) return res.status(404).json({ error: 'File not found' });
    const conv = await loadOwned(req.user, m.conversation_id);
    if (!conv) return res.status(404).json({ error: 'File not found' });
    const wa = await waAccountFor(conv);
    if (wa.error) return res.status(wa.status).json({ error: wa.error });
    let file;
    try {
      file = await graph.downloadMedia(waStore.tokenOf(dataDir, wa.account), media.id);
    } catch (e) {
      return res.status(e.status === 404 || e.status === 413 ? e.status : 502).json({ error: e.message });
    }
    // Shown inline only for types a browser renders safely; anything else downloads.
    const mime = String(file.mime || '').split(';')[0].trim().toLowerCase();
    const inline = /^(image\/(jpeg|png|webp)|audio\/(ogg|mpeg|mp4|aac|amr)|video\/(mp4|3gpp))$/.test(mime);
    const name = String(media.filename || `whatsapp-${m.kind || 'file'}`).replace(/[^\w.\- ]/g, '_').slice(0, 120);
    res.set('Content-Type', inline ? mime : 'application/octet-stream');
    res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name}"`);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=3600');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(file.buffer);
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

  /* ================= Stage C — contacts, tags, quick replies ================= */

  const wireContactRecord = (c, tags) => ({
    id: c.id, workspaceId: c.workspace_id, name: c.name || null, email: c.email || null, phone: c.phone || null,
    company: c.company || null, notes: c.notes || '', tags: tags || [], createdAt: Number(c.created_at) || null,
    waOptIn: c.wa_opt_in || null, waOptInAt: Number(c.wa_opt_in_at) || null, waOptInSource: c.wa_opt_in_source || null,
  });

  /** Consent records from this workspace's lead forms that match the contact. */
  async function consentsFor(contact) {
    if (!contact || (!contact.email && !contact.phone)) return [];
    const out = [];
    for (const b of await listChatbots(dataDir, contact.workspace_id)) {
      for (const l of await listLeads(dataDir, b.id)) {
        const hit = (contact.email && crm.normEmail(l.email) === contact.email) || (contact.phone && crm.normPhone(l.phone) === contact.phone);
        if (hit) out.push({ at: Number(l.created_at) || null, consent: l.consent === true || l.consent === 'true', chatbotName: b.name || 'Website chat' });
      }
    }
    return out.sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 10);
  }

  /** Contact this user may work with (its workspace must be usable). */
  async function loadContact(user, id) {
    const contact = await crm.getContact(dataDir, String(id || ''));
    if (!contact) return null;
    const access = await workspaceAccess(user, contact.workspace_id);
    return access ? { contact, ...access } : null;
  }

  /** Stage F: this contact's deals (or ones linked to this chat) for the panel. */
  async function dealsFor(workspaceId, contact, conv, pipes) {
    const list = await deals.dealsForContact(dataDir, workspaceId, { contactId: contact ? contact.id : null, conversationId: conv.id });
    if (!list.length) return [];
    const stages = new Map(pipes.flatMap((p) => p.stages.map((s) => [s.id, { ...s, pipelineName: p.name }])));
    return list.map((d) => {
      const s = stages.get(d.stage_id) || {};
      return {
        id: d.id, title: d.title, value: d.value_cents == null ? null : d.value_cents / 100, currency: d.currency,
        expectedClose: d.expected_close || null, stageId: d.stage_id, stageName: s.name || '—', stageKind: s.kind || 'open',
        pipelineId: d.pipeline_id, pipelineName: s.pipelineName || '', updatedAt: d.updated_at,
      };
    });
  }

  // Everything the contact panel needs for one chat.
  router.get('/conversations/:id/crm', wrap(async (req, res) => {
    const ctx = await loadChatContext(req.user, req.params.id);
    if (!ctx) return res.status(404).json({ error: 'Conversation not found' });
    let { conv } = ctx;
    if (!ctx.ws) return res.json({ workspace: null, contact: null, allTags: [], history: [], consents: [], quickReplies: [], deals: [], dealPipelines: [] });

    // Chats from before contacts existed: link them now from what the visitor gave.
    if (!conv.contact_id && (conv.contact_email || conv.contact_phone)) {
      const r = await crm.resolveContact(dataDir, ctx.ws.id, { name: conv.contact_name, email: conv.contact_email, phone: conv.contact_phone });
      if (r.contact) {
        await conversations.updateConversation(dataDir, conv.id, { contact_id: r.contact.id });
        conv = { ...conv, contact_id: r.contact.id };
      }
    }
    const contact = conv.contact_id ? await crm.getContact(dataDir, conv.contact_id) : null;
    const [tags, allTags, quickReplies, pipes] = await Promise.all([
      contact ? crm.tagsForContact(dataDir, contact.id) : [],
      crm.listTags(dataDir, ctx.ws.id),
      crm.listQuickReplies(dataDir, ctx.ws.id),
      deals.listPipelines(dataDir, ctx.ws.id),
    ]);
    const history = contact
      ? (await conversations.listByContact(dataDir, contact.id)).filter((c) => c.id !== conv.id).slice(0, 10).map((c) => ({
        id: c.id, lastActivity: Number(c.last_activity) || null, preview: c.last_message_text || '', status: c.status || 'open',
      }))
      : [];
    res.json({
      workspace: { id: ctx.ws.id, name: ctx.ws.name, canManage: ctx.manage },
      contact: contact ? wireContactRecord(contact, tags) : null,
      allTags: allTags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
      history,
      consents: await consentsFor(contact),
      quickReplies: quickReplies.map((q) => ({ id: q.id, shortcut: q.shortcut, body: q.body })),
      deals: await dealsFor(ctx.ws.id, contact, conv, pipes),
      // Pipelines + stages for the "+ Deal" form and the stage pickers.
      dealPipelines: pipes.map((p) => ({ id: p.id, name: p.name, currency: p.currency || 'INR',
        stages: p.stages.map((st) => ({ id: st.id, name: st.name, kind: st.kind || 'open' })) })),
    });
  }));

  // Staff add details for an anonymous visitor (or link the chat to an existing contact).
  router.post('/conversations/:id/contact', wrap(async (req, res) => {
    const ctx = await loadChatContext(req.user, req.params.id);
    if (!ctx || !ctx.ws) return res.status(404).json({ error: 'Conversation not found' });
    if (ctx.conv.contact_id) return res.status(409).json({ error: 'This chat already has a contact. Edit it instead.' });
    const b = req.body || {};
    const r = await crm.resolveContact(dataDir, ctx.ws.id, { name: b.name, email: b.email, phone: b.phone, company: b.company });
    if (r.error) return res.status(400).json({ error: r.error });
    await conversations.updateConversation(dataDir, ctx.conv.id, { contact_id: r.contact.id });
    res.status(r.created ? 201 : 200).json({ contact: wireContactRecord(r.contact, await crm.tagsForContact(dataDir, r.contact.id)), linkedExisting: !r.created });
  }));

  router.patch('/contacts/:id', wrap(async (req, res) => {
    const found = await loadContact(req.user, req.params.id);
    if (!found) return res.status(404).json({ error: 'Contact not found' });
    const { fields, error } = crm.cleanContactFields(req.body || {});
    if (error) return res.status(400).json({ error });
    // Another contact already has this email/phone → suggest merging instead.
    for (const key of ['email', 'phone']) {
      if (!fields[key] || fields[key] === found.contact[key]) continue;
      const other = await crm.findContact(dataDir, found.contact.workspace_id, { [key]: fields[key] });
      if (other && other.id !== found.contact.id) {
        return res.status(409).json({ error: `${other.name || 'Another contact'} already has this ${key}. Merge the two contacts instead.`, duplicateId: other.id });
      }
    }
    const updated = await crm.updateContact(dataDir, found.contact.id, fields);
    res.json({ contact: wireContactRecord(updated, await crm.tagsForContact(dataDir, updated.id)) });
  }));

  // WhatsApp broadcast consent, recorded by staff (the customer agreed on a call, in a shop, …).
  router.post('/contacts/:id/opt-in', wrap(async (req, res) => {
    const found = await loadContact(req.user, req.params.id);
    if (!found) return res.status(404).json({ error: 'Contact not found' });
    const v = req.body && req.body.optIn;
    const state = v === true || v === 'in' ? 'in' : v === false || v === 'out' ? 'out' : null;
    if (state === 'in' && !found.contact.phone) return res.status(400).json({ error: 'Add a phone number first.' });
    const who = String((req.user && (req.user.name || req.user.email)) || 'Staff').slice(0, 80);
    const how = String((req.body && req.body.source) || '').trim().slice(0, 120);
    const source = state ? `${who}: ${how || (state === 'in' ? 'marked as agreed' : 'marked as opted out')}` : null;
    const updated = await crm.setWaOptIn(dataDir, found.contact.id, state, source);
    res.json({ contact: wireContactRecord(updated, await crm.tagsForContact(dataDir, updated.id)) });
  }));

  router.get('/contacts', wrap(async (req, res) => {
    const access = await workspaceAccess(req.user, String(req.query.workspaceId || ''));
    if (!access) return res.status(404).json({ error: 'Workspace not found' });
    const list = await crm.listContacts(dataDir, access.ws.id, { q: req.query.q, limit: 20 });
    res.json({ contacts: list.map((c) => wireContactRecord(c)) });
  }));

  router.post('/contacts/:id/merge', wrap(async (req, res) => {
    const found = await loadContact(req.user, req.params.id);
    if (!found) return res.status(404).json({ error: 'Contact not found' });
    if (!found.manage) return res.status(403).json({ error: 'Only the workspace owner or an admin can merge contacts.' });
    const otherId = String((req.body && req.body.otherId) || '');
    const r = await crm.mergeContacts(dataDir, found.contact.id, otherId, {
      reassignConversations: async (from, to) => {
        await conversations.reassignContact(dataDir, from, to);
        await deals.reassignContact(dataDir, from, to);
      },
    });
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ contact: wireContactRecord(r.contact, await crm.tagsForContact(dataDir, r.contact.id)) });
  }));

  router.post('/contacts/:id/tags', wrap(async (req, res) => {
    const found = await loadContact(req.user, req.params.id);
    if (!found) return res.status(404).json({ error: 'Contact not found' });
    const b = req.body || {};
    let tag;
    if (b.tagId) {
      tag = await crm.getTag(dataDir, String(b.tagId));
      if (!tag || tag.workspace_id !== found.contact.workspace_id) return res.status(404).json({ error: 'Tag not found' });
    } else {
      const r = await crm.createTag(dataDir, found.contact.workspace_id, { name: b.name, color: b.color });
      if (r.error) return res.status(400).json({ error: r.error });
      tag = r.tag;
    }
    await crm.addTag(dataDir, found.contact.id, tag.id);
    res.json({ tags: await crm.tagsForContact(dataDir, found.contact.id), tag: { id: tag.id, name: tag.name, color: tag.color } });
  }));

  router.delete('/contacts/:id/tags/:tagId', wrap(async (req, res) => {
    const found = await loadContact(req.user, req.params.id);
    if (!found) return res.status(404).json({ error: 'Contact not found' });
    await crm.removeTag(dataDir, found.contact.id, String(req.params.tagId));
    res.json({ tags: await crm.tagsForContact(dataDir, found.contact.id) });
  }));

  router.delete('/tags/:id', wrap(async (req, res) => {
    const tag = await crm.getTag(dataDir, String(req.params.id));
    const access = tag ? await workspaceAccess(req.user, tag.workspace_id) : null;
    if (!access) return res.status(404).json({ error: 'Tag not found' });
    if (!access.manage) return res.status(403).json({ error: 'Only the workspace owner or an admin can delete tags.' });
    await crm.deleteTag(dataDir, tag.id);
    res.json({ ok: true });
  }));

  router.get('/quick-replies', wrap(async (req, res) => {
    const access = await workspaceAccess(req.user, String(req.query.workspaceId || ''));
    if (!access) return res.status(404).json({ error: 'Workspace not found' });
    const list = await crm.listQuickReplies(dataDir, access.ws.id);
    res.json({ quickReplies: list.map((q) => ({ id: q.id, shortcut: q.shortcut, body: q.body })), canManage: access.manage });
  }));

  router.post('/quick-replies', wrap(async (req, res) => {
    const access = await workspaceAccess(req.user, String((req.body && req.body.workspaceId) || ''));
    if (!access) return res.status(404).json({ error: 'Workspace not found' });
    if (!access.manage) return res.status(403).json({ error: 'Only the workspace owner or an admin can edit quick replies.' });
    const r = await crm.saveQuickReply(dataDir, access.ws.id, req.body || {}, { userId: String(req.user.id) });
    if (r.error) return res.status(400).json({ error: r.error });
    res.status(201).json({ quickReply: { id: r.reply.id, shortcut: r.reply.shortcut, body: r.reply.body } });
  }));

  async function loadQuickReply(user, id) {
    const q = await crm.getQuickReply(dataDir, String(id || ''));
    const access = q ? await workspaceAccess(user, q.workspace_id) : null;
    return access ? { q, ...access } : null;
  }

  router.patch('/quick-replies/:id', wrap(async (req, res) => {
    const found = await loadQuickReply(req.user, req.params.id);
    if (!found) return res.status(404).json({ error: 'Quick reply not found' });
    if (!found.manage) return res.status(403).json({ error: 'Only the workspace owner or an admin can edit quick replies.' });
    const b = req.body || {};
    const r = await crm.saveQuickReply(dataDir, found.ws.id, { shortcut: b.shortcut ?? found.q.shortcut, body: b.body ?? found.q.body }, { id: found.q.id });
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ quickReply: { id: r.reply.id, shortcut: r.reply.shortcut, body: r.reply.body } });
  }));

  router.delete('/quick-replies/:id', wrap(async (req, res) => {
    const found = await loadQuickReply(req.user, req.params.id);
    if (!found) return res.status(404).json({ error: 'Quick reply not found' });
    if (!found.manage) return res.status(403).json({ error: 'Only the workspace owner or an admin can edit quick replies.' });
    await crm.deleteQuickReply(dataDir, found.q.id);
    res.json({ ok: true });
  }));

  return router;
}

module.exports = { createCustomerInboxRouter, isWaiting, applyFilter, FILTERS };
