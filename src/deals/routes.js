/**
 * /api/deals — the deals pipeline (Phase 05.2 F). Page permission `customer`.
 *
 * Who: anyone who may work in the business (see ../customerInbox/access.js)
 * can see the board and add, edit and move deals. Pipelines and stages are
 * changed only by the workspace owner or an admin; a deal is deleted by them,
 * its creator or its owner.
 *
 *   GET    /board?workspaceId=&pipelineId=    pipelines, the chosen one's deals, people
 *   GET    /pipelines?workspaceId=            pipelines with stages (the contact panel's form)
 *   POST   /pipelines                         { workspaceId, name, currency }
 *   PATCH  /pipelines/:id                     { name, currency }
 *   PUT    /pipelines/:id/stages              { stages: [{ id?, name, kind }] } new order
 *   DELETE /pipelines/:id                     only when it has no deals
 *   POST   /                                  { workspaceId, pipelineId?, stageId?, title, value, currency,
 *                                              expectedClose, notes, contactId?, conversationId?, ownerId? }
 *   PATCH  /:id                               same fields (no stage: use move)
 *   POST   /:id/move                          { stageId, index }  drag and drop
 *   DELETE /:id
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const { workspaceAccess } = require('../customerInbox/access');
const conversations = require('../customerExecutive/conversations');
const { getChatbotById } = require('../customerExecutive/chatbots');
const crm = require('../customerInbox/crm');
const { listUsers } = require('../auth/store');
const store = require('./store');
const salesModelStore = require('../salesModel/store');
const { dealToOpportunity } = require('../salesModel/inbox');

function wirePipeline(p) {
  return {
    id: p.id, name: p.name, currency: p.currency || 'INR',
    stages: (p.stages || []).map((s) => ({ id: s.id, name: s.name, kind: s.kind || 'open' })),
  };
}

function createDealsRouter({ dataDir }) {
  const router = express.Router();
  router.use(requirePage('customer'));
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    console.error('[deals]', e.message);
    res.status(500).json({ error: 'Something went wrong with deals.' });
  });

  async function access(req, res, workspaceId, { manage = false } = {}) {
    const a = await workspaceAccess(dataDir, req.user, workspaceId);
    if (!a) { res.status(404).json({ error: 'Business not found' }); return null; }
    if (manage && !a.manage) { res.status(403).json({ error: 'Only the workspace owner or an admin can change pipelines.' }); return null; }
    return a;
  }

  async function people() {
    try {
      return (await listUsers(dataDir))
        .filter((u) => !u.pages || u.pages.customer !== false)
        .map((u) => ({ id: String(u.id), name: u.name || u.email || 'Teammate' }));
    } catch {
      return [];
    }
  }

  async function syncCommonDeal(deal) {
    try {
      const stage = await store.getStage(dataDir, deal.stage_id);
      await salesModelStore.saveRecord(dataDir, 'opportunities', dealToOpportunity(deal, stage), { source: 'inbox' });
    } catch (err) {
      console.warn('[deals] common sales model sync failed: ' + err.message);
    }
  }

  async function syncCommonDeals(list) {
    try {
      const stages = new Map();
      for (const deal of list) stages.set(deal.stage_id, await store.getStage(dataDir, deal.stage_id));
      await salesModelStore.saveRecords(dataDir, 'opportunities', list.map((deal) => dealToOpportunity(deal, stages.get(deal.stage_id))), { source: 'inbox' });
    } catch (err) {
      console.warn('[deals] common sales model backfill failed: ' + err.message);
    }
  }

  async function removeCommonDeal(id) {
    try { await salesModelStore.removeRecord(dataDir, 'opportunities', 'inbox', id); }
    catch (err) { console.warn('[deals] common sales model delete failed: ' + err.message); }
  }

  async function wireDeals(list) {
    const contactIds = [...new Set(list.map((d) => d.contact_id).filter(Boolean))];
    const contacts = new Map((await crm.getContactsByIds(dataDir, contactIds)).map((c) => [c.id, c]));
    const names = new Map((await people()).map((p) => [p.id, p.name]));
    return list.map((d) => {
      const c = d.contact_id ? contacts.get(d.contact_id) : null;
      return {
        id: d.id, title: d.title, pipelineId: d.pipeline_id, stageId: d.stage_id, position: d.position,
        value: d.value_cents == null ? null : d.value_cents / 100, currency: d.currency || null,
        expectedClose: d.expected_close || null, notes: d.notes || '',
        contact: c ? { id: c.id, name: c.name || null, email: c.email || null, phone: c.phone || null, company: c.company || null } : null,
        conversationId: d.conversation_id || null,
        owner: d.owner_id ? { id: d.owner_id, name: names.get(String(d.owner_id)) || 'Teammate' } : null,
        createdBy: d.created_by || null,
        closedAt: d.closed_at || null, createdAt: d.created_at, updatedAt: d.updated_at,
      };
    });
  }

  /** The pipeline (of this workspace) a request names, or its first one. */
  async function pickPipeline(wsId, pipelineId) {
    const pipes = await store.listPipelines(dataDir, wsId);
    return { pipes, pipe: pipes.find((p) => p.id === pipelineId) || pipes[0] };
  }

  async function loadPipeline(req, res, opts) {
    const pipe = await store.getPipeline(dataDir, String(req.params.id || ''));
    if (!pipe) { res.status(404).json({ error: 'Pipeline not found' }); return null; }
    const a = await access(req, res, pipe.workspace_id, opts);
    return a ? { pipe, ...a } : null;
  }

  async function loadDeal(req, res) {
    const deal = await store.getDeal(dataDir, String(req.params.id || ''));
    if (!deal) { res.status(404).json({ error: 'Deal not found' }); return null; }
    const a = await access(req, res, deal.workspace_id);
    return a ? { deal, ...a } : null;
  }

  /**
   * Check the links a caller asks for: contact in the same business; a chat
   * from that business (that a non-owner has been assigned); a real person as owner.
   */
  async function checkLinks(b, a, user) {
    const out = {};
    if (b.contactId !== undefined) {
      if (!b.contactId) out.contact_id = null;
      else {
        const c = await crm.getContact(dataDir, String(b.contactId));
        if (!c || c.workspace_id !== a.ws.id) return { error: 'That contact isn\'t in this business.' };
        out.contact_id = c.id;
      }
    }
    if (b.conversationId !== undefined) {
      if (!b.conversationId) out.conversation_id = null;
      else {
        const conv = await conversations.getConversation(dataDir, String(b.conversationId));
        const bot = conv ? await getChatbotById(dataDir, conv.chatbot_id) : null;
        if (!conv || !bot || bot.workspace_id !== a.ws.id) return { error: 'That chat isn\'t in this business.' };
        if (!a.manage && conv.assigned_to !== String(user.id)) return { error: 'That chat isn\'t in this business.' };
        out.conversation_id = conv.id;
        if (b.contactId === undefined && conv.contact_id) out.contact_id = conv.contact_id;
      }
    }
    if (b.ownerId !== undefined) {
      if (!b.ownerId) out.owner_id = null;
      else {
        const p = (await people()).find((x) => x.id === String(b.ownerId));
        if (!p) return { error: 'Pick a teammate as the owner.' };
        out.owner_id = p.id;
      }
    }
    return { fields: out };
  }

  /* ---------- board + pipelines ---------- */
  router.get('/board', wrap(async (req, res) => {
    const a = await access(req, res, req.query.workspaceId);
    if (!a) return;
    const { pipes, pipe } = await pickPipeline(a.ws.id, String(req.query.pipelineId || ''));
    const list = await store.listDeals(dataDir, pipe.id);
    await syncCommonDeals(list);
    res.json({
      pipelines: pipes.map(wirePipeline),
      pipelineId: pipe.id,
      deals: await wireDeals(list),
      people: await people(),
      canManage: a.manage,
      me: String(req.user.id),
    });
  }));

  router.get('/pipelines', wrap(async (req, res) => {
    const a = await access(req, res, req.query.workspaceId);
    if (!a) return;
    res.json({ pipelines: (await store.listPipelines(dataDir, a.ws.id)).map(wirePipeline), canManage: a.manage });
  }));

  router.post('/pipelines', wrap(async (req, res) => {
    const b = req.body || {};
    const a = await access(req, res, b.workspaceId, { manage: true });
    if (!a) return;
    await store.ensureDefaultPipeline(dataDir, a.ws.id);
    const r = await store.createPipeline(dataDir, a.ws.id, { name: b.name, currency: b.currency });
    if (r.error) return res.status(400).json({ error: r.error });
    res.status(201).json({ pipeline: wirePipeline(r.pipeline) });
  }));

  router.patch('/pipelines/:id', wrap(async (req, res) => {
    const found = await loadPipeline(req, res, { manage: true });
    if (!found) return;
    const b = req.body || {};
    const r = await store.updatePipeline(dataDir, found.pipe.id, { name: b.name, currency: b.currency });
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ pipeline: wirePipeline(r.pipeline) });
  }));

  router.put('/pipelines/:id/stages', wrap(async (req, res) => {
    const found = await loadPipeline(req, res, { manage: true });
    if (!found) return;
    const r = await store.saveStages(dataDir, found.pipe.id, (req.body || {}).stages);
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ pipeline: wirePipeline(r.pipeline) });
  }));

  router.delete('/pipelines/:id', wrap(async (req, res) => {
    const found = await loadPipeline(req, res, { manage: true });
    if (!found) return;
    const all = await store.listPipelines(dataDir, found.ws.id);
    if (all.length <= 1) return res.status(409).json({ error: 'A business keeps at least one pipeline.' });
    const n = await store.countByPipeline(dataDir, found.pipe.id);
    if (n) return res.status(409).json({ error: `This pipeline still has ${n} deal(s). Move or delete them first.` });
    await store.deletePipeline(dataDir, found.pipe.id);
    res.json({ ok: true });
  }));

  /* ---------- deals ---------- */
  router.post('/', wrap(async (req, res) => {
    const b = req.body || {};
    const a = await access(req, res, b.workspaceId);
    if (!a) return;
    const { pipe } = await pickPipeline(a.ws.id, String(b.pipelineId || ''));
    if (b.pipelineId && pipe.id !== b.pipelineId) return res.status(400).json({ error: 'Pipeline not found.' });
    const stage = b.stageId ? pipe.stages.find((s) => s.id === b.stageId) : pipe.stages.find((s) => s.kind === 'open') || pipe.stages[0];
    if (!stage) return res.status(400).json({ error: 'That stage isn\'t in this pipeline.' });
    const clean = store.cleanDealFields(b, { partial: false });
    if (clean.error) return res.status(400).json({ error: clean.error });
    const links = await checkLinks({ ...b, ownerId: b.ownerId === undefined ? req.user.id : b.ownerId }, a, req.user);
    if (links.error) return res.status(400).json({ error: links.error });
    const f = { ...clean.fields, ...links.fields };
    const deal = await store.createDeal(dataDir, {
      workspaceId: a.ws.id, pipelineId: pipe.id, stage,
      title: f.title, value_cents: f.value_cents, currency: f.currency || pipe.currency || 'INR',
      expected_close: f.expected_close, notes: f.notes,
      contactId: f.contact_id, conversationId: f.conversation_id, ownerId: f.owner_id, createdBy: String(req.user.id),
    });
    await syncCommonDeal(deal);
    res.status(201).json({ deal: (await wireDeals([deal]))[0] });
  }));

  router.patch('/:id', wrap(async (req, res) => {
    const found = await loadDeal(req, res);
    if (!found) return;
    const b = req.body || {};
    const clean = store.cleanDealFields(b);
    if (clean.error) return res.status(400).json({ error: clean.error });
    const links = await checkLinks(b, found, req.user);
    if (links.error) return res.status(400).json({ error: links.error });
    const deal = await store.updateDeal(dataDir, found.deal.id, { ...clean.fields, ...links.fields });
    await syncCommonDeal(deal);
    res.json({ deal: (await wireDeals([deal]))[0] });
  }));

  router.post('/:id/move', wrap(async (req, res) => {
    const found = await loadDeal(req, res);
    if (!found) return;
    const b = req.body || {};
    const stage = await store.getStage(dataDir, String(b.stageId || ''));
    if (!stage || stage.pipeline_id !== found.deal.pipeline_id) return res.status(400).json({ error: 'That stage isn\'t in this deal\'s pipeline.' });
    const index = b.index == null || b.index === '' ? null : Number(b.index);
    const deal = await store.moveDeal(dataDir, found.deal.id, stage, Number.isFinite(index) ? index : null);
    await syncCommonDeal(deal);
    res.json({ deal: (await wireDeals([deal]))[0] });
  }));

  router.delete('/:id', wrap(async (req, res) => {
    const found = await loadDeal(req, res);
    if (!found) return;
    const me = String(req.user.id);
    if (!found.manage && found.deal.created_by !== me && found.deal.owner_id !== me) {
      return res.status(403).json({ error: 'Only the deal\'s owner, its creator or the workspace owner can delete it.' });
    }
    await store.deleteDeal(dataDir, found.deal.id);
    await removeCommonDeal(found.deal.id);
    res.json({ ok: true });
  }));

  return router;
}

module.exports = { createDealsRouter };
