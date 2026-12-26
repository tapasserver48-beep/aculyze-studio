'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-integrations-'));
  process.env.ACULYZE_DATA_DIR = dir;
  delete process.env.DATABASE_URL;
  const auth = require('../src/auth/store');
  const workspaceStore = require('../src/customerExecutive/store');
  const chatbotStore = require('../src/customerExecutive/chatbots');
  const visitorLeads = require('../src/customerExecutive/leads');
  const conversations = require('../src/customerExecutive/conversations');
  const leadStore = require('../src/leadFinder/store');
  const { syncExternalLeads } = require('../src/leadFinder/integrations');
  const admin = await auth.createUser(dir, { name: 'Admin', email: 'admin@x.test', password: 'Password123!', role: 'admin' });
  const employee = await auth.createUser(dir, { name: 'Asha', email: 'asha@x.test', password: 'Password123!', role: 'employee' });
  const ws = await workspaceStore.createWorkspace(dir, { creatorId: admin.id, name: 'Sales workspace' });
  const bot = await chatbotStore.createChatbot(dir, { workspaceId: ws.id, name: 'Website bot', createdBy: admin.id });
  await visitorLeads.createLead(dir, { chatbotId: bot.id, name: 'Consented visitor', email: 'visitor@x.test', consent: true, sourceUrl: 'https://example.test', conversation: [] });
  await visitorLeads.createLead(dir, { chatbotId: bot.id, name: 'No consent', email: 'no@x.test', consent: false, sourceUrl: 'https://example.test', conversation: [] });
  const conv = await conversations.createConversation(dir, { chatbotId: bot.id, contactName: 'Inbox person', contactPhone: '+919876543210' });
  await conversations.updateConversation(dir, conv.id, { assigned_to: employee.id, contact_email: 'inbox@x.test' });
  const first = await syncExternalLeads(dir);
  assert.strictEqual(first.imported, 2);
  const mine = leadStore.leadsOf(dir, employee.id);
  assert.strictEqual(mine.length, 1);
  assert.strictEqual(mine[0].externalSource, 'inbox');
  assert.strictEqual(leadStore.listPool(dir).length, 1);
  assert.strictEqual((await syncExternalLeads(dir)).imported, 0);
  assert.strictEqual(leadStore.listPool(dir)[0].externalSource, 'chatbot');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('lead finder integrations: ok');
})().catch((err) => { console.error(err); process.exit(1); });
