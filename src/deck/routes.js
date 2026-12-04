'use strict';
/**
 * /api/deck — Deck Designer (Phase 05.1): turn a brief (and optional pasted
 * source + chart data) into a themed, editable PowerPoint, then manage and
 * re-download saved decks.
 *
 *   GET    /themes                 → { themes: [...] }
 *   POST   /draft  { topic, audience?, tone?, slideCount?, source?, theme?,
 *                    charts?: [{ title, chart }] }  → SSE: progress / result
 *   GET    /decks                  → { decks: [summary] }
 *   GET    /decks/:id              → { record }
 *   PATCH  /decks/:id  { deck?, theme?, title? }     (re-validated)
 *   DELETE /decks/:id
 *   POST   /render { id } | { deck, theme? }  → .pptx download
 */
const express = require('express');
const { requireUser } = require('../auth/session');
const { composeDeck } = require('./compose');
const { renderDeck } = require('./renderDeck');
const { normalizeDeck, normChart } = require('./spec');
const { listThemes } = require('./themes');
const store = require('./store');

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const fileStem = (s) => String(s || 'deck').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'deck';

/** Client-supplied chart slides → validated deck chart slides. */
function chartSlides(raw) {
  if (!Array.isArray(raw)) return [];
  const warn = [];
  return raw.slice(0, 12).map((c, i) => ({
    layout: 'chart',
    title: String((c && c.title) || `Chart ${i + 1}`).slice(0, 120),
    chart: normChart((c && c.chart) || c, warn, `chart ${i + 1}`),
    notes: c && c.notes ? String(c.notes).slice(0, 1000) : undefined,
  })).filter((s) => s.chart.categories.length && s.chart.series.length);
}

function createDeckRouter({ llm, dataDir }) {
  const router = express.Router();
  router.use(requireUser);
  const uid = (req) => req.user.id;

  router.get('/themes', (_req, res) => res.json({ themes: listThemes() }));

  router.post('/draft', async (req, res) => {
    const b = req.body || {};
    const topic = String(b.topic || '').trim();
    if (!topic) return res.status(400).json({ error: 'A topic or brief is required.' });

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    try {
      const out = await composeDeck({
        topic, audience: b.audience, tone: b.tone, slideCount: b.slideCount, source: b.source, theme: b.theme,
        extraChartSlides: chartSlides(b.charts),
        llm, signal: abort.signal,
        onProgress: (p) => send('progress', p),
      });
      const record = store.save(dataDir, uid(req), {
        title: out.deck.title, topic, audience: b.audience, tone: b.tone, theme: out.theme,
        deck: out.deck, warnings: out.warnings, outline: out.outline,
      });
      send('result', { theme: out.theme, warnings: out.warnings, outline: out.outline, tookMs: out.tookMs, record });
    } catch (err) {
      if (!abort.signal.aborted) send('error', { error: String(err.message || err).slice(0, 300) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  router.get('/decks', (req, res) => res.json({ decks: store.list(dataDir, uid(req)) }));

  router.get('/decks/:id', (req, res) => {
    const r = store.get(dataDir, uid(req), req.params.id);
    if (!r) return res.status(404).json({ error: 'Deck not found.' });
    res.json({ record: r });
  });

  router.patch('/decks/:id', (req, res) => {
    const b = req.body || {};
    const patch = {};
    // Re-validate any edited spec / theme so a hand-edit can't render garbage.
    if (b.deck || b.theme) {
      const current = store.get(dataDir, uid(req), req.params.id);
      if (!current) return res.status(404).json({ error: 'Deck not found.' });
      const { deck, warnings } = normalizeDeck(b.deck || current.deck, { theme: b.theme || current.theme });
      patch.deck = deck; patch.theme = deck.theme; patch.warnings = warnings;
      patch.outline = deck.slides.map((s) => ({ layout: s.layout, title: s.title || '' }));
    }
    if (typeof b.title === 'string' && b.title) patch.title = b.title;
    const r = store.update(dataDir, uid(req), req.params.id, patch);
    if (!r) return res.status(404).json({ error: 'Deck not found.' });
    res.json({ record: r });
  });

  router.delete('/decks/:id', (req, res) => {
    if (!store.remove(dataDir, uid(req), req.params.id)) return res.status(404).json({ error: 'Deck not found.' });
    res.json({ removed: true });
  });

  router.post('/render', async (req, res) => {
    const b = req.body || {};
    let spec;
    let theme = b.theme;
    if (b.id) {
      const rec = store.get(dataDir, uid(req), b.id);
      if (!rec) return res.status(404).json({ error: 'Deck not found.' });
      spec = rec.deck; theme = theme || rec.theme;
    } else if (b.deck && typeof b.deck === 'object') {
      spec = b.deck;
    } else {
      return res.status(400).json({ error: 'Provide a saved deck id or a deck spec.' });
    }
    try {
      const { buffer, deck } = await renderDeck(spec, { theme });
      res.setHeader('Content-Type', PPTX_MIME);
      res.setHeader('Content-Disposition', `attachment; filename="${fileStem(deck.title)}.pptx"`);
      res.setHeader('Content-Length', buffer.length);
      res.end(buffer);
    } catch (err) {
      res.status(500).json({ error: `Could not render the deck: ${String(err.message || err).slice(0, 200)}` });
    }
  });

  return router;
}

module.exports = { createDeckRouter, chartSlides };
