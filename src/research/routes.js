/**
 * /api/research — Zara web research (Stage C) + the Research Analyst's saved
 * reports (Phase 04.5).
 *
 *   POST /ask    { question, history? }  → stream (progress, token, result, error)
 *   POST /needs  { text } → { web }
 *   POST /report { brief, title?, save? } → stream; on finish saves and the
 *          result event carries { ...research, report }
 *   GET    /reports        → { reports: [summary] }
 *   GET    /reports/:id     → { report }
 *   PATCH  /reports/:id     { title }
 *   DELETE /reports/:id
 *   GET    /reports/:id/export?format=pdf|docx → file { filename, mime, data(base64) }
 */

const express = require('express');
const { requireUser } = require('../auth/session');
const { deepResearch, needsWeb } = require('./deepResearch');
const reports = require('./reports');

function createResearchRouter({ searchProvider, llm, dataDir }) {
  const router = express.Router();
  router.use(requireUser);
  const uid = (req) => req.user.id;

  router.post('/needs', (req, res) => res.json({ web: needsWeb(req.body && req.body.text) }));

  router.post('/ask', async (req, res) => {
    const question = String((req.body && req.body.question) || '').trim();
    if (!question) return res.status(400).json({ error: 'A question is required.' });
    if (!searchProvider) return res.status(503).json({ error: 'Web search is not configured on this server.' });

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    const history = Array.isArray(req.body && req.body.history) ? req.body.history.slice(-6) : [];
    try {
      const out = await deepResearch(question, {
        searchProvider,
        llm,
        history,
        signal: abort.signal,
        onProgress: (p) => send('progress', p),
        onToken: (t) => send('token', { t }),
      });
      send('result', out);
    } catch (err) {
      if (!abort.signal.aborted) send('error', { error: String(err.message || err).slice(0, 300) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // Research Analyst: run a deeper, sectioned report and (by default) save it.
  router.post('/report', async (req, res) => {
    const brief = String((req.body && req.body.brief) || '').trim();
    if (!brief) return res.status(400).json({ error: 'A research brief is required.' });
    if (!searchProvider) return res.status(503).json({ error: 'Web search is not configured on this server.' });
    const doSave = !req.body || req.body.save !== false;

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      const out = await deepResearch(brief, {
        searchProvider, llm, style: 'report', maxPages: 8,
        signal: abort.signal,
        onProgress: (p) => send('progress', p),
        onToken: (t) => send('token', { t }),
      });
      let report = null;
      if (doSave && out.grounded) {
        report = reports.save(dataDir, uid(req), {
          title: out.title || (req.body && req.body.title) || brief,
          brief, markdown: out.answer, sources: out.sources, queries: out.queries, pagesRead: out.pagesRead, grounded: out.grounded,
        });
      }
      send('result', { ...out, report });
    } catch (err) {
      if (!abort.signal.aborted) send('error', { error: String(err.message || err).slice(0, 300) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  router.get('/reports', (req, res) => res.json({ reports: reports.list(dataDir, uid(req)) }));

  router.get('/reports/:id', (req, res) => {
    const r = reports.get(dataDir, uid(req), req.params.id);
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    res.json({ report: r });
  });

  router.patch('/reports/:id', (req, res) => {
    const r = reports.rename(dataDir, uid(req), req.params.id, (req.body && req.body.title) || '');
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    res.json({ report: r });
  });

  router.delete('/reports/:id', (req, res) => {
    if (!reports.remove(dataDir, uid(req), req.params.id)) return res.status(404).json({ error: 'Report not found.' });
    res.json({ removed: true });
  });

  router.get('/reports/:id/export', async (req, res) => {
    const r = reports.get(dataDir, uid(req), req.params.id);
    if (!r) return res.status(404).json({ error: 'Report not found.' });
    const format = String(req.query.format || 'pdf').toLowerCase();
    if (!['pdf', 'docx'].includes(format)) return res.status(400).json({ error: 'format must be pdf or docx.' });
    try {
      const out = await require('../documents/render').renderDocument({ markdown: reports.toMarkdown(r), format, title: r.title });
      res.json({ filename: out.filename, mime: out.mime, format: out.format, title: out.title, size: out.buffer.length, data: out.buffer.toString('base64') });
    } catch (err) {
      res.status(500).json({ error: `Could not export the report: ${err.message}` });
    }
  });

  return router;
}

module.exports = { createResearchRouter };
