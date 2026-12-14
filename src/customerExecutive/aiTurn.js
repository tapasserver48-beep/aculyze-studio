/**
 * One customer message → what the AI does about it (Phase 05.2 B, shared in D).
 *
 * The website widget and WhatsApp both call `respond()`, so the same gate
 * applies everywhere (idea from wacrm's auto-reply, MIT):
 *   paused by a person            → stay quiet
 *   auto-reply off / asked for a person / reply cap / Agent Controls → hand off
 *   otherwise                     → answer from the website knowledge;
 *                                   "didn't know" flags the chat, AI keeps going
 * The caller has already saved the inbound message. respond() saves what the
 * AI says (the caller delivers it: JSON for the widget, Graph API for WhatsApp).
 */
const { answerVisitor } = require('./answer');
const handoff = require('./handoff');
const { replySettings } = require('./chatbots');
const { getWorkspace } = require('./store');
const usage = require('../services/ai/usage');
const agentControls = require('../agentControls/store');
const {
  updateConversation, addMessage, listMessages, toAiHistory, recordActivity, incrementAiReplies,
} = require('./conversations');

/** The Customer Executive AI employee: bills usage and obeys Agent Controls. */
const CUSTOMER_EMPLOYEE_CODE = 'AI-CUSTOMER-001';

function createAiTurn({ dataDir, llm = null }) {
  let employeeCache = { at: 0, emp: null };
  async function customerEmployee() {
    if (Date.now() - employeeCache.at < 60000) return employeeCache.emp;
    let emp = null;
    try { emp = await require('../employees/store').findByCode(dataDir, CUSTOMER_EMPLOYEE_CODE); } catch { emp = null; }
    employeeCache = { at: Date.now(), emp };
    return emp;
  }

  /** Tell the right person in their Inbox: the assignee, else the workspace owner. */
  async function alertTeam({ chatbot, conv, reason, lastMessage }) {
    try {
      const emp = await customerEmployee();
      if (!emp) return;
      let target = conv.assigned_to;
      if (!target) {
        const ws = await getWorkspace(dataDir, chatbot.workspace_id);
        target = ws && ws.creator_id;
      }
      if (!target) return;
      const visitor = conv.contact_name || conv.contact_email || conv.contact_phone || 'Anonymous visitor';
      await require('../inbox/store').sendMessage(dataDir, {
        from: emp.id, fromName: emp.name, to: `usr-${target}`, toName: '',
        peerRole: emp.designation || 'Customer Executive',
        body: handoff.alertText({ reason, visitor, chatbotName: chatbot.name || 'Website chat', lastMessage, channel: conv.channel }),
        generated: true,
      });
    } catch (e) {
      console.warn('[customer] handoff alert failed:', e.message);
    }
  }

  /**
   * Hand a chat to the team: tag the reason, pause the AI when the reason
   * calls for it, leave a note in the thread, and alert someone — once per
   * handoff (an "AI didn't know" flag that later becomes "asked for a
   * person" alerts again, because now the AI has stopped).
   */
  async function handOff({ chatbot, conv, reason, lastMessage }) {
    const def = handoff.REASONS[reason];
    const prev = conv.handoff_reason && handoff.REASONS[conv.handoff_reason];
    if (prev && !def.pause) return; // already flagged; don't repeat
    const patch = { handoff_reason: reason };
    if (def.pause) patch.ai_paused = true;
    await updateConversation(dataDir, conv.id, patch);
    await addMessage(dataDir, {
      conversationId: conv.id, role: 'note', senderId: 'system', senderName: 'Customer Executive',
      content: handoff.handoffNote({ reason, replyCount: conv.ai_reply_count, lastMessage }),
    });
    if (!prev || (def.pause && !prev.pause)) alertTeam({ chatbot, conv, reason, lastMessage });
  }

  /**
   * Decide and act on one inbound message.
   *   { kind: 'paused' }
   *   { kind: 'handoff', reason, text, saved, offerContact }
   *   { kind: 'answer', result, saved }
   * `history` defaults to the stored conversation before this message.
   * `save` (optional) stores the AI's words differently (WhatsApp adds wamid);
   * it receives the addMessage fields and must return the stored message.
   */
  async function respond({ chatbot, conv, message, history, save }) {
    if (conv.ai_paused === true || conv.ai_paused === 'true') return { kind: 'paused' };
    const store = save || ((fields) => addMessage(dataDir, fields));

    const settings = replySettings(chatbot);
    let reason = null;
    if (!settings.autoReply) reason = 'auto_reply_off';
    else if (handoff.wantsHuman(message)) reason = 'asked_for_person';
    else if ((Number(conv.ai_reply_count) || 0) >= settings.replyCap) reason = 'reply_cap';
    else {
      const emp = await customerEmployee();
      if (emp && !agentControls.canRun(dataDir, emp).allowed) reason = 'ai_unavailable';
    }
    if (reason) {
      await handOff({ chatbot, conv, reason, lastMessage: message });
      const hasContact = !!(conv.contact_email || conv.contact_phone);
      const text = handoff.visitorText(reason, { hasContact });
      // Saved so staff see what the customer saw. Not counted as a reply:
      // the chat stays "waiting" until a person answers.
      const saved = await store({ conversationId: conv.id, role: 'assistant', content: text });
      return { kind: 'handoff', reason, text, saved, offerContact: !hasContact };
    }

    if (!history) {
      const all = await listMessages(dataDir, conv.id);
      history = toAiHistory(all.slice(0, -1)); // everything before this message
    }
    const result = await usage.withSource(`emp:${CUSTOMER_EMPLOYEE_CODE}`,
      () => answerVisitor({ dataDir, chatbot, message, history, llm, contactKnown: !!(conv.contact_email || conv.contact_phone) }));
    const saved = await store({
      conversationId: conv.id,
      role: 'assistant',
      content: result.answer,
      sourceRefs: result.sources.map((s) => ({ knowledgeId: s.knowledgeId, url: s.url })),
      tokens: result.answer.split(/\s+/).length,
    });
    await recordActivity(dataDir, conv.id, { kind: 'reply', text: result.answer, at: saved.created_at }).catch(() => {});
    await incrementAiReplies(dataDir, conv.id).catch(() => {});
    // Not in the knowledge: flag it for a person, the AI keeps answering.
    if (!result.grounded) {
      const counted = { ...conv, ai_reply_count: (Number(conv.ai_reply_count) || 0) + 1 };
      await handOff({ chatbot, conv: counted, reason: 'ai_unsure', lastMessage: message }).catch(() => {});
    }
    return { kind: 'answer', result, saved };
  }

  return { respond, handOff, alertTeam, customerEmployee };
}

module.exports = { createAiTurn, CUSTOMER_EMPLOYEE_CODE };
