/**
 * Phase 04.5.2 — Sales Development Rep: employee registration, email parsing,
 * the outreach store, compose (research + draft), and the /api/sdr routes.
 * Run with: node test/sdr.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdr-test-'));
process.env.ACULYZE_DATA_DIR = dataDir;

const { EMPLOYEE_TEMPLATES } = require('../src/employees/store');
const { parseEmail, composeOutreach } = require('../src/sdr/compose');
const store = require('../src/sdr/store');
const { createSdrRouter } = require('../src/sdr/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

// Fakes: web search + a model that answers planner, report writer, and email draft.
const searchProvider = {
  search: async () => [{ title: 'Acme Robotics', url: 'https://acme.example/about', snippet: 'Acme builds warehouse robots' }],
  fetchPage: async (url) => ({ url, title: 'Acme Robotics', text: 'Acme Robotics builds autonomous warehouse robots and launched the R2 model in 2026 for mid-size distributors.' }),
};
function modelReply(req) {
  const sys = req.messages[0].content;
  if (/plan web searches/i.test(sys)) return { content: '{"queries":["Acme Robotics company"]}' };
  if (/Reply with JSON only: \{"subject"/.test(sys)) {
    assert.match(sys, /Account brief:/);
    assert.match(sys, /R2 model|warehouse robots/, 'email prompt includes the researched brief');
    return { content: '{"subject":"Idea for Acme\'s R2 rollout","body":"Hi {{first_name}}, saw Acme launched the R2 for mid-size distributors. We help robotics firms cut onboarding time. Worth a quick chat?"}' };
  }
  // deepResearch report writer (has "Web passages:")
  return { content: 'Acme Robotics builds autonomous warehouse robots and launched the R2 model in 2026 [1].' };
}
const llm = { sendMessage: async (req) => modelReply(req), streamMessage: async (req) => { const r = modelReply(req); if (req.onToken) req.onToken(r.content); return r; } };

(async () => {
  console.log('employee + parsing');
  await test('Sales Development Rep is registered with web_research + gmail_readwrite', () => {
    const t = EMPLOYEE_TEMPLATES['AI-SALES-001'];
    assert.ok(t && t.name === 'Sales Development Rep');
    assert.ok(t.capabilities.includes('web_research') && t.capabilities.includes('gmail_readwrite'));
    assert.strictEqual(t.permissions.sdr, true);
  });
  await test('parseEmail reads JSON, tolerates literal newlines, and never leaks raw JSON', () => {
    assert.deepStrictEqual(parseEmail('{"subject":"Hi","body":"Body here"}'), { subject: 'Hi', body: 'Body here' });
    // JSON with real newlines inside the body (JSON.parse rejects this) — common from LLMs.
    const messy = parseEmail('{"subject": "Idea for Acme",\n"body": "Hi Kai,\nLine two with a \\"quote\\".\n\nThanks"}');
    assert.strictEqual(messy.subject, 'Idea for Acme');
    assert.match(messy.body, /Hi Kai,/);
    assert.match(messy.body, /Line two with a "quote"/);
    assert.ok(!messy.body.includes('"subject"'), 'no raw JSON in body');
    // Plain fallback.
    const fb = parseEmail('Subject: Quick question\n\nHello there, a short note.');
    assert.strictEqual(fb.subject, 'Quick question');
    assert.match(fb.body, /Hello there/);
    assert.ok(!fb.body.includes('Subject:'));
  });

  console.log('store');
  await test('save, list, get, update (email/to/status), remove, per-user isolation', () => {
    const r = store.save(dataDir, 'u1', { company: 'Acme', person: 'Dana', role: 'VP Ops', goal: 'faster onboarding', to: 'dana@acme.example', brief: 'b', sources: [{ n: 1, url: 'https://acme.example' }], email: { subject: 'Hi', body: 'Body' }, grounded: true });
    assert.ok(r.id.startsWith('out-') && r.status === 'draft');
    assert.strictEqual(store.list(dataDir, 'u1')[0].company, 'Acme');
    const up = store.update(dataDir, 'u1', r.id, { email: { subject: 'New subject', body: 'New body' }, to: 'd2@acme.example', status: 'sent' });
    assert.strictEqual(up.email.subject, 'New subject');
    assert.strictEqual(up.to, 'd2@acme.example');
    assert.strictEqual(up.status, 'sent');
    assert.ok(up.sentAt > 0);
    assert.strictEqual(store.update(dataDir, 'u1', r.id, { status: 'bogus' }).status, 'sent', 'invalid status ignored');
    assert.strictEqual(store.list(dataDir, 'u2').length, 0, 'per-user');
    assert.ok(store.remove(dataDir, 'u1', r.id));
    assert.strictEqual(store.list(dataDir, 'u1').length, 0);
  });

  console.log('compose');
  await test('researches the account then drafts a grounded email', async () => {
    const stages = [];
    const out = await composeOutreach({ company: 'Acme Robotics', person: 'Dana', role: 'VP Ops', goal: 'cut onboarding time', tone: 'friendly', fromName: 'Sam', searchProvider, llm, onProgress: (p) => stages.push(p.stage) });
    assert.match(out.brief, /R2 model/);
    assert.ok(out.sources.length >= 1);
    assert.match(out.email.subject, /Acme|R2/);
    assert.match(out.email.body, /R2|robots/);
    assert.ok(stages.includes('research') && stages.includes('draft'));
  });
  await test('requires a company', async () => {
    await assert.rejects(composeOutreach({ company: '', searchProvider, llm }), /company name is required/);
  });

  console.log('routes');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.headers['x-user']) { req.user = { id: req.headers['x-user'], name: 'Sam' }; req.authUid = req.headers['x-user']; } next(); });
  app.use('/api/sdr', createSdrRouter({ searchProvider, llm, dataDir }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/sdr`;
  const callStream = async (body, user = 's1') => {
    const res = await fetch(`${base}/draft`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': user } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  };
  const call = async (method, p, body, user = 's1') => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': user } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  let id;
  await test('POST /draft streams, drafts, and saves an outreach record', async () => {
    const r = await callStream({ company: 'Acme Robotics', person: 'Dana', to: 'dana@acme.example', goal: 'onboarding' });
    assert.match(r.text, /event: progress/);
    const result = JSON.parse(r.text.split('event: result\ndata: ')[1].split('\n')[0]);
    assert.ok(result.email.subject && result.email.body);
    assert.ok(result.record && result.record.id);
    id = result.record.id;
  });
  await test('outreach CRUD is per-user; sign-in and company required', async () => {
    assert.strictEqual((await call('GET', '/outreach')).json.outreach.length, 1);
    assert.strictEqual((await call('GET', '/outreach', null, 'other')).json.outreach.length, 0);
    assert.strictEqual((await call('GET', `/outreach/${id}`, null, 'other')).status, 404);
    const edited = await call('PATCH', `/outreach/${id}`, { email: { subject: 'Edited', body: 'New body' }, status: 'sent' });
    assert.strictEqual(edited.json.record.email.subject, 'Edited');
    assert.strictEqual(edited.json.record.status, 'sent');
    assert.strictEqual((await call('DELETE', `/outreach/${id}`, null, 'other')).status, 404);
    assert.strictEqual((await call('DELETE', `/outreach/${id}`)).json.removed, true);
    assert.strictEqual((await callStream({ company: 'X' }, null)).status, 401);
    assert.strictEqual((await callStream({})).status, 400);
  });
  server.close();

  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
