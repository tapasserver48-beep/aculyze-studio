/**
 * Phase 04.5.1b — research as a delegated task: the Research Analyst runs
 * through the agent runtime and uses the research__web tool, whose cited
 * findings are fed back so it can submit a sourced result for review.
 * Run with: node test/research-task.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

delete process.env.DATABASE_URL;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-task-'));
process.env.ACULYZE_DATA_DIR = dir;

const authStore = require('../src/auth/store');
const employeesStore = require('../src/employees/store');
const tasksStore = require('../src/tasks/store');
const runtime = require('../src/execution/agentRuntime');
const policy = require('../src/execution/toolPolicy');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}
const call = (name, args, id) => ({ id: id || `c-${Math.random().toString(36).slice(2, 7)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const fakeManager = () => ({ listApps: () => [], runTool: async () => ({ summary: 'n/a' }), buildConfirmation: async () => ({ title: 'x' }) });

// Fake web search for the research tool.
const PAGES = { 'https://rbi.org.in/repo': 'The RBI policy repo rate is 5.50% as of 7 October 2026.' };
const searchProvider = {
  search: async () => [{ title: 'RBI repo', url: 'https://rbi.org.in/repo', snippet: 'repo 5.50%' }],
  fetchPage: async (url) => ({ url, title: url, text: PAGES[url] || '' }),
};
// Separate model for deepResearch (plan + write), so it never consumes the agent script.
// deepResearch calls sendMessage for planning and (with no onToken) for writing.
function researchReply(req) {
  const sys = req.messages[0].content;
  if (/plan web searches/i.test(sys)) return { content: '{"queries":["RBI repo rate 2026"]}' };
  const line = sys.split('\n').find((l) => /^\[\d+\].*rbi\.org\.in/.test(l));
  const n = line ? line.match(/^\[(\d+)\]/)[1] : '1';
  return { content: `# RBI Repo Rate\n\nThe policy repo rate is 5.50% [${n}].\n\n## Bottom line\n5.50% [${n}].` };
}
const researchLlm = { sendMessage: async (req) => researchReply(req), streamMessage: async (req) => { const r = researchReply(req); if (req.onToken) req.onToken(r.content); return r; } };

(async () => {
  const founder = await authStore.createUser(dir, { name: 'Founder', email: 'f@test.com', password: 'Password123!', role: 'founder' });
  await employeesStore.initializeEmployee(dir, 'AI-RESEARCH-001');
  const research = (await employeesStore.listEmployees(dir)).find((e) => e.employee_code === 'AI-RESEARCH-001');

  await test('Research Analyst is offered research__web (and not people/integration tools it lacks)', () => {
    const names = policy.buildEmployeeTools(research, []).map((t) => t.function.name);
    assert.ok(names.includes('research__web'));
    assert.ok(names.includes('task__submit_result'));
    assert.ok(!names.includes('task__notify_person'), 'no inbox/assignment capability');
  });

  await test('delegated research task: uses research__web, then submits a cited result (under_review)', async () => {
    const task = await tasksStore.createTask(dir, {
      title: 'Find the current RBI repo rate',
      description: 'Research the current RBI repo rate and when it last changed.',
      assignedTo: { type: 'ai', id: research.id },
      assignedBy: { type: 'human', id: founder.id },
      priority: 'medium',
      initiatingUserId: founder.id,
    });

    let sawToolResult = false;
    const provider = {
      name: 'fake',
      async sendMessage({ messages, tools }) {
        const names = (tools || []).map((t) => t.function.name);
        if (names.includes('research__web') && !messages.some((m) => m.role === 'tool')) {
          // First turn: the agent asks for research.
          return { toolCalls: [call('research__web', { query: 'current RBI repo rate and last change' })] };
        }
        // Second turn: the research findings must be in a tool message.
        const toolMsg = messages.find((m) => m.role === 'tool');
        if (toolMsg && /5\.50%/.test(toolMsg.content) && /rbi\.org\.in/.test(toolMsg.content)) sawToolResult = true;
        return { toolCalls: [call('task__submit_result', { summary: 'RBI repo rate is 5.50%', result: 'The current RBI policy repo rate is 5.50% [1] (rbi.org.in).' })] };
      },
    };

    const out = await runtime.executeTask(dir, {
      employeeId: research.id, taskId: task.id, initiatingUserId: founder.id,
      provider, manager: fakeManager(), searchProvider, researchLlm,
    });

    assert.strictEqual(out.outcome, 'submitted', JSON.stringify(out).slice(0, 300));
    assert.match(out.result, /5\.50%/);
    assert.ok(sawToolResult, 'cited research findings were fed back to the model');
    const saved = await tasksStore.getTask(dir, task.id);
    assert.strictEqual(saved.status, 'under_review');
  });

  await test('research__web reports a search failure instead of inventing facts', async () => {
    const task = await tasksStore.createTask(dir, {
      title: 'Research X', description: 'x', assignedTo: { type: 'ai', id: research.id },
      assignedBy: { type: 'human', id: founder.id }, priority: 'low', initiatingUserId: founder.id,
    });
    const downSearch = { search: async () => { throw new Error('Web search is unavailable right now'); }, fetchPage: async () => ({}) };
    let note = '';
    const provider = {
      name: 'fake',
      async sendMessage({ messages, tools }) {
        const names = (tools || []).map((t) => t.function.name);
        if (names.includes('research__web') && !messages.some((m) => m.role === 'tool')) {
          return { toolCalls: [call('research__web', { query: 'something' })] };
        }
        const toolMsg = messages.find((m) => m.role === 'tool');
        note = toolMsg ? toolMsg.content : '';
        return { toolCalls: [call('task__submit_result', { summary: 'could not research', result: 'I could not check the web just now.' })] };
      },
    };
    const out = await runtime.executeTask(dir, {
      employeeId: research.id, taskId: task.id, initiatingUserId: founder.id,
      provider, manager: fakeManager(), searchProvider: downSearch, researchLlm,
    });
    assert.strictEqual(out.outcome, 'submitted');
    assert.ok(/couldn't search|could not be checked|did not find/i.test(note), `tool should report failure, got: ${note}`);
  });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
  process.exit(process.exitCode || 0);
})();
