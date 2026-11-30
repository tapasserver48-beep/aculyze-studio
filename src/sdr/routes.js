/**
 * /api/sdr — Sales Development Rep (Phase 04.5.2): research a company and draft
 * an outreach email, then manage saved outreach. Sending the email is NOT here:
 * the page sends through the Gmail integration, which requires human approval.
 *
 *   POST   /draft   { company, person?, role?, goal?, context?, tone?, to? } → stream
 *            progress / token (email body) / result { ...compose, record }
 *   GET    /outreach            → { outreach: [summary] }
 *   GET    /outreach/:id        → { record }
 *   PATCH  /outreach/:id        { email?, to?, status? }
 *   DELETE /outreach/:id
 */

const express = require('express');
const { requireUser } = require('../auth/session');
const { composeOutreach } = require('./compose');
const store = require('./store');

function createSdrRouter({ searchProvider, llm, dataDir }) {
  const router = express.Router();
  router.use(requireUser);
  const uid = (req) => req.user.id;

  router.post('/draft', async (req, res) => {
    const b = req.body || {};
    const company = String(b.company || '').trim();
    if (!company) return res.status(400).json({ error: 'A company name is required.' });
    if (!searchProvider) return res.status(503).json({ error: 'Web search is not configured on this server.' });

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      const out = await composeOutreach({
        company, person: b.person, role: b.role, goal: b.goal, context: b.context, tone: b.tone,
        fromName: req.user.name || '', searchProvider, llm, signal: abort.signal,
        onProgress: (p) => send('progress', p),
        onToken: (t) => send('token', { t }),
      });
      const record = store.save(dataDir, uid(req), {
        company, person: b.person, role: b.role, goal: b.goal, to: b.to,
        brief: out.brief, sources: out.sources, email: out.email, queries: out.queries, pagesRead: out.pagesRead, grounded: out.grounded,
      });
      send('result', { ...out, record });
    } catch (err) {
      if (!abort.signal.aborted) send('error', { error: String(err.message || err).slice(0, 300) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  router.get('/outreach', (req, res) => res.json({ outreach: store.list(dataDir, uid(req)) }));

  router.get('/outreach/:id', (req, res) => {
    const r = store.get(dataDir, uid(req), req.params.id);
    if (!r) return res.status(404).json({ error: 'Outreach not found.' });
    res.json({ record: r });
  });

  router.patch('/outreach/:id', (req, res) => {
    const r = store.update(dataDir, uid(req), req.params.id, req.body || {});
    if (!r) return res.status(404).json({ error: 'Outreach not found.' });
    res.json({ record: r });
  });

  router.delete('/outreach/:id', (req, res) => {
    if (!store.remove(dataDir, uid(req), req.params.id)) return res.status(404).json({ error: 'Outreach not found.' });
    res.json({ removed: true });
  });

  return router;
}

module.exports = { createSdrRouter };
