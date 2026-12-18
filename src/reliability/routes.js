/**
 * /api/reliability — the reliability dashboard, for admins and founders only.
 *   GET /summary?days=7|30   the six measures and the latest failures
 */
const express = require('express');
const { requireUser } = require('../auth/session');
const { requireRole } = require('../auth/authorize');
const dashboard = require('./dashboard');

function createReliabilityRouter() {
  const router = express.Router();
  router.use(requireUser, requireRole(['admin', 'founder']));
  router.get('/summary', async (req, res) => {
    try {
      res.json({ summary: await dashboard.summary({ days: Number(req.query.days) === 30 ? 30 : 7 }) });
    } catch (err) {
      res.status(500).json({ error: 'The reliability numbers could not be read.' });
    }
  });
  return router;
}

module.exports = { createReliabilityRouter };
