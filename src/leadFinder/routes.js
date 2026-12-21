/**
 * /api/leads — Lead finder (plan: docs/plan-lead-finder.md, stage 1). Page permission `leads`.
 *
 *   POST /search   { what, where, area?, note? } → event stream: progress, then result
 *                    { search, leads, already, area, notes } (or error); then the browsing agent
 *                    reads each new lead's website: progress (step read) and lead events, then done.
 *                    Refused past the daily limit.
 *   GET  /         ?scope=mine|team&searchId=   your leads; managers can add their direct team
 *                    (scope=team); admins and founders see everyone's
 *   GET  /searches                               your past searches
 *   GET  /settings                               limit, used today, the "what we sell" note, sources
 *   PUT  /settings  { dailyLimit?, about?, linkedinFromSearch? }   admins and founders only
 *
 * Stage 3a (plan: docs/plan-lead-engine.md, W1, W4 rule 6, W9). A lead has one owner. Whoever can
 * see a lead can work on it: its owner, the owner's manager, admins and founders.
 *   GET    /export.csv ?scope=&status=             the same leads as the list, as CSV
 *   PATCH  /:id        { status?, note?, nextAt? }  a whitelist; logged
 *   POST   /:id/move   { to }                       managers (their own team) and admins only
 *   DELETE /:id                                     logged
 *   POST   /:id/dnc    { reason? }                  company do-not-contact list; the lead is removed
 *   GET    /:id/activity                            who changed what
 *   GET    /dnc, DELETE /dnc/:id                    admins and founders only
 *
 * Stage 3b (plan: docs/plan-lead-engine.md, W4 rules 1 to 3): territories.
 *   GET  /territories                          managers (their own team) and admins: areas, kinds
 *                                              and open-lead count per person
 *   PUT  /territories  { userId, areas?, kinds? }  a whitelist; managers their own team, admins all
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const authStore = require('../auth/store');
const { accessFor } = require('../tasks/access');
const store = require('./store');
const { runSearch } = require('./service');
const { enrichLeads } = require('./agent');
const { createBrowser } = require('./agent/browser');
const { writeLines } = require('./agent/line');
const businesses = require('./businesses');

const LEADERS = ['admin', 'founder'];
/** A CSV cell; a leading = + - @ is made plain text so a spreadsheet won't run it. */
const csvCell = (v) => {
  let t = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const text = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

function createLeadFinderRouter({ dataDir, searchProvider = null, llm = null, fetchImpl = (...a) => fetch(...a), env = process.env, browserOptions = {} } = {}) {
  const router = express.Router();
  router.use(requirePage('leads'));
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  router.post('/search', wrap(async (req, res) => {
    const b = req.body || {};
    const what = text(b.what, 80), where = text(b.where, 80), area = text(b.area, 80), note = text(b.note, 200);
    if (what.length < 2) return res.status(400).json({ error: 'Say what kind of business, for example "textile shops".' });
    if (where.length < 2) return res.status(400).json({ error: 'Say where, for example "Coimbatore".' });
    const { dailyLimit, about, linkedinFromSearch } = store.getSettings(dataDir);
    if (store.usedToday(dataDir, req.user.id) >= dailyLimit) {
      return res.status(429).json({ error: `You have used today's ${dailyLimit} searches. More tomorrow, or ask an admin to raise the limit.` });
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    let closed = false;
    res.on('close', () => { closed = true; });
    const send = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    try {
      const people = (await authStore.listUsers(dataDir)).map((u) => ({ id: u.id, name: u.name }));
      const out = await runSearch({ dataDir, user: req.user, what, where, area, note, people, searchProvider, fetchImpl, env, onProgress: (p) => send('progress', p) });
      send('result', out);
      // Stage 2a: read each new lead's own website while the person watches.
      // Stage 2b: what it learns also goes into our own business list.
      const keep = async (lead) => {
        if (!lead || !lead.businessId) return;
        try { await businesses.upsertMany(dataDir, [lead], { what }); } catch { /* the lead itself is saved */ }
      };
      if (out.leads.length) {
        const total = out.leads.length;
        const read = [];
        send('progress', { step: 'read', done: 0, total, message: `Reading websites: 0 of ${total}…` });
        await enrichLeads({
          dataDir, leads: out.leads, searchProvider, llm, browser: createBrowser(browserOptions), linkedin: linkedinFromSearch,
          save: async (id, patch) => { const l = store.updateLead(dataDir, req.user.id, id, patch); await keep(l); return l; },
          isStopped: () => closed,
          onLead: (lead, done) => {
            read.push(lead);
            send('lead', lead);
            send('progress', { step: 'read', done, total, message: done < total ? `Reading websites: ${done} of ${total}…` : 'Done.' });
          },
        });
        // Stage 2b: one AI line per lead, in one model call, from the facts and the "what we sell" note.
        const need = read.filter((l) => !l.aiLine);
        if (llm && need.length && !closed) {
          send('progress', { step: 'ai', message: 'Writing a short line for each lead…' });
          let lines = new Map();
          try { lines = await writeLines({ llm, about, leads: need }); } catch { /* no lines this time */ }
          for (const [id, line] of lines) {
            const l = store.updateLead(dataDir, req.user.id, id, { aiLine: line, aiLineAt: Date.now() });
            await keep(l);
            if (l) send('lead', l);
          }
        }
      }
      send('done', {});
    } catch (err) {
      send('error', { error: String(err.message || err).slice(0, 300) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }));

  /** Whose leads this person can see and work on: their own; a manager's direct team; everyone. */
  async function reach(user) {
    const access = await accessFor(dataDir, user);
    const users = await authStore.listUsers(dataDir);
    const ids = access.all ? users.map((u) => u.id) : access.manager ? [user.id, ...access.team] : [user.id];
    return { access, users, ids, nameOf: new Map(users.map((u) => [u.id, u.name])) };
  }
  /** The lead and its owner, if this person can reach it; else null (shown as "not found"). */
  async function locate(user, id) {
    const r = await reach(user);
    for (const ownerId of r.ids) {
      const lead = store.leadsOf(dataDir, ownerId).find((l) => l.id === id);
      if (lead) return { ...r, ownerId, lead };
    }
    return null;
  }
  async function listFor(req, res) {
    const me = req.user;
    const r = await reach(me);
    let owners = [me.id];
    if (req.query.scope === 'team') {
      if (!r.access.all && !r.access.manager) { res.status(403).json({ error: 'Only managers, admins and founders can see a team\'s leads.' }); return null; }
      owners = r.ids;
    }
    let leads = owners.flatMap((id) => store.leadsOf(dataDir, id).map((l) => ({ ...l, ownerName: r.nameOf.get(id) || '' })));
    if (req.query.searchId) leads = leads.filter((l) => l.searchId === String(req.query.searchId));
    if (req.query.status) leads = leads.filter((l) => l.status === String(req.query.status));
    leads.sort((a, b) => b.createdAt - a.createdAt);
    return { r, leads };
  }

  router.get('/', wrap(async (req, res) => {
    const out = await listFor(req, res);
    if (!out) return;
    const { r, leads } = out;
    res.json({
      leads, canSeeTeam: r.access.all || r.access.manager, statuses: store.STATUSES,
      // Who a lead can be moved to (managers: themselves and their team; admins: everyone).
      moveTo: r.access.all || r.access.manager ? r.ids.map((id) => ({ id, name: r.nameOf.get(id) || '' })) : [],
    });
  }));

  router.get('/export.csv', wrap(async (req, res) => {
    const out = await listFor(req, res);
    if (!out) return;
    const head = ['Name', 'Status', 'Owner', 'Phone', 'Email', 'Website', 'Address', 'City', 'Kind', 'Score', 'Sources', 'CIN', 'Note', 'Next call', 'Found on'];
    const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
    const rows = out.leads.map((l) => [l.name, l.status, l.ownerName, l.phone, l.email, l.website, l.address, l.city, l.category, l.score ?? '',
      (l.sources || [l.source]).join(' + '), l.registry ? l.registry.cin : '', l.note || '', day(l.nextAt), day(l.createdAt)]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="leads-${store.todayKey()}.csv"`);
    res.send(`\ufeff${[head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
  }));

  router.get('/dnc', (req, res) => {
    if (!LEADERS.includes(req.user.role)) return res.status(403).json({ error: 'Only admins and founders can see the do-not-contact list.' });
    res.json({ entries: store.listDnc(dataDir).sort((a, b) => b.at - a.at) });
  });
  router.delete('/dnc/:id', (req, res) => {
    if (!LEADERS.includes(req.user.role)) return res.status(403).json({ error: 'Only admins and founders can change the do-not-contact list.' });
    const gone = store.removeDnc(dataDir, String(req.params.id));
    if (!gone) return res.status(404).json({ error: 'Not on the list.' });
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadName: gone.name, action: 'dnc', from: 'listed', to: 'removed' });
    res.json({ ok: true });
  });

  router.get('/searches', (req, res) => res.json({ searches: store.searchesOf(dataDir, req.user.id).slice(0, 50) }));

  router.get('/settings', (req, res) => {
    const s = store.getSettings(dataDir);
    res.json({
      dailyLimit: s.dailyLimit, usedToday: store.usedToday(dataDir, req.user.id), about: s.about,
      linkedinFromSearch: s.linkedinFromSearch,
      canEdit: LEADERS.includes(req.user.role),
      sources: { google: !!env.GOOGLE_PLACES_KEY, govt: !!env.DATA_GOV_IN_KEY, map: true, web: !!searchProvider, websites: true, ai: !!llm },
    });
  });

  router.put('/settings', (req, res) => {
    if (!LEADERS.includes(req.user.role)) return res.status(403).json({ error: 'Only admins and founders can change the Lead finder settings.' });
    const r = store.saveSettings(dataDir, req.body || {});
    if (r.error) return res.status(400).json({ error: r.error });
    res.json(r.settings);
  });

  /* ---------- stage 3b: territories (plan: docs/plan-lead-engine.md, W4 rules 1 to 3) ---------- */

  router.get('/territories', wrap(async (req, res) => {
    const r = await reach(req.user);
    if (!r.access.all && !r.access.manager) return res.status(403).json({ error: 'Only managers, admins and founders can see territories.' });
    const { byUser } = store.getTerritories(dataDir);
    res.json({
      people: r.ids.map((id) => ({
        id, name: r.nameOf.get(id) || '',
        areas: (byUser[id] && byUser[id].areas) || [],
        kinds: (byUser[id] && byUser[id].kinds) || [],
        open: store.countOpen(dataDir, id),
      })),
    });
  }));

  router.put('/territories', wrap(async (req, res) => {
    const r = await reach(req.user);
    if (!r.access.all && !r.access.manager) return res.status(403).json({ error: 'Only managers, admins and founders can change territories.' });
    const b = req.body || {};
    if (b.areas === undefined && b.kinds === undefined) return res.status(400).json({ error: 'Send areas or kinds.' });
    const who = String(b.userId || '');
    if (!who || !r.ids.includes(who)) {
      return res.status(403).json({ error: r.access.all ? 'Choose a person.' : 'You can set territories only for yourself and the people in your team.' });
    }
    const out = store.saveTerritory(dataDir, who, b);
    if (out.error) return res.status(400).json({ error: out.error });
    res.json({ territory: { userId: who, ...out.territory } });
  }));

  /* ---------- one lead (stage 3a) ---------- */
  const NOT_FOUND = { error: 'That lead was not found, or it is not yours to change.' };

  router.patch('/:id', wrap(async (req, res) => {
    const hit = await locate(req.user, String(req.params.id));
    if (!hit) return res.status(404).json(NOT_FOUND);
    const r = store.updateWork(dataDir, hit.ownerId, hit.lead.id, req.body || {});
    if (r.error) return res.status(400).json({ error: r.error });
    for (const c of r.changes) {
      store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: hit.lead.id, leadName: hit.lead.name, action: c.field === 'status' ? 'status' : 'note', from: c.field === 'status' ? c.from : null, to: c.field === 'status' ? c.to : c.field === 'note' ? 'note' : 'next call' });
    }
    res.json({ lead: { ...r.lead, ownerName: hit.nameOf.get(hit.ownerId) || '' } });
  }));

  router.post('/:id/move', wrap(async (req, res) => {
    const hit = await locate(req.user, String(req.params.id));
    if (!hit) return res.status(404).json(NOT_FOUND);
    if (!hit.access.all && !hit.access.manager) return res.status(403).json({ error: 'Only a manager or an admin can move a lead to someone else.' });
    const to = String((req.body || {}).to || '');
    if (!hit.ids.includes(to)) return res.status(400).json({ error: hit.access.all ? 'Choose a person to move it to.' : 'You can move leads only to yourself and the people in your team.' });
    if (to === hit.ownerId) return res.status(400).json({ error: 'It is already theirs.' });
    const lead = store.moveLead(dataDir, hit.ownerId, to, hit.lead.id);
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: lead.id, leadName: lead.name, action: 'move', from: hit.nameOf.get(hit.ownerId) || '', to: hit.nameOf.get(to) || '' });
    res.json({ lead: { ...lead, ownerName: hit.nameOf.get(to) || '' } });
  }));

  router.delete('/:id', wrap(async (req, res) => {
    const hit = await locate(req.user, String(req.params.id));
    if (!hit) return res.status(404).json(NOT_FOUND);
    store.deleteLead(dataDir, hit.ownerId, hit.lead.id);
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: hit.lead.id, leadName: hit.lead.name, action: 'delete' });
    res.json({ ok: true });
  }));

  router.post('/:id/dnc', wrap(async (req, res) => {
    const hit = await locate(req.user, String(req.params.id));
    if (!hit) return res.status(404).json(NOT_FOUND);
    const reason = text((req.body || {}).reason, 300);
    store.addDnc(dataDir, hit.lead, { reason, by: req.user.id, byName: req.user.name });
    store.deleteLead(dataDir, hit.ownerId, hit.lead.id);
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: hit.lead.id, leadName: hit.lead.name, action: 'dnc', to: 'listed', note: reason });
    res.json({ ok: true });
  }));

  router.get('/:id/activity', wrap(async (req, res) => {
    const hit = await locate(req.user, String(req.params.id));
    if (!hit) return res.status(404).json(NOT_FOUND);
    res.json({ entries: store.activityOf(dataDir, hit.lead.id).slice(0, 50) });
  }));

  return router;
}

module.exports = { createLeadFinderRouter };
