/**
 * Customer Inbox stage C — contacts, tags, quick replies (Phase 05.2 C).
 * File backend, real HTTP:
 *   - lead form → one contact per person (email first, then phone), linked to the chat
 *   - older chats with only visitor details are linked when opened
 *   - staff add a contact to an anonymous chat; edit; duplicate email → 409 + merge
 *   - merge moves chats + tags and fills blanks (owner/admin only)
 *   - tags: create-or-reuse by name, add/remove, list filter by tag, search by tag
 *   - quick replies: owner manages, assignee can read, shortcut rules
 *   - access: another business's contacts/tags/replies stay invisible
 *
 *   node test/customer-crm.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cust-crm-'));
process.env.ACULYZE_DATA_DIR = dataDir;
process.env.CUSTOMER_BOT_PER_MIN = '200';

const authStore = require('../src/auth/store');
const store = require('../src/customerExecutive/store');
const chatbots = require('../src/customerExecutive/chatbots');
const conversations = require('../src/customerExecutive/conversations');
const crm = require('../src/customerInbox/crm');
const { createCustomerExecutiveRouter } = require('../src/customerExecutive/routes');
const { createCustomerInboxRouter } = require('../src/customerInbox/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

(async () => {
  console.log('normalising');
  await test('email + phone normalisation', () => {
    assert.strictEqual(crm.normEmail('  Dana@Acme.TEST '), 'dana@acme.test');
    assert.strictEqual(crm.normEmail('not-an-email'), '');
    assert.strictEqual(crm.normPhone('+91 98765-43210'), '+919876543210');
    assert.strictEqual(crm.normPhone('0044 20 7946 0958'), '+442079460958');
    assert.strictEqual(crm.normPhone('(020) 7946 0958'), '02079460958');
    assert.strictEqual(crm.normPhone('12'), '');
  });

  const mk = (name, role, permissions) => authStore.createUser(dataDir, { name, email: `${name.toLowerCase()}@x.test`, password: 'Password123!', role, permissions });
  const owner = await mk('Owen', 'manager');
  const mate = await mk('Priya', 'employee', { customer: true });
  const other = await mk('Olga', 'manager'); // owns a different business
  const users = new Map((await authStore.listUsers(dataDir)).map((u) => [u.id, u]));

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const u = users.get(req.get('X-Test-User')); if (u) { req.user = u; req.authUid = u.id; } next(); });
  app.use('/api/customer', createCustomerExecutiveRouter({ dataDir, llm: null }));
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

  async function publishedBot(user, name) {
    const ws = await store.createWorkspace(dataDir, { creatorId: user.id, name });
    const bot = await chatbots.createChatbot(dataDir, { workspaceId: ws.id, name: `${name} help`, description: '', instructions: '', knowledgeIds: [], createdBy: user.id });
    await chatbots.approveChatbot(dataDir, ws.id, bot.id, user.id, 'manager');
    return { ws, bot, key: (await chatbots.publishChatbot(dataDir, ws.id, bot.id)).publish_key };
  }
  const acme = await publishedBot(owner, 'Acme');
  const globex = await publishedBot(other, 'Globex');

  async function chat(key, text) {
    const r = await call('POST', `/api/customer/public/${key}/converse`, { body: { message: text } });
    return { id: r.body.conversationId, token: r.body.visitorToken };
  }
  const lead = (key, c, fields) => call('POST', `/api/customer/public/${key}/leads`, { token: c.token, body: { consent: true, consentText: 'ok', conversationId: c.id, ...fields } });
  const panel = (id, as = owner) => call('GET', `/api/customer-inbox/conversations/${id}/crm`, { as });

  console.log('contacts');
  let c1; let c2; let dana;
  await test('lead form creates a contact and links the chat', async () => {
    c1 = await chat(acme.key, 'Hello, I have a question about delivery');
    const r = await lead(acme.key, c1, { name: 'Dana Lee', email: 'Dana@Example.com' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    const conv = await conversations.getConversation(dataDir, c1.id);
    assert.ok(conv.contact_id, 'linked');
    dana = await crm.getContact(dataDir, conv.contact_id);
    assert.strictEqual(dana.email, 'dana@example.com');
    assert.strictEqual(dana.workspace_id, acme.ws.id);
  });

  await test('same person again (email, any case) → same contact; blanks filled, names kept', async () => {
    c2 = await chat(acme.key, 'Me again about my order');
    await lead(acme.key, c2, { name: 'D. Lee', email: 'DANA@example.com', phone: '+91 98765 43210' });
    const conv = await conversations.getConversation(dataDir, c2.id);
    assert.strictEqual(conv.contact_id, dana.id);
    const after = await crm.getContact(dataDir, dana.id);
    assert.strictEqual(after.phone, '+919876543210', 'phone filled in');
    assert.strictEqual(after.name, 'Dana Lee', 'existing name not overwritten');
  });

  await test('phone-only match also finds her', async () => {
    const c = await chat(acme.key, 'Calling about the invoice');
    await lead(acme.key, c, { phone: '+91-98765-43210' });
    assert.strictEqual((await conversations.getConversation(dataDir, c.id)).contact_id, dana.id);
  });

  await test('the same email in another business is a different contact', async () => {
    const g = await chat(globex.key, 'hi');
    await lead(globex.key, g, { email: 'dana@example.com' });
    const id = (await conversations.getConversation(dataDir, g.id)).contact_id;
    assert.ok(id && id !== dana.id);
  });

  await test('contact panel: contact, history of other chats, consent, workspace', async () => {
    const r = await panel(c1.id);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.contact.id, dana.id);
    assert.strictEqual(r.body.workspace.canManage, true);
    assert.ok(r.body.history.length >= 2, 'her other chats');
    assert.ok(!r.body.history.some((h) => h.id === c1.id), 'not this chat');
    assert.ok(r.body.consents.length >= 1 && r.body.consents[0].consent === true);
    const list = await call('GET', '/api/customer-inbox/conversations', { as: owner });
    const row = list.body.conversations.find((x) => x.id === c1.id);
    assert.strictEqual(row.contact.id, dana.id);
    assert.strictEqual(row.contact.name, 'Dana Lee');
  });

  await test('older chat with only visitor details is linked when opened', async () => {
    const c = await chat(acme.key, 'old style chat');
    await conversations.updateConversation(dataDir, c.id, { contact_email: 'sam@old.test', contact_name: 'Sam Old' });
    const r = await panel(c.id);
    assert.strictEqual(r.body.contact.email, 'sam@old.test');
    assert.ok((await conversations.getConversation(dataDir, c.id)).contact_id);
  });

  let anon; let kim;
  await test('staff add a contact to an anonymous chat; can\'t add twice', async () => {
    anon = await chat(acme.key, 'hi there, Kim here from Initech');
    const bad = await call('POST', `/api/customer-inbox/conversations/${anon.id}/contact`, { as: owner, body: { email: 'nope' } });
    assert.strictEqual(bad.status, 400);
    const empty = await call('POST', `/api/customer-inbox/conversations/${anon.id}/contact`, { as: owner, body: {} });
    assert.strictEqual(empty.status, 400);
    const r = await call('POST', `/api/customer-inbox/conversations/${anon.id}/contact`, { as: owner, body: { name: 'Kim', company: 'Initech', email: 'kim@initech.test' } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    kim = r.body.contact;
    assert.strictEqual(kim.company, 'Initech');
    const again = await call('POST', `/api/customer-inbox/conversations/${anon.id}/contact`, { as: owner, body: { name: 'X' } });
    assert.strictEqual(again.status, 409);
  });

  await test('edit contact; duplicate email → 409 pointing at the other contact', async () => {
    const ok = await call('PATCH', `/api/customer-inbox/contacts/${kim.id}`, { as: owner, body: { name: 'Kim Park', notes: 'Prefers email', 'workspace_id': 'hack' } });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.strictEqual(ok.body.contact.name, 'Kim Park');
    assert.strictEqual(ok.body.contact.workspaceId, acme.ws.id, 'workspace_id not changeable');
    const dup = await call('PATCH', `/api/customer-inbox/contacts/${kim.id}`, { as: owner, body: { email: 'dana@example.com' } });
    assert.strictEqual(dup.status, 409);
    assert.strictEqual(dup.body.duplicateId, dana.id);
  });

  console.log('tags');
  let vip;
  await test('add tag by name creates it once (any case) and reuses it', async () => {
    const r = await call('POST', `/api/customer-inbox/contacts/${dana.id}/tags`, { as: owner, body: { name: 'VIP' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    vip = r.body.tag;
    assert.ok(/^#[0-9a-f]{6}$/.test(vip.color));
    const r2 = await call('POST', `/api/customer-inbox/contacts/${kim.id}/tags`, { as: owner, body: { name: 'vip' } });
    assert.strictEqual(r2.body.tag.id, vip.id, 'same tag reused');
    await call('POST', `/api/customer-inbox/contacts/${kim.id}/tags`, { as: owner, body: { tagId: vip.id } });
    assert.strictEqual((await crm.tagsForContact(dataDir, kim.id)).length, 1, 'no duplicate link');
  });

  await test('filter the list by tag, and search finds tag names', async () => {
    const r = await call('GET', `/api/customer-inbox/conversations?tag=${vip.id}`, { as: owner });
    const ids = r.body.conversations.map((c) => c.id);
    assert.ok(ids.includes(c1.id) && ids.includes(anon.id));
    assert.ok(r.body.conversations.every((c) => c.contact.tags.some((t) => t.id === vip.id)));
    assert.ok(r.body.tags.some((t) => t.id === vip.id), 'tags offered for the filter');
    const s = await call('GET', '/api/customer-inbox/conversations?q=vip', { as: owner });
    assert.ok(s.body.conversations.some((c) => c.id === c1.id));
  });

  await test('remove a tag from a contact', async () => {
    const r = await call('DELETE', `/api/customer-inbox/contacts/${kim.id}/tags/${vip.id}`, { as: owner });
    assert.deepStrictEqual(r.body.tags, []);
  });

  await test('other business: cannot see Acme contacts, tags or replies; cannot use Acme tags', async () => {
    assert.strictEqual((await panel(c1.id, other)).status, 404);
    assert.strictEqual((await call('PATCH', `/api/customer-inbox/contacts/${dana.id}`, { as: other, body: { name: 'x' } })).status, 404);
    assert.strictEqual((await call('GET', `/api/customer-inbox/contacts?workspaceId=${acme.ws.id}`, { as: other })).status, 404);
    assert.strictEqual((await call('DELETE', `/api/customer-inbox/tags/${vip.id}`, { as: other })).status, 404);
    const gConv = (await call('GET', '/api/customer-inbox/conversations', { as: other })).body.conversations[0];
    const r = await call('POST', `/api/customer-inbox/contacts/${gConv.contact.id}/tags`, { as: other, body: { tagId: vip.id } });
    assert.strictEqual(r.status, 404, 'tag from another workspace');
  });

  console.log('merge');
  await test('merge: chats + tags moved, blanks filled, notes joined, duplicate gone', async () => {
    await call('POST', `/api/customer-inbox/contacts/${kim.id}/tags`, { as: owner, body: { name: 'Wholesale' } });
    // A second record for Dana created by hand (different email) — the duplicate.
    const dup = await chat(acme.key, 'Dana from my work account');
    const made = await call('POST', `/api/customer-inbox/conversations/${dup.id}/contact`, { as: owner, body: { name: 'Dana (work)', email: 'dana@work.test', company: 'Lee Corp' } });
    await call('PATCH', `/api/customer-inbox/contacts/${made.body.contact.id}`, { as: owner, body: { notes: 'Work account' } });
    await call('POST', `/api/customer-inbox/contacts/${made.body.contact.id}/tags`, { as: owner, body: { name: 'Wholesale' } });

    const search = await call('GET', `/api/customer-inbox/contacts?workspaceId=${acme.ws.id}&q=work`, { as: owner });
    assert.ok(search.body.contacts.some((c) => c.id === made.body.contact.id), 'merge picker finds it');

    const r = await call('POST', `/api/customer-inbox/contacts/${dana.id}/merge`, { as: owner, body: { otherId: made.body.contact.id } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.contact.company, 'Lee Corp', 'blank filled');
    assert.strictEqual(r.body.contact.email, 'dana@example.com', 'kept');
    assert.match(r.body.contact.notes, /Work account/);
    assert.deepStrictEqual(r.body.contact.tags.map((t) => t.name).sort(), ['VIP', 'Wholesale']);
    assert.strictEqual((await conversations.getConversation(dataDir, dup.id)).contact_id, dana.id, 'chat moved');
    assert.strictEqual(await crm.getContact(dataDir, made.body.contact.id), null, 'duplicate removed');
    const self = await call('POST', `/api/customer-inbox/contacts/${dana.id}/merge`, { as: owner, body: { otherId: dana.id } });
    assert.strictEqual(self.status, 400);
  });

  await test('assignee can tag and read, but not merge or delete tags', async () => {
    await call('PATCH', `/api/customer-inbox/conversations/${c1.id}`, { as: owner, body: { assignedTo: mate.id } });
    const p = await panel(c1.id, mate);
    assert.strictEqual(p.status, 200);
    assert.strictEqual(p.body.workspace.canManage, false);
    const t = await call('POST', `/api/customer-inbox/contacts/${dana.id}/tags`, { as: mate, body: { name: 'Follow up' } });
    assert.strictEqual(t.status, 200);
    const m = await call('POST', `/api/customer-inbox/contacts/${dana.id}/merge`, { as: mate, body: { otherId: kim.id } });
    assert.strictEqual(m.status, 403);
    const d = await call('DELETE', `/api/customer-inbox/tags/${vip.id}`, { as: mate });
    assert.strictEqual(d.status, 403);
  });

  await test('owner deletes a tag: gone from contacts too', async () => {
    const d = await call('DELETE', `/api/customer-inbox/tags/${vip.id}`, { as: owner });
    assert.strictEqual(d.status, 200);
    assert.ok(!(await crm.tagsForContact(dataDir, dana.id)).some((t) => t.id === vip.id));
  });

  console.log('quick replies');
  let qr;
  await test('owner creates quick replies; shortcut cleaned; duplicates rejected', async () => {
    const r = await call('POST', '/api/customer-inbox/quick-replies', { as: owner, body: { workspaceId: acme.ws.id, shortcut: '/Hours!', body: 'Hi {{first_name}}, we are open 9–6.' } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    qr = r.body.quickReply;
    assert.strictEqual(qr.shortcut, 'hours');
    const dup = await call('POST', '/api/customer-inbox/quick-replies', { as: owner, body: { workspaceId: acme.ws.id, shortcut: 'hours', body: 'x' } });
    assert.strictEqual(dup.status, 400);
    const noBody = await call('POST', '/api/customer-inbox/quick-replies', { as: owner, body: { workspaceId: acme.ws.id, shortcut: 'x' } });
    assert.strictEqual(noBody.status, 400);
  });

  await test('assignee reads quick replies (also in the panel) but cannot edit', async () => {
    const r = await call('GET', `/api/customer-inbox/quick-replies?workspaceId=${acme.ws.id}`, { as: mate });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.canManage, false);
    assert.ok(r.body.quickReplies.some((q) => q.id === qr.id));
    assert.ok((await panel(c1.id, mate)).body.quickReplies.some((q) => q.shortcut === 'hours'));
    const e = await call('PATCH', `/api/customer-inbox/quick-replies/${qr.id}`, { as: mate, body: { body: 'hacked' } });
    assert.strictEqual(e.status, 403);
    const o = await call('GET', `/api/customer-inbox/quick-replies?workspaceId=${acme.ws.id}`, { as: other });
    assert.strictEqual(o.status, 404);
  });

  await test('owner edits and deletes', async () => {
    const e = await call('PATCH', `/api/customer-inbox/quick-replies/${qr.id}`, { as: owner, body: { body: 'Open 9am to 6pm.' } });
    assert.strictEqual(e.body.quickReply.body, 'Open 9am to 6pm.');
    assert.strictEqual(e.body.quickReply.shortcut, 'hours', 'shortcut kept');
    const d = await call('DELETE', `/api/customer-inbox/quick-replies/${qr.id}`, { as: owner });
    assert.strictEqual(d.status, 200);
    assert.strictEqual((await crm.listQuickReplies(dataDir, acme.ws.id)).length, 0);
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
