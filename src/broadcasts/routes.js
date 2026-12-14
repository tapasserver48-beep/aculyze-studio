/**
 * /api/broadcasts — WhatsApp broadcasts (Phase 05.2 E).
 * Page permission `customer`; only the workspace owner or an admin.
 *
 *   GET  /?workspaceId=                          list (newest first, with counts) + sendable templates + tags
 *   GET  /audience?workspaceId=&tagIds=a,b       who would get it (counts + why others don't)
 *   POST /                                       { workspaceId, name, templateId, tagIds, vars, scheduledAt? }
 *   GET  /:id                                    one broadcast, counts and recipients
 *   POST /:id/cancel                             stop it (messages already sent stay sent)
 *
 * The sending itself is ./worker.js.
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const { getWorkspace } = require('../customerExecutive/store');
const waStore = require('../whatsapp/store');
const crm = require('../customerInbox/crm');
const { renderTemplate } = require('../whatsapp/send');
const store = require('./store');
const audience = require('./audience');

const isAdmin = (user) => ['founder', 'admin'].includes(user && user.role);
const MAX_RECIPIENTS = Number(process.env.BROADCAST_MAX_RECIPIENTS) || 10000;
const MAX_AHEAD_MS = 30 * 24 * 60 * 60 * 1000;

function wire(b, counts) {
  return {
    id: b.id, name: b.name, status: b.status,
    template: { id: b.template_id, name: b.template_name, language: b.language, body: b.body || '' },
    tagIds: b.tag_ids || [], vars: b.var_map || [],
    scheduledAt: Number(b.scheduled_at) || null, startedAt: Number(b.started_at) || null,
    finishedAt: Number(b.finished_at) || null, createdAt: Number(b.created_at) || null,
    error: b.error_text || null, counts: counts || null,
  };
}

function createBroadcastsRouter({ dataDir }) {
  const router = express.Router();
  router.use(requirePage('customer'));
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    console.error('[broadcasts]', e.message);
    res.status(500).json({ error: 'Something went wrong with broadcasts.' });
  });

  async function manageable(req, res, workspaceId) {
    const ws = workspaceId ? await getWorkspace(dataDir, String(workspaceId)) : null;
    if (!ws) { res.status(404).json({ error: 'Workspace not found' }); return null; }
    if (!isAdmin(req.user) && ws.creator_id !== req.user.id) {
      res.status(403).json({ error: 'Only the workspace owner or an admin can send broadcasts.' });
      return null;
    }
    return ws;
  }
  const tagList = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter(Boolean).slice(0, 20);

  async function loadBroadcast(req, res) {
    const b = await store.getBroadcast(dataDir, String(req.params.id || ''));
    if (!b) { res.status(404).json({ error: 'Broadcast not found' }); return null; }
    return (await manageable(req, res, b.workspace_id)) ? b : null;
  }

  router.get('/', wrap(async (req, res) => {
    const ws = await manageable(req, res, req.query.workspaceId);
    if (!ws) return;
    const list = await store.listBroadcasts(dataDir, ws.id);
    const out = [];
    for (const b of list) out.push(wire(b, await store.countRecipients(dataDir, b.id)));
    const account = await waStore.getAccountByWorkspace(dataDir, ws.id);
    const templates = account ? (await waStore.listTemplates(dataDir, account.id)).map(waStore.wireTemplate).filter((t) => t.sendable) : [];
    const tags = (await crm.listTags(dataDir, ws.id)).map((t) => ({ id: t.id, name: t.name, color: t.color }));
    res.json({ broadcasts: out, hasWhatsApp: !!account, templates, tags });
  }));

  router.get('/audience', wrap(async (req, res) => {
    const ws = await manageable(req, res, req.query.workspaceId);
    if (!ws) return;
    const { counts } = await audience.buildAudience(dataDir, ws.id, tagList(req.query.tagIds));
    res.json({ counts });
  }));

  router.post('/', wrap(async (req, res) => {
    const b = req.body || {};
    const ws = await manageable(req, res, b.workspaceId);
    if (!ws) return;
    const account = await waStore.getAccountByWorkspace(dataDir, ws.id);
    if (!account) return res.status(400).json({ error: 'Connect a WhatsApp number first (Customer Executive › WhatsApp).' });
    const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!name) return res.status(400).json({ error: 'Give the broadcast a name.' });
    const template = await waStore.getTemplate(dataDir, String(b.templateId || ''));
    if (!template || template.account_id !== account.id) return res.status(400).json({ error: 'Choose a template.' });
    const tw = waStore.wireTemplate(template);
    if (!tw.sendable) return res.status(400).json({ error: 'That template can\'t be sent: it must be approved by Meta and have no media header or link variables.' });
    const vm = audience.cleanVarMap(b.vars, tw.variables);
    if (vm.error) return res.status(400).json({ error: vm.error });

    let scheduledAt = Date.now();
    if (b.scheduledAt != null && b.scheduledAt !== '') {
      const t = Number(b.scheduledAt);
      if (!Number.isFinite(t)) return res.status(400).json({ error: 'That send time isn\'t valid.' });
      if (t > Date.now() + MAX_AHEAD_MS) return res.status(400).json({ error: 'Schedule at most 30 days ahead.' });
      if (t > Date.now()) scheduledAt = t;
    }

    const tagIds = tagList(b.tagIds);
    const tags = new Set((await crm.listTags(dataDir, ws.id)).map((t) => t.id));
    if (tagIds.some((t) => !tags.has(t))) return res.status(400).json({ error: 'One of the tags no longer exists. Reload and try again.' });
    const { recipients, counts } = await audience.buildAudience(dataDir, ws.id, tagIds, vm.varMap);
    if (!counts.sendable) return res.status(400).json({ error: 'Nobody in this audience can get it: no opted-in contacts with a full phone number (+country code).', counts });
    if (recipients.length > MAX_RECIPIENTS) return res.status(400).json({ error: `At most ${MAX_RECIPIENTS} people per broadcast. Narrow it with tags.`, counts });

    const row = await store.createBroadcast(dataDir, {
      workspaceId: ws.id, accountId: account.id, name, templateId: template.id, templateName: template.name,
      language: template.language, body: template.body, varMap: vm.varMap, tagIds, scheduledAt, createdBy: req.user.id,
    }, recipients);
    res.status(201).json({ broadcast: wire(row, await store.countRecipients(dataDir, row.id)), counts });
  }));

  router.get('/:id', wrap(async (req, res) => {
    const b = await loadBroadcast(req, res);
    if (!b) return;
    const recipients = await store.listRecipients(dataDir, b.id, { limit: 2000 });
    res.json({
      broadcast: wire(b, await store.countRecipients(dataDir, b.id)),
      recipients: recipients.map((r) => ({
        id: r.id, contactId: r.contact_id, name: r.name || null, phone: `+${r.phone}`, status: r.status,
        error: r.error_text || null, sentAt: Number(r.sent_at) || null, updatedAt: Number(r.updated_at) || null,
        text: renderTemplate(b.body, r.params || []),
      })),
    });
  }));

  router.post('/:id/cancel', wrap(async (req, res) => {
    const b = await loadBroadcast(req, res);
    if (!b) return;
    const done = await store.setBroadcastStatus(dataDir, b.id, 'cancelled', { from: ['scheduled', 'sending'] });
    if (!done) return res.status(409).json({ error: 'This broadcast has already finished.' });
    res.json({ broadcast: wire(done, await store.countRecipients(dataDir, b.id)) });
  }));

  return router;
}

module.exports = { createBroadcastsRouter };
