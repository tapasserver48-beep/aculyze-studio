/**
 * Customer Inbox stage E — WhatsApp broadcasts (Phase 05.2 E), against a mock Graph API.
 *   - audience: tags, opt-in only, no country code / duplicates left out, variables per contact
 *   - owner/admin only; validation in plain words
 *   - worker: throttled sending, opt-out re-checked, rate limits retried, failures kept, done
 *   - webhook: delivery ticks forward-only, replies counted, STOP / START consent keywords
 *   - scheduling and cancel; staff-recorded opt-in; merge keeps an opt-out
 *
 *   node test/broadcasts.test.js
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'broadcasts-'));
process.env.ACULYZE_DATA_DIR = dataDir;
process.env.INTEGRATIONS_ENCRYPTION_KEY = 'test-only-passphrase';
process.env.META_APP_SECRET = 'app-secret-1';

/* ---------- mock Graph API ---------- */
const sends = [];
let msgSeq = 0;
const rateLimitOnce = new Set(['15550008888']);
const GOOD = 'EAAG-good-token-0123456789';
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const body = String(req.headers['content-type'] || '').includes('json') ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : null;
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== `Bearer ${GOOD}`) return send(401, { error: { code: 190, message: 'Invalid OAuth access token' } });
    const [, id, edge] = url.pathname.split('/').filter(Boolean);
    if (req.method === 'GET' && id === '1111111111' && !edge) return send(200, { display_phone_number: '+1 555 010 0000', verified_name: 'Acme' });
    if (req.method === 'POST' && edge === 'messages') {
      if (rateLimitOnce.delete(body.to)) return send(400, { error: { code: 130429, message: 'Rate limit hit' } });
      if (body.to === '15550009999') return send(400, { error: { code: 131026, message: 'Message undeliverable' } });
      sends.push(body);
      return send(200, { messages: [{ id: `wamid.b-${++msgSeq}` }] });
    }
    if (req.method === 'GET' && edge === 'message_templates') {
      return send(200, { data: [
        { name: 'spring_sale', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Hi {{1}}, our spring sale starts {{2}}.' }] },
        { name: 'promo_image', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Sale!' }] },
      ] });
    }
    send(404, { error: { code: 100, message: 'Unknown path' } });
  });
});

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

(async () => {
  await new Promise((r) => mock.listen(0, r));
  process.env.WA_GRAPH_BASE = `http://127.0.0.1:${mock.address().port}`;

  const authStore = require('../src/auth/store');
  const store = require('../src/customerExecutive/store');
  const chatbots = require('../src/customerExecutive/chatbots');
  const conversations = require('../src/customerExecutive/conversations');
  const employees = require('../src/employees/store');
  const crm = require('../src/customerInbox/crm');
  const bStore = require('../src/broadcasts/store');
  const audience = require('../src/broadcasts/audience');
  const { consentKeyword } = require('../src/whatsapp/inbound');
  const { createWhatsAppRouter } = require('../src/whatsapp/routes');
  const { createCustomerInboxRouter } = require('../src/customerInbox/routes');
  const { createBroadcastsRouter } = require('../src/broadcasts/routes');
  const { createBroadcastWorker } = require('../src/broadcasts/worker');

  let aiCalls = 0;
  const llm = { sendMessage: async () => { aiCalls++; return { content: 'Happy to help!' }; } };

  const owner = await authStore.createUser(dataDir, { name: 'Owen Owner', email: 'owen@x.test', password: 'Password123!', role: 'manager' });
  const staff = await authStore.createUser(dataDir, { name: 'Sam Staff', email: 'sam@x.test', password: 'Password123!', role: 'employee', pages: { customer: true } });
  const users = new Map((await authStore.listUsers(dataDir)).map((u) => [u.id, u]));
  await employees.initializeEmployee(dataDir, 'AI-CUSTOMER-001');
  const ws = await store.createWorkspace(dataDir, { creatorId: owner.id, name: 'Acme' });
  await chatbots.createChatbot(dataDir, { workspaceId: ws.id, name: 'Acme help', description: 'Ask us', instructions: '', knowledgeIds: [], createdBy: owner.id });

  const app = express();
  app.use('/api/whatsapp/webhook', express.raw({ type: '*/*', limit: '2mb' }));
  app.use(express.json());
  app.use((req, _res, next) => { const u = users.get(req.get('X-Test-User')); if (u) { req.user = u; req.authUid = u.id; } next(); });
  const waRouter = createWhatsAppRouter({ dataDir, llm });
  app.use('/api/whatsapp', waRouter);
  app.use('/api/customer-inbox', createCustomerInboxRouter({ dataDir, llm }));
  app.use('/api/broadcasts', createBroadcastsRouter({ dataDir }));
  const server = app.listen(0);
  const appBase = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { as, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers['X-Test-User'] = as.id;
    const r = await fetch(appBase + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const sign = (raw) => `sha256=${crypto.createHmac('sha256', 'app-secret-1').update(raw).digest('hex')}`;
  async function hook(payload) {
    const raw = Buffer.from(JSON.stringify(payload));
    const r = await fetch(`${appBase}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign(raw) }, body: raw });
    await waRouter.idle();
    return r.status;
  }
  let inSeq = 0;
  const inbound = (from, text) => ({ entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: '1111111111' }, contacts: [{ wa_id: from, profile: { name: 'Someone' } }],
    messages: [{ from, id: `wamid.in-${++inSeq}`, type: 'text', text: { body: text } }],
  } }] }] });
  const status = (id, st) => ({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1111111111' }, statuses: [{ id, status: st }] } }] }] });
  const worker = createBroadcastWorker({ dataDir, perSec: 1000, tickMs: 1000 });

  // Number + templates.
  assert.strictEqual((await call('PUT', `/api/whatsapp/workspaces/${ws.id}/account`, { as: owner, body: { phoneNumberId: '1111111111', wabaId: '5555555555', token: GOOD } })).status, 200);
  const tpls = (await call('POST', `/api/whatsapp/workspaces/${ws.id}/templates/sync`, { as: owner })).body.templates;
  const sale = tpls.find((t) => t.name === 'spring_sale');
  const image = tpls.find((t) => t.name === 'promo_image');

  // Contacts.
  const vip = (await crm.createTag(dataDir, ws.id, { name: 'VIP' })).tag;
  const other = (await crm.createTag(dataDir, ws.id, { name: 'Wholesale' })).tag;
  const mk = async (fields, opt, tags = [vip]) => {
    const c = await crm.createContact(dataDir, ws.id, fields);
    if (opt) await crm.setWaOptIn(dataDir, c.id, opt, 'test');
    for (const t of tags) await crm.addTag(dataDir, c.id, t.id);
    return c;
  };
  const priya = await mk({ name: 'Priya Shah', phone: '+15550001111' }, 'in');
  const noName = await mk({ phone: '+15550002222' }, 'in');
  const local = await mk({ name: 'Local Lou', phone: '5550003333' }, 'in');
  const out = await mk({ name: 'Otto Out', phone: '+15550004444' }, 'out');
  const unasked = await mk({ name: 'Una Asked', phone: '+15550005555' }, null);
  const noPhone = await mk({ name: 'Nora NoPhone', email: 'nora@x.test' }, 'in');
  const dupe = await mk({ name: 'Priya again', phone: '+1 555 000 1111' }, 'in');
  const rate = await mk({ name: 'Rita Rate', phone: '+15550008888' }, 'in');
  const bad = await mk({ name: 'Bad Number', phone: '+15550009999' }, 'in');
  const whole = await mk({ name: 'Wally Wholesale', phone: '+15550006666' }, 'in', [other]);
  const late = await mk({ name: 'Late Stopper', phone: '+15550007777' }, 'in');
  void local; void out; void unasked; void noPhone; void dupe; void rate; void bad; void whole;

  console.log('audience');
  await test('consent keywords: whole message only; "cancel" is not an opt-out', () => {
    assert.strictEqual(consentKeyword('STOP'), 'out');
    assert.strictEqual(consentKeyword(' Unsubscribe! '), 'out');
    assert.strictEqual(consentKeyword('opt out'), 'out');
    assert.strictEqual(consentKeyword('start'), 'in');
    assert.strictEqual(consentKeyword('cancel'), null);
    assert.strictEqual(consentKeyword('please stop the delivery'), null);
  });
  await test('numbers need a country code; variables fall back when a contact lacks them', () => {
    assert.strictEqual(audience.waNumber('+91 98765 43210'), '919876543210');
    assert.strictEqual(audience.waNumber('9876543210'), null);
    const vm = [{ source: 'first_name', text: 'there' }, { source: 'text', text: 'Monday' }];
    assert.deepStrictEqual(audience.paramsFor({ name: 'Priya Shah' }, vm).params, ['Priya', 'Monday']);
    assert.deepStrictEqual(audience.paramsFor({}, vm).params, ['there', 'Monday']);
    assert.strictEqual(audience.paramsFor({}, [{ source: 'company', text: '' }]).missing, 1);
    assert.match(audience.cleanVarMap([{ source: 'text', text: ' ' }], 1).error, /\{\{1\}\}/);
  });
  await test('audience by tag: only opted-in, full numbers, one per number', async () => {
    const r = await call('GET', `/api/broadcasts/audience?workspaceId=${ws.id}&tagIds=${vip.id}`, { as: owner });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.counts, { matched: 10, sendable: 5, notOptedIn: 1, optedOut: 1, noPhone: 1, noCountryCode: 1, duplicate: 1, missingVars: 0 });
    const both = await call('GET', `/api/broadcasts/audience?workspaceId=${ws.id}&tagIds=${vip.id},${other.id}`, { as: owner });
    assert.strictEqual(both.body.counts.sendable, 6, 'any of the tags');
    const all = await call('GET', `/api/broadcasts/audience?workspaceId=${ws.id}`, { as: owner });
    assert.strictEqual(all.body.counts.matched, 11, 'no tags = everyone');
  });

  console.log('creating');
  await test('only the owner or an admin; staff get 403', async () => {
    assert.strictEqual((await call('GET', `/api/broadcasts?workspaceId=${ws.id}`, { as: staff })).status, 403);
    assert.strictEqual((await call('POST', '/api/broadcasts', { as: staff, body: { workspaceId: ws.id, name: 'x', templateId: sale.id } })).status, 403);
  });
  await test('validation: name, sendable template, every variable', async () => {
    const base = { workspaceId: ws.id, name: 'Spring', templateId: sale.id, tagIds: [vip.id], vars: [{ source: 'first_name', text: 'there' }, { source: 'text', text: 'Monday' }] };
    assert.match((await call('POST', '/api/broadcasts', { as: owner, body: { ...base, name: ' ' } })).body.error, /name/);
    assert.match((await call('POST', '/api/broadcasts', { as: owner, body: { ...base, templateId: image.id } })).body.error, /media header/);
    assert.match((await call('POST', '/api/broadcasts', { as: owner, body: { ...base, vars: [base.vars[0]] } })).body.error, /\{\{2\}\}/);
    assert.match((await call('POST', '/api/broadcasts', { as: owner, body: { ...base, tagIds: ['tag-nope'] } })).body.error, /tags/);
    const empty = (await crm.createTag(dataDir, ws.id, { name: 'Empty' })).tag;
    const r = await call('POST', '/api/broadcasts', { as: owner, body: { ...base, tagIds: [empty.id] } });
    assert.strictEqual(r.status, 400);
    assert.match(r.body.error, /Nobody/);
  });

  let bc;
  console.log('sending');
  await test('create → worker sends the template with each contact\'s variables', async () => {
    const r = await call('POST', '/api/broadcasts', { as: owner, body: {
      workspaceId: ws.id, name: 'Spring sale', templateId: sale.id, tagIds: [vip.id],
      vars: [{ source: 'first_name', text: 'there' }, { source: 'text', text: 'Monday' }],
    } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    bc = r.body.broadcast;
    assert.strictEqual(bc.counts.queued, 5);
    // The late stopper opts out after the broadcast was made: re-checked at send time.
    await crm.setWaOptIn(dataDir, late.id, 'out', 'test');
    await worker.tick();
    const sentTo = sends.map((s) => s.to).sort();
    assert.deepStrictEqual(sentTo, ['15550001111', '15550002222']);
    const priyaMsg = sends.find((s) => s.to === '15550001111');
    assert.strictEqual(priyaMsg.template.name, 'spring_sale');
    assert.deepStrictEqual(priyaMsg.template.components[0].parameters.map((p) => p.text), ['Priya', 'Monday']);
    assert.deepStrictEqual(sends.find((s) => s.to === '15550002222').template.components[0].parameters.map((p) => p.text), ['there', 'Monday']);
    const c = await bStore.countRecipients(dataDir, bc.id);
    assert.strictEqual(c.sent, 2);
    assert.strictEqual(c.skipped, 1, 'late opt-out skipped');
    assert.strictEqual(c.queued, 1, 'rate-limited stays queued');
    assert.strictEqual(c.failed, 1, 'undeliverable number failed');
    assert.strictEqual((await bStore.getBroadcast(dataDir, bc.id)).status, 'sending');
  });
  await test('next ticks retry the rate-limited one, then finish', async () => {
    await worker.tick();
    await worker.tick();
    const b = await call('GET', `/api/broadcasts/${bc.id}`, { as: owner });
    assert.strictEqual(b.body.broadcast.status, 'done');
    assert.strictEqual(b.body.broadcast.counts.sent, 3);
    const failed = b.body.recipients.find((x) => x.status === 'failed');
    assert.match(failed.error, /can't receive/);
    assert.strictEqual(b.body.recipients.find((x) => x.phone === '+15550001111').text, 'Hi Priya, our spring sale starts Monday.');
  });

  console.log('webhooks');
  await test('delivery ticks move the recipient forward only', async () => {
    const r = (await bStore.listRecipients(dataDir, bc.id)).find((x) => x.phone === '15550001111');
    await hook(status(r.external_id, 'delivered'));
    await hook(status(r.external_id, 'read'));
    await hook(status(r.external_id, 'delivered'));
    assert.strictEqual((await bStore.getRecipientByExternalId(dataDir, r.external_id)).status, 'read');
  });
  await test('a reply counts as replied and leaves a note for staff', async () => {
    await hook(inbound('15550001111', 'Do you have it in blue?'));
    const r = (await bStore.listRecipients(dataDir, bc.id)).find((x) => x.phone === '15550001111');
    assert.strictEqual(r.status, 'replied');
    const conv = (await conversations.listInboxConversations(dataDir, { all: true })).find((c) => c.external_user_id === '15550001111');
    assert.strictEqual(conv.contact_id, priya.id, 'chat joins the existing contact');
    const msgs = await conversations.listMessages(dataDir, conv.id, { includeNotes: true });
    assert.ok(msgs.some((m) => m.role === 'note' && /Spring sale/.test(m.content)));
  });
  await test('STOP: opted out, tagged, confirmed, no AI; START undoes it', async () => {
    const before = aiCalls;
    const sentBefore = sends.length;
    await hook(inbound('15550002222', 'STOP'));
    let c = await crm.getContact(dataDir, noName.id);
    assert.strictEqual(c.wa_opt_in, 'out');
    assert.match(c.wa_opt_in_source, /STOP/);
    assert.ok((await crm.tagsForContact(dataDir, noName.id)).some((t) => t.name === 'opted-out'));
    assert.strictEqual(aiCalls, before, 'AI stays out of it');
    assert.match(sends[sentBefore].text.body, /unsubscribed/);
    await hook(inbound('15550002222', 'start'));
    c = await crm.getContact(dataDir, noName.id);
    assert.strictEqual(c.wa_opt_in, 'in');
    assert.ok(!(await crm.tagsForContact(dataDir, noName.id)).some((t) => t.name === 'opted-out'));
    assert.strictEqual(aiCalls, before);
  });

  console.log('scheduling');
  await test('a scheduled broadcast waits; cancel stops it; finished ones can\'t be cancelled', async () => {
    const r = await call('POST', '/api/broadcasts', { as: owner, body: {
      workspaceId: ws.id, name: 'Later', templateId: sale.id, tagIds: [other.id],
      vars: [{ source: 'name', text: 'friend' }, { source: 'text', text: 'Friday' }], scheduledAt: Date.now() + 3600000,
    } });
    assert.strictEqual(r.status, 201);
    const n = sends.length;
    await worker.tick();
    assert.strictEqual(sends.length, n, 'not yet');
    assert.strictEqual((await call('POST', `/api/broadcasts/${r.body.broadcast.id}/cancel`, { as: owner })).body.broadcast.status, 'cancelled');
    assert.strictEqual((await call('POST', `/api/broadcasts/${bc.id}/cancel`, { as: owner })).status, 409);
    assert.match((await call('POST', '/api/broadcasts', { as: owner, body: {
      workspaceId: ws.id, name: 'Far', templateId: sale.id, vars: [{ source: 'text', text: 'a' }, { source: 'text', text: 'b' }], scheduledAt: Date.now() + 40 * 86400000,
    } })).body.error, /30 days/);
  });
  await test('a disconnected number fails the broadcast instead of sending', async () => {
    const r = await call('POST', '/api/broadcasts', { as: owner, body: {
      workspaceId: ws.id, name: 'Orphan', templateId: sale.id, tagIds: [other.id], vars: [{ source: 'text', text: 'a' }, { source: 'text', text: 'b' }],
    } });
    assert.strictEqual(r.status, 201);
    const acct = await require('../src/whatsapp/store').getAccountByWorkspace(dataDir, ws.id);
    await require('../src/whatsapp/store').deleteAccount(dataDir, acct.id);
    await worker.tick();
    const b = await bStore.getBroadcast(dataDir, r.body.broadcast.id);
    assert.strictEqual(b.status, 'failed');
    assert.match(b.error_text, /disconnected/);
  });

  console.log('consent records');
  await test('staff can record opt-in (with who), not without a phone', async () => {
    const r = await call('POST', `/api/customer-inbox/contacts/${unasked.id}/opt-in`, { as: owner, body: { optIn: true, source: 'agreed on a call' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.contact.waOptIn, 'in');
    assert.strictEqual(r.body.contact.waOptInSource, 'Owen Owner: agreed on a call');
    assert.strictEqual((await call('POST', `/api/customer-inbox/contacts/${noPhone.id}/opt-in`, { as: owner, body: { optIn: false } })).status, 200);
    const np = await crm.createContact(dataDir, ws.id, { name: 'Phoneless', email: 'p@x.test' });
    assert.strictEqual((await call('POST', `/api/customer-inbox/contacts/${np.id}/opt-in`, { as: owner, body: { optIn: true } })).status, 400);
  });
  await test('merging: an opt-out on either contact wins', async () => {
    const a = await mk({ name: 'Merge A', email: 'ma@x.test' }, 'in', []);
    const b = await mk({ name: 'Merge B', phone: '+15550001234' }, 'out', []);
    const r = await crm.mergeContacts(dataDir, a.id, b.id, { reassignConversations: async () => {} });
    assert.ok(!r.error, r.error);
    assert.strictEqual((await crm.getContact(dataDir, a.id)).wa_opt_in, 'out');
  });

  server.close();
  mock.close();
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
