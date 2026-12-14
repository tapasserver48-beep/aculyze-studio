/**
 * /api/whatsapp — WhatsApp Cloud API (Phase 05.2 D).
 *
 * Public (Meta calls these; no sign-in):
 *   GET  /webhook   verify-token handshake (WA_VERIFY_TOKEN)
 *   POST /webhook   signed by Meta (META_APP_SECRET, raw body; fails closed)
 *
 * Staff (page permission `customer`; changes need the workspace owner or an admin):
 *   GET    /setup                               webhook URL, env readiness, numbers you can see
 *   PUT    /workspaces/:id/account              { phoneNumberId, wabaId, token? }  connect / update
 *   DELETE /workspaces/:id/account              disconnect (chats stay)
 *   POST   /workspaces/:id/account/test         check the token and number with Meta
 *   POST   /workspaces/:id/templates/sync       fetch templates from Meta
 *   GET    /workspaces/:id/templates            stored templates
 *
 * The raw-body parser for /webhook is mounted in server.js before express.json.
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const { getWorkspace, listWorkspaces } = require('../customerExecutive/store');
const { listChatbots } = require('../customerExecutive/chatbots');
const { createAiTurn } = require('../customerExecutive/aiTurn');
const { verifySignature, verifyToken, appSecrets } = require('./signature');
const { createInboundHandler } = require('./inbound');
const graph = require('./graph');
const store = require('./store');

const isAdmin = (user) => ['founder', 'admin'].includes(user && user.role);

function createWhatsAppRouter({ dataDir, llm = null }) {
  const router = express.Router();
  const aiTurn = createAiTurn({ dataDir, llm });
  const inbound = createInboundHandler({ dataDir, aiTurn });
  const pending = new Set();
  let warnedNoSecret = false;

  /* ---------------- Meta webhook (public) ---------------- */
  router.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const challenge = String(req.query['hub.challenge'] || '');
    if (mode === 'subscribe' && verifyToken(String(req.query['hub.verify_token'] || '')) && /^[\w-]{1,200}$/.test(challenge)) {
      return res.type('text/plain').send(challenge);
    }
    res.sendStatus(403);
  });

  router.post('/webhook', (req, res) => {
    if (!appSecrets().length) {
      if (!warnedNoSecret) { console.warn('[whatsapp] META_APP_SECRET is not set: webhooks are refused.'); warnedNoSecret = true; }
      return res.sendStatus(503);
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    if (!raw || !verifySignature(raw, req.get('X-Hub-Signature-256'))) return res.sendStatus(401);
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return res.sendStatus(400); }
    // Answer Meta at once (it retries slow webhooks), then do the work.
    res.sendStatus(200);
    const job = inbound.process(body).catch((e) => console.error('[whatsapp] webhook failed:', e.message))
      .finally(() => pending.delete(job));
    pending.add(job);
  });

  /* ---------------- staff ---------------- */
  router.use(requirePage('customer'));
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    if (e instanceof graph.GraphError) return res.status(e.status || 502).json({ error: e.message });
    console.error('[whatsapp]', e.message);
    res.status(500).json({ error: 'Something went wrong with WhatsApp.' });
  });

  async function manageable(req, res) {
    const ws = await getWorkspace(dataDir, String(req.params.id || ''));
    if (!ws) { res.status(404).json({ error: 'Workspace not found' }); return null; }
    if (!isAdmin(req.user) && ws.creator_id !== req.user.id) {
      res.status(403).json({ error: 'Only the workspace owner or an admin can change its WhatsApp number.' });
      return null;
    }
    return ws;
  }

  function webhookUrl(req) {
    const base = String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
    if (base) return `${base}/api/whatsapp/webhook`;
    const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    return `${proto}://${req.get('host')}/api/whatsapp/webhook`;
  }

  router.get('/setup', wrap(async (req, res) => {
    const workspaces = await listWorkspaces(dataDir, isAdmin(req.user) ? {} : { creatorId: req.user.id });
    const accounts = [];
    for (const w of workspaces) {
      const a = await store.getAccountByWorkspace(dataDir, w.id);
      accounts.push({ workspaceId: w.id, workspaceName: w.name, account: store.wireAccount(a) });
    }
    res.json({
      webhookUrl: webhookUrl(req),
      appSecretSet: appSecrets().length > 0,
      verifyTokenSet: !!process.env.WA_VERIFY_TOKEN,
      workspaces: accounts,
    });
  }));

  router.put('/workspaces/:id/account', wrap(async (req, res) => {
    const ws = await manageable(req, res);
    if (!ws) return;
    const b = req.body || {};
    const phoneNumberId = String(b.phoneNumberId || '').trim();
    const wabaId = String(b.wabaId || '').trim();
    const token = String(b.token || '').trim();
    const existing = await store.getAccountByWorkspace(dataDir, ws.id);
    if (!phoneNumberId) return res.status(400).json({ error: 'Paste the phone number id from Meta.' });
    if (wabaId && !/^\d{5,30}$/.test(wabaId)) return res.status(400).json({ error: 'The WhatsApp Business Account id should be a long number.' });
    if (!token && !existing) return res.status(400).json({ error: 'Paste the permanent access token.' });
    if (token && (token.length < 20 || token.length > 1000 || /\s/.test(token))) return res.status(400).json({ error: 'That access token does not look right.' });
    const bots = await listChatbots(dataDir, ws.id);
    const chatbot = bots.find((x) => x.id === b.chatbotId) || bots[0];
    if (!chatbot) return res.status(400).json({ error: 'Set up the website assistant first: it answers WhatsApp too.' });

    // Prove the token works for this number before saving anything.
    const useToken = token || store.tokenOf(dataDir, existing);
    const info = await graph.getPhoneNumber(useToken, phoneNumberId);
    const r = await store.saveAccount(dataDir, {
      workspaceId: ws.id, chatbotId: chatbot.id, phoneNumberId, wabaId: wabaId || null, token: token || null,
      displayPhone: info.displayPhone, verifiedName: info.verifiedName, userId: req.user.id,
    });
    if (r.error) return res.status(409).json({ error: r.error });
    res.json({ account: store.wireAccount(r.account) });
  }));

  router.delete('/workspaces/:id/account', wrap(async (req, res) => {
    const ws = await manageable(req, res);
    if (!ws) return;
    const a = await store.getAccountByWorkspace(dataDir, ws.id);
    if (a) await store.deleteAccount(dataDir, a.id);
    res.json({ ok: true });
  }));

  router.post('/workspaces/:id/account/test', wrap(async (req, res) => {
    const ws = await manageable(req, res);
    if (!ws) return;
    const a = await store.getAccountByWorkspace(dataDir, ws.id);
    if (!a) return res.status(404).json({ error: 'No WhatsApp number is connected.' });
    const token = store.tokenOf(dataDir, a);
    if (!token) return res.status(400).json({ error: 'The saved token can\'t be read any more (the encryption key changed). Paste it again.' });
    const info = await graph.getPhoneNumber(token, a.phone_number_id);
    res.json({ ok: true, displayPhone: info.displayPhone, verifiedName: info.verifiedName, quality: info.quality });
  }));

  router.post('/workspaces/:id/templates/sync', wrap(async (req, res) => {
    const ws = await manageable(req, res);
    if (!ws) return;
    const a = await store.getAccountByWorkspace(dataDir, ws.id);
    if (!a) return res.status(404).json({ error: 'No WhatsApp number is connected.' });
    if (!a.waba_id) return res.status(400).json({ error: 'Add the WhatsApp Business Account id to fetch templates.' });
    const list = await graph.listTemplates(store.tokenOf(dataDir, a), a.waba_id);
    const rows = await store.replaceTemplates(dataDir, a.id, list);
    res.json({ templates: rows.map(store.wireTemplate) });
  }));

  router.get('/workspaces/:id/templates', wrap(async (req, res) => {
    const ws = await manageable(req, res);
    if (!ws) return;
    const a = await store.getAccountByWorkspace(dataDir, ws.id);
    res.json({ templates: a ? (await store.listTemplates(dataDir, a.id)).map(store.wireTemplate) : [] });
  }));

  /** Tests: wait until webhook work started so far has finished. */
  router.idle = () => Promise.all([...pending]);
  return router;
}

module.exports = { createWhatsAppRouter };
