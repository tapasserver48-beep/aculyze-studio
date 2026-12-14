/**
 * Customer Inbox stage D — WhatsApp Cloud API (Phase 05.2 D), against a mock Graph API.
 *   - webhook: signature (fail closed, rotation), verify handshake, dedupe, statuses forward-only
 *   - inbound → whatsapp chat + contact; same AI gate as the widget (answer / handoff)
 *   - staff: reply inside 24h, window closed → template only, files, media proxy
 *   - numbers: owner/admin only, token checked with Meta and never sent back
 *
 *   node test/whatsapp.test.js
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsapp-'));
process.env.ACULYZE_DATA_DIR = dataDir;
process.env.INTEGRATIONS_ENCRYPTION_KEY = 'test-only-passphrase';
process.env.META_APP_SECRET = 'app-secret-1';
process.env.WA_VERIFY_TOKEN = 'verify-me';

/* ---------- mock Graph API ---------- */
const graphLog = [];
let msgSeq = 0;
let failNextSend = false;
const GOOD = 'EAAG-good-token-0123456789';
const mock = http.createServer((req, res) => {
  let chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    const auth = req.headers.authorization;
    let body = null;
    if (String(req.headers['content-type'] || '').includes('json')) body = JSON.parse(raw.toString() || '{}');
    graphLog.push({ method: req.method, path: url.pathname, body, auth, contentType: req.headers['content-type'] });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (url.pathname === '/files/photo') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(Buffer.from('JPEGDATA')); }
    if (auth !== `Bearer ${GOOD}`) return send(401, { error: { code: 190, message: 'Invalid OAuth access token' } });
    const parts = url.pathname.split('/').filter(Boolean); // [v21.0, id, edge?]
    const [, id, edge] = parts;
    if (req.method === 'GET' && id === '1111111111' && !edge) return send(200, { display_phone_number: '+1 555 010 0000', verified_name: 'Acme', quality_rating: 'GREEN' });
    if (req.method === 'GET' && id === '9999999999' && !edge) return send(400, { error: { code: 100, message: 'Unsupported get request. Object with ID does not exist (phone)' } });
    if (req.method === 'POST' && edge === 'messages') {
      if (failNextSend) { failNextSend = false; return send(400, { error: { code: 131026, message: 'Message undeliverable' } }); }
      return send(200, { messages: [{ id: `wamid.out-${++msgSeq}` }] });
    }
    if (req.method === 'POST' && edge === 'media') return send(200, { id: '3333333333' });
    if (req.method === 'GET' && id === '2222222222') return send(200, { url: `${base}/files/photo`, mime_type: 'image/jpeg', file_size: 8 });
    if (req.method === 'GET' && edge === 'message_templates') {
      return send(200, { data: [
        { name: 'order_update', language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}, your order {{2}} is on its way.' }] },
        { name: 'promo_image', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Sale!' }] },
        { name: 'draft_one', language: 'en', status: 'PENDING', category: 'UTILITY', components: [{ type: 'BODY', text: 'Pending' }] },
      ] });
    }
    send(404, { error: { code: 100, message: 'Unknown path' } });
  });
});
let base;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

(async () => {
  await new Promise((r) => mock.listen(0, r));
  base = `http://127.0.0.1:${mock.address().port}`;
  process.env.WA_GRAPH_BASE = base;

  const authStore = require('../src/auth/store');
  const store = require('../src/customerExecutive/store');
  const chatbots = require('../src/customerExecutive/chatbots');
  const knowledge = require('../src/customerExecutive/knowledge');
  const conversations = require('../src/customerExecutive/conversations');
  const crm = require('../src/customerInbox/crm');
  const inbox = require('../src/inbox/store');
  const employees = require('../src/employees/store');
  const usage = require('../src/services/ai/usage');
  const waStore = require('../src/whatsapp/store');
  const { verifySignature } = require('../src/whatsapp/signature');
  const { parseMessage } = require('../src/whatsapp/inbound');
  const { createWhatsAppRouter } = require('../src/whatsapp/routes');
  const { createCustomerInboxRouter } = require('../src/customerInbox/routes');

  let aiCalls = 0;
  const sources = [];
  const llm = { sendMessage: async () => { aiCalls++; sources.push(usage.currentSource()); return { content: 'We are open 9am to 6pm, Monday to Saturday [1].' }; } };

  const owner = await authStore.createUser(dataDir, { name: 'Owen Owner', email: 'owen@x.test', password: 'Password123!', role: 'manager' });
  const staff = await authStore.createUser(dataDir, { name: 'Sam Staff', email: 'sam@x.test', password: 'Password123!', role: 'employee', pages: { customer: true } });
  const users = new Map((await authStore.listUsers(dataDir)).map((u) => [u.id, u]));
  const emp = (await employees.initializeEmployee(dataDir, 'AI-CUSTOMER-001')).employee;
  const ws = await store.createWorkspace(dataDir, { creatorId: owner.id, name: 'Acme' });
  const bot = await chatbots.createChatbot(dataDir, { workspaceId: ws.id, name: 'Acme help', description: 'Ask us', instructions: '', knowledgeIds: [], createdBy: owner.id });
  await knowledge.addKnowledge(dataDir, {
    workspaceId: ws.id, sourceUrl: 'https://acme.test/hours', contentType: 'webpage',
    content: { headings: ['Opening hours'], paragraphs: ['Acme opening hours: open 9am to 6pm Monday to Saturday. Closed on Sunday.'] },
  });

  const app = express();
  app.use('/api/whatsapp/webhook', express.raw({ type: '*/*', limit: '2mb' }));
  app.use(express.json({ limit: '32mb' }));
  app.use((req, _res, next) => { const u = users.get(req.get('X-Test-User')); if (u) { req.user = u; req.authUid = u.id; } next(); });
  const waRouter = createWhatsAppRouter({ dataDir, llm });
  app.use('/api/whatsapp', waRouter);
  app.use('/api/customer-inbox', createCustomerInboxRouter({ dataDir, llm }));
  const server = app.listen(0);
  const appBase = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { as, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers['X-Test-User'] = as.id;
    const r = await fetch(appBase + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = {};
    try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: r.status, body: json, headers: r.headers };
  };
  const sign = (raw, secret = 'app-secret-1') => `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
  async function hook(payload, { secret, signature } = {}) {
    const raw = Buffer.from(JSON.stringify(payload));
    const r = await fetch(`${appBase}/api/whatsapp/webhook`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature || sign(raw, secret) }, body: raw,
    });
    await waRouter.idle();
    return r.status;
  }
  let wamidSeq = 0;
  const inboundPayload = (from, msg, { name = 'Priya Shah', phoneId = '1111111111' } = {}) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { phone_number_id: phoneId, display_phone_number: '15550100000' },
      contacts: [{ wa_id: from, profile: { name } }],
      messages: [{ from, id: msg.id || `wamid.in-${++wamidSeq}`, timestamp: String(Math.floor(Date.now() / 1000)), ...msg }],
    } }] }],
  });
  const statusPayload = (id, status, errors) => ({
    entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1111111111' }, statuses: [{ id, status, recipient_id: '447700900123', ...(errors ? { errors } : {}) }] } }] }],
  });
  const sentTo = (to) => graphLog.filter((g) => g.path.endsWith('/messages') && g.body && g.body.to === to);
  const PRIYA = '447700900123';

  console.log('signature + handshake');
  await test('HMAC: right secret yes; wrong, missing, malformed no; rotation; fails closed', () => {
    const raw = Buffer.from('{"a":1}');
    assert.ok(verifySignature(raw, sign(raw)));
    assert.ok(!verifySignature(raw, sign(raw, 'other')));
    assert.ok(!verifySignature(raw, ''));
    assert.ok(!verifySignature(raw, 'sha256=xyz'));
    assert.ok(!verifySignature(Buffer.from('{"a":2}'), sign(raw)), 'body changed');
    assert.ok(verifySignature(raw, sign(raw, 'old'), ['new', 'old']), 'rotation');
    assert.ok(!verifySignature(raw, sign(raw), []), 'no secret → refuse');
  });
  await test('GET verify handshake echoes the challenge only with the right token', async () => {
    const ok = await fetch(`${appBase}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345`);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(await ok.text(), '12345');
    const bad = await fetch(`${appBase}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=12345`);
    assert.strictEqual(bad.status, 403);
  });
  await test('POST with a bad signature → 401; without META_APP_SECRET → 503', async () => {
    assert.strictEqual(await hook(inboundPayload(PRIYA, { type: 'text', text: { body: 'hi' } }), { signature: 'sha256=' + '0'.repeat(64) }), 401);
    const saved = process.env.META_APP_SECRET;
    delete process.env.META_APP_SECRET;
    assert.strictEqual(await hook(inboundPayload(PRIYA, { type: 'text', text: { body: 'hi' } })), 503);
    process.env.META_APP_SECRET = saved;
  });

  console.log('connecting a number');
  await test('only the workspace owner/admin may connect; bad token or id is refused with plain words', async () => {
    const r1 = await call('PUT', `/api/whatsapp/workspaces/${ws.id}/account`, { as: staff, body: { phoneNumberId: '1111111111', token: GOOD } });
    assert.strictEqual(r1.status, 403);
    const r2 = await call('PUT', `/api/whatsapp/workspaces/${ws.id}/account`, { as: owner, body: { phoneNumberId: '1111111111', token: 'EAAG-wrong-token-000000000' } });
    assert.strictEqual(r2.status, 400);
    assert.match(r2.body.error, /access token/);
    const r3 = await call('PUT', `/api/whatsapp/workspaces/${ws.id}/account`, { as: owner, body: { phoneNumberId: 'abc', token: GOOD } });
    assert.strictEqual(r3.status, 400);
    assert.strictEqual(await waStore.getAccountByWorkspace(dataDir, ws.id), null);
  });
  await test('connect: checked with Meta, token encrypted and never returned', async () => {
    const r = await call('PUT', `/api/whatsapp/workspaces/${ws.id}/account`, { as: owner, body: { phoneNumberId: '1111111111', wabaId: '5555555555', token: GOOD } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.account.displayPhone, '+1 555 010 0000');
    assert.strictEqual(r.body.account.chatbotId, bot.id);
    assert.ok(!JSON.stringify(r.body).includes(GOOD));
    const file = fs.readFileSync(path.join(dataDir, 'data', 'customer', 'wa_accounts.json'), 'utf8');
    assert.ok(!file.includes(GOOD), 'token not stored in plain text');
    const setup = await call('GET', '/api/whatsapp/setup', { as: owner });
    assert.ok(!JSON.stringify(setup.body).includes(GOOD));
    assert.strictEqual(setup.body.appSecretSet, true);
    assert.match(setup.body.webhookUrl, /\/api\/whatsapp\/webhook$/);
    // Updating without a new token keeps the saved one.
    const again = await call('PUT', `/api/whatsapp/workspaces/${ws.id}/account`, { as: owner, body: { phoneNumberId: '1111111111', wabaId: '5555555555' } });
    assert.strictEqual(again.status, 200);
    const test2 = await call('POST', `/api/whatsapp/workspaces/${ws.id}/account/test`, { as: owner });
    assert.strictEqual(test2.body.ok, true);
  });
  await test('the same number cannot be connected to a second workspace', async () => {
    const ws2 = await store.createWorkspace(dataDir, { creatorId: owner.id, name: 'Other' });
    await chatbots.createChatbot(dataDir, { workspaceId: ws2.id, name: 'Other bot', description: '', instructions: '', knowledgeIds: [], createdBy: owner.id });
    const r = await call('PUT', `/api/whatsapp/workspaces/${ws2.id}/account`, { as: owner, body: { phoneNumberId: '1111111111', token: GOOD } });
    assert.strictEqual(r.status, 409);
  });

  console.log('inbound');
  let convId;
  await test('a text → WhatsApp chat + contact; the AI answers through Meta without [n] markers', async () => {
    const before = graphLog.length;
    assert.strictEqual(await hook(inboundPayload(PRIYA, { type: 'text', text: { body: 'What are your opening hours?' } })), 200);
    const conv = await conversations.findWhatsAppConversation(dataDir, (await waStore.getAccountByWorkspace(dataDir, ws.id)).id, PRIYA);
    assert.ok(conv, 'conversation created');
    convId = conv.id;
    assert.strictEqual(conv.channel, 'whatsapp');
    assert.strictEqual(conv.contact_name, 'Priya Shah');
    assert.strictEqual(conv.contact_phone, '+447700900123');
    const contact = await crm.getContact(dataDir, conv.contact_id);
    assert.strictEqual(contact.phone, '+447700900123');
    const out = graphLog.slice(before).filter((g) => g.path.endsWith('/messages'));
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].body.to, PRIYA);
    assert.strictEqual(out[0].body.text.body, 'We are open 9am to 6pm, Monday to Saturday.');
    const msgs = await conversations.listMessages(dataDir, conv.id);
    const ai = msgs.find((m) => m.role === 'assistant');
    assert.strictEqual(ai.status, 'sent');
    assert.match(ai.external_id, /^wamid\.out-/);
    assert.strictEqual(sources[sources.length - 1], 'emp:AI-CUSTOMER-001');
  });
  await test('Meta retries the same wamid → stored once, no second AI reply', async () => {
    const calls = aiCalls;
    const p = inboundPayload(PRIYA, { id: 'wamid.dupe', type: 'text', text: { body: 'And on Sunday?' } });
    await hook(p);
    await hook(p);
    const msgs = await conversations.listMessages(dataDir, convId);
    assert.strictEqual(msgs.filter((m) => m.external_id === 'wamid.dupe').length, 1);
    assert.strictEqual(aiCalls, calls + 1);
  });
  await test('delivery ticks only move forward; failed never replaces delivered/read', async () => {
    const ai = (await conversations.listMessages(dataDir, convId)).find((m) => m.role === 'assistant');
    await hook(statusPayload(ai.external_id, 'delivered'));
    await hook(statusPayload(ai.external_id, 'read'));
    await hook(statusPayload(ai.external_id, 'delivered'));
    await hook(statusPayload(ai.external_id, 'failed', [{ code: 131026, title: 'Undeliverable' }]));
    assert.strictEqual((await conversations.getMessageByExternalId(dataDir, ai.external_id)).status, 'read');
  });
  await test('"talk to a person" → handed off through the shared gate; WhatsApp alert; no "share your email"', async () => {
    const calls = aiCalls;
    const before = graphLog.length;
    await hook(inboundPayload(PRIYA, { type: 'text', text: { body: 'Can I talk to a real person please?' } }));
    assert.strictEqual(aiCalls, calls);
    const conv = await conversations.getConversation(dataDir, convId);
    assert.strictEqual(conv.ai_paused, true);
    assert.strictEqual(conv.handoff_reason, 'asked_for_person');
    const out = graphLog.slice(before).find((g) => g.path.endsWith('/messages'));
    assert.match(out.body.text.body, /passed your chat to our team/);
    assert.ok(!/email/.test(out.body.text.body), 'phone is known: no contact request');
    const alerts = ((await inbox.listMessages(dataDir, `usr-${owner.id}`, emp.id, 0)).messages || []).filter((m) => m.from === emp.id);
    assert.match(alerts[alerts.length - 1].body, /A WhatsApp customer needs a person/);
    // Paused: the next message gets no reply at all.
    const b2 = graphLog.length;
    await hook(inboundPayload(PRIYA, { type: 'text', text: { body: 'hello?' } }));
    assert.strictEqual(graphLog.slice(b2).filter((g) => g.path.endsWith('/messages')).length, 0);
  });
  await test('photos are stored as media (AI stays quiet); other types become readable placeholders', async () => {
    await hook(inboundPayload(PRIYA, { type: 'image', image: { id: '2222222222', mime_type: 'image/jpeg', caption: 'the broken part' } }));
    const msgs = await conversations.listMessages(dataDir, convId);
    const img = msgs[msgs.length - 1];
    assert.strictEqual(img.kind, 'image');
    assert.strictEqual(img.content, 'the broken part');
    assert.strictEqual(img.media.id, '2222222222');
    assert.strictEqual(parseMessage({ type: 'reaction', reaction: { emoji: '👍' } }), null);
    assert.match(parseMessage({ type: 'location', location: { latitude: 51.5, longitude: -0.1, name: 'Shop' } }).content, /📍 Shop/);
    assert.strictEqual(parseMessage({ type: 'contacts' }).kind, 'unsupported');
  });
  await test('a number that is not connected here is ignored', async () => {
    const n = (await conversations.listInboxConversations(dataDir, { all: true })).length;
    await hook(inboundPayload('447700900555', { type: 'text', text: { body: 'hi' } }, { phoneId: '8888888888' }));
    assert.strictEqual((await conversations.listInboxConversations(dataDir, { all: true })).length, n);
  });

  console.log('staff');
  await test('staff reply inside 24h goes out through Meta and shows ticks', async () => {
    const before = sentTo(PRIYA).length;
    const r = await call('POST', `/api/customer-inbox/conversations/${convId}/messages`, { as: owner, body: { body: 'Hi Priya, Owen here.' } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.message.status, 'sent');
    assert.strictEqual(sentTo(PRIYA).length, before + 1);
    const list = await call('GET', `/api/customer-inbox/conversations/${convId}/messages`, { as: owner });
    assert.ok(list.body.conversation.windowEndsAt > Date.now());
    assert.strictEqual(list.body.conversation.channel, 'whatsapp');
  });
  await test('Meta refusing a reply → error shown, nothing saved; notes never go to WhatsApp', async () => {
    const n = (await conversations.listMessages(dataDir, convId, { includeNotes: true })).length;
    failNextSend = true;
    const r = await call('POST', `/api/customer-inbox/conversations/${convId}/messages`, { as: owner, body: { body: 'This will fail' } });
    assert.strictEqual(r.status, 400);
    assert.match(r.body.error, /can't receive WhatsApp/);
    assert.strictEqual((await conversations.listMessages(dataDir, convId, { includeNotes: true })).length, n);
    const before = sentTo(PRIYA).length;
    const note = await call('POST', `/api/customer-inbox/conversations/${convId}/messages`, { as: owner, body: { body: 'internal', note: true } });
    assert.strictEqual(note.status, 201);
    assert.strictEqual(sentTo(PRIYA).length, before);
  });
  await test('files: a PNG is uploaded then sent; unsupported types are refused', async () => {
    const r = await call('POST', `/api/customer-inbox/conversations/${convId}/attachment`, { as: owner, body: {
      name: 'map.png', mime: 'image/png', data: Buffer.from('PNGDATA').toString('base64'), caption: 'Here is the map',
    } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.message.kind, 'image');
    const out = sentTo(PRIYA).pop();
    assert.deepStrictEqual(out.body.image, { id: '3333333333', caption: 'Here is the map' });
    assert.ok(graphLog.some((g) => g.path.endsWith('/media') && /multipart/.test(g.contentType)));
    const bad = await call('POST', `/api/customer-inbox/conversations/${convId}/attachment`, { as: owner, body: { name: 'x.exe', mime: 'application/x-msdownload', data: 'AAAA' } });
    assert.strictEqual(bad.status, 400);
  });
  await test('media proxy: customer photo streams for allowed staff only, as an inline image', async () => {
    const img = (await conversations.listMessages(dataDir, convId)).find((m) => m.kind === 'image' && m.role === 'user');
    const r = await fetch(`${appBase}/api/customer-inbox/messages/${img.id}/media`, { headers: { 'X-Test-User': owner.id } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'image/jpeg');
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(Buffer.from(await r.arrayBuffer()).toString(), 'JPEGDATA');
    const other = await authStore.createUser(dataDir, { name: 'Olly', email: 'olly@x.test', password: 'Password123!', role: 'manager' });
    users.set(other.id, other);
    const denied = await fetch(`${appBase}/api/customer-inbox/messages/${img.id}/media`, { headers: { 'X-Test-User': other.id } });
    assert.strictEqual(denied.status, 404);
  });

  console.log('24-hour window + templates');
  await test('templates: sync is owner-only; only approved text templates are sendable', async () => {
    assert.strictEqual((await call('POST', `/api/whatsapp/workspaces/${ws.id}/templates/sync`, { as: staff })).status, 403);
    const r = await call('POST', `/api/whatsapp/workspaces/${ws.id}/templates/sync`, { as: owner });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const by = Object.fromEntries(r.body.templates.map((t) => [t.name, t]));
    assert.strictEqual(by.order_update.sendable, true);
    assert.strictEqual(by.order_update.variables, 2);
    assert.strictEqual(by.promo_image.sendable, false, 'media header');
    assert.strictEqual(by.draft_one.sendable, false, 'not approved');
  });
  await test('after 24h: free text refused (window_closed), expiring filter, template sent with variables', async () => {
    // Customer wrote 23h ago → expiring; then 25h ago → closed.
    await conversations.updateConversation(dataDir, convId, { last_inbound_at: Date.now() - 23 * 3600e3, last_reply_at: Date.now() - 24 * 3600e3 });
    const exp = await call('GET', '/api/customer-inbox/conversations?filter=expiring', { as: owner });
    assert.ok(exp.body.conversations.some((c) => c.id === convId), 'listed as expiring');
    await conversations.updateConversation(dataDir, convId, { last_inbound_at: Date.now() - 25 * 3600e3 });
    const r = await call('POST', `/api/customer-inbox/conversations/${convId}/messages`, { as: owner, body: { body: 'Still there?' } });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.code, 'window_closed');
    const list = await call('GET', `/api/customer-inbox/conversations/${convId}/templates`, { as: owner });
    const tpl = list.body.templates.find((t) => t.name === 'order_update');
    assert.ok(tpl && list.body.templates.every((t) => t.sendable));
    const missing = await call('POST', `/api/customer-inbox/conversations/${convId}/template`, { as: owner, body: { templateId: tpl.id, params: ['Priya'] } });
    assert.strictEqual(missing.status, 400);
    const ok = await call('POST', `/api/customer-inbox/conversations/${convId}/template`, { as: owner, body: { templateId: tpl.id, params: ['Priya', 'A-1001'] } });
    assert.strictEqual(ok.status, 201, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.message.content, 'Hi Priya, your order A-1001 is on its way.');
    const out = sentTo(PRIYA).pop();
    assert.strictEqual(out.body.template.name, 'order_update');
    assert.deepStrictEqual(out.body.template.components[0].parameters.map((p) => p.text), ['Priya', 'A-1001']);
  });
  await test('a closed chat stays closed: the next message starts a fresh chat for the same contact', async () => {
    const old = await conversations.getConversation(dataDir, convId);
    await conversations.updateConversation(dataDir, convId, { status: 'closed' });
    await hook(inboundPayload(PRIYA, { type: 'text', text: { body: 'Back again, what are your hours?' } }));
    const fresh = await conversations.findWhatsAppConversation(dataDir, old.wa_account_id, PRIYA);
    assert.notStrictEqual(fresh.id, convId);
    assert.strictEqual(fresh.contact_id, old.contact_id);
    assert.ok(!fresh.ai_paused, 'AI answers the new chat');
    assert.strictEqual((await conversations.getConversation(dataDir, convId)).status, 'closed');
  });
  await test('disconnecting keeps the chats; replying then says the number is gone', async () => {
    assert.strictEqual((await call('DELETE', `/api/whatsapp/workspaces/${ws.id}/account`, { as: owner })).status, 200);
    const fresh = (await conversations.listInboxConversations(dataDir, { all: true })).find((c) => c.channel === 'whatsapp' && c.status !== 'closed');
    const r = await call('POST', `/api/customer-inbox/conversations/${fresh.id}/messages`, { as: owner, body: { body: 'hi' } });
    assert.strictEqual(r.status, 409);
    assert.match(r.body.error, /no longer connected/);
  });

  server.close();
  mock.close();
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
