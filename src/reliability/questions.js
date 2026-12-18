/**
 * Test questions with correct answers (Phase 06 stage 1e): how answer accuracy is measured.
 *
 *   1. An admin writes a question and its correct answer, for one AI employee.
 *   2. The AI employee answers: the Customer Executive by itself (the same answer engine as the
 *      website chatbot); for the others the admin pastes the answer the AI employee gave.
 *   3. A person marks the answer right or wrong. Each mark is one 'check' line in the event log,
 *      so Answer accuracy = right / checked for any period.
 *
 * A mark is final for that answer: to check again, get a new answer and mark that one.
 * Saved in the docstore (Postgres on Render, a file locally).
 */
const path = require('path');
const crypto = require('crypto');
const docstore = require('../db/docstore');
const events = require('./events');

const AGENTS = [
  { id: 'customer', name: 'Customer Executive', runs: true },
  { id: 'zara', name: 'Zara' },
  { id: 'sales', name: 'Sales Agent' },
  { id: 'research', name: 'Research Analyst' },
  { id: 'sdr', name: 'Sales Development Rep' },
  { id: 'data', name: 'Data Analyst' },
  { id: 'meeting', name: 'Meeting Prep' },
  { id: 'chief', name: 'Chief of Staff' },
  { id: 'executive', name: 'Executive Agent' },
  { id: 'deck', name: 'Deck Designer' },
];
const AGENT = new Map(AGENTS.map((a) => [a.id, a]));
const MAX_QUESTIONS = 500;
const LIMIT = { question: 1000, correct: 2000, answer: 4000 };

class QuestionError extends Error {
  constructor(message, status = 422) { super(message); this.status = status; }
}

const fileOf = (dataDir) => path.join(dataDir, 'reliability', 'questions.json');
const read = (dataDir) => docstore.readJson(dataDir, fileOf(dataDir), { questions: [] }).questions || [];
const write = (dataDir, questions) => docstore.writeJson(dataDir, fileOf(dataDir), { questions });

function text(v, max, label, required = true) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new QuestionError(`${label} is needed.`);
  if (s.length > max) throw new QuestionError(`${label} is too long (at most ${max.toLocaleString('en-IN')} characters).`);
  return s;
}

/** Check the fields an admin can set; returns the clean ones. */
function fields(body, old = {}) {
  const b = body || {};
  const agent = b.agent === undefined ? old.agent : String(b.agent);
  if (!AGENT.has(agent)) throw new QuestionError('Choose which AI employee the question is for.');
  const out = {
    agent,
    question: b.question === undefined ? old.question : text(b.question, LIMIT.question, 'The question'),
    correct: b.correct === undefined ? old.correct : text(b.correct, LIMIT.correct, 'The correct answer'),
    chatbotId: null,
  };
  if (agent === 'customer') {
    const id = b.chatbotId === undefined ? old.chatbotId : b.chatbotId;
    out.chatbotId = typeof id === 'string' && id.trim() ? id.trim().slice(0, 80) : null;
  }
  return out;
}

function list(dataDir) {
  return read(dataDir).slice().sort((a, b) => b.createdAt - a.createdAt);
}

function create(dataDir, body, user) {
  const all = read(dataDir);
  if (all.length >= MAX_QUESTIONS) throw new QuestionError(`There are already ${MAX_QUESTIONS} test questions. Delete some first.`);
  const now = Date.now();
  const q = { id: `tq-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`, ...fields(body), createdBy: String(user.id), createdAt: now, updatedAt: now, last: null };
  all.push(q);
  write(dataDir, all);
  return q;
}

function find(all, id) {
  const q = all.find((x) => x.id === id);
  if (!q) throw new QuestionError('That test question was not found.', 404);
  return q;
}

/** Changing the question or the correct answer clears an unmarked answer: it was for the old text. */
function update(dataDir, id, body) {
  const all = read(dataDir);
  const q = find(all, id);
  const next = fields(body, q);
  const changed = next.question !== q.question || next.correct !== q.correct || next.agent !== q.agent || next.chatbotId !== q.chatbotId;
  Object.assign(q, next, { updatedAt: Date.now() });
  if (changed && q.last && q.last.right == null) q.last = null;
  write(dataDir, all);
  return q;
}

function remove(dataDir, id) {
  const all = read(dataDir);
  find(all, id);
  write(dataDir, all.filter((x) => x.id !== id));
}

function saveAnswer(dataDir, id, last) {
  const all = read(dataDir);
  const q = find(all, id);
  q.last = last;
  write(dataDir, all);
  return q;
}

/** An answer the admin pastes, as the AI employee gave it. */
function paste(dataDir, id, body, user) {
  const answer = text(body && body.answer, LIMIT.answer, 'The answer');
  find(read(dataDir), id);
  return saveAnswer(dataDir, id, { at: Date.now(), answer, sources: [], how: 'pasted', by: String(user.id), right: null });
}

/** Ask the Customer Executive now, through the same engine as the website chatbot. */
async function run(dataDir, id, { llm, user }) {
  const q = find(read(dataDir), id);
  if (!AGENT.get(q.agent).runs) throw new QuestionError(`${AGENT.get(q.agent).name} cannot be asked from here yet. Paste the answer it gave instead.`);
  const chatbots = require('../customerExecutive/chatbots');
  const chatbot = q.chatbotId ? await chatbots.getChatbotById(dataDir, q.chatbotId) : null;
  if (!chatbot) throw new QuestionError('Choose the chatbot that should answer this question.');
  // Same rules as a real customer's question: the pause switch and the daily limit apply.
  const code = 'AI-CUSTOMER-001';
  const emp = await require('../employees/store').findByCode(dataDir, code).catch(() => null);
  if (emp) {
    const gate = require('../agentControls/store').canRun(dataDir, emp);
    if (!gate.allowed) throw new QuestionError(gate.reason, 429);
  }
  const { answerVisitor } = require('../customerExecutive/answer');
  const started = Date.now();
  const r = await require('../services/ai/usage').withSource(`emp:${code}`, () => answerVisitor({ dataDir, chatbot, message: q.question, llm }));
  return saveAnswer(dataDir, id, {
    at: Date.now(), ms: Date.now() - started, answer: String(r.answer || '').slice(0, LIMIT.answer), how: 'asked', by: String(user.id), right: null,
    grounded: !!r.grounded, sources: (r.sources || []).slice(0, 8).map((s) => ({ url: String(s.url || '').slice(0, 500), title: String(s.title || '').slice(0, 200) })),
  });
}

/** A person's verdict on the latest answer. Recorded once per answer. */
function mark(dataDir, id, right, user) {
  if (typeof right !== 'boolean') throw new QuestionError('Mark the answer right or wrong.');
  const all = read(dataDir);
  const q = find(all, id);
  if (!q.last || !q.last.answer) throw new QuestionError('There is no answer to mark yet.');
  if (q.last.right != null) throw new QuestionError('This answer is already marked. Get a new answer to check again.', 409);
  q.last.right = right;
  q.last.markedBy = String(user.id);
  q.last.markedAt = Date.now();
  write(dataDir, all);
  events.record({ kind: 'check', name: q.agent, ok: right, userId: String(user.id), detail: { how: q.last.how } });
  return q;
}

module.exports = { AGENTS, LIMIT, MAX_QUESTIONS, QuestionError, list, create, update, remove, paste, run, mark };
