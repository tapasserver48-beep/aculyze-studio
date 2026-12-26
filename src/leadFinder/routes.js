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
 *   GET  /territories                          managers (their own team) and admins: areas, kinds,
 *                                              open-lead count and today's new leads per person
 *   PUT  /territories  { userId, areas?, kinds? }  a whitelist; managers their own team, admins all
 *
 * Stage 3b-2 (same plan, W4 rules 4 to 7): the team pool and giving out. Every give-out skips a
 * business already in the Inbox or the pipeline (W4.7) and one on the do-not-contact list.
 *   GET  /pool                                 anyone: the unowned leads, the daily cap, who can
 *                                              be handed one
 *   POST /pool/:id/take                        take one for yourself (the cap is checked)
 *   POST /pool/:id/assign  { to }              hand one out (managers and admins, their own team)
 *   POST /distribute  { searchId }             "Give to team": your own search's leads by
 *                                              territory; ties go to the fewest open leads
 */
const express = require('express');
const { requirePage } = require('../auth/authorize');
const authStore = require('../auth/store');
const { accessFor } = require('../tasks/access');
const store = require('./store');
const { runSearch, ownKeys, phoneKey } = require('./service');
const { pipelineKeys } = require('./pipeline');
const { enrichLeads } = require('./agent');
const { createBrowser } = require('./agent/browser');
const { writeLines } = require('./agent/line');
const businesses = require('./businesses');
const apify = require('./apify');
const integrations = require('./integrations');
const outreach = require('../sdr/store');
const crm = require('../customerInbox/crm');
const deals = require('../deals/store');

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
      // Stage 3b-2: leads past the daily cap wait in the pool — their websites are still read,
      // so whoever takes them gets the facts and the score.
      const all = [...out.leads, ...(out.pooled || [])];
      if (all.length) {
        const total = all.length;
        const read = [];
        send('progress', { step: 'read', done: 0, total, message: `Reading websites: 0 of ${total}…` });
        await enrichLeads({
          dataDir, leads: all, searchProvider, llm, browser: createBrowser(browserOptions), linkedin: linkedinFromSearch,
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
    await integrations.syncExternalLeads(dataDir);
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

  router.post('/:id/outreach', wrap(async (req, res) => {
    const hit = await locate(req.user, String(req.params.id));
    if (!hit) return res.status(404).json(NOT_FOUND);
    if (hit.lead.outreachId) return res.json({ record: outreach.get(dataDir, req.user.id, hit.lead.outreachId), existing: true });
    const record = outreach.save(dataDir, req.user.id, {
      company: hit.lead.name, person: hit.lead.contactName || '', role: hit.lead.contactRole || '',
      goal: 'Follow up with this lead', to: hit.lead.email || '',
      brief: `Lead Finder source: ${hit.lead.source || 'lead search'}. ${hit.lead.aiLine || ''}`.trim(),
      sources: hit.lead.website ? [{ url: hit.lead.website, title: hit.lead.name }] : [], email: { subject: '', body: '' }, grounded: false,
    });
    store.setHandoff(dataDir, hit.ownerId, hit.lead.id, { outreachId: record.id });
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: hit.lead.id, leadName: hit.lead.name, action: 'outreach', to: record.id });
    res.status(201).json({ record });
  }));

  router.post('/:id/pipeline', wrap(async (req, res) => {
    const hit = await locate(req.user, String(req.params.id));
    if (!hit) return res.status(404).json(NOT_FOUND);
    if (!hit.lead.externalWorkspaceId) return res.status(400).json({ error: 'This lead has no connected customer workspace yet.' });
    if (hit.lead.dealId) return res.json({ dealId: hit.lead.dealId, existing: true });
    const pipes = await deals.listPipelines(dataDir, hit.lead.externalWorkspaceId);
    const pipe = pipes[0];
    const stage = pipe && (pipe.stages.find((s) => s.kind === 'open') || pipe.stages[0]);
    if (!pipe || !stage) return res.status(409).json({ error: 'The customer workspace has no available pipeline stage.' });
    let contact = hit.lead.externalContactId ? await crm.getContact(dataDir, hit.lead.externalContactId) : null;
    if (!contact) {
      const resolved = await crm.resolveContact(dataDir, hit.lead.externalWorkspaceId, { name: hit.lead.name, email: hit.lead.email, phone: hit.lead.phone, company: hit.lead.company });
      if (resolved.error) return res.status(400).json({ error: resolved.error });
      contact = resolved.contact;
    }
    const deal = await deals.createDeal(dataDir, { workspaceId: hit.lead.externalWorkspaceId, pipelineId: pipe.id, stage, title: hit.lead.name, currency: pipe.currency || 'INR', contactId: contact.id, conversationId: hit.lead.conversationId, ownerId: hit.ownerId || req.user.id, createdBy: String(req.user.id), notes: `Imported from ${hit.lead.source || 'Lead Finder'}.` });
    store.setHandoff(dataDir, hit.ownerId, hit.lead.id, { dealId: deal.id });
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: hit.lead.id, leadName: hit.lead.name, action: 'pipeline', to: deal.id });
    res.status(201).json({ deal, existing: false });
  }));

  router.get('/settings', (req, res) => {
    const s = store.getSettings(dataDir);
    const apifyOn = !!env.APIFY_TOKEN;
    res.json({
      dailyLimit: s.dailyLimit, usedToday: store.usedToday(dataDir, req.user.id), about: s.about,
      linkedinFromSearch: s.linkedinFromSearch,
      canEdit: LEADERS.includes(req.user.role),
      sources: { google: !!env.GOOGLE_PLACES_KEY, govt: !!env.DATA_GOV_IN_KEY, apify: apifyOn, map: true, web: !!searchProvider, websites: true, ai: !!llm },
      // Option C: each Apify actor its own switch (admins change them; everyone sees on/off).
      apifyActors: s.apifyActors,
      // The month's Apify numbers are for admins and founders; everyone else only sees on/off.
      ...(apifyOn && LEADERS.includes(req.user.role) ? { apifyUsage: apify.usage(dataDir) } : {}),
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
      cap: store.DAILY_CAP,
      people: r.ids.map((id) => ({
        id, name: r.nameOf.get(id) || '',
        areas: (byUser[id] && byUser[id].areas) || [],
        kinds: (byUser[id] && byUser[id].kinds) || [],
        open: store.countOpen(dataDir, id),
        given: store.countGivenToday(dataDir, id),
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

  /* ---------- stage 3b-2: the team pool and giving out ---------- */

  /** At every give-out (W4.7): 'dnc' or 'pipeline' when this lead must not be given out. */
  function giveOutSkip(lead, dncKeys, skipKeys) {
    if (ownKeys(lead).some((k) => dncKeys.has(k))) return 'dnc';
    if (lead.phone && skipKeys.has(phoneKey(lead.phone))) return 'pipeline';
    return null;
  }
  const SKIP_MSG = {
    dnc: 'This business is on the do-not-contact list.',
    pipeline: 'This business is already in the Inbox or the pipeline.',
  };

  router.get('/pool', wrap(async (req, res) => {
    const r = await reach(req.user);
    const canAssign = r.access.all || r.access.manager;
    res.json({
      leads: store.listPool(dataDir),
      cap: store.DAILY_CAP,
      givenToday: store.countGivenToday(dataDir, req.user.id),
      canAssign,
      people: canAssign ? r.ids.map((id) => ({ id, name: r.nameOf.get(id) || '' })) : [],
    });
  }));

  router.post('/pool/:id/take', wrap(async (req, res) => {
    const id = String(req.params.id);
    const lead = store.listPool(dataDir).find((l) => l.id === id);
    if (!lead) return res.status(404).json({ error: 'That lead is not in the pool any more.' });
    if (store.countGivenToday(dataDir, req.user.id) >= store.DAILY_CAP) {
      return res.status(400).json({ error: `You already have your ${store.DAILY_CAP} new leads for today. Take more tomorrow.` });
    }
    const dnc = new Set(store.listDnc(dataDir).flatMap(ownKeys));
    const skip = giveOutSkip(lead, dnc, await pipelineKeys(dataDir));
    if (skip) return res.status(409).json({ error: SKIP_MSG[skip] });
    const given = store.giveFromPool(dataDir, id, req.user.id);
    if (!given) return res.status(404).json({ error: 'That lead is not in the pool any more.' });
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: given.id, leadName: given.name, action: 'take', to: req.user.name });
    res.json({ lead: given });
  }));

  router.post('/pool/:id/assign', wrap(async (req, res) => {
    const r = await reach(req.user);
    if (!r.access.all && !r.access.manager) return res.status(403).json({ error: 'Only managers, admins and founders can hand out leads.' });
    const to = String((req.body || {}).to || '');
    if (!to || !r.ids.includes(to)) return res.status(400).json({ error: r.access.all ? 'Choose a person to hand it to.' : 'You can hand leads only to yourself and the people in your team.' });
    const id = String(req.params.id);
    const lead = store.listPool(dataDir).find((l) => l.id === id);
    if (!lead) return res.status(404).json({ error: 'That lead is not in the pool any more.' });
    if (store.countGivenToday(dataDir, to) >= store.DAILY_CAP) {
      const who = r.nameOf.get(to) || 'That person';
      return res.status(400).json({ error: `${who} already has their ${store.DAILY_CAP} new leads for today.` });
    }
    const dnc = new Set(store.listDnc(dataDir).flatMap(ownKeys));
    const skip = giveOutSkip(lead, dnc, await pipelineKeys(dataDir));
    if (skip) return res.status(409).json({ error: SKIP_MSG[skip] });
    const given = store.giveFromPool(dataDir, id, to);
    if (!given) return res.status(404).json({ error: 'That lead is not in the pool any more.' });
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: given.id, leadName: given.name, action: 'assign', to: r.nameOf.get(to) || '' });
    res.json({ lead: { ...given, ownerName: r.nameOf.get(to) || '' } });
  }));

  /** "Give to team": one of your own searches, matched to territories (docs/plan-lead-engine.md). */
  router.post('/distribute', wrap(async (req, res) => {
    const r = await reach(req.user);
    if (!r.access.all && !r.access.manager) return res.status(403).json({ error: 'Only managers, admins and founders can give leads to the team.' });
    const searchId = String((req.body || {}).searchId || '');
    if (!searchId) return res.status(400).json({ error: 'Choose a search to give away.' });
    const leads = store.leadsOf(dataDir, req.user.id).filter((l) => l.searchId === searchId);
    if (!leads.length) return res.status(400).json({ error: 'No leads from that search are in your list any more.' });

    const now = Date.now();
    const dnc = new Set(store.listDnc(dataDir).flatMap(ownKeys));
    const skipKeys = await pipelineKeys(dataDir);
    const { byUser } = store.getTerritories(dataDir);
    const open = new Map(r.ids.map((id) => [id, store.countOpen(dataDir, id)]));
    const given = new Map(r.ids.map((id) => [id, store.countGivenToday(dataDir, id)]));
    const people = new Map(); // who received something, and how much
    let moves = 0, kept = 0, pooled = 0, pipeline = 0, blocked = 0;

    for (const lead of leads) {
      const skip = giveOutSkip(lead, dnc, skipKeys);
      if (skip === 'dnc') { blocked++; continue; }       // never given out; stays with the giver
      if (skip === 'pipeline') { pipeline++; continue; }  // already exists; stays with the giver
      // The territory it belongs to; ties go to the person with the fewest open leads.
      const matchers = r.ids
        .filter((id) => store.coversTerritory(byUser[id], lead))
        .sort((a, b) => (open.get(a) - open.get(b)) || String(r.nameOf.get(a) || '').localeCompare(String(r.nameOf.get(b) || '')));
      if (!matchers.length) {
        store.poolLead(dataDir, req.user.id, lead.id, 'no-territory', now);
        store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: lead.id, leadName: lead.name, action: 'pool', note: 'no territory' });
        pooled++;
        continue;
      }
      const to = matchers[0];
      if (to === req.user.id) { kept++; continue; } // its own territory: it stays where it is
      if (given.get(to) >= store.DAILY_CAP) {
        store.poolLead(dataDir, req.user.id, lead.id, 'cap', now);
        store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: lead.id, leadName: lead.name, action: 'pool', note: 'daily cap' });
        pooled++;
        continue;
      }
      store.moveLead(dataDir, req.user.id, to, lead.id, now);
      store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: lead.id, leadName: lead.name, action: 'give', to: r.nameOf.get(to) || '' });
      open.set(to, open.get(to) + 1);
      open.set(req.user.id, open.get(req.user.id) - 1);
      given.set(to, given.get(to) + 1);
      people.set(to, (people.get(to) || 0) + 1);
      moves++;
    }

    res.json({
      summary: {
        given: moves,
        people: [...people].map(([id, count]) => ({ id, name: r.nameOf.get(id) || '', count })),
        kept, pool: pooled, pipeline, dnc: blocked,
      },
    });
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
    if (hit) {
      store.deleteLead(dataDir, hit.ownerId, hit.lead.id);
      store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: hit.lead.id, leadName: hit.lead.name, action: 'delete' });
      return res.json({ ok: true });
    }
    const pooled = store.listPool(dataDir).find((l) => l.id === String(req.params.id));
    if (!pooled) return res.status(404).json(NOT_FOUND);
    store.deletePoolLead(dataDir, pooled.id);
    store.logActivity(dataDir, { by: req.user.id, byName: req.user.name, leadId: pooled.id, leadName: pooled.name, action: 'delete', note: 'deleted from team pool' });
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
