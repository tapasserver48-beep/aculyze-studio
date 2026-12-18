/**
 * Agent Controls page (Phase 04.6): the per-agent dashboard — today's token
 * use, daily limits, pause switches, a global stop, and stopping a running
 * agent. Founders and admins only (the page is permission-gated).
 */

import { controlsDashboard, controlsPauseAll, controlsSetAgent, controlsStopRun } from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';
import { initReliabilityView } from './reliability-view.js';
import { initTestQuestionsView } from './test-questions-view.js';

export function initControlsView({ toast, confirm }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-controls');
  if (!root) return { onOpen: () => {}, onClose: () => {} };

  const state = { data: null, poll: null, editing: null, tab: 'agents' };
  const reliability = initReliabilityView($('relRoot'));
  const testQuestions = initTestQuestionsView($('relQuestions'), { toast, confirm, onMarked: () => reliability.load() });

  /** Two tabs: the AI employees (live, polled) and Reliability (on request). */
  function setTab(tab, focus = false) {
    state.tab = tab;
    root.querySelectorAll('[data-ac-tab]').forEach((b) => {
      const on = b.dataset.acTab === tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    $('acPanelAgents').hidden = tab !== 'agents';
    $('acPanelRel').hidden = tab !== 'reliability';
    $('acRefresh').hidden = tab !== 'agents';
    if (tab === 'reliability') { reliability.load(); testQuestions.load(); }
  }
  root.querySelector('[role="tablist"]').addEventListener('click', (e) => { const b = e.target.closest('[data-ac-tab]'); if (b) setTab(b.dataset.acTab); });
  root.querySelector('[role="tablist"]').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    setTab(state.tab === 'agents' ? 'reliability' : 'agents', true);
  });

  function fmt(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
    return n.toLocaleString();
  }

  function render() {
    const d = state.data;
    if (!d) return;
    $('acGlobalState').textContent = d.paused ? 'Paused. No AI employee takes new work.' : 'Running normally';
    $('acGlobal').classList.toggle('is-paused', d.paused);
    $('acPauseAll').textContent = d.paused ? 'Resume all agents' : 'Pause all agents';

    // Running now
    const running = d.running || [];
    $('acRunning').hidden = !running.length;
    $('acRunList').innerHTML = running.map((r) => {
      const emp = d.employees.find((e) => e.id === r.employeeId);
      return `<li class="ac-run">
        <span class="ac-run-dot" aria-hidden="true"></span>
        <div class="ac-run-main"><strong>${esc(emp ? emp.name : 'AI employee')}</strong><small>${esc(r.phase || 'Working…')} · started ${esc(relativeTime(r.startedAt))}</small></div>
        <button type="button" class="utility-secondary" data-stop="${esc(r.executionId)}">Stop</button>
      </li>`;
    }).join('');

    // Per-agent cards
    $('acGrid').innerHTML = d.employees.map((e) => {
      const today = e.usage.today.tokens;
      const week = e.usage.week.tokens;
      const limit = e.dailyTokenLimit;
      const pct = limit ? Math.min(100, Math.round((today / limit) * 100)) : 0;
      const isRunning = running.some((r) => r.employeeId === e.id);
      const statusChip = e.paused ? '<span class="ex-chip is-err">Paused</span>'
        : e.limitReached ? '<span class="ex-chip is-warn">Limit reached</span>'
          : isRunning ? '<span class="ex-chip is-busy">Running</span>'
            : ''; // the switch below already says "On"
      return `<div class="ac-card${e.paused ? ' is-paused' : ''}" data-id="${esc(e.id)}">
        <div class="ac-card-head">
          <div><strong>${esc(e.name)}</strong>${e.designation && e.designation !== e.name ? `<small>${esc(e.designation)}</small>` : ''}</div>
          ${statusChip}
        </div>
        <div class="ac-usage">
          <div class="ac-usage-row"><span>Today</span><strong>${fmt(today)}${limit ? ` / ${fmt(limit)}` : ''} tokens</strong></div>
          ${limit ? `<div class="ac-bar"><span style="width:${pct}%" class="${pct >= 100 ? 'is-full' : pct >= 80 ? 'is-high' : ''}"></span></div>` : ''}
          <div class="ac-usage-row ac-dim"><span>Last 7 days</span><span>${fmt(week)} tokens · ${e.usage.week.calls} calls</span></div>
        </div>
        <div class="ac-controls-row">
          <label class="ac-limit">Daily limit in tokens
            <input type="number" min="0" step="1000" placeholder="No limit" value="${limit || ''}" data-limit="${esc(e.id)}">
          </label>
          <label class="ac-on"><span aria-hidden="true">${e.paused ? 'Paused' : 'On'}</span>
            <span class="switch"><input type="checkbox" ${e.paused ? '' : 'checked'} data-pause="${esc(e.id)}" aria-label="${esc(e.name)} may work"></span>
          </label>
        </div>
      </div>`;
    }).join('') || '<p class="work-empty">No AI employees found.</p>';
  }

  async function load() {
    try {
      state.data = await controlsDashboard();
      render();
    } catch (err) {
      $('acGrid').innerHTML = `<p class="work-empty">${esc(err.message || 'Could not load controls.')}</p>`;
    }
  }

  $('acPauseAll').addEventListener('click', async () => {
    const paused = !(state.data && state.data.paused);
    if (paused) {
      const ok = await confirm({ title: 'Pause all AI employees?', detail: 'Every AI employee stops taking new work (tasks, automations) until you resume. Running work finishes unless you stop it.', okLabel: 'Pause all' });
      if (!ok) return;
    }
    try { await controlsPauseAll(paused); await load(); toast(paused ? 'All agents paused' : 'All agents resumed'); }
    catch (err) { toast(err.message, 'error'); }
  });

  root.addEventListener('click', async (e) => {
    const stop = e.target.closest('[data-stop]');
    if (stop) {
      const ok = await confirm({ title: 'Stop this run?', detail: 'The AI employee stops now; its task is left for review.', okLabel: 'Stop run' });
      if (!ok) return;
      try { const r = await controlsStopRun(stop.dataset.stop); toast(r.stopped ? 'Run stopped' : 'Run already finished'); await load(); }
      catch (err) { toast(err.message, 'error'); }
    }
  });

  root.addEventListener('change', async (e) => {
    const pause = e.target.closest('[data-pause]');
    const limit = e.target.closest('[data-limit]');
    if (pause) {
      const paused = !pause.checked;
      try { await controlsSetAgent(pause.dataset.pause, { paused }); await load(); }
      catch (err) { toast(err.message, 'error'); pause.checked = !pause.checked; }
    } else if (limit) {
      const val = limit.value.trim();
      try { await controlsSetAgent(limit.dataset.limit, { dailyTokenLimit: val === '' ? null : Number(val) }); await load(); toast('Limit saved'); }
      catch (err) { toast(err.message, 'error'); }
    }
  });

  $('acRefresh').addEventListener('click', load);

  function startPoll() {
    stopPoll();
    state.poll = setInterval(() => {
      if (root.classList.contains('active') && state.tab === 'agents' && !document.activeElement?.matches('[data-limit]')) load();
    }, 5000);
  }
  function stopPoll() { if (state.poll) clearInterval(state.poll); state.poll = null; }

  return {
    onOpen() { load(); startPoll(); },
    onClose() { stopPoll(); },
  };
}
