/**
 * Agent Controls › Reliability › Test questions (Phase 06 stage 1e).
 * An admin writes a question and its correct answer for one AI employee, gets the answer
 * (the Customer Executive answers by itself; for the others the admin pastes it), and marks
 * it right or wrong. The marks make up Answer accuracy above.
 */
import { testQuestions, testQuestionCreate, testQuestionUpdate, testQuestionDelete, testQuestionRun, testQuestionAnswer, testQuestionMark } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';
import { AGENT_NAMES } from './reliability-view.js';

const icon = (n) => `<span class="material-symbols-outlined" aria-hidden="true">${n}</span>`;
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');

export function initTestQuestionsView(root, { toast, confirm, onMarked = () => {} }) {
  const state = { data: null, error: '', form: null, pasting: null, busy: new Set(), filter: 'all' };
  const name = (id) => AGENT_NAMES[id] || id;

  function formHtml() {
    const f = state.form;
    const d = state.data;
    const bots = d.chatbots;
    return `<form class="rel-q-form" data-q-form novalidate>
      <h4>${f.id ? 'Change the test question' : 'New test question'}</h4>
      <div class="rel-q-grid">
        <label class="ex-field">AI employee
          <select name="agent">${d.agents.map((a) => `<option value="${a.id}" ${a.id === f.agent ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        ${f.agent === 'customer' ? `<label class="ex-field">Chatbot that answers
          <select name="chatbotId">${bots.length ? bots.map((b) => `<option value="${esc(b.id)}" ${b.id === f.chatbotId ? 'selected' : ''}>${esc(b.name)}${b.state === 'published' ? '' : ' (not published)'}</option>`).join('') : '<option value="">No chatbot yet</option>'}</select></label>` : ''}
      </div>
      <label class="ex-field">Question, as a customer or user would ask it
        <textarea name="question" rows="2" maxlength="${d.limits.question}" required>${esc(f.question || '')}</textarea></label>
      <label class="ex-field">Correct answer
        <textarea name="correct" rows="3" maxlength="${d.limits.correct}" required>${esc(f.correct || '')}</textarea></label>
      ${f.error ? `<p class="tm-form-error" role="alert">${esc(f.error)}</p>` : ''}
      <div class="rel-q-actions"><button type="submit" class="utility-primary">${f.id ? 'Save changes' : 'Add question'}</button><button type="button" class="utility-secondary" data-q-cancel>Cancel</button></div>
    </form>`;
  }

  function answerHtml(q) {
    const runs = q.agent === 'customer';
    const busy = state.busy.has(q.id);
    const again = runs
      ? `<button type="button" class="utility-secondary" data-q-run="${q.id}" ${busy ? 'disabled' : ''}>${icon('play_arrow')}${busy ? 'Asking…' : q.last ? 'Ask again' : 'Ask now'}</button>`
      : `<button type="button" class="utility-secondary" data-q-paste="${q.id}">${icon('content_paste')}${q.last ? 'Paste a new answer' : 'Paste its answer'}</button>`;
    let paste = '';
    if (state.pasting === q.id) {
      paste = `<form class="rel-q-paste" data-q-paste-form="${q.id}" novalidate>
        <label class="ex-field">The answer ${esc(name(q.agent))} gave<textarea name="answer" rows="4" maxlength="${state.data.limits.answer}" required></textarea></label>
        <div class="rel-q-actions"><button type="submit" class="utility-primary">Save answer</button><button type="button" class="utility-secondary" data-q-paste-cancel>Cancel</button></div></form>`;
    }
    if (!q.last) return `<div class="rel-q-answer is-empty"><p>No answer yet.${runs ? '' : ` ${esc(name(q.agent))} can't be asked from here yet: ask it as usual and paste what it said.`}</p><div class="rel-q-actions">${again}</div>${paste}</div>`;
    const l = q.last;
    const sources = (l.sources || []).map((s) => safeUrl(s.url)).filter(Boolean);
    const verdict = l.right == null
      ? `<div class="rel-q-actions" role="group" aria-label="Is this answer right?"><span class="rel-q-ask">Is it right?</span>
          <button type="button" class="utility-secondary rel-right" data-q-mark="${q.id}" data-right="1">${icon('check')}Right</button>
          <button type="button" class="utility-secondary rel-wrong" data-q-mark="${q.id}" data-right="0">${icon('close')}Wrong</button></div>`
      : `<div class="rel-q-actions"><span class="ex-chip ${l.right ? 'is-ok' : 'is-err'} rel-chip">${icon(l.right ? 'check_circle' : 'cancel')}Marked ${l.right ? 'right' : 'wrong'}</span>${again}</div>`;
    return `<div class="rel-q-answer">
      <p class="rel-q-meta">${l.how === 'asked' ? `Answered ${esc(relativeTime(l.at))}${l.ms ? `, in ${(l.ms / 1000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} s` : ''}` : `Pasted ${esc(relativeTime(l.at))}`}${l.how === 'asked' && !l.grounded ? '. The website did not cover it' : ''}</p>
      <p class="rel-q-text">${esc(l.answer)}</p>
      ${sources.length ? `<p class="rel-q-sources">Sources: ${sources.map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${i + 1}</a>`).join(' ')}</p>` : ''}
      ${verdict}${l.right == null ? '' : paste}
      ${l.right == null ? `<div class="rel-q-actions rel-q-sub">${again}</div>${paste}` : ''}
    </div>`;
  }

  function itemHtml(q) {
    return `<li class="rel-q" data-q="${q.id}">
      <div class="rel-q-head"><span class="ex-chip">${esc(name(q.agent))}</span>
        <span class="rel-q-tools"><button type="button" class="utility-secondary rel-icon" data-q-edit="${q.id}" aria-label="Change this question">${icon('edit')}</button><button type="button" class="utility-secondary rel-icon" data-q-delete="${q.id}" aria-label="Delete this question">${icon('delete')}</button></span></div>
      <p class="rel-q-question">${esc(q.question)}</p>
      <p class="rel-q-correct"><span>Correct answer</span>${esc(q.correct)}</p>
      ${answerHtml(q)}
    </li>`;
  }

  function render() {
    const d = state.data;
    let body;
    if (state.error) body = `<p class="tm-form-error" role="alert">${esc(state.error)}</p>`;
    else if (!d) body = '<p class="work-empty">Loading…</p>';
    else {
      const used = [...new Set(d.questions.map((q) => q.agent))];
      if (state.filter !== 'all' && !used.includes(state.filter)) state.filter = 'all';
      const shown = d.questions.filter((q) => state.filter === 'all' || q.agent === state.filter);
      const waiting = d.questions.filter((q) => q.last && q.last.right == null).length;
      const filter = used.length > 1 ? `<label class="ex-field rel-q-filter">Show<select data-q-filter><option value="all">All AI employees (${d.questions.length})</option>${used.map((a) => `<option value="${a}" ${a === state.filter ? 'selected' : ''}>${esc(name(a))} (${d.questions.filter((q) => q.agent === a).length})</option>`).join('')}</select></label>` : '';
      body = `${state.form ? formHtml() : ''}
        ${d.questions.length ? `<div class="rel-q-bar"><p class="ex-note">${d.questions.length} ${d.questions.length === 1 ? 'question' : 'questions'}${waiting ? `, ${waiting} ${waiting === 1 ? 'answer waits' : 'answers wait'} for a mark` : ''}.</p>${filter}</div>
        <ul class="rel-qs">${shown.map(itemHtml).join('')}</ul>`
        : state.form ? '' : '<p class="work-empty">No test questions yet. Add real questions with their correct answers; the roadmap asks for 20 to 30 per AI employee.</p>'}`;
    }
    root.innerHTML = `<section class="rel-block"><div class="rel-q-top"><div><h3>Test questions</h3>
      <p class="ex-note">Questions with correct answers, to measure answer accuracy. Get each answer, then mark it right or wrong.</p></div>
      ${d && !state.form ? `<button type="button" class="utility-primary" data-q-new>${icon('add')}Add a question</button>` : ''}</div>${body}</section>`;
  }

  async function load() {
    state.error = '';
    try { state.data = await testQuestions(); } catch (err) { state.error = err.message || 'The test questions could not be read.'; }
    render();
  }

  function replace(q) {
    const list = state.data.questions;
    const i = list.findIndex((x) => x.id === q.id);
    if (i === -1) list.unshift(q); else list[i] = q;
  }
  const focusQ = (id, sel) => { const el = root.querySelector(`[data-q="${id}"] ${sel}`); if (el) el.focus(); };

  root.addEventListener('click', async (e) => {
    const t = (s) => e.target.closest(s);
    if (t('[data-q-new]')) {
      state.form = { agent: 'customer', chatbotId: (state.data.chatbots[0] || {}).id || null };
      render();
      root.querySelector('[data-q-form] textarea[name="question"]').focus();
    } else if (t('[data-q-cancel]')) {
      state.form = null; render();
    } else if (t('[data-q-edit]')) {
      const q = state.data.questions.find((x) => x.id === t('[data-q-edit]').dataset.qEdit);
      state.form = { id: q.id, agent: q.agent, chatbotId: q.chatbotId, question: q.question, correct: q.correct };
      render();
      root.querySelector('[data-q-form] textarea[name="question"]').focus();
    } else if (t('[data-q-delete]')) {
      const id = t('[data-q-delete]').dataset.qDelete;
      const ok = await confirm({ title: 'Delete this test question?', detail: 'Its marks stay counted in answer accuracy for the period they were made in.', okLabel: 'Delete' });
      if (!ok) return;
      try { await testQuestionDelete(id); state.data.questions = state.data.questions.filter((x) => x.id !== id); render(); toast('Question deleted'); } catch (err) { toast(err.message, 'error'); }
    } else if (t('[data-q-run]')) {
      const id = t('[data-q-run]').dataset.qRun;
      state.busy.add(id); render();
      try { replace((await testQuestionRun(id)).question); } catch (err) { toast(err.message, 'error'); }
      state.busy.delete(id); render();
      focusQ(id, '.rel-q-answer button');
    } else if (t('[data-q-paste]')) {
      state.pasting = t('[data-q-paste]').dataset.qPaste; render();
      root.querySelector('[data-q-paste-form] textarea').focus();
    } else if (t('[data-q-paste-cancel]')) {
      const id = state.pasting; state.pasting = null; render(); focusQ(id, '[data-q-paste]');
    } else if (t('[data-q-mark]')) {
      const b = t('[data-q-mark]');
      const id = b.dataset.qMark;
      try {
        replace((await testQuestionMark(id, b.dataset.right === '1')).question);
        render(); focusQ(id, '.rel-q-answer button');
        toast(b.dataset.right === '1' ? 'Marked right' : 'Marked wrong');
        onMarked();
      } catch (err) { toast(err.message, 'error'); }
    }
  });

  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-q-filter]')) { state.filter = e.target.value; render(); }
    if (e.target.matches('[data-q-form] select[name="agent"]')) {
      const f = new FormData(e.target.form);
      state.form = { ...state.form, agent: e.target.value, question: f.get('question'), correct: f.get('correct'), chatbotId: state.form.chatbotId || (state.data.chatbots[0] || {}).id || null };
      render();
      root.querySelector('[data-q-form] select[name="agent"]').focus();
    }
  });

  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const f = Object.fromEntries(new FormData(form));
    if (form.matches('[data-q-form]')) {
      const body = { agent: f.agent, question: f.question, correct: f.correct, chatbotId: f.chatbotId || null };
      try {
        const { question } = state.form.id ? await testQuestionUpdate(state.form.id, body) : await testQuestionCreate(body);
        replace(question);
        state.form = null; render();
        toast('Question saved');
        focusQ(question.id, '.rel-q-answer button');
      } catch (err) { state.form = { ...state.form, ...body, error: err.message }; render(); }
    } else if (form.matches('[data-q-paste-form]')) {
      const id = form.dataset.qPasteForm;
      try { replace((await testQuestionAnswer(id, f.answer)).question); state.pasting = null; render(); focusQ(id, '[data-q-mark]'); } catch (err) { toast(err.message, 'error'); }
    }
  });

  return { load };
}
