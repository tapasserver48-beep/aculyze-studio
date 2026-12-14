/**
 * Customer Inbox stage F — deals pipeline (Phase 05.2 F), file backend through the HTTP API.
 *   - default "Sales" pipeline created once; stages edited (rename, add, reorder, kinds)
 *   - deals: validation, links to contact/chat checked, value in cents, default currency
 *   - drag and drop: move between stages and reorder; won/lost sets closed_at
 *   - who: owner manages pipelines; assigned staff use deals only in their business; outsiders 404
 *   - contact panel lists the chat's deals; merging contacts moves deals
 *
 *   node test/deals.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deals-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

(async () => {
  const authStore = require('../src/auth/store');
  const store = require('../src/customerExecutive/store');
  const chatbots = require('../src/customerExecutive/chatbots');
  const conversations = require('../src/customerExecutive/conversations');
  const crm = require('../src/customerInbox/crm');
  const dStore = require('../src/deals/store');
  const { createCustomerInboxRouter } = require('../src/customerInbox/routes');
  const { createDealsRouter } = require('../src/deals/routes');

  const owner = await authStore.createUser(dataDir, { name: 'Owen Owner', email: 'owen@x.test', password: 'Password123!', role: 'manager' });
  const staff = await authStore.createUser(dataDir, { name: 'Sam Staff', email: 'sam@x.test', password: 'Password123!', role: 'employee', permissions: { customer: true } });
  const outsider = await authStore.createUser(dataDir, { name: 'Olly Out', email: 'olly@x.test', password: 'Password123!', role: 'employee', permissions: { customer: true } });
  const users = new Map((await authStore.listUsers(dataDir)).map((u) => [u.id, u]));
  const ws = await store.createWorkspace(dataDir, { creatorId: owner.id, name: 'Acme' });
  const ws2 = await store.createWorkspace(dataDir, { creatorId: outsider.id, name: 'Other Co' });
  const bot = await chatbots.createChatbot(dataDir, { workspaceId: ws.id, name: 'Acme help', description: 'Ask us', instructions: '', knowledgeIds: [], createdBy: owner.id });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const u = users.get(req.get('X-Test-User')); if (u) { req.user = u; req.authUid = u.id; } next(); });
  app.use('/api/customer-inbox', createCustomerInboxRouter({ dataDir }));
  app.use('/api/deals', createDealsRouter({ dataDir }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { as, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers['X-Test-User'] = as.id;
    const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  const priya = await crm.createContact(dataDir, ws.id, { name: 'Priya Shah', email: 'priya@x.test' });
  const dupe = await crm.createContact(dataDir, ws.id, { name: 'P. Shah', phone: '+15550001111' });
  const foreign = await crm.createContact(dataDir, ws2.id, { name: 'Not ours' });
  const conv = await conversations.createConversation(dataDir, { chatbotId: bot.id, publishKey: 'k', visitorId: 'v1', contactName: 'Priya' });
  await conversations.updateConversation(dataDir, conv.id, { contact_id: priya.id, assigned_to: staff.id });
  const conv2 = await conversations.createConversation(dataDir, { chatbotId: bot.id, publishKey: 'k', visitorId: 'v2' });

  let pipe;
  console.log('pipelines');
  await test('first visit creates one "Sales" pipeline with open/won/lost stages', async () => {
    const [a, b] = await Promise.all([
      call('GET', `/api/deals/board?workspaceId=${ws.id}`, { as: owner }),
      call('GET', `/api/deals/board?workspaceId=${ws.id}`, { as: owner }),
    ]);
    assert.strictEqual(a.status, 200);
    assert.strictEqual(b.status, 200);
    assert.strictEqual((await dStore.listPipelines(dataDir, ws.id)).length, 1, 'created once');
    pipe = a.body.pipelines[0];
    assert.strictEqual(pipe.name, 'Sales');
    assert.strictEqual(pipe.currency, 'INR');
    assert.deepStrictEqual(pipe.stages.map((s) => s.kind), ['open', 'open', 'open', 'open', 'won', 'lost']);
    assert.strictEqual(a.body.canManage, true);
    assert.deepStrictEqual(a.body.deals, []);
  });

  await test('who: assigned staff use the board but cannot change stages; outsiders get 404', async () => {
    const s = await call('GET', `/api/deals/board?workspaceId=${ws.id}`, { as: staff });
    assert.strictEqual(s.status, 200);
    assert.strictEqual(s.body.canManage, false);
    assert.strictEqual((await call('PUT', `/api/deals/pipelines/${pipe.id}/stages`, { as: staff, body: { stages: [{ name: 'X' }] } })).status, 403);
    assert.strictEqual((await call('GET', `/api/deals/board?workspaceId=${ws.id}`, { as: outsider })).status, 404);
    assert.strictEqual((await call('POST', '/api/deals', { as: outsider, body: { workspaceId: ws.id, title: 'Sneaky' } })).status, 404);
  });

  console.log('deals');
  let d1; let d2; let d3;
  await test('create: name needed, value → cents, currency from the pipeline, owner defaults to me', async () => {
    assert.match((await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: '  ' } })).body.error, /name/);
    assert.match((await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'X', value: -5 } })).body.error, /positive/);
    assert.match((await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'X', currency: 'rupees' } })).body.error, /3-letter/);
    assert.match((await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'X', expectedClose: '2026-02-30' } })).body.error, /date/);
    const r = await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'Website redesign', value: '1,250.50', expectedClose: '2027-01-15', contactId: priya.id } });
    assert.strictEqual(r.status, 201);
    d1 = r.body.deal;
    assert.strictEqual(d1.value, 1250.5);
    assert.strictEqual(d1.currency, 'INR');
    assert.strictEqual(d1.stageId, pipe.stages[0].id, 'first open stage');
    assert.strictEqual(d1.contact.name, 'Priya Shah');
    assert.strictEqual(d1.owner.name, 'Owen Owner');
    const raw = await dStore.getDeal(dataDir, d1.id);
    assert.strictEqual(raw.value_cents, 125050);
  });

  await test('links are checked: contact from another business, chat not assigned to staff', async () => {
    assert.match((await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'X', contactId: foreign.id } })).body.error, /contact/);
    assert.match((await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'X', ownerId: 'nobody' } })).body.error, /teammate/);
    assert.match((await call('POST', '/api/deals', { as: staff, body: { workspaceId: ws.id, title: 'X', conversationId: conv2.id } })).body.error, /chat/);
    // From their own chat: the chat's contact comes along.
    const r = await call('POST', '/api/deals', { as: staff, body: { workspaceId: ws.id, title: 'Support plan', value: 300, currency: 'usd', conversationId: conv.id } });
    assert.strictEqual(r.status, 201);
    d2 = r.body.deal;
    assert.strictEqual(d2.conversationId, conv.id);
    assert.strictEqual(d2.contact.id, priya.id);
    assert.strictEqual(d2.currency, 'USD');
    assert.strictEqual(d2.owner.id, staff.id);
  });

  await test('new deals go on top of their column', async () => {
    d3 = (await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'Logo', stageId: pipe.stages[0].id } })).body.deal;
    const board = (await call('GET', `/api/deals/board?workspaceId=${ws.id}`, { as: owner })).body;
    const col = board.deals.filter((d) => d.stageId === pipe.stages[0].id).sort((a, b) => a.position - b.position).map((d) => d.title);
    assert.deepStrictEqual(col, ['Logo', 'Support plan', 'Website redesign']);
  });

  await test('move: reorder in a column, then into Won (closed) and back (reopened)', async () => {
    const s0 = pipe.stages[0].id;
    await call('POST', `/api/deals/${d1.id}/move`, { as: staff, body: { stageId: s0, index: 0 } });
    let col = (await dStore.listDeals(dataDir, pipe.id)).filter((d) => d.stage_id === s0).map((d) => d.title);
    assert.deepStrictEqual(col, ['Website redesign', 'Logo', 'Support plan']);
    const won = pipe.stages.find((s) => s.kind === 'won');
    const r = await call('POST', `/api/deals/${d1.id}/move`, { as: staff, body: { stageId: won.id, index: 0 } });
    assert.strictEqual(r.status, 200);
    assert.ok(r.body.deal.closedAt, 'won sets closed_at');
    col = (await dStore.listDeals(dataDir, pipe.id)).filter((d) => d.stage_id === s0).map((d) => d.title);
    assert.deepStrictEqual(col, ['Logo', 'Support plan'], 'the old column keeps its order');
    const back = await call('POST', `/api/deals/${d1.id}/move`, { as: staff, body: { stageId: pipe.stages[2].id, index: 5 } });
    assert.strictEqual(back.body.deal.closedAt, null);
    assert.strictEqual((await call('POST', `/api/deals/${d1.id}/move`, { as: owner, body: { stageId: 'nope' } })).status, 400);
  });

  await test('edit: whitelisted fields; clearing value; stage can\'t be set by PATCH', async () => {
    const r = await call('PATCH', `/api/deals/${d3.id}`, { as: owner, body: { title: 'Logo refresh', value: '', notes: 'Call Monday', stageId: 'x', workspace_id: ws2.id } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.deal.title, 'Logo refresh');
    assert.strictEqual(r.body.deal.value, null);
    assert.strictEqual(r.body.deal.notes, 'Call Monday');
    const raw = await dStore.getDeal(dataDir, d3.id);
    assert.strictEqual(raw.workspace_id, ws.id);
    assert.strictEqual(raw.stage_id, pipe.stages[0].id);
  });

  console.log('stages');
  await test('edit stages: rename, add, reorder; a stage with deals can\'t be removed', async () => {
    const st = pipe.stages;
    const busy = await call('PUT', `/api/deals/pipelines/${pipe.id}/stages`, { as: owner, body: { stages: st.slice(1) } });
    assert.match(busy.body.error, /still has 2 deal/);
    assert.match((await call('PUT', `/api/deals/pipelines/${pipe.id}/stages`, { as: owner, body: { stages: [{ name: 'Won', kind: 'won' }] } })).body.error, /open stage/);
    assert.match((await call('PUT', `/api/deals/pipelines/${pipe.id}/stages`, { as: owner, body: { stages: [{ name: 'A' }, { name: 'a' }] } })).body.error, /Two stages/);
    const next = [
      { id: st[0].id, name: 'Incoming', kind: 'open' }, { name: 'Demo booked', kind: 'open' }, { id: st[2].id, name: st[2].name, kind: 'open' },
      { id: st[4].id, name: 'Won', kind: 'won' }, { id: st[5].id, name: 'Lost', kind: 'lost' },
    ];
    const r = await call('PUT', `/api/deals/pipelines/${pipe.id}/stages`, { as: owner, body: { stages: next } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.pipeline.stages.map((s) => s.name), ['Incoming', 'Demo booked', 'Proposal sent', 'Won', 'Lost']);
    assert.strictEqual(r.body.pipeline.stages[0].id, st[0].id, 'ids kept');
    pipe = r.body.pipeline;
  });

  await test('turning an open stage into "won" closes its deals', async () => {
    const st = pipe.stages.map((s) => ({ ...s }));
    st[2].kind = 'won';
    await call('PUT', `/api/deals/pipelines/${pipe.id}/stages`, { as: owner, body: { stages: st } });
    assert.ok((await dStore.getDeal(dataDir, d1.id)).closed_at, 'Website redesign (in Proposal sent) is now closed');
    st[2].kind = 'open';
    const back = await call('PUT', `/api/deals/pipelines/${pipe.id}/stages`, { as: owner, body: { stages: st } });
    assert.strictEqual(back.status, 200, JSON.stringify(back.body));
    assert.strictEqual((await dStore.getDeal(dataDir, d1.id)).closed_at, null);
  });

  await test('more pipelines: own currency; delete only when empty and not the last', async () => {
    const r = await call('POST', '/api/deals/pipelines', { as: owner, body: { workspaceId: ws.id, name: 'Partnerships', currency: 'eur' } });
    assert.strictEqual(r.status, 201);
    const p2 = r.body.pipeline;
    assert.strictEqual(p2.currency, 'EUR');
    const d = (await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, pipelineId: p2.id, title: 'Reseller' } })).body.deal;
    assert.strictEqual(d.currency, 'EUR');
    assert.strictEqual(d.pipelineId, p2.id);
    assert.strictEqual((await call('POST', `/api/deals/${d.id}/move`, { as: owner, body: { stageId: pipe.stages[0].id } })).status, 400, 'no moving across pipelines');
    assert.match((await call('DELETE', `/api/deals/pipelines/${p2.id}`, { as: owner })).body.error, /still has 1 deal/);
    assert.strictEqual((await call('DELETE', `/api/deals/${d.id}`, { as: owner })).status, 200);
    assert.strictEqual((await call('DELETE', `/api/deals/pipelines/${p2.id}`, { as: owner })).status, 200);
    assert.match((await call('DELETE', `/api/deals/pipelines/${pipe.id}`, { as: owner })).body.error, /at least one/);
    const rn = await call('PATCH', `/api/deals/pipelines/${pipe.id}`, { as: owner, body: { name: 'New business', currency: 'GBP' } });
    assert.strictEqual(rn.body.pipeline.name, 'New business');
  });

  console.log('contact panel + merge');
  await test('the chat\'s contact panel lists its deals with stage names', async () => {
    const r = await call('GET', `/api/customer-inbox/conversations/${conv.id}/crm`, { as: staff });
    assert.strictEqual(r.status, 200);
    const titles = r.body.deals.map((d) => d.title).sort();
    assert.deepStrictEqual(titles, ['Logo refresh', 'Support plan', 'Website redesign'].filter((t) => t !== 'Logo refresh'));
    const sp = r.body.deals.find((d) => d.title === 'Support plan');
    assert.strictEqual(sp.stageName, 'Incoming');
    assert.strictEqual(sp.value, 300);
  });

  await test('merging contacts moves the duplicate\'s deals', async () => {
    const dd = (await call('POST', '/api/deals', { as: owner, body: { workspaceId: ws.id, title: 'Dupe deal', contactId: dupe.id } })).body.deal;
    const m = await call('POST', `/api/customer-inbox/contacts/${priya.id}/merge`, { as: owner, body: { otherId: dupe.id } });
    assert.strictEqual(m.status, 200, JSON.stringify(m.body));
    assert.strictEqual((await dStore.getDeal(dataDir, dd.id)).contact_id, priya.id);
  });

  await test('delete: staff can delete their own deal, not someone else\'s', async () => {
    assert.strictEqual((await call('DELETE', `/api/deals/${d1.id}`, { as: staff })).status, 403);
    assert.strictEqual((await call('DELETE', `/api/deals/${d2.id}`, { as: staff })).status, 200);
    assert.strictEqual(await dStore.getDeal(dataDir, d2.id), null);
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
