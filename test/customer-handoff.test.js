/**
 * Customer Inbox stage B — AI → human handoff (Phase 05.2 B).
 *   - wantsHuman detection (conservative: no false alarms on normal questions)
 *   - asked for a person / reply limit / auto-reply off / Agent Controls pause
 *     → AI pauses, reason tag, note, ONE Inbox alert, visitor told a person will reply
 *   - "AI didn't know" → flagged for a person, the AI keeps answering
 *   - staff reply clears the flag; Resume AI resets the reply count
 *   - ✨ Draft reply: grounded draft without [n] markers; nothing is sent
 *   - AI usage is billed to the Customer Executive (emp:AI-CUSTOMER-001)
 *
 *   node test/customer-handoff.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cust-handoff-'));
process.env.ACULYZE_DATA_DIR = dataDir;
// This test sends many visitor messages from one IP; the real limit is 12/min.
process.env.CUSTOMER_BOT_PER_MIN = '200';

const authStore = require('../src/auth/store');
const store = require('../src/customerExecutive/store');
const chatbots = require('../src/customerExecutive/chatbots');
const knowledge = require('../src/customerExecutive/knowledge');
const conversations = require('../src/customerExecutive/conversations');
const handoff = require('../src/customerExecutive/handoff');
const inbox = require('../src/inbox/store');
const employees = require('../src/employees/store');
const agentControls = require('../src/agentControls/store');
const usage = require('../src/services/ai/usage');
const { createCustomerExecutiveRouter } = require('../src/customerExecutive/routes');
const { createCustomerInboxRouter } = require('../src/customerInbox/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

let aiCalls = 0;
const sources = [];
const llm = {
  sendMessage: async () => {
    aiCalls++;
    sources.push(usage.currentSource());
    return { content: 'We are open 9am to 6pm, Monday to Saturday [1].' };
  },
};

(async () => {
  console.log('detection');
  await test('wantsHuman: real requests yes, ordinary questions no', () => {
    for (const t of ['Can I talk to a human?', 'real person please', 'connect me with an agent', 'I want to speak to someone', 'Can someone from your team help me', 'please call me back', 'human']) {
      assert.ok(handoff.wantsHuman(t), `should detect: ${t}`);
    }
    for (const t of ['What are your opening hours?', 'Is this a bot?', 'No need for a human, thanks', 'Do you sell HR software for human resources?', 'Who is the manager of the shop?', 'Can your agent software integrate with Slack?']) {
      assert.ok(!handoff.wantsHuman(t), `should NOT detect: ${t}`);
    }
  });
  await test('handoff note is deterministic and quotes the last message', () => {
    const n = handoff.handoffNote({ reason: 'asked_for_person', replyCount: 2, lastMessage: 'can I   speak to a manager?' });
    assert.match(n, /asked for a person \(after 2 AI replies\)/);
    assert.match(n, /“can I speak to a manager\?”/);
    assert.match(handoff.handoffNote({ reason: 'ai_unsure', replyCount: 1 }), /keeps answering/);
  });

  // Setup: owner, Customer Executive employee, published chatbot with knowledge.
  const owner = await authStore.createUser(dataDir, { name: 'Owen', email: 'owen@x.test', password: 'Password123!', role: 'manager' });
  const users = new Map((await authStore.listUsers(dataDir)).map((u) => [u.id, u]));
  const emp = (await employees.initializeEmployee(dataDir, 'AI-CUSTOMER-001')).employee;
  assert.ok(emp && emp.id, 'Customer Executive employee exists');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const u = users.get(req.get('X-Test-User')); if (u) { req.user = u; req.authUid = u.id; } next(); });
  app.use('/api/customer', createCustomerExecutiveRouter({ dataDir, llm }));
  app.use('/api/customer-inbox', createCustomerInboxRouter({ dataDir, llm }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { as, body, token } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers['X-Test-User'] = as.id;
    if (token) headers['X-Visitor-Token'] = token;
    const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  const ws = await store.createWorkspace(dataDir, { creatorId: owner.id, name: 'Acme' });
  const bot = await chatbots.createChatbot(dataDir, { workspaceId: ws.id, name: 'Acme help', description: 'Ask us', instructions: '', knowledgeIds: [], createdBy: owner.id });
  await chatbots.approveChatbot(dataDir, ws.id, bot.id, owner.id, 'manager');
  const key = (await chatbots.publishChatbot(dataDir, ws.id, bot.id)).publish_key;
  await knowledge.addKnowledge(dataDir, {
    workspaceId: ws.id, sourceUrl: 'https://acme.test/hours',
    content: { headings: ['Opening hours'], paragraphs: ['Acme opening hours: open 9am to 6pm Monday to Saturday. Closed on Sunday.'] },
    contentType: 'webpage',
  });

  // Each chat needs its own visitor identity (the per-IP limit is 12/min, fine here).
  async function newChat(first) {
    const r = await call('POST', `/api/customer/public/${key}/converse`, { body: { message: first } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return { id: r.body.conversationId, token: r.body.visitorToken, first: r.body };
  }
  const say = (chat, message) => call('POST', `/api/customer/public/${key}/converse`, { token: chat.token, body: { message, conversationId: chat.id } });
  const alerts = async () => ((await inbox.listMessages(dataDir, `usr-${owner.id}`, emp.id, 0)).messages || []).filter((m) => m.from === emp.id);
  const notes = async (id) => (await conversations.listMessages(dataDir, id, { includeNotes: true })).filter((m) => m.role === 'note');

  console.log('handoff');
  let chat;
  await test('AI answers normally, billed to the Customer Executive', async () => {
    chat = await newChat('What are your opening hours?');
    assert.ok(chat.first.response && !chat.first.handedOff);
    assert.strictEqual(sources[sources.length - 1], 'emp:AI-CUSTOMER-001');
    const c = await conversations.getConversation(dataDir, chat.id);
    assert.strictEqual(Number(c.ai_reply_count), 1);
  });

  await test('"talk to a human" → handed off, AI paused, note + one alert, visitor told', async () => {
    const before = aiCalls;
    const r = await say(chat, 'Can I talk to a human please?');
    assert.strictEqual(r.body.handedOff, true);
    assert.match(r.body.response, /passed your chat to our team/);
    assert.strictEqual(r.body.offerContact, true, 'no contact yet → offer the form');
    assert.strictEqual(aiCalls, before, 'no AI call');
    const c = await conversations.getConversation(dataDir, chat.id);
    assert.strictEqual(c.ai_paused, true);
    assert.strictEqual(c.handoff_reason, 'asked_for_person');
    const n = await notes(chat.id);
    assert.ok(n.some((m) => /asked for a person \(after 1 AI reply\)/.test(m.content) && m.sender_id === 'system'));
    const a = await alerts();
    assert.strictEqual(a.length, 1);
    assert.match(a[0].body, /needs a person \(Asked for a person\)/);
    assert.match(a[0].body, /Inbox › Customers/);
  });

  await test('still waiting on a person: listed under "Needs you" and "Waiting"', async () => {
    const r = await call('GET', '/api/customer-inbox/conversations?filter=handoff', { as: owner });
    const c = r.body.conversations.find((x) => x.id === chat.id);
    assert.ok(c, 'in Needs you');
    assert.strictEqual(c.handoffLabel, 'Asked for a person');
    assert.strictEqual(c.waiting, true, 'the handoff message does not count as a reply');
    assert.strictEqual(r.body.counts.handoff, 1);
  });

  await test('more visitor messages while paused: no AI, no more alerts', async () => {
    const before = aiCalls;
    await say(chat, 'hello?');
    assert.strictEqual(aiCalls, before);
    assert.strictEqual((await alerts()).length, 1);
  });

  await test('staff reply clears the flag; Resume AI resets the reply count', async () => {
    await call('POST', `/api/customer-inbox/conversations/${chat.id}/messages`, { as: owner, body: { body: 'Hi, Owen here. How can I help?' } });
    let c = await conversations.getConversation(dataDir, chat.id);
    assert.strictEqual(c.handoff_reason, null);
    await call('PATCH', `/api/customer-inbox/conversations/${chat.id}`, { as: owner, body: { aiPaused: false } });
    c = await conversations.getConversation(dataDir, chat.id);
    assert.strictEqual(c.ai_paused, false);
    assert.strictEqual(Number(c.ai_reply_count), 0);
  });

  await test('reply limit: after N AI replies the next message goes to a person', async () => {
    const put = await call('PUT', `/api/customer/chatbots/${bot.id}`, { as: owner, body: { replyCap: 2 } });
    assert.strictEqual(put.status, 200, JSON.stringify(put.body));
    const bad = await call('PUT', `/api/customer/chatbots/${bot.id}`, { as: owner, body: { replyCap: 0 } });
    assert.strictEqual(bad.status, 400);
    const c2 = await newChat('What are your opening hours?');
    const r2 = await say(c2, 'Are you open on Saturday opening hours?');
    assert.ok(!r2.body.handedOff, 'second answer still AI');
    const before = aiCalls;
    const r3 = await say(c2, 'And what are the opening hours on Monday?');
    assert.strictEqual(r3.body.handedOff, true);
    assert.strictEqual(aiCalls, before);
    const c = await conversations.getConversation(dataDir, c2.id);
    assert.strictEqual(c.handoff_reason, 'reply_cap');
    await call('PUT', `/api/customer/chatbots/${bot.id}`, { as: owner, body: { replyCap: 8 } });
  });

  await test('"AI didn\'t know" flags the chat but the AI keeps answering; one alert only', async () => {
    const alertsBefore = (await alerts()).length;
    const c3 = await newChat('Do you sell refurbished laptops with warranty?');
    assert.ok(!c3.first.handedOff, 'visitor gets the normal "don\'t know" + form');
    assert.strictEqual(c3.first.offerContact, true);
    let c = await conversations.getConversation(dataDir, c3.id);
    assert.strictEqual(c.handoff_reason, 'ai_unsure');
    assert.strictEqual(c.ai_paused, false);
    assert.strictEqual((await alerts()).length, alertsBefore + 1);
    const r = await say(c3, 'What are your opening hours?');
    assert.ok(r.body.response && !r.body.handedOff, 'AI still answers what it knows');
    await say(c3, 'Do you repair phones too?');
    assert.strictEqual((await alerts()).length, alertsBefore + 1, 'no repeat alert');
    // ...but asking for a person escalates (AI now stops) and alerts again.
    await say(c3, 'Can I speak to a real person?');
    c = await conversations.getConversation(dataDir, c3.id);
    assert.strictEqual(c.handoff_reason, 'asked_for_person');
    assert.strictEqual(c.ai_paused, true);
    assert.strictEqual((await alerts()).length, alertsBefore + 2);
  });

  await test('auto-reply off: every new chat goes straight to a person', async () => {
    await call('PUT', `/api/customer/chatbots/${bot.id}`, { as: owner, body: { autoReply: false } });
    const before = aiCalls;
    const c4 = await newChat('What are your opening hours?');
    assert.strictEqual(c4.first.handedOff, true);
    assert.match(c4.first.response, /member of our team will reply/);
    assert.strictEqual(aiCalls, before);
    const c = await conversations.getConversation(dataDir, c4.id);
    assert.strictEqual(c.handoff_reason, 'auto_reply_off');
    await call('PUT', `/api/customer/chatbots/${bot.id}`, { as: owner, body: { autoReply: true } });
  });

  await test('Agent Controls pause → AI unavailable → a person takes it', async () => {
    agentControls.setAgent(dataDir, emp.id, { paused: true });
    const before = aiCalls;
    const c5 = await newChat('What are your opening hours?');
    assert.strictEqual(c5.first.handedOff, true);
    assert.strictEqual(aiCalls, before);
    const c = await conversations.getConversation(dataDir, c5.id);
    assert.strictEqual(c.handoff_reason, 'ai_unavailable');
    const d = await call('POST', `/api/customer-inbox/conversations/${chat.id}/draft`, { as: owner });
    assert.strictEqual(d.status, 429, 'drafts obey the pause too');
    agentControls.setAgent(dataDir, emp.id, { paused: false });
  });

  console.log('draft reply');
  await test('draft: grounded text without [n] markers, nothing sent to the visitor', async () => {
    await say(chat, 'What are your opening hours?');
    const before = (await conversations.listMessages(dataDir, chat.id)).length;
    const d = await call('POST', `/api/customer-inbox/conversations/${chat.id}/draft`, { as: owner });
    assert.strictEqual(d.status, 200, JSON.stringify(d.body));
    assert.strictEqual(d.body.grounded, true);
    assert.strictEqual(d.body.draft, 'We are open 9am to 6pm, Monday to Saturday.');
    assert.ok(d.body.sources.length >= 1);
    assert.strictEqual((await conversations.listMessages(dataDir, chat.id)).length, before, 'nothing stored');
  });
  await test('draft: unknown question → no draft, a hint instead', async () => {
    const c6 = await newChat('Do you deliver to Mars?');
    const d = await call('POST', `/api/customer-inbox/conversations/${c6.id}/draft`, { as: owner });
    assert.strictEqual(d.body.grounded, false);
    assert.strictEqual(d.body.draft, '');
    assert.match(d.body.hint, /write this reply yourself/);
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
