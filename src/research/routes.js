/**
 * /api/research (Phase 04.4 Stage C) — Zara web research, streamed.
 *
 *   POST /ask   { question, history? }  →  text/event-stream
 *     event: progress  { stage, text, query?, url? }
 *     event: token     { t }              (answer text as it is written)
 *     event: result    { answer, sources[{n,title,url,site}], queries, pagesRead, grounded, tookMs }
 *     event: error     { error }
 *   POST /needs { text } → { web: boolean }  (time-sensitive question?)
 */

const express = require('express');
const { requireUser } = require('../auth/session');
const { deepResearch, needsWeb } = require('./deepResearch');

function createResearchRouter({ searchProvider, llm }) {
  const router = express.Router();
  router.use(requireUser);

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

  return router;
}

module.exports = { createResearchRouter };
