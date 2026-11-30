/**
 * Phase 04.5.4 — Meeting Prep: employee registration, event normalization +
 * company guess, the brief store, composeBrief (research + write), and the
 * /api/meetings routes (upcoming when calendar is not connected, brief
 * stream+save, briefs CRUD, export, per-user).
 * Run with: node test/meetings.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetings-test-'));
process.env.ACULYZE_DATA_DIR = dataDir;

const { EMPLOYEE_TEMPLATES } = require('../src/employees/store');
const { composeBrief } = require('../src/meetings/brief');
const store = require('../src/meetings/store');
const { createMeetingsRouter, normalizeEvents, guessCompany } = require('../src/meetings/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const searchProvider = {
  search: async () => [{ title: 'Globex', url: 'https://globex.example/about', snippet: 'Globex makes logistics software' }],
  fetchPage: async (url) => ({ url, title: 'Globex', text: 'Globex builds logistics and fleet software and raised a Series B in 2026.' }),
};
function modelReply(req) {
  const sys = req.messages[0].content;
  if (/plan web searches/i.test(sys)) return { content: '{"queries":["Globex company"]}' };
  if (/At a glance|meeting brief/i.test(sys)) {
    if (/Globex/.test(sys)) return { content: '## At a glance\n- Intro call with Globex [1]\n\n## About Globex\nGlobex builds logistics software [1].\n\n## Talking points\n- Their fleet product\n\n## Questions to ask\n- What is your rollout timeline?\n\n## Before the meeting\n- Review their site' };
    return { content: '## At a glance\n- Team retro\n\n## Talking points\n- What went well\n\n## Questions to ask\n- What should we change?\n\n## Before the meeting\n- Gather notes' };
  }
  return { content: 'Globex builds logistics and fleet software and raised a Series B in 2026 [1].' };
}
const llm = { sendMessage: async (req) => modelReply(req), streamMessage: async (req) => { const r = modelReply(req); if (req.onToken) req.onToken(r.content); return r; } };

(async () => {
  console.log('employee + helpers');
  await test('Meeting Prep is a registered built-in AI employee', () => {
    const t = EMPLOYEE_TEMPLATES['AI-MEETING-001'];
    assert.ok(t && t.name === 'Meeting Prep');
    assert.ok(t.capabilities.includes('planning') && t.capabilities.includes('web_research'));
    assert.strictEqual(t.permissions.meetings, true);
  });
  await test('normalizeEvents flattens Google events; guessCompany from attendee domain', () => {
    const ev = normalizeEvents([{ id: 'e1', summary: 'Intro call', start: { dateTime: '2026-12-01T10:00:00Z' }, end: { dateTime: '2026-12-01T10:30:00Z' }, location: 'Zoom', attendees: [{ email: 'me@aculyze.in', self: true }, { email: 'dana@globex.com', displayName: 'Dana' }, { email: 'room@x', resource: true }] }]);
    assert.strictEqual(ev.length, 1);
    assert.strictEqual(ev[0].title, 'Intro call');
    assert.strictEqual(ev[0].attendees.length, 1, 'self + resource excluded');
    assert.strictEqual(ev[0].attendees[0].name, 'Dana');
    assert.strictEqual(guessCompany([], ev[0]), 'Globex');
    assert.strictEqual(guessCompany([], { attendees: [{ email: 'x@gmail.com' }] }), '', 'free mail ignored');
  });

  console.log('store');
  await test('save, list, get, rename, remove; per-user; toMarkdown', () => {
    const r = store.save(dataDir, 'u1', { title: 'Globex intro', company: 'Globex', when: 'Mon 10am', attendees: [{ name: 'Dana', email: 'dana@globex.com' }], brief: '## At a glance\n- call', sources: [{ n: 1, url: 'https://globex.example', title: 'Globex' }], grounded: true });
    assert.ok(r.id.startsWith('mtg-'));
    assert.strictEqual(store.list(dataDir, 'u1')[0].company, 'Globex');
    assert.strictEqual(store.rename(dataDir, 'u1', r.id, 'Globex kickoff').title, 'Globex kickoff');
    const md = store.toMarkdown(store.get(dataDir, 'u1', r.id));
    assert.match(md, /^# Globex kickoff/m);
    assert.match(md, /## Sources/);
    assert.match(md, /Dana/);
    assert.strictEqual(store.list(dataDir, 'u2').length, 0);
    assert.ok(store.remove(dataDir, 'u1', r.id));
    assert.strictEqual(store.list(dataDir, 'u1').length, 0);
  });

  console.log('composeBrief');
  await test('researches the company then writes a structured, cited brief', async () => {
    const stages = [];
    const out = await composeBrief({ meeting: { title: 'Intro call', company: 'Globex', attendees: [{ name: 'Dana', email: 'dana@globex.com' }], agenda: 'explore a pilot' }, searchProvider, llm, onProgress: (p) => stages.push(p.stage) });
    assert.match(out.brief, /## At a glance/);
    assert.match(out.brief, /## Talking points/);
    assert.ok(out.sources.length >= 1);
    assert.ok(stages.includes('research') && stages.includes('write'));
  });
  await test('no company → brief without research, no web needed', async () => {
    const out = await composeBrief({ meeting: { title: 'Team retro', agenda: 'what went well' }, searchProvider: null, llm });
    assert.match(out.brief, /At a glance/);
    assert.strictEqual(out.sources.length, 0);
  });

  console.log('routes');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.headers['x-user']) { req.user = { id: req.headers['x-user'], name: 'Sam' }; req.authUid = req.headers['x-user']; } next(); });
  app.use('/api/meetings', createMeetingsRouter({ dataDir, llm, searchProvider }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/meetings`;
  const call = async (method, p, body, user = 'm1') => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': user } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* stream */ }
    return { status: res.status, text, json };
  };

  await test('GET /upcoming returns connected:false when calendar is not connected', async () => {
    const r = await call('GET', '/upcoming');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.connected, false);
    assert.deepStrictEqual(r.json.events, []);
  });
  let id;
  await test('POST /brief streams, writes and saves', async () => {
    const r = await call('POST', '/brief', { title: 'Intro call', company: 'Globex', when: 'Mon 10am', attendees: [{ name: 'Dana', email: 'dana@globex.com' }] });
    assert.match(r.text, /event: progress/);
    const result = JSON.parse(r.text.split('event: result\ndata: ')[1].split('\n')[0]);
    assert.match(result.brief, /At a glance/);
    assert.ok(result.record && result.record.id);
    id = result.record.id;
  });
  await test('briefs CRUD + export are per-user; validation', async () => {
    assert.strictEqual((await call('GET', '/briefs')).json.briefs.length, 1);
    assert.strictEqual((await call('GET', '/briefs', null, 'other')).json.briefs.length, 0);
    assert.strictEqual((await call('GET', `/briefs/${id}`, null, 'other')).status, 404);
    assert.strictEqual((await call('PATCH', `/briefs/${id}`, { title: 'Globex kickoff' })).json.brief.title, 'Globex kickoff');
    const exp = await call('GET', `/briefs/${id}/export?format=pdf`);
    assert.strictEqual(Buffer.from(exp.json.data, 'base64').slice(0, 4).toString('latin1'), '%PDF');
    assert.strictEqual((await call('DELETE', `/briefs/${id}`)).json.removed, true);
    assert.strictEqual((await call('POST', '/brief', {})).status, 400);
    assert.strictEqual((await call('GET', '/briefs', null, null)).status, 401);
  });
  server.close();

  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
