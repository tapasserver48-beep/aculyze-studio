/**
 * /api/reliability — the reliability dashboard and test questions, for admins and founders only.
 *   GET    /summary?days=7|30        the six measures and the latest failures
 *   GET    /questions                test questions, the AI employees and the chatbots to choose from
 *   POST   /questions                { agent, chatbotId?, question, correct }
 *   PATCH  /questions/:id            the same fields
 *   DELETE /questions/:id
 *   POST   /questions/:id/run        ask the Customer Executive now
 *   POST   /questions/:id/answer     { answer } as another AI employee gave it
 *   POST   /questions/:id/mark       { right: true|false }
 */
const express = require('express');
const { requireUser } = require('../auth/session');
const { requireRole } = require('../auth/authorize');
const dashboard = require('./dashboard');
const questions = require('./questions');

function createReliabilityRouter({ dataDir, llm = null } = {}) {
  const router = express.Router();
  router.use(requireUser, requireRole(['admin', 'founder']));
  router.use(express.json({ limit: '64kb' }));

  const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (err) {
      if (err instanceof questions.QuestionError) return res.status(err.status).json({ error: err.message });
      console.warn(`[reliability] ${req.method} ${req.path}: ${String((err && err.message) || err).slice(0, 160)}`);
      res.status(500).json({ error: 'That did not work. Try again in a minute.' });
    }
  };

  router.get('/summary', wrap(async (req, res) => {
    res.json({ summary: await dashboard.summary({ days: Number(req.query.days) === 30 ? 30 : 7 }) });
  }));

  router.get('/questions', wrap(async (req, res) => {
    let chatbots = [];
    try { chatbots = await require('../customerExecutive/chatbots').listAllChatbots(dataDir); } catch { chatbots = []; }
    res.json({
      questions: questions.list(dataDir), agents: questions.AGENTS, limits: questions.LIMIT,
      chatbots: chatbots.map((c) => ({ id: c.id, name: c.name, state: c.state })),
    });
  }));
  router.post('/questions', wrap(async (req, res) => res.status(201).json({ question: questions.create(dataDir, req.body, req.user) })));
  router.patch('/questions/:id', wrap(async (req, res) => res.json({ question: questions.update(dataDir, req.params.id, req.body) })));
  router.delete('/questions/:id', wrap(async (req, res) => { questions.remove(dataDir, req.params.id); res.json({ ok: true }); }));
  router.post('/questions/:id/run', wrap(async (req, res) => res.json({ question: await questions.run(dataDir, req.params.id, { llm, user: req.user }) })));
  router.post('/questions/:id/answer', wrap(async (req, res) => res.json({ question: questions.paste(dataDir, req.params.id, req.body, req.user) })));
  router.post('/questions/:id/mark', wrap(async (req, res) => res.json({ question: questions.mark(dataDir, req.params.id, req.body && req.body.right, req.user) })));
  return router;
}

module.exports = { createReliabilityRouter };
