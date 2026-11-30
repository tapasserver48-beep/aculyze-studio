/**
 * /api/controls — Agent controls (Phase 04.6): the per-agent dashboard, pause
 * switches, daily token limits, and the stop switch for a running agent.
 * Founders and admins only.
 */

const express = require('express');
const { requireUser } = require('../auth/session');
const { requireRole } = require('../auth/authorize');
const store = require('./store');
const usage = require('../services/ai/usage');
const runs = require('../execution/runs');
const { listEmployees } = require('../employees/store');

function createControlsRouter({ dataDir }) {
  const router = express.Router();
  router.use(requireUser, requireRole(['founder', 'admin']));

  router.get('/', async (req, res) => {
    try {
      const doc = store.read(dataDir);
      const all = await listEmployees(dataDir);
      const ai = all.filter((e) => e.employee_type === 'ai');
      const u = usage.agents({ days: 7 });
      const employees = ai.map((e) => {
        const cfg = store.agentConfig(dataDir, e.id);
        const today = u.today[e.employee_code] || { prompt: 0, completion: 0, tokens: 0, calls: 0 };
        const week = u.window[e.employee_code] || { prompt: 0, completion: 0, tokens: 0, calls: 0 };
        return {
          id: e.id,
          code: e.employee_code,
          name: e.name,
          designation: e.designation,
          status: e.status,
          paused: cfg.paused,
          dailyTokenLimit: cfg.dailyTokenLimit,
          usage: { today, week },
          limitReached: !!(cfg.dailyTokenLimit && today.tokens >= cfg.dailyTokenLimit),
        };
      });
      res.json({ paused: doc.paused, employees, running: runs.listRunning() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/pause-all', (req, res) => {
    const paused = !!(req.body && req.body.paused);
    res.json(store.setGlobalPause(dataDir, paused));
  });

  router.patch('/agents/:id', (req, res) => {
    const b = req.body || {};
    res.json({ config: store.setAgent(dataDir, req.params.id, { paused: b.paused, dailyTokenLimit: b.dailyTokenLimit }) });
  });

  router.post('/runs/:id/stop', (req, res) => {
    const stopped = runs.cancel(req.params.id);
    res.json({ stopped });
  });

  return router;
}

module.exports = { createControlsRouter };
