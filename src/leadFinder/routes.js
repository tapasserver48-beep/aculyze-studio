/**
 * /api/leads — Lead finder (plan: docs/plan-lead-finder.md, stage 1). Page permission `leads`.
 *
 *   POST /search   { what, where, area?, note? } → event stream: progress, then result
 *                    { search, leads, already, area, notes } (or error). Refused past the daily limit.
 *   GET  /         ?scope=mine|team&searchId=   your leads; managers can add their direct team
 *                    (scope=team); admins and founders see everyone's
 *   GET  /searches                               your past searches
 *   GET  /settings                               limit, used today, the "what we sell" note, sources
 *   PUT  /settings  { dailyLimit?, about? }      admins and founders only
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const authStore = require('../auth/store');
const { accessFor } = require('../tasks/access');
const store = require('./store');
const { runSearch } = require('./service');

const LEADERS = ['admin', 'founder'];
const text = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

function createLeadFinderRouter({ dataDir, searchProvider = null, fetchImpl = (...a) => fetch(...a), env = process.env } = {}) {
  const router = express.Router();
  router.use(requirePage('leads'));
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  router.post('/search', wrap(async (req, res) => {
    const b = req.body || {};
    const what = text(b.what, 80), where = text(b.where, 80), area = text(b.area, 80), note = text(b.note, 200);
    if (what.length < 2) return res.status(400).json({ error: 'Say what kind of business, for example "textile shops".' });
    if (where.length < 2) return res.status(400).json({ error: 'Say where, for example "Coimbatore".' });
    const { dailyLimit } = store.getSettings(dataDir);
    if (store.usedToday(dataDir, req.user.id) >= dailyLimit) {
      return res.status(429).json({ error: `You have used today's ${dailyLimit} searches. More tomorrow, or ask an admin to raise the limit.` });
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    try {
      const out = await runSearch({ dataDir, user: req.user, what, where, area, note, searchProvider, fetchImpl, env, onProgress: (p) => send('progress', p) });
      send('result', out);
    } catch (err) {
      send('error', { error: String(err.message || err).slice(0, 300) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }));

  router.get('/', wrap(async (req, res) => {
    const me = req.user;
    const access = await accessFor(dataDir, me);
    const users = await authStore.listUsers(dataDir);
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    let owners = [me.id];
    if (req.query.scope === 'team') {
      if (access.all) owners = users.map((u) => u.id);
      else if (access.manager) owners = [me.id, ...access.team];
      else return res.status(403).json({ error: 'Only managers, admins and founders can see a team\'s leads.' });
    }
    let leads = owners.flatMap((id) => store.leadsOf(dataDir, id).map((l) => ({ ...l, ownerName: nameOf.get(id) || '' })));
    if (req.query.searchId) leads = leads.filter((l) => l.searchId === String(req.query.searchId));
    leads.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ leads, canSeeTeam: access.all || access.manager });
  }));

  router.get('/searches', (req, res) => res.json({ searches: store.searchesOf(dataDir, req.user.id).slice(0, 50) }));

  router.get('/settings', (req, res) => {
    const s = store.getSettings(dataDir);
    res.json({
      dailyLimit: s.dailyLimit, usedToday: store.usedToday(dataDir, req.user.id), about: s.about,
      canEdit: LEADERS.includes(req.user.role),
      sources: { google: !!env.GOOGLE_PLACES_KEY, map: true, web: !!searchProvider },
    });
  });

  router.put('/settings', (req, res) => {
    if (!LEADERS.includes(req.user.role)) return res.status(403).json({ error: 'Only admins and founders can change the Lead finder settings.' });
    const r = store.saveSettings(dataDir, req.body || {});
    if (r.error) return res.status(400).json({ error: r.error });
    res.json(r.settings);
  });

  return router;
}

module.exports = { createLeadFinderRouter };
