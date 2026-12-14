/**
 * Customer Inbox (Phase 05.2 A) — website chats as a staff queue.
 * File backend, real HTTP through both routers:
 *   - visitor token: issued on the first message, required to continue/poll
 *   - a staff reply pauses the AI, reaches the widget poll, assigns the chat
 *   - notes never reach the visitor or the AI history
 *   - access: owner / admin / assignee only; filters + counts; status reopen
 *
 *   node test/customer-inbox.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cust-inbox-'));
process.env.ACULYZE_DATA_DIR = dataDir;

const authStore = require('../src/auth/store');
const store = require('../src/customerExecutive/store');
const chatbots = require('../src/customerExecutive/chatbots');
const conversations = require('../src/customerExecutive/conversations');
const { createCustomerExecutiveRouter } = require('../src/customerExecutive/routes');
const { createCustomerInboxRouter, isWaiting } = require('../src/customerInbox/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

let aiCalls = 0;
let lastAiMessages = null;
const llm = {
  sendMessage: async (req) => { aiCalls++; lastAiMessages = req.messages; return { content: 'We open at 9am [1].' }; },
  streamMessage: async (req) => { aiCalls++; lastAiMessages = req.messages; return { content: 'We open at 9am [1].' }; },
};

(async () => {
  // People: the workspace owner, an admin, a teammate, and someone denied the page.
  const mk = (name, role, permissions) => authStore.createUser(dataDir, {
    name, email: `${name.split(" ")[0].toLowerCase()}@x.test`, password: 'Password123!', role, permissions,
  });
  // Employees don't get the Customer page by default; an admin grants it.
  const owner = await mk('Owen', 'manager');
  const admin = await mk('Ada', 'admin');
  const mate = await mk('Priya Shah', 'employee', { customer: true });
  const blocked = await mk('Bo', 'employee');
  const users = new Map((await authStore.listUsers(dataDir)).map((u) => [u.id, u]));
  for (const u of [owner, admin, mate, blocked]) assert.ok(users.get(u.id), 'user listed');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const u = users.get(req.get('X-Test-User'));
    if (u) { req.user = u; req.authUid = u.id; }
    next();
  });
  app.use('/api/customer', createCustomerExecutiveRouter({ dataDir, llm }));
  app.use('/api/customer-inbox', createCustomerInboxRouter({ dataDir }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { as, body, token } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers['X-Test-User'] = as.id;
    if (token) headers['X-Visitor-Token'] = token;
    const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  // A published chatbot in the owner's workspace.
  const ws = await store.createWorkspace(dataDir, { creatorId: owner.id, name: 'Acme' });
  const bot = await chatbots.createChatbot(dataDir, { workspaceId: ws.id, name: 'Acme help', description: 'Ask us', instructions: '', knowledgeIds: [], createdBy: owner.id });
  await chatbots.approveChatbot(dataDir, ws.id, bot.id, owner.id, 'employee');
  const pub = await chatbots.publishChatbot(dataDir, ws.id, bot.id);
  // Knowledge, so questions about opening hours really reach the model.
  await require('../src/customerExecutive/knowledge').addKnowledge(dataDir, {
    workspaceId: ws.id, sourceUrl: 'https://acme.test/hours',
    content: { headings: ['Opening hours'], paragraphs: ['Acme opening hours: we open at 9am Monday to Saturday. Sunday opening hours are 10am to 4pm.'] },
    contentType: 'webpage',
  });
  const key = pub.publish_key;
  assert.ok(key, 'chatbot published');

  let convId;
  let token;

  console.log('visitor side');
  await test('first message starts a conversation and issues a visitor token', async () => {
    const r = await call('POST', `/api/customer/public/${key}/converse`, { body: { message: 'What are your opening hours?' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.conversationId && /^conv-[0-9a-f]{32}$/.test(r.body.conversationId), 'long, unguessable id');
    assert.ok(r.body.visitorToken && r.body.visitorToken.length >= 30);
    assert.ok(r.body.response, 'AI answered');
    assert.ok(aiCalls >= 1, 'the model was really called');
    convId = r.body.conversationId;
    token = r.body.visitorToken;
  });

  await test('continuing without the token starts a NEW conversation (no hijack)', async () => {
    const r = await call('POST', `/api/customer/public/${key}/converse`, { body: { message: 'hi', conversationId: convId } });
    assert.notStrictEqual(r.body.conversationId, convId);
    assert.ok(r.body.visitorToken, 'fresh token for the fresh chat');
  });

  await test('continuing with the token keeps the conversation and sends history to the AI', async () => {
    const r = await call('POST', `/api/customer/public/${key}/converse`, { token, body: { message: 'And on Sunday?', conversationId: convId } });
    assert.strictEqual(r.body.conversationId, convId);
    assert.strictEqual(r.body.visitorToken, undefined, 'no new token for an existing chat');
  });

  await test('polling needs the token', async () => {
    const bad = await call('GET', `/api/customer/public/${key}/conversations/${convId}/messages?since=0`);
    assert.strictEqual(bad.status, 404);
    const wrong = await call('GET', `/api/customer/public/${key}/conversations/${convId}/messages?since=0`, { token: 'nope' });
    assert.strictEqual(wrong.status, 404);
    const ok = await call('GET', `/api/customer/public/${key}/conversations/${convId}/messages?since=0`, { token });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(ok.body.messages, [], 'no staff replies yet');
    assert.strictEqual(ok.body.humanHandling, false);
  });

  console.log('staff side');
  await test('owner sees the chat with unread count, waiting=false after AI answered', async () => {
    const r = await call('GET', '/api/customer-inbox/conversations', { as: owner });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const c = r.body.conversations.find((x) => x.id === convId);
    assert.ok(c, 'listed');
    assert.strictEqual(c.unread, 2);
    assert.strictEqual(c.status, 'open');
    assert.strictEqual(c.waiting, false, 'the AI replied last');
    assert.strictEqual(c.chatbotName, 'Acme help');
    assert.ok(r.body.counts.all >= 2 && r.body.counts.unassigned >= 2);
  });

  await test('teammate (not owner, not assigned) cannot see or open it; denied page is 403', async () => {
    const r = await call('GET', '/api/customer-inbox/conversations', { as: mate });
    assert.ok(!r.body.conversations.some((x) => x.id === convId));
    const m = await call('GET', `/api/customer-inbox/conversations/${convId}/messages`, { as: mate });
    assert.strictEqual(m.status, 404);
    const d = await call('GET', '/api/customer-inbox/conversations', { as: blocked });
    assert.strictEqual(d.status, 403);
    const anon = await call('GET', '/api/customer-inbox/conversations');
    assert.strictEqual(anon.status, 401);
  });

  await test('admin sees every chat', async () => {
    const r = await call('GET', '/api/customer-inbox/conversations', { as: admin });
    assert.ok(r.body.conversations.some((x) => x.id === convId));
  });

  await test('internal note stays internal', async () => {
    const r = await call('POST', `/api/customer-inbox/conversations/${convId}/messages`, { as: owner, body: { body: 'VIP — be nice', note: true } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.body.message.role, 'note');
    const poll = await call('GET', `/api/customer/public/${key}/conversations/${convId}/messages?since=0`, { token });
    assert.deepStrictEqual(poll.body.messages, []);
    const history = conversations.toAiHistory(await conversations.listMessages(dataDir, convId));
    assert.ok(!history.some((h) => /VIP/.test(h.content)), 'note not in AI history');
    const conv = await conversations.getConversation(dataDir, convId);
    assert.ok(!conv.ai_paused, 'a note does not pause the AI');
  });

  let replyAt;
  await test('staff reply pauses AI, assigns to replier, reaches the widget poll', async () => {
    const r = await call('POST', `/api/customer-inbox/conversations/${convId}/messages`, { as: owner, body: { body: 'Hi! Sundays 10–4.' } });
    assert.strictEqual(r.status, 201);
    replyAt = r.body.message.at;
    const conv = await conversations.getConversation(dataDir, convId);
    assert.strictEqual(conv.ai_paused, true);
    assert.strictEqual(conv.assigned_to, owner.id);
    assert.strictEqual(conv.unread_count, 0);
    const poll = await call('GET', `/api/customer/public/${key}/conversations/${convId}/messages?since=0`, { token });
    assert.strictEqual(poll.body.messages.length, 1);
    assert.strictEqual(poll.body.messages[0].content, 'Hi! Sundays 10–4.');
    assert.strictEqual(poll.body.messages[0].name, 'Owen', 'first name only');
    assert.strictEqual(poll.body.humanHandling, true);
    const later = await call('GET', `/api/customer/public/${key}/conversations/${convId}/messages?since=${replyAt}`, { token });
    assert.deepStrictEqual(later.body.messages, [], 'since works');
  });

  await test('while paused, the visitor message waits for a human (no AI call)', async () => {
    const before = aiCalls;
    const r = await call('POST', `/api/customer/public/${key}/converse`, { token, body: { message: 'What are your opening hours on Sunday?', conversationId: convId } });
    assert.strictEqual(r.body.response, null);
    assert.strictEqual(r.body.handedOff, true);
    assert.strictEqual(aiCalls, before, 'AI not called');
    const list = await call('GET', '/api/customer-inbox/conversations?filter=waiting', { as: owner });
    assert.ok(list.body.conversations.some((x) => x.id === convId), 'now waiting on us');
    const mine = await call('GET', '/api/customer-inbox/conversations?filter=mine', { as: owner });
    assert.ok(mine.body.conversations.some((x) => x.id === convId));
  });

  await test('assign to teammate: they can now see it; system note left', async () => {
    const r = await call('PATCH', `/api/customer-inbox/conversations/${convId}`, { as: owner, body: { assignedTo: mate.id } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const list = await call('GET', '/api/customer-inbox/conversations', { as: mate });
    assert.ok(list.body.conversations.some((x) => x.id === convId), 'assignee sees it');
    const msgs = await call('GET', `/api/customer-inbox/conversations/${convId}/messages`, { as: mate });
    assert.ok(msgs.body.messages.some((m) => m.role === 'note' && /assigned this to Priya Shah/.test(m.content)));
    const bad = await call('PATCH', `/api/customer-inbox/conversations/${convId}`, { as: owner, body: { assignedTo: blocked.id } });
    assert.strictEqual(bad.status, 400, 'cannot assign someone without the page');
  });

  await test('bad status and injected keys are rejected/ignored', async () => {
    const bad = await call('PATCH', `/api/customer-inbox/conversations/${convId}`, { as: owner, body: { status: 'deleted' } });
    assert.strictEqual(bad.status, 400);
    const upd = await conversations.updateConversation(dataDir, convId, { 'status = 1; --': 'x', chatbot_id: 'other' });
    assert.notStrictEqual(upd.chatbot_id, 'other', 'chatbot_id is not updatable');
  });

  await test('resume AI: visitor gets AI answers again', async () => {
    await call('PATCH', `/api/customer-inbox/conversations/${convId}`, { as: owner, body: { aiPaused: false } });
    const before = aiCalls;
    const r = await call('POST', `/api/customer/public/${key}/converse`, { token, body: { message: 'What are your opening hours on Saturday?', conversationId: convId } });
    assert.ok(r.body.response, 'AI replied');
    assert.strictEqual(aiCalls, before + 1);
    const sent = JSON.stringify(lastAiMessages);
    assert.ok(sent.includes('Sundays 10'), 'staff reply is in AI history');
    assert.ok(!sent.includes('VIP'), 'note never reaches the AI');
  });

  await test('closed chat reopens when the customer writes again', async () => {
    await call('PATCH', `/api/customer-inbox/conversations/${convId}`, { as: owner, body: { status: 'closed' } });
    let c = await conversations.getConversation(dataDir, convId);
    assert.strictEqual(c.status, 'closed');
    await call('POST', `/api/customer/public/${key}/converse`, { token, body: { message: 'Back again', conversationId: convId } });
    c = await conversations.getConversation(dataDir, convId);
    assert.strictEqual(c.status, 'open');
  });

  await test('lead form fills the contact on the chat (token required)', async () => {
    const r = await call('POST', `/api/customer/public/${key}/leads`, { token, body: { name: 'Dana Lee', email: 'dana@acme.test', consent: true, consentText: 'ok', conversationId: convId } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    const list = await call('GET', '/api/customer-inbox/conversations?q=dana', { as: owner });
    const c = list.body.conversations.find((x) => x.id === convId);
    assert.ok(c && c.contact.email === 'dana@acme.test' && c.contact.name === 'Dana Lee');
  });

  await test('read clears unread; unread endpoint sums open chats', async () => {
    await call('POST', `/api/customer-inbox/conversations/${convId}/read`, { as: owner });
    const c = await conversations.getConversation(dataDir, convId);
    assert.strictEqual(c.unread_count, 0);
    const u = await call('GET', '/api/customer-inbox/unread', { as: owner });
    assert.strictEqual(typeof u.body.unread, 'number');
  });

  await test('isWaiting: customer last → waiting; closed → never', () => {
    assert.strictEqual(isWaiting({ status: 'open', last_inbound_at: 5, last_reply_at: 3 }), true);
    assert.strictEqual(isWaiting({ status: 'open', last_inbound_at: 5, last_reply_at: 9 }), false);
    assert.strictEqual(isWaiting({ status: 'closed', last_inbound_at: 5 }), false);
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
