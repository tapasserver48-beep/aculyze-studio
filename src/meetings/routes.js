/**
 * /api/meetings — Meeting Prep (Phase 04.5.4): list upcoming Google Calendar
 * events and generate a cited prep brief for a meeting (research + the event's
 * own details). Briefs are saved per user and export to PDF / Word.
 *
 *   GET    /upcoming          → { connected, events }   (calendar read)
 *   POST   /brief   { title, company?, when?, location?, attendees?, agenda?, eventId? } → stream
 *   GET    /briefs            → { briefs: [summary] }
 *   GET    /briefs/:id        → { brief }
 *   PATCH  /briefs/:id        { title }
 *   DELETE /briefs/:id
 *   GET    /briefs/:id/export?format=pdf|docx
 */

const express = require('express');
const { requireUser } = require('../auth/session');
const { ensureUid } = require('../integrations/store');
const { IntegrationManager } = require('../integrations/manager');
const { composeBrief } = require('./brief');
const store = require('./store');

function normalizeEvents(raw) {
  return (raw || []).map((e) => ({
    id: e.id || '',
    title: e.summary || '(untitled event)',
    start: (e.start && (e.start.dateTime || e.start.date)) || '',
    end: (e.end && (e.end.dateTime || e.end.date)) || '',
    location: e.location || '',
    description: String(e.description || '').slice(0, 2000),
    organizer: (e.organizer && (e.organizer.displayName || e.organizer.email)) || '',
    attendees: (e.attendees || []).filter((a) => !a.self && !a.resource).slice(0, 25).map((a) => ({ name: a.displayName || '', email: a.email || '' })),
    htmlLink: e.htmlLink || '',
  })).filter((e) => e.title);
}

/** Best guess at the "other company" from attendee email domains (not ours / free mail). */
function guessCompany(events, event) {
  const FREE = /gmail|outlook|hotmail|yahoo|icloud|proton|live|aol/i;
  const domains = (event.attendees || []).map((a) => (a.email.split('@')[1] || '')).filter((d) => d && !FREE.test(d));
  if (!domains.length) return '';
  const host = domains[0].replace(/\.(com|co|io|in|org|net|ai|app)(\.[a-z]{2})?$/i, '');
  return host.charAt(0).toUpperCase() + host.slice(1);
}

function createMeetingsRouter({ dataDir, llm, searchProvider }) {
  const router = express.Router();
  router.use(requireUser);
  const uid = (req) => req.user.id;
  const manager = new IntegrationManager({ dataDir, env: process.env, provider: llm });

  router.get('/upcoming', async (req, res) => {
    const integrationUid = ensureUid(req, res);
    const now = new Date();
    const from = now.toISOString().slice(0, 10);
    const to = new Date(now.getTime() + 14 * 86400000).toISOString().slice(0, 10);
    try {
      const out = await manager.runTool(integrationUid, 'calendar.list_events', { from, to, max: 20 });
      res.json({ connected: true, events: normalizeEvents(out.raw) });
    } catch (err) {
      if (err && err.code === 'not_connected') return res.json({ connected: false, events: [] });
      res.status(502).json({ error: err.message || 'Could not read your calendar.' });
    }
  });

  router.post('/brief', async (req, res) => {
    const b = req.body || {};
    const title = String(b.title || '').trim();
    const company = String(b.company || '').trim();
    if (!title && !company) return res.status(400).json({ error: 'A meeting title or company is required.' });
    if (company && !searchProvider) return res.status(503).json({ error: 'Web search is not configured on this server.' });

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    const meeting = { title, company, when: b.when, location: b.location, attendees: Array.isArray(b.attendees) ? b.attendees : [], agenda: b.agenda };
    try {
      const out = await composeBrief({ meeting, searchProvider, llm, signal: abort.signal, onProgress: (p) => send('progress', p), onToken: (t) => send('token', { t }) });
      const record = store.save(dataDir, uid(req), { ...meeting, brief: out.brief, sources: out.sources, queries: out.queries, pagesRead: out.pagesRead, grounded: out.grounded });
      send('result', { ...out, record });
    } catch (err) {
      if (!abort.signal.aborted) send('error', { error: String(err.message || err).slice(0, 300) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  router.get('/briefs', (req, res) => res.json({ briefs: store.list(dataDir, uid(req)) }));
  router.get('/briefs/:id', (req, res) => {
    const b = store.get(dataDir, uid(req), req.params.id);
    if (!b) return res.status(404).json({ error: 'Brief not found.' });
    res.json({ brief: b });
  });
  router.patch('/briefs/:id', (req, res) => {
    const b = store.rename(dataDir, uid(req), req.params.id, (req.body && req.body.title) || '');
    if (!b) return res.status(404).json({ error: 'Brief not found.' });
    res.json({ brief: b });
  });
  router.delete('/briefs/:id', (req, res) => {
    if (!store.remove(dataDir, uid(req), req.params.id)) return res.status(404).json({ error: 'Brief not found.' });
    res.json({ removed: true });
  });
  router.get('/briefs/:id/export', async (req, res) => {
    const b = store.get(dataDir, uid(req), req.params.id);
    if (!b) return res.status(404).json({ error: 'Brief not found.' });
    const format = String(req.query.format || 'pdf').toLowerCase();
    if (!['pdf', 'docx'].includes(format)) return res.status(400).json({ error: 'format must be pdf or docx.' });
    try {
      const out = await require('../documents/render').renderDocument({ markdown: store.toMarkdown(b), format, title: b.title });
      res.json({ filename: out.filename, mime: out.mime, format: out.format, title: out.title, size: out.buffer.length, data: out.buffer.toString('base64') });
    } catch (err) {
      res.status(500).json({ error: `Could not export the brief: ${err.message}` });
    }
  });

  return router;
}

module.exports = { createMeetingsRouter, normalizeEvents, guessCompany };
