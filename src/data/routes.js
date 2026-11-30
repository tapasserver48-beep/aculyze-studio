/**
 * /api/data — Data Analyst (Phase 04.5.3). The client parses the spreadsheet
 * and uploads rows; the dataset lives in server memory for the session only.
 * Questions are planned by the AI and computed by the engine (no invented
 * numbers). Nothing is persisted.
 *
 *   POST   /dataset      { name, columns, rows } → { datasetId, profile, suggestions }
 *   POST   /analyze      { datasetId, question } → { answer, plan, result }
 *   DELETE /dataset/:id
 */

const express = require('express');
const { requireUser } = require('../auth/session');
const store = require('./store');
const { analyze, suggestQuestions } = require('./planner');

function createDataRouter({ llm }) {
  const router = express.Router();
  router.use(requireUser);
  const uid = (req) => req.user.id;

  router.post('/dataset', (req, res) => {
    const { name, columns, rows } = req.body || {};
    try {
      const { id, profile } = store.create(uid(req), { name, columns, rows });
      res.status(201).json({ datasetId: id, profile, suggestions: suggestQuestions(profile) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/analyze', async (req, res) => {
    const { datasetId, question } = req.body || {};
    const dataset = store.get(uid(req), String(datasetId || ''));
    if (!dataset) return res.status(404).json({ error: 'Dataset not found — please upload the file again.' });
    if (!llm) return res.status(503).json({ error: 'No AI model is configured.' });
    try {
      const out = await analyze({ dataset, question, llm });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/dataset/:id', (req, res) => {
    res.json({ removed: store.remove(uid(req), req.params.id) });
  });

  return router;
}

module.exports = { createDataRouter };
