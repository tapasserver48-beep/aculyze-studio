/**
 * Customer Executive stores on PostgreSQL (pg-mem). Regressions found in 04.4:
 *   - updateChatbot numbered its SQL parameters wrongly, so on Postgres no
 *     chatbot could be edited, approved or published; it also pasted request
 *     keys into the SQL (injection)
 *   - updateKnowledge had the same parameter bug and JSON.parse'd JSONB values
 *   - listConversations always queried Postgres and then ignored the rows
 *
 *   node test/customer-pg.test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { newDb } = require('pg-mem');

delete process.env.DATABASE_URL;
const pgPath = require.resolve('pg');
const mem = newDb();
mem.public.registerFunction({ name: 'to_tsvector', args: ['text', 'text'], returns: 'text', implementation: (_c, t) => t });
require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: mem.adapters.createPg() };

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`PASS ${name}`);
  else { failures += 1; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cust-pg-'));
  process.env.ACULYZE_DATA_DIR = dir;
  const pg = require('../src/db/pg');
  await pg.init('postgres://test@localhost/test');
  const store = require('../src/customerExecutive/store');
  const knowledge = require('../src/customerExecutive/knowledge');
  const chatbots = require('../src/customerExecutive/chatbots');
  const conversations = require('../src/customerExecutive/conversations');
  const leads = require('../src/customerExecutive/leads');
  const { answerVisitor } = require('../src/customerExecutive/answer');

  // pg-mem doesn't support GIN full-text indexes; create the schema without them.
  const realQuery = pg.query;
  // pg-mem also rejects CREATE TABLE IF NOT EXISTS for a table that already exists.
  const lenient = async (sql, params) => {
    if (/USING gin/i.test(sql)) return { rows: [] };
    try {
      return await realQuery(sql, params);
    } catch (e) {
      if (/^\s*CREATE (TABLE|INDEX) IF NOT EXISTS/i.test(sql)) return { rows: [] };
      throw e;
    }
  };
  pg.query = lenient;
  // Start from the OLD table design (what Render has today) so the repair is tested.
  await realQuery(`CREATE TABLE customer_workspaces (id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL)`);
  await realQuery(`CREATE TABLE customer_knowledge (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, source_url TEXT NOT NULL, content TEXT NOT NULL, content_type TEXT, extracted_at BIGINT NOT NULL, version INTEGER NOT NULL DEFAULT 1)`);
  await realQuery(`CREATE TABLE customer_chatbots (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, name TEXT NOT NULL, config JSONB NOT NULL, publish_key TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'DRAFT', approved_by TEXT, approved_at BIGINT, approved_version INTEGER, published_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL)`);
  await realQuery(`CREATE TABLE customer_leads (id TEXT PRIMARY KEY, chatbot_id TEXT NOT NULL, workspace_id TEXT NOT NULL, visitor_id TEXT, fields JSONB NOT NULL, consent_given BOOLEAN NOT NULL DEFAULT FALSE, consent_at BIGINT, created_at BIGINT NOT NULL)`);
  await realQuery(`CREATE TABLE customer_conversations (id TEXT PRIMARY KEY, chatbot_id TEXT NOT NULL, publish_key TEXT NOT NULL, visitor_id TEXT, created_at BIGINT NOT NULL, last_activity BIGINT NOT NULL)`);
  const repair = await require('../src/customerExecutive/schema').ensureAll().catch((e) => ({ error: e.message }));
  check('old-design tables repaired', repair && Array.isArray(repair.repaired) && repair.repaired.length > 5, JSON.stringify(repair).slice(0, 300));
  await store.ensureSchema();
  await knowledge.ensureSchema();
  await chatbots.ensureSchema();
  await conversations.ensureSchema();
  if (leads.ensureSchema) await leads.ensureSchema();
  pg.query = realQuery;

  try {
    const ws = await store.createWorkspace(dir, { creatorId: 'u1', name: 'Acme' });
    const cb = await chatbots.createChatbot(dir, { workspaceId: ws.id, name: 'Acme Bot', description: 'd', instructions: 'Be kind', knowledgeIds: ['kg-1'], createdBy: 'u1' });
    check('chatbot created', cb && cb.id);

    console.log('\n=== updateChatbot on Postgres ===');
    const edited = await chatbots.updateChatbot(dir, ws.id, cb.id, { name: 'Renamed', knowledge_ids: ['kg-2', 'kg-3'] });
    check('edit returns the chatbot', edited && edited.name === 'Renamed', JSON.stringify(edited));
    const kids = edited && (typeof edited.knowledge_ids === 'string' ? JSON.parse(edited.knowledge_ids) : edited.knowledge_ids);
    check('JSONB array saved', Array.isArray(kids) && kids.length === 2);
    check('updated_at is a timestamp', edited && Number(edited.updated_at) > 1e12, String(edited && edited.updated_at));
    const injected = await chatbots.updateChatbot(dir, ws.id, cb.id, { 'name = \'x\'; DROP TABLE customer_chatbots; --': 1, description: 'safe' });
    check('unknown / malicious keys ignored', injected && injected.description === 'safe');
    check('table still exists', (await chatbots.getChatbot(dir, ws.id, cb.id)) !== null);

    console.log('\n=== updateWorkspace rejects injected column names ===');
    const wsEdit = await store.updateWorkspace(dir, ws.id, { name: 'Renamed Co', status: 'ACTIVE' });
    check('workspace name updates', wsEdit && wsEdit.name === 'Renamed Co', JSON.stringify(wsEdit));
    const wsInj = await store.updateWorkspace(dir, ws.id, { "name = 'x', creator_id = 'attacker'": 1, name: 'Safe' });
    check('malicious workspace key ignored, no injection', wsInj && wsInj.name === 'Safe' && wsInj.creator_id === 'u1', JSON.stringify(wsInj));
    check('customer_workspaces table intact', (await store.getWorkspace(dir, ws.id)) !== null);

    const approved = await chatbots.approveChatbot(dir, ws.id, cb.id, 'u1', 'employee');
    check('approve works on Postgres', approved && approved.state === 'approved', JSON.stringify(approved));
    const published = await chatbots.publishChatbot(dir, ws.id, cb.id);
    check('publish works on Postgres', published && published.state === 'published' && /^pub_/.test(published.publish_key), JSON.stringify(published));
    const byKey = await chatbots.getChatbotByPublishKey(dir, published.publish_key);
    check('found by publish key', byKey && byKey.id === cb.id);
    const unpub = await chatbots.unpublishChatbot(dir, ws.id, cb.id);
    check('unpublish works', unpub && unpub.state === 'approved' && !unpub.publish_key);

    console.log('\n=== knowledge on Postgres ===');
    const k = await knowledge.addKnowledge(dir, { workspaceId: ws.id, sourceUrl: 'https://acme.example/pricing', content: { headings: ['Pricing'], paragraphs: ['The Growth plan costs 2499 rupees per month.'] }, contentType: 'crawl_result' });
    const ku = await knowledge.updateKnowledge(dir, ws.id, k.id, { content_content: 'The Growth plan costs 2999 rupees per month.', content_headings: ['Pricing 2'], bogus: 'x' });
    check('updateKnowledge works', ku && /2999/.test(ku.content_content) && ku.content_headings[0] === 'Pricing 2', JSON.stringify(ku));
    check('version bumped', ku && Number(ku.version) === 2);
    const items = await knowledge.getKnowledge(dir, ws.id);
    const r = await answerVisitor({ dataDir: dir, chatbot: { ...cb, workspace_id: ws.id }, message: 'growth plan cost', items });
    check('retrieval reads Postgres rows (JSONB headings)', r.sources[0] && r.sources[0].url === 'https://acme.example/pricing' && r.sources[0].title === 'Pricing 2', JSON.stringify(r.sources));

    console.log('\n=== conversations on Postgres ===');
    const conv = await conversations.createConversation(dir, { chatbotId: cb.id, publishKey: 'pub_x', visitorId: null });
    await conversations.addMessage(dir, { conversationId: conv.id, role: 'user', content: 'hi' });
    const list = await conversations.listConversations(dir, { chatbotId: cb.id });
    check('listConversations returns Postgres rows', list.length === 1 && list[0].id === conv.id, JSON.stringify(list));

    console.log('\n=== Customer Inbox on Postgres (05.2 A) ===');
    const tok = conversations.newVisitorToken();
    const c2 = await conversations.createConversation(dir, { chatbotId: cb.id, publishKey: 'pub_x', visitorTokenHash: conversations.hashVisitorToken(tok) });
    check('new conversation: open, AI on, token verifies', c2.status === 'open' && c2.ai_paused === false && conversations.visitorTokenMatches(c2, tok) && !conversations.visitorTokenMatches(c2, 'x'), JSON.stringify(c2));
    const inb = await conversations.addMessage(dir, { conversationId: c2.id, role: 'user', content: 'hello there' });
    await conversations.recordActivity(dir, c2.id, { kind: 'inbound', text: 'hello there', at: inb.created_at });
    await conversations.addMessage(dir, { conversationId: c2.id, role: 'note', content: 'secret note', senderId: 'u1', senderName: 'Owen' });
    const ag = await conversations.addMessage(dir, { conversationId: c2.id, role: 'agent', content: 'Hi from Owen', senderId: 'u1', senderName: 'Owen' });
    await conversations.recordActivity(dir, c2.id, { kind: 'reply', text: 'Hi from Owen', at: ag.created_at });
    const after = await conversations.getConversation(dir, c2.id);
    check('recordActivity bumps unread + inbound/reply times', Number(after.unread_count) === 1 && Number(after.last_inbound_at) === Number(inb.created_at) && Number(after.last_reply_at) === Number(ag.created_at) && after.last_message_text === 'Hi from Owen', JSON.stringify(after));
    const visible = await conversations.listMessages(dir, c2.id);
    const withNotes = await conversations.listMessages(dir, c2.id, { includeNotes: true });
    check('notes hidden by default, shown on request', visible.length === 2 && withNotes.length === 3 && withNotes[1].sender_name === 'Owen', JSON.stringify(withNotes));
    const since = await conversations.listMessages(dir, c2.id, { since: inb.created_at });
    check('listMessages since', since.length === 1 && since[0].role === 'agent', JSON.stringify(since));
    await conversations.updateConversation(dir, c2.id, { status: 'closed', assigned_to: 'u9', ai_paused: true, 'id = id; --': 'x' });
    await conversations.recordActivity(dir, c2.id, { kind: 'inbound', text: 'again', at: Date.now() });
    const reopened = await conversations.getConversation(dir, c2.id);
    check('inbound reopens a closed chat; whitelist update works', reopened.status === 'open' && reopened.assigned_to === 'u9' && reopened.ai_paused === true, JSON.stringify(reopened));
    const mine = await conversations.listInboxConversations(dir, { chatbotIds: [], userId: 'u9' });
    const byBot = await conversations.listInboxConversations(dir, { chatbotIds: [cb.id], userId: 'nobody' });
    const none = await conversations.listInboxConversations(dir, { chatbotIds: ['other'], userId: 'nobody' });
    const all = await conversations.listInboxConversations(dir, { all: true });
    // Stage B columns
    await conversations.incrementAiReplies(dir, c2.id);
    await conversations.incrementAiReplies(dir, c2.id);
    await conversations.updateConversation(dir, c2.id, { handoff_reason: 'asked_for_person' });
    const b2 = await conversations.getConversation(dir, c2.id);
    check('stage B: ai_reply_count increments, handoff_reason saves', Number(b2.ai_reply_count) === 2 && b2.handoff_reason === 'asked_for_person', JSON.stringify(b2));
    const cbUpd = await chatbots.updateChatbot(dir, ws.id, cb.id, { auto_reply: false, reply_cap: 3 });
    const listed = (await chatbots.listChatbots(dir, ws.id)).find((x) => x.id === cb.id);
    check('stage B: chatbot auto_reply / reply_cap update + listed', cbUpd && cbUpd.auto_reply === false && Number(cbUpd.reply_cap) === 3 && listed && listed.auto_reply === false && chatbots.replySettings(listed).replyCap === 3, JSON.stringify(listed));
    // Stage C: CRM store on Postgres
    const crm = require('../src/customerInbox/crm');
    const r1 = await crm.resolveContact(dir, ws.id, { name: 'Dana', email: 'Dana@X.test', phone: '+1 555 010 0000' });
    const r2 = await crm.resolveContact(dir, ws.id, { email: 'dana@x.test', company: 'Lee Co' });
    const r3 = await crm.resolveContact(dir, ws.id, { phone: '+15550100000' });
    check('stage C: resolveContact matches by email then phone, fills blanks', r1.created && !r2.created && r2.contact.id === r1.contact.id && r2.contact.company === 'Lee Co' && r3.contact.id === r1.contact.id, JSON.stringify([r1, r2, r3]).slice(0, 300));
    const dup = await crm.createContact(dir, ws.id, { name: 'Dana dup', email: 'dana@work.test', notes: 'work' });
    const t1 = await crm.createTag(dir, ws.id, { name: 'VIP' });
    const t1b = await crm.createTag(dir, ws.id, { name: 'vip' });
    await crm.addTag(dir, dup.id, t1.tag.id);
    await crm.addTag(dir, dup.id, t1.tag.id);
    const tmap = await crm.tagsForContacts(dir, [r1.contact.id, dup.id]);
    check('stage C: tags reuse by name, no double link, IN-list lookup', t1b.tag.id === t1.tag.id && tmap.get(dup.id).length === 1 && tmap.get(r1.contact.id).length === 0, JSON.stringify([...tmap]));
    await conversations.updateConversation(dir, c2.id, { contact_id: dup.id });
    const m = await crm.mergeContacts(dir, r1.contact.id, dup.id, { reassignConversations: (f, t) => conversations.reassignContact(dir, f, t) });
    const moved = await conversations.listByContact(dir, r1.contact.id);
    const mt = await crm.tagsForContact(dir, r1.contact.id);
    check('stage C: merge moves chats + tags, removes duplicate', m.contact && m.contact.notes === 'work' && moved.length === 1 && moved[0].id === c2.id && mt.length === 1 && (await crm.getContact(dir, dup.id)) === null, JSON.stringify(m).slice(0, 200));
    const q1 = await crm.saveQuickReply(dir, ws.id, { shortcut: 'Hours', body: 'Open 9-6' });
    const q2 = await crm.saveQuickReply(dir, ws.id, { shortcut: 'hours', body: 'x' });
    const q3 = await crm.saveQuickReply(dir, ws.id, { shortcut: 'hours', body: 'Open 9-7' }, { id: q1.reply.id });
    check('stage C: quick replies save, reject duplicate shortcut, update', q1.reply && q2.error && q3.reply.body === 'Open 9-7' && (await crm.listQuickReplies(dir, ws.id)).length === 1, JSON.stringify([q1, q2, q3]).slice(0, 200));
    const upd = await crm.updateContact(dir, r1.contact.id, { name: 'Dana Lee', workspace_id: 'hack', 'id = id; --': 1 });
    check('stage C: contact update whitelists columns', upd.name === 'Dana Lee' && upd.workspace_id === ws.id, JSON.stringify(upd));
    await conversations.updateConversation(dir, c2.id, { contact_id: null });
    check('listInboxConversations: assigned / by chatbot / none / all', mine.length === 1 && byBot.length === 2 && none.length === 0 && all.length === 2,
      JSON.stringify([mine.length, byBot.length, none.length, all.length]));

    console.log('\n=== WhatsApp on Postgres (05.2 D) ===');
    process.env.INTEGRATIONS_ENCRYPTION_KEY = 'pg-test-passphrase';
    const wa = require('../src/whatsapp/store');
    const sa = await wa.saveAccount(dir, { workspaceId: ws.id, chatbotId: cb.id, phoneNumberId: '1111111111', wabaId: '5555555555', token: 'EAAG-secret-token', displayPhone: '+1 555', userId: 'u1' });
    const sa2 = await wa.saveAccount(dir, { workspaceId: ws.id, chatbotId: cb.id, phoneNumberId: '1111111111', wabaId: '5555555555', token: null, displayPhone: '+1 555 0' });
    const byPhone = await wa.getAccountByPhoneNumberId(dir, '1111111111');
    check('stage D: account saved encrypted, update keeps the token, lookup by number', sa.account && sa2.account.id === sa.account.id && byPhone.display_phone === '+1 555 0' && !String(byPhone.token_enc).includes('EAAG') && wa.tokenOf(dir, byPhone) === 'EAAG-secret-token', JSON.stringify([sa, sa2]).slice(0, 300));
    const wc = await conversations.createConversation(dir, { chatbotId: cb.id, publishKey: null, channel: 'whatsapp', waAccountId: sa.account.id, externalUserId: '447700900123', contactName: 'Priya', contactPhone: '+447700900123' });
    const found = await conversations.findWhatsAppConversation(dir, sa.account.id, '447700900123');
    check('stage D: WhatsApp conversation (no publish key) found by number + customer', wc.channel === 'whatsapp' && found && found.id === wc.id && found.contact_phone === '+447700900123', JSON.stringify(found));
    const wm = await conversations.addMessage(dir, { conversationId: wc.id, role: 'user', content: 'photo', externalId: 'wamid.A', kind: 'image', media: { id: '222', mime: 'image/jpeg' } });
    await conversations.addMessage(dir, { conversationId: wc.id, role: 'assistant', content: 'hi', externalId: 'wamid.B', status: 'sent', kind: 'text' });
    await conversations.addMessage(dir, { conversationId: wc.id, role: 'note', content: 'n1' });
    await conversations.addMessage(dir, { conversationId: wc.id, role: 'note', content: 'n2' });
    let dupErr = null;
    try { await conversations.addMessage(dir, { conversationId: wc.id, role: 'user', content: 'again', externalId: 'wamid.A' }); } catch (e) { dupErr = e; }
    const back = await conversations.getMessageByExternalId(dir, 'wamid.A');
    const media = typeof back.media === 'string' ? JSON.parse(back.media) : back.media;
    check('stage D: wamid unique (NULLs allowed), media JSONB reads back', !!dupErr && media.id === '222' && back.id === wm.id, String(dupErr && dupErr.message));
    await conversations.updateDelivery(dir, 'wamid.B', 'read');
    await conversations.updateDelivery(dir, 'wamid.B', 'delivered');
    await conversations.updateDelivery(dir, 'wamid.B', 'failed', 'x');
    check('stage D: delivery ticks forward-only on Postgres', (await conversations.getMessageByExternalId(dir, 'wamid.B')).status === 'read');
    const tpls = await wa.replaceTemplates(dir, sa.account.id, [{ name: 'order_update', language: 'en', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hi {{1}}' }] }]);
    const tl = await wa.listTemplates(dir, sa.account.id);
    const tget = await wa.getTemplate(dir, tpls[0].id);
    check('stage D: templates stored, components JSONB, sendable', tl.length === 1 && wa.wireTemplate(tl[0]).sendable && wa.wireTemplate(tl[0]).variables === 1 && tget.components[0].type === 'BODY', JSON.stringify(tl));
    await wa.deleteAccount(dir, sa.account.id);
    check('stage D: disconnect removes account + templates', !(await wa.getAccount(dir, sa.account.id)) && (await wa.listTemplates(dir, sa.account.id)).length === 0);

    console.log('\n=== Broadcasts on Postgres (05.2 E) ===');
    const bs = require('../src/broadcasts/store');
    const aud = require('../src/broadcasts/audience');
    const optRow = await crm.setWaOptIn(dir, r1.contact.id, 'in', 'agreed on a call');
    const lone = await crm.createContact(dir, ws.id, { name: 'Lone', phone: '+15550109999' });
    await crm.setWaOptIn(dir, lone.id, 'out', 'STOP');
    check('stage E: opt-in columns repaired + saved', optRow.wa_opt_in === 'in' && optRow.wa_opt_in_source === 'agreed on a call' && Number(optRow.wa_opt_in_at) > 0, JSON.stringify(optRow));
    const au = await aud.buildAudience(dir, ws.id, [t1.tag.id], [{ source: 'first_name', text: 'there' }]);
    const auAll = await aud.buildAudience(dir, ws.id, []);
    check('stage E: audience by tag + opted-out excluded', au.counts.sendable === 1 && au.recipients[0].phone === '15550100000' && au.recipients[0].params[0] === 'Dana' && auAll.counts.optedOut === 1, JSON.stringify([au.counts, auAll.counts]));
    const brow = await bs.createBroadcast(dir, { workspaceId: ws.id, accountId: 'wa-acct', name: 'Sale', templateId: 't1', templateName: 'sale', language: 'en', body: 'Hi {{1}}', varMap: [{ source: 'first_name', text: 'there' }], tagIds: [t1.tag.id], scheduledAt: Date.now() - 1 }, au.recipients);
    const due = await bs.listDue(dir);
    const bget = await bs.getBroadcast(dir, brow.id);
    check('stage E: broadcast saved (JSONB var_map/tag_ids), due', due.some((x) => x.id === brow.id) && bget.var_map[0].source === 'first_name' && bget.tag_ids[0] === t1.tag.id, JSON.stringify(bget));
    const sending = await bs.setBroadcastStatus(dir, brow.id, 'sending', { from: 'scheduled' });
    const again = await bs.setBroadcastStatus(dir, brow.id, 'sending', { from: 'scheduled' });
    check('stage E: conditional status change (numbered IN list)', sending && sending.status === 'sending' && Number(sending.started_at) > 0 && again === null, JSON.stringify([sending, again]));
    const [rec] = await bs.listRecipients(dir, brow.id, { status: 'queued' });
    await bs.updateRecipient(dir, rec.id, { status: 'sent', externalId: 'wamid.BC1', sentAt: Date.now() });
    await bs.updateRecipientDelivery(dir, 'wamid.BC1', 'read');
    await bs.updateRecipientDelivery(dir, 'wamid.BC1', 'delivered');
    const rep = await bs.markReplied(dir, 'wa-acct', '15550100000');
    const cnt = await bs.countRecipients(dir, brow.id);
    check('stage E: recipient ticks forward-only, reply found by phone + account', rep && rep.broadcast_name === 'Sale' && cnt.replied === 1 && cnt.total === 1 && rec.params[0] === 'Dana', JSON.stringify([rep, cnt]));
    const dupExt = await bs.createBroadcast(dir, { workspaceId: ws.id, accountId: 'wa-acct', name: 'Two', templateName: 'sale', language: 'en' },
      [{ contactId: lone.id, phone: '1', params: [] }, { contactId: lone.id, phone: '2', params: [] }]);
    const two = await bs.listRecipients(dir, dupExt.id);
    check('stage E: unique external_id allows many NULLs', two.length === 2, JSON.stringify(two));

    console.log('\n=== Deals pipeline on Postgres (05.2 F) ===');
    {
    const ds = require('../src/deals/store');
    const [pa, pb] = await Promise.all([ds.listPipelines(dir, ws.id), ds.listPipelines(dir, ws.id)]);
    const pipes = await ds.listPipelines(dir, ws.id);
    check('stage F: default pipeline created once (ON CONFLICT)', pa.length === 1 && pb.length === 1 && pipes.length === 1 && pipes[0].stages.length === 6, JSON.stringify(pipes).slice(0, 300));
    const pl = pipes[0];
    const dA = await ds.createDeal(dir, { workspaceId: ws.id, pipelineId: pl.id, stage: pl.stages[0], title: 'A', value_cents: 125050, currency: 'INR', contactId: lone.id });
    const dB = await ds.createDeal(dir, { workspaceId: ws.id, pipelineId: pl.id, stage: pl.stages[0], title: 'B' });
    const col0 = (await ds.listDeals(dir, pl.id)).filter((d) => d.stage_id === pl.stages[0].id).map((d) => d.title);
    check('stage F: deals saved, newest on top, BIGINT value read as number', col0.join() === 'B,A' && (await ds.getDeal(dir, dA.id)).value_cents === 125050, JSON.stringify(col0));
    const wonStage = pl.stages.find((s) => s.kind === 'won');
    const dMoved = await ds.moveDeal(dir, dA.id, wonStage, 0);
    const dBack = await ds.moveDeal(dir, dA.id, pl.stages[0], 1);
    const col0b = (await ds.listDeals(dir, pl.id)).filter((d) => d.stage_id === pl.stages[0].id).map((d) => d.title);
    check("stage F: move to Won closes, back reopens, index respected", dMoved.closed_at > 0 && dBack.closed_at === null && col0b.join() === "B,A", JSON.stringify([dMoved, dBack, col0b]));
    const upd = await ds.updateDeal(dir, dB.id, { title: 'B2', value_cents: null, notes: 'n', workspace_id: 'evil' });
    check('stage F: update whitelists columns', upd.title === 'B2' && upd.value_cents === null && upd.workspace_id === ws.id, JSON.stringify(upd));
    const cnt2 = await ds.countByStage(dir, pl.stages.map((s) => s.id));
    const busy = await ds.saveStages(dir, pl.id, pl.stages.slice(1));
    const ok = await ds.saveStages(dir, pl.id, [...pl.stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind })), { name: 'Extra', kind: 'open' }]);
    check('stage F: stage counts (numbered IN) + save stages', cnt2.get(pl.stages[0].id) === 2 && /still has 2/.test(busy.error) && ok.pipeline.stages.length === 7, JSON.stringify([busy, ok.pipeline && ok.pipeline.stages.length]));
    const forContact = await ds.dealsForContact(dir, ws.id, { contactId: lone.id });
    await ds.reassignContact(dir, lone.id, 'other-contact');
    check('stage F: deals for a contact + reassign on merge', forContact.length === 1 && (await ds.getDeal(dir, dA.id)).contact_id === 'other-contact', JSON.stringify(forContact));

    }
    console.log('\n=== leads on Postgres ===');
    const lead = await leads.createLead(dir, { chatbotId: cb.id, email: 'p@example.com', name: 'Priya', conversation: [{ role: 'user', content: 'hi' }], consent: true, sourceUrl: '' });
    check('lead with a transcript saved (JSONB, was TEXT[])', lead && lead.id && !lead.error, JSON.stringify(lead).slice(0, 200));
    const ll = await leads.listLeads(dir, cb.id);
    const convo = ll[0] && (typeof ll[0].conversation === 'string' ? JSON.parse(ll[0].conversation) : ll[0].conversation);
    check('lead transcript reads back', Array.isArray(convo) && convo[0].content === 'hi', JSON.stringify(ll[0]));
  } catch (err) {
    failures += 1;
    console.log('FAIL unexpected error:', err.stack);
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failures ? `\nRESULT: ${failures} FAILED` : '\nRESULT: OK — customer stores work on Postgres');
  process.exit(failures ? 1 : 0);
}

main();
