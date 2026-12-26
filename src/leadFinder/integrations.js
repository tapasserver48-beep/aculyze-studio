'use strict';

const auth = require('../auth/store');
const chatbots = require('../customerExecutive/chatbots');
const customerLeads = require('../customerExecutive/leads');
const conversations = require('../customerExecutive/conversations');
const crm = require('../customerInbox/crm');
const store = require('./store');

const clean = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);
const identity = (x) => [crm.normEmail(x.email), crm.normPhone(x.phone)].filter(Boolean);

async function existing(dataDir, users) {
  return [...users.flatMap((u) => store.leadsOf(dataDir, u.id)), ...store.listPool(dataDir)];
}

function duplicate(candidate, all) {
  if (all.some((l) => l.externalSource === candidate.externalSource && l.externalRef === candidate.externalRef)) return true;
  const keys = new Set(identity(candidate));
  return keys.size > 0 && all.some((l) => identity(l).some((key) => keys.has(key)));
}

async function syncExternalLeads(dataDir) {
  const users = (await auth.listUsers(dataDir)).filter((u) => u.active !== false);
  const byId = new Map(users.map((u) => [String(u.id), u]));
  const bots = await chatbots.listAllChatbots(dataDir);
  const botById = new Map(bots.map((b) => [String(b.id), b]));
  const all = await existing(dataDir, users);
  const candidates = [];

  for (const bot of bots) {
    for (const lead of await customerLeads.listLeads(dataDir, bot.id)) {
      if (!(lead.consent === true || lead.consent === 'true')) continue;
      if (!lead.email && !lead.phone) continue;
      candidates.push({
        externalSource: 'chatbot', externalRef: lead.id, externalWorkspaceId: bot.workspace_id,
        name: clean(lead.name || lead.company || 'Website lead', 160), company: clean(lead.company, 120),
        email: clean(lead.email, 200), phone: clean(lead.phone, 40), category: 'Website enquiry',
        source: 'website_chatbot', sourceRef: lead.source_url || bot.id, createdAt: Number(lead.created_at) || Date.now(),
        facts: { consent: true, chatbotId: bot.id },
      });
    }
  }

  for (const conversation of await conversations.listInboxConversations(dataDir, { all: true, limit: 5000 })) {
    if (conversation.status === 'closed' || (!conversation.contact_email && !conversation.contact_phone)) continue;
    const bot = botById.get(String(conversation.chatbot_id));
    if (!bot) continue;
    candidates.push({
      externalSource: 'inbox', externalRef: conversation.id, externalWorkspaceId: bot.workspace_id,
      externalContactId: conversation.contact_id || null, conversationId: conversation.id,
      ownerId: byId.has(String(conversation.assigned_to)) ? String(conversation.assigned_to) : null,
      name: clean(conversation.contact_name || 'Inbox contact', 160), company: '',
      email: clean(conversation.contact_email, 200), phone: clean(conversation.contact_phone, 40),
      category: 'Customer conversation', source: 'customer_inbox', sourceRef: conversation.id,
      createdAt: Number(conversation.created_at || conversation.last_activity) || Date.now(),
      facts: { conversationId: conversation.id, chatbotId: conversation.chatbot_id },
    });
  }

  let imported = 0;
  for (const candidate of candidates) {
    if (duplicate(candidate, all)) continue;
    const lead = store.saveImportedLead(dataDir, candidate, candidate.ownerId || null, candidate.createdAt);
    all.push(lead);
    imported++;
  }
  return { imported, checked: candidates.length };
}

module.exports = { syncExternalLeads, duplicate };
