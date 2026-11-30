/**
 * Phase 04.5 — Research Analyst: the AI employee registration, the saved-report
 * store, and the /api/research/report + /reports routes (per-user isolation,
 * run+save, list/get/rename/delete, PDF export).
 * Run with: node test/research-reports.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.DATABASE_URL;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-reports-'));
process.env.ACULYZE_DATA_DIR = dataDir;

const reports = require('../src/research/reports');
const { EMPLOYEE_CODES, EMPLOYEE_TEMPLATES } = require('../src/employees/store');
const { createResearchRouter } = require('../src/research/routes');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

(async () => {
  console.log('employee');
  await test('Research Analyst is a registered built-in AI employee', () => {
    assert.strictEqual(EMPLOYEE_CODES.RESEARCH, 'AI-RESEARCH-001');
    const t = EMPLOYEE_TEMPLATES['AI-RESEARCH-001'];
    assert.ok(t && t.name === 'Research Analyst' && t.employee_type === 'ai');
    assert.ok(t.capabilities.includes('web_research'));
    assert.strictEqual(t.permissions.research, true);
  });

  console.log('store');
  await test('save, list (newest first), get, rename, remove; per-user isolation', () => {
    const a = reports.save(dataDir, 'u1', { title: 'RBI rates', brief: 'repo rate', markdown: '# RBI rates\n\nThe rate is 5.5% [1].', sources: [{ n: 1, title: 'RBI', url: 'https://rbi.org.in', site: 'rbi.org.in' }], queries: ['repo rate'], pagesRead: 4, grounded: true });
    assert.ok(a.id.startsWith('rep-'));
    reports.save(dataDir, 'u1', { title: 'CRM tools', brief: 'crm', markdown: 'body', grounded: true });
    const list = reports.list(dataDir, 'u1');
    assert.strictEqual(list.length, 2);
    assert.strictEqual(list[0].title, 'CRM tools', 'newest first');
    assert.strictEqual(list[0].sourceCount, 0);
    assert.strictEqual(reports.get(dataDir, 'u1', a.id).markdown, '# RBI rates\n\nThe rate is 5.5% [1].');
    assert.strictEqual(reports.rename(dataDir, 'u1', a.id, 'RBI repo rate').title, 'RBI repo rate');
    assert.strictEqual(reports.list(dataDir, 'u2').length, 0, 'another user sees nothing');
    assert.ok(reports.remove(dataDir, 'u1', a.id));
    assert.strictEqual(reports.list(dataDir, 'u1').length, 1);
  });
  await test('toMarkdown includes title, brief, body and numbered sources', () => {
    const md = reports.toMarkdown({ title: 'T', brief: 'B', markdown: '## Section\n\nFact [1].', sources: [{ n: 1, title: 'Src', url: 'https://x.example' }] });
    assert.match(md, /^# T$/m);
    assert.match(md, /Research brief: B/);
    assert.match(md, /## Sources/);
    assert.match(md, /1\. \[Src\]\(https:\/\/x\.example\)/);
  });

  console.log('routes');
  const PAGES = { 'https://rbi.org.in/repo': 'The RBI policy repo rate is 5.50% as of 7 October 2026.' };
  const provider = {
    search: async () => [{ title: 'RBI repo', url: 'https://rbi.org.in/repo', snippet: 'repo 5.50%' }],
    fetchPage: async (url) => ({ url, title: url, text: PAGES[url] || '' }),
  };
  const llm = {
    sendMessage: async () => ({ content: '{"queries":["RBI repo rate 2026"]}' }),
    streamMessage: async (req) => {
      assert.strictEqual(req.thinking, false);
      const n = req.messages[0].content.split('\n').find((l) => /^\[\d+\].*rbi\.org\.in/.test(l)).match(/^\[(\d+)\]/)[1];
      const text = `# RBI Repo Rate\n\nThe policy repo rate is 5.50% [${n}].\n\n## Bottom line\nStable at 5.50% [${n}].`;
      for (const ch of text.match(/.{1,8}/g)) req.onToken(ch);
      return { content: text };
    },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (req.headers['x-user']) { req.user = { id: req.headers['x-user'] }; req.authUid = req.headers['x-user']; } next(); });
  app.use('/api/research', createResearchRouter({ searchProvider: provider, llm, dataDir }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/research`;
  const call = async (method, p, body, user = 'r1') => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': user } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* stream */ }
    return { status: res.status, text, json };
  };

  let reportId;
  await test('POST /report streams, titles, and saves a grounded report', async () => {
    const r = await call('POST', '/report', { brief: 'What is the current RBI repo rate?' });
    assert.match(r.text, /event: progress/);
    assert.match(r.text, /event: token/);
    const result = JSON.parse(r.text.split('event: result\ndata: ')[1].split('\n')[0]);
    assert.strictEqual(result.title, 'RBI Repo Rate');
    assert.ok(result.report && result.report.id, 'saved report returned');
    assert.strictEqual(result.report.grounded, true);
    reportId = result.report.id;
  });
  await test('GET /reports lists it; another user sees none', async () => {
    assert.strictEqual((await call('GET', '/reports')).json.reports.length, 1);
    assert.strictEqual((await call('GET', '/reports', null, 'other')).json.reports.length, 0);
  });
  await test('GET/PATCH/DELETE /reports/:id are per-user; export returns a PDF', async () => {
    assert.strictEqual((await call('GET', `/reports/${reportId}`)).json.report.markdown.includes('5.50%'), true);
    assert.strictEqual((await call('GET', `/reports/${reportId}`, null, 'other')).status, 404);
    assert.strictEqual((await call('PATCH', `/reports/${reportId}`, { title: 'RBI rate brief' })).json.report.title, 'RBI rate brief');
    const exp = await call('GET', `/reports/${reportId}/export?format=pdf`);
    assert.strictEqual(exp.status, 200);
    assert.strictEqual(Buffer.from(exp.json.data, 'base64').slice(0, 4).toString('latin1'), '%PDF');
    assert.strictEqual((await call('DELETE', `/reports/${reportId}`, null, 'other')).status, 404);
    assert.strictEqual((await call('DELETE', `/reports/${reportId}`)).json.removed, true);
    assert.strictEqual((await call('GET', '/reports')).json.reports.length, 0);
  });
  await test('report requires sign-in and a brief', async () => {
    assert.strictEqual((await call('POST', '/report', { brief: 'x' }, null)).status, 401);
    assert.strictEqual((await call('POST', '/report', {})).status, 400);
  });
  server.close();

  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
