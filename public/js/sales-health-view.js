/**
 * Sales Health page (Phase 05.3).
 *
 *  Everyone: this month at the top (health, sales against target), own score, progress against targets, daily calls, activity log, leaderboard,
 *            and a report of ideal against actual for any dates in the last 12 months.
 *  Managers: overall performance of their team for the same dates, each person in detail, their targets and leave.
 *  Admins:   everyone, company targets, holidays, account linking, sync, alert settings, and the daily email with a preview.
 *
 * The server decides what each role receives; this file only draws it.
 */
import {
  healthOverview, healthPerson, healthReport, healthOverall, healthOverallExcel, healthExecutionSummary, healthExecutionCsv, healthExecutionExcel, healthTargets, healthSaveTargets, healthSaveChances, healthAdvice, healthAdviceTask,
  healthAdmin, healthSync, healthLink, healthOnBoard, healthSaveSettings, healthImportPreview, healthImport,
  healthStartDate, healthCalendar, healthSaveHoliday, healthRemoveHoliday, healthAddLeave, healthRemoveLeave,
  healthDailyEmail, healthSaveDailyEmail, healthEmailPreview, healthEmailExcel,
  healthConnectMail, healthDisconnectMail, healthTestMail,
} from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const PERIODS = [['today', 'Today'], ['7d', 'Last 7 days'], ['month', 'This month'], ['last_month', 'Last month']];
export const STATUS = {
  on_track: ['On track', 'check_circle', 'is-ok'],
  watch: ['At risk', 'warning', 'is-warn'],
  needs_help: ['Needs help', 'flag', 'is-err'],
};
export const NO_SCORE = {
  today: 'There is no score for a single day. Choose Last 7 days or This month.',
  away: 'No counted workdays in this period because of leave or the start date, so there is no score.',
  too_early: 'A score needs at least one full workday in these dates.',
  idle: 'Nobody on the team has logged activity in this period, so there is no score yet.',
  no_targets: 'No targets are set, so there is nothing to score against.',
};
const TARGETS = [
  ['calls_day', 'Calls', 'a day'], ['connected_day', 'Connected', 'a day'],
  ['appointments_month', 'Appointments', 'a month'], ['proposals_month', 'Proposals', 'a month'], ['sales_value_month', 'Sales value', 'a month'],
];
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const ALERTS = [
  ['morning', 'Morning plan', "To the person: today's calls, follow-ups, month target and tasks"],
  ['teamMorning', 'Morning team plan', "To the manager: each person's plan for today and who is behind"],
  ['overdue', 'Overdue follow-ups', 'To the person, when a follow-up is overdue'],
  ['behind', 'Behind target', 'To the person, when calls are below 60% of the pace'],
  ['summary', 'Team summary', "To the manager, with the team's numbers for the day"],
];

const icon = (n) => `<span class="material-symbols-outlined" aria-hidden="true">${n}</span>`;
const fmt = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });
const dayText = (d, o = { day: 'numeric', month: 'short' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
const rangeText = (p) => (p.from === p.to ? longDay(p.from) : `${dayText(p.from, { day: 'numeric', month: 'short', year: 'numeric' })} to ${dayText(p.to, { day: 'numeric', month: 'short', year: 'numeric' })}`);
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysIn = (p) => Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86400000) + 1;
/** Ready-made dates, counted from the LMS's today and kept inside the stored history. */
function shortcuts({ min, max }) {
  const month = `${max.slice(0, 7)}-01`;
  const lastEnd = addDays(month, -1);
  const threeBack = new Date(Date.UTC(Number(max.slice(0, 4)), Number(max.slice(5, 7)) - 3, 1, 12)).toISOString().slice(0, 10);
  const monday = addDays(max, -((new Date(`${max}T12:00:00Z`).getUTCDay() + 6) % 7));
  return [['This week', monday, max], ['This month', month, max], ['Last month', `${lastEnd.slice(0, 7)}-01`, lastEnd], ['Last 3 months', threeBack, max], ['This year', `${max.slice(0, 4)}-01-01`, max]]
    .filter(([, , to]) => to >= min).map(([label, from, to]) => ({ label, from: from < min ? min : from, to }));
}
const longDay = (d) => dayText(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
function cash(n, cur) {
  try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR', minimumFractionDigits: 0, maximumFractionDigits: Math.abs(n) >= 100000 ? 2 : 0, notation: Math.abs(n) >= 100000 ? 'compact' : 'standard' }).format(n || 0); } catch { return fmt(n); }
}
const statusChip = (s) => (STATUS[s] ? `<span class="ex-chip sh-status ${STATUS[s][2]}">${icon(STATUS[s][1])}${STATUS[s][0]}</span>` : '');

const MAIL_STATUS = { sent: ['Sent', 'is-ok'], waiting: ['Waiting', 'is-muted'], sending: ['Sending', 'is-muted'], unclear: ['Not certain', 'is-warn'], failed: ['Not sent', 'is-err'], off: ['Not sent', 'is-muted'], missed: ['Missed', 'is-err'], nobody: ['Nobody', 'is-muted'] };
/** An address typed in the old Command Centre box, which never sent anything. */
const OLD_ADDRESS = 'cc.reportTo';
function oldAddress() {
  try { return String(JSON.parse(localStorage.getItem(OLD_ADDRESS)) || '').trim().toLowerCase(); } catch { return ''; }
}
const forgetOldAddress = () => { try { localStorage.removeItem(OLD_ADDRESS); } catch { /* private mode */ } };

function saveFile(blob, download) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function initSalesHealthView({ toast, confirm }) {
  const root = document.getElementById('shRoot');
  if (!root) return { onOpen() {}, openSettings() {} };
  const summary = document.getElementById('shSummary');
  const state = { tab: 'overview', period: 'month', data: null, person: null, personData: null, targets: null, admin: null, mail: null, preview: null, cal: null, range: null, report: null, reportId: 'me', overall: null, execution: null, executionRange: null, executionPersonId: null, executionPerson: null, sort: { key: 'score', dir: -1 }, tips: [], ageGroup: null, advice: null, adviceBusy: false, adviceError: '', importCsv: '', importPreview: null, error: '', busy: false };
  let loadNo = 0;

  /* ---------------- loading ---------------- */
  async function load() {
    const mine = ++loadNo;
    state.error = '';
    try {
      const dated = state.tab === 'report' || state.tab === 'overall';
      document.getElementById('shPanel')?.classList.add('is-loading');
      const chosen = state.period === 'custom' ? state.range : state.period;
      const data = dated && state.data ? state.data : await healthOverview(chosen);
      const range = state.range && (dated || state.period === 'custom') ? state.range : { from: data.period.from, to: data.period.to };
      const person = state.person ? await healthPerson(state.person, chosen).catch(() => null) : null;
      const report = state.tab === 'report' ? await healthReport(state.reportId, range) : state.report;
      const overall = state.tab === 'overall' ? await healthOverall(range) : state.overall;
      const execution = state.tab === 'execution' ? await healthExecutionSummary(state.executionRange || { from: addDays(data.period.to, -6), to: data.period.to }) : state.execution;
      const executionPerson = state.tab === 'execution' && state.executionPersonId && execution ? { ...execution, people: execution.people.filter((p) => String(p.id) === String(state.executionPersonId)) } : null;
      let { targets, admin, mail, cal } = state;
      if (state.tab === 'targets') targets = await healthTargets();
      if (state.tab === 'setup') [admin, mail] = await Promise.all([healthAdmin(), healthDailyEmail()]);
      if (state.tab === 'daysoff') cal = await healthCalendar();
      if (mine !== loadNo) return; // a newer choice was made meanwhile
      Object.assign(state, { data, range, report, overall, execution, executionPerson, targets, admin, mail, cal, personData: person, person: person ? state.person : null });
    } catch (err) {
      if (mine !== loadNo) return;
      state.error = err.message || 'Could not load Sales Health.';
      state.report = null; state.overall = null; // never show numbers for other dates than the ones chosen
    }
    render();
    // The tips are written on the first visit of the day, which can take a few seconds: the page does not wait for them.
    if (state.tab === 'overview' && state.data && state.data.month && !state.advice && !state.adviceBusy && !state.adviceError) loadAdvice();
  }

  async function act(fn, done) {
    if (state.busy) return false;
    state.busy = true;
    const buttons = [...root.querySelectorAll('[data-sh-save]')];
    buttons.forEach((b) => { b.disabled = true; });
    try {
      await fn();
      if (done) toast(done);
      render();
      return true;
    } catch (err) {
      toast(err.message || 'That did not work.');
      buttons.forEach((b) => { b.disabled = false; });
      return false;
    } finally { state.busy = false; }
  }

  /** A change in People and settings can also change who gets the daily email and what is in it. */
  const actAdmin = (fn, done) => act(async () => {
    state.admin = await fn();
    state.preview = null;
    state.mail = await healthDailyEmail();
  }, done);

  /* ---------------- one person ---------------- */
  function goalHtml(g, cur) {
    const show = (n) => (g.money ? cash(n, cur) : fmt(n));
    if (!g.target && !g.expected) return `<li class="sh-goal"><span class="sh-goal-name">${g.label}</span><span class="sh-goal-val"><strong>${show(g.actual)}</strong> <small>no target</small></span></li>`;
    const due = show(Math.round(g.expected));
    const note = state.data.period.to < state.data.bounds.max ? `of ${due} planned` : `of ${due} expected by now`;
    return `<li class="sh-goal">
      <span class="sh-goal-name">${g.label}</span>
      <span class="sh-goal-val"><strong>${show(g.actual)}</strong> <small>${note}</small></span>
      <span class="sh-meter" role="img" aria-label="${g.percent == null ? 'Not started' : `${g.percent}% of the pace`}"><span style="width:${Math.min(100, g.percent || 0)}%"></span></span>
      <small class="sh-goal-target">Target ${show(g.target)} a ${g.per}${g.changed ? '. It changed during this period; each day uses its own target.' : ''}</small>
    </li>`;
  }

  /** Grid lines at 1, 2 or 5 times a power of ten, at most four of them. */
  function scale(max) {
    let step = 1;
    for (let p = 1; max / step > 4; p *= 10) step = [1, 2, 5].map((m) => m * p).find((s) => max / s <= 4) || step;
    const top = Math.ceil((max * 1.04) / step) * step;
    return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
  }
  /** Tooltip texts of every chart on the page share one list; returns the first place of this chart's. */
  const addTips = (rows) => { const at = state.tips.length; state.tips.push(...rows.map((r) => r.tip)); return at; };

  /** Columns with an optional line: one target for all, or an ideal per column. */
  function plotHtml({ title, key, rows, target = 0, about }) {
    const at = addTips(rows);
    const { top, ticks } = scale(Math.max(target, 4, ...rows.map((r) => Math.max(r.value, r.ideal || 0))));
    const every = Math.ceil(rows.length / 8);
    return `<figure class="sh-chart">
      <figcaption>${title}${key ? `<span class="sh-key">${key}</span>` : ''}</figcaption>
      <div class="sh-plot" role="img" aria-label="${title}, ${about}. The numbers are in the table below.">
        ${ticks.map((t) => `<span class="sh-grid" style="bottom:${(t / top) * 100}%"><i>${fmt(t)}</i></span>`).join('')}
        <div class="sh-bars">${rows.map((r, i) => `<span class="sh-col" data-tip="${at + i}"><b style="height:${(r.value / top) * 100}%"></b>${r.ideal ? `<u style="bottom:${(r.ideal / top) * 100}%"></u>` : ''}</span>`).join('')}</div>
        ${target ? `<span class="sh-target" style="bottom:${(target / top) * 100}%"></span>` : ''}
        <div class="sh-tip" hidden></div>
      </div>
      <div class="sh-axis" aria-hidden="true">${rows.map((r, i) => `<span${(i / every) % 2 === 1 ? ' class="is-extra"' : ''}>${i % every === 0 ? r.label : ''}</span>`).join('')}</div>
    </figure>`;
  }

  function chartHtml(p) {
    return plotHtml({
      title: 'Calls per day', key: p.callsTarget ? `Target ${fmt(p.callsTarget)}` : '', target: p.callsTarget,
      about: `${dayText(p.days[0].date)} to ${dayText(p.days[p.days.length - 1].date)}`,
      rows: p.days.map((d) => ({
        label: dayText(d.date), value: d.calls,
        tip: `<strong>${fmt(d.calls)} calls</strong><span>${fmt(d.calls_connected)} connected</span>${p.callsTarget ? `<span>Target ${fmt(p.callsTarget)}</span>` : ''}<span>${dayText(d.date, { weekday: 'short', day: 'numeric', month: 'short' })}${d.off ? `, ${esc(d.off)}` : (d.workday ? '' : ', day off')}</span>`,
      })),
    });
  }

  function logHtml(p, cur) {
    const rows = p.days.filter((d) => d.workday || d.off || d.calls || d.appointments || d.proposals || d.follow_ups_completed || d.sales).reverse();
    return `<details class="sh-log" open><summary>Daily activity log</summary>
      <div class="sh-scroll" tabindex="0" role="region" aria-label="Daily activity log"><table class="sh-table">
        <thead><tr><th scope="col">Day</th><th scope="col">Calls</th><th scope="col">Connected</th><th scope="col">Follow-ups done</th><th scope="col">On time</th><th scope="col">Appointments</th><th scope="col">Proposals</th><th scope="col">Sales</th><th scope="col">Sales value</th></tr></thead>
        <tbody>${rows.map((d) => `<tr><th scope="row">${dayText(d.date, { weekday: 'short', day: 'numeric', month: 'short' })}${d.off ? `<small>${esc(d.off)}</small>` : ''}</th>
          ${[d.calls, d.calls_connected, d.follow_ups_completed, d.follow_ups_on_time, d.appointments, d.proposals, d.sales].map((n) => `<td class="${n ? '' : 'is-zero'}">${fmt(n)}</td>`).join('')}
          <td class="${d.sales_value ? '' : 'is-zero'}">${cash(d.sales_value, cur)}</td></tr>`).join('') || '<tr><td colspan="9">No workdays in this period yet.</td></tr>'}</tbody>
      </table></div></details>`;
  }

  function personHtml(p, cur, own) {
    return `<section class="sh-person" aria-label="${own ? 'Your health' : `${esc(p.name)}'s health`}">
      <div class="sh-health">
        <div class="sh-score">
          <h3>${own ? 'Your health' : esc(p.name)}</h3>
          ${p.score != null
    ? `<p class="sh-score-num"><strong>${p.score}</strong><span>out of 100</span></p>${statusChip(p.status)}
             <ul class="sh-parts">${p.parts.map((x) => `<li><span>${x.label}<small>${x.weight}% of the score</small></span><strong>${x.score == null ? 'Not counted' : x.score}</strong></li>`).join('')}</ul>`
    : `<p class="sh-noscore">${NO_SCORE[p.reason] || ''}</p>`}
          <p class="sh-fu ${p.followUps.overdue ? 'is-late' : ''}">${icon(p.followUps.overdue ? 'alarm' : 'task_alt')}<span><strong>${fmt(p.followUps.overdue)}</strong> overdue, ${fmt(p.followUps.dueToday)} due today, ${fmt(p.followUps.pending)} open follow-ups</span></p>
        </div>
        <div class="sh-goals-wrap">
          <h4>Progress against targets</h4>
          <ul class="sh-goals">${p.goals.map((g) => goalHtml(g, cur)).join('')}</ul>
          ${p.tips.length ? `<div class="sh-tips"><h4>${own ? 'What to do next' : 'Where to help'}</h4><ul>${p.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>` : ''}
        </div>
      </div>
      ${p.days.length > 31 ? `<p class="sh-more"><button type="button" class="utility-secondary" data-sh-report="${esc(p.id)}">Open the full report for these dates</button></p>` : `${p.days.length > 1 ? chartHtml(p) : ''}${logHtml(p, cur)}`}
    </section>`;
  }

  /* ---------------- this month ---------------- */
  const bar = (percent, mark, text) => `<span class="sh-meter sh-bar" role="img" aria-label="${text}"><span style="width:${Math.max(0, Math.min(100, percent || 0))}%"></span>${mark == null ? '' : `<i style="left:${Math.min(100, mark)}%"></i>`}</span>`;
  const daysLeft = (n) => `${fmt(n)} workday${n === 1 ? '' : 's'} left, today included`;

  function healthHtml(m, d) {
    const s = m.sales;
    const who = m.own ? 'Your score this month' : (d.can.admin ? 'Average of everyone on the leaderboard' : 'Average of your team');
    return `<section class="sh-block"><div class="cs-section-head"><h3>${m.own ? 'Your sales health' : 'Overall sales health'}</h3><span class="sh-sub">${dayText(m.today, { month: 'long', year: 'numeric' })}</span></div>
      <div class="sh-hero">
        <div><span class="sh-lab">Health score</span>${m.score == null ? `<p class="sh-noscore">${NO_SCORE[m.reason] || ''}</p>` : `<p class="sh-score-num"><strong>${m.score}</strong><span>out of 100</span></p>${statusChip(m.status)}<small>${who}${m.scored < m.people ? `. ${m.people - m.scored} without a score ${m.people - m.scored === 1 ? 'is' : 'are'} not counted` : ''}</small>`}</div>
        <div><span class="sh-lab">What is in the score</span><ul class="sh-parts">${m.parts.map((p) => `<li><span>${p.label}</span><strong>${p.score == null ? 'Not counted' : p.score}</strong></li>`).join('')}</ul></div>
        <div><span class="sh-lab">Target achieved</span>${s.percent == null ? `<p class="sh-score-num"><strong>–</strong></p><small>No target set</small>` : `<p class="sh-score-num"><strong>${fmt(s.percent)}%</strong></p><small>${cash(s.achieved, d.currency)} of ${cash(s.target, d.currency)}</small>`}</div>
        ${s.forecast == null && !s.probability ? '' : `<div>${s.forecast == null ? '' : `<span class="sh-lab">Revenue forecast</span><p class="sh-score-num"><strong>${cash(s.forecast, d.currency)}</strong></p><small>${forecastNote(s, d.currency)} An estimate: won sales plus what open proposals are likely to bring.</small>`}${chanceHtml(s)}</div>`}
      </div></section>`;
  }

  /** The share of past months that would have reached the target from where this month is now. */
  const chanceHtml = (s) => (!s.probability ? '' : `<div class="sh-chance"><span class="sh-lab">Target success probability</span><p class="sh-score-num"><strong>${fmt(s.probability.percent)}%</strong></p>
    <small>An estimate. ${fmt(s.probability.reached)} of ${fmt(s.probability.of)} past months won enough after this point of the month to reach the target from here.</small></div>`);

  const forecastNote = (s, cur) => (!s.target ? '' : (s.forecast >= s.target ? 'Enough to reach the target.' : `${cash(s.target - s.forecast, cur)} below the target.`));

  /** Won sales added up day by day, against the pace that reaches the target on the last workday. */
  function monthChart(m, cur) {
    const n = m.days.length;
    const last = m.days.filter((x) => x.done != null).length - 1;
    const { top, ticks } = scale(Math.max(4, m.sales.target, m.sales.achieved, m.sales.forecast || 0));
    const ahead = m.sales.forecast != null && last < n - 1; // nothing to forecast on the last day
    const at = addTips(m.days.map((x) => ({ tip: `<strong>${dayText(x.date, { weekday: 'short', day: 'numeric', month: 'short' })}</strong>${x.done == null ? '' : `<span>Achieved ${cash(x.done, cur)}</span>`}${m.sales.target ? `<span>Target pace ${cash(x.plan, cur)}</span>` : ''}` })));
    const line = (key, upTo) => m.days.slice(0, upTo + 1).map((x, i) => `${i + 0.5},${(100 - (x[key] / top) * 100).toFixed(2)}`).join(' ');
    return `<figure class="sh-chart sh-month">
      <figcaption>Month so far<span class="sh-lines"><span class="is-done">Achieved</span>${ahead ? '<span class="is-ahead">Forecast</span>' : ''}${m.sales.target ? '<span>Target pace</span>' : ''}</span></figcaption>
      <div class="sh-plot" role="img" aria-label="Month so far: ${cash(m.sales.achieved, cur)} achieved${m.sales.target ? `, the target pace for today is ${cash(m.sales.due, cur)}` : ''}${ahead ? `, the forecast is ${cash(m.sales.forecast, cur)}` : ''}.">
        ${ticks.map((t) => `<span class="sh-grid" style="bottom:${(t / top) * 100}%"><i>${cash(t, cur)}</i></span>`).join('')}
        <svg viewBox="0 0 ${n} 100" preserveAspectRatio="none" aria-hidden="true">${m.sales.target ? `<polyline class="is-plan" points="${line('plan', n - 1)}"/>` : ''}${ahead ? `<polyline class="is-ahead" points="${last + 0.5},${(100 - (m.days[last].done / top) * 100).toFixed(2)} ${n - 0.5},${(100 - (m.sales.forecast / top) * 100).toFixed(2)}"/>` : ''}<polyline class="is-done" points="${line('done', last)}"/></svg>
        <span class="sh-dot" style="left:${((last + 0.5) / n) * 100}%;bottom:${(m.days[last].done / top) * 100}%"></span>
        <div class="sh-bars">${m.days.map((x, i) => `<span class="sh-col" data-tip="${at + i}"></span>`).join('')}</div>
        <div class="sh-tip" hidden></div>
      </div>
      <div class="sh-axis" aria-hidden="true">${m.days.map((x, i) => `<span>${i % 7 === 0 ? dayText(x.date) : ''}</span>`).join('')}</div>
    </figure>`;
  }

  function targetHtml(m, d) {
    const s = m.sales;
    const money = (n) => cash(n, d.currency);
    const setLink = d.can.lead ? ' <button type="button" class="sh-link" data-sh-tab="targets">Open Targets</button>' : '';
    const monthNote = s.gap > 0 ? `${money(s.gap)} to go. The mark shows where the month should be at the end of today: ${money(s.due)}.` : `Target reached${s.gap < 0 ? `, ${money(-s.gap)} above it` : ''}.`;
    const dayNote = s.dayTarget == null ? (s.left > 0 ? `No target today, it is a day off. ${fmt(s.left)} workday${s.left === 1 ? '' : 's'} left this month.` : 'No workdays left this month.')
      : (s.dayTarget === 0 ? 'The month target was already reached before today.' : `What is needed per day to still reach ${money(s.target)}. ${daysLeft(s.left)}.`);
    return `<section class="sh-block"><div class="cs-section-head"><h3>Target and achievement</h3><span class="sh-sub">Won sales, from the LMS</span></div>
      <div class="sh-target-grid"><div class="sh-target-cards">
        <div class="sh-box"><div class="sh-box-head"><h4>This month</h4>${s.percent == null ? '' : `<strong>${fmt(s.percent)}%</strong>`}</div>
          <p class="sh-money"><strong>${money(s.achieved)}</strong>${s.target ? ` of ${money(s.target)}` : ''}</p>
          ${s.target ? `${bar(s.percent, s.duePercent, `${s.percent}% achieved, ${s.duePercent}% expected by the end of today`)}<small>${monthNote}</small>` : `<small>No target set.${setLink}</small>`}
          ${s.target && m.noTarget ? `<small>${m.noTarget} ${m.noTarget === 1 ? 'person has' : 'people have'} no sales target. Their sales are counted.</small>` : ''}</div>
        <div class="sh-box"><div class="sh-box-head"><h4>Today</h4>${s.dayPercent == null ? '' : `<strong>${fmt(s.dayPercent)}%</strong>`}</div>
          <p class="sh-money"><strong>${money(s.today)}</strong>${s.dayTarget ? ` of ${money(s.dayTarget)}` : ''}</p>
          ${s.dayTarget ? bar(s.dayPercent, null, `${s.dayPercent}% of today's target`) : ''}${s.target ? `<small>${dayNote}</small>` : ''}</div>
      </div>${monthChart(m, d.currency)}</div>
      ${m.own ? `<ul class="sh-conv">${convHtml('Calls to appointments', m.conversion.calls, 'connected calls')}${convHtml('Leads to sales', m.conversion.leads, 'leads')}</ul>` : ''}</section>`;
  }
  const share = (c, none) => (!c.of ? `<span class="is-zero">${none}</span>` : (c.percent == null ? `${fmt(c.done)} of ${fmt(c.of)}` : `${fmt(c.percent)}%`));
  const convHtml = (label, c, of) => `<li><span>${label}</span><strong>${share(c, `No ${of}`)}</strong>${c.percent == null ? '' : `<small>${fmt(c.done)} of ${fmt(c.of)} ${of}</small>`}</li>`;

  function peopleHtml(m, d) {
    const money = (n) => cash(n, d.currency);
    const cell = (label, c, none) => `<td data-l="${label}">${share(c, none)}${c.percent == null ? '' : `<small>${fmt(c.done)} of ${fmt(c.of)}</small>`}</td>`;
    return `<section class="sh-block"><div class="cs-section-head"><h3>Individual employee performance</h3><span class="sh-sub">Choose a name for the report</span></div>
      <div class="sh-scroll" tabindex="0" role="region" aria-label="Individual employee performance"><table class="sh-table sh-cards">
        <thead><tr><th scope="col">Name</th><th scope="col">Achieved</th><th scope="col">Target</th><th scope="col">Progress</th><th scope="col">Today</th><th scope="col">Calls to appointments</th><th scope="col">Leads to sales</th><th scope="col">Sales status</th></tr></thead>
        <tbody>${m.team.map((p) => `<tr><th scope="row"><button type="button" class="sh-link" data-sh-report="${esc(p.id)}">${esc(p.name)}</button></th>
          <td data-l="Achieved">${money(p.achieved)}</td><td data-l="Target">${p.target ? money(p.target) : '<span class="is-zero">Not set</span>'}</td>
          <td data-l="Progress"><strong>${p.percent == null ? '–' : `${fmt(p.percent)}%`}</strong></td><td data-l="Today" class="${p.today ? '' : 'is-zero'}">${money(p.today)}</td>
          ${cell('Calls to appointments', p.conversion.calls, 'No calls')}${cell('Leads to sales', p.conversion.leads, 'No leads')}
          <td class="sh-cell-status">${statusChip(p.status) || '<span class="is-zero">–</span>'}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="ex-note sh-foot">Sales status compares won sales with where the month should be today. It can differ from the health score, which also counts calls and follow-ups. Under 10 calls or leads there is no percentage.</p></section>`;
  }
  /* ---------------- leads and open proposals ---------------- */
  const count = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
  const hbar = (label, n, max, value, attrs = '') => {
    const inside = `<span>${label}</span><span class="sh-hbar-track"><b style="width:${max ? (n / max) * 100 : 0}%"></b></span><span class="sh-hbar-num"><strong>${fmt(n)}</strong>${value ? ` <small>${value}</small>` : ''}</span>`;
    return attrs ? `<button type="button" class="sh-hbar" ${attrs}>${inside}</button>` : `<li class="sh-hbar">${inside}</li>`;
  };
  const STAGE_NAME = { being_prepared: 'Being prepared', sent: 'Sent', hold: 'On hold' };
  const dealName = (x) => esc(x.company || `Proposal ${x.id}`);

  function pipeHtml(p, m, d) {
    const max = Math.max(1, ...p.stages.map((s) => s.count));
    const c = p.cohort;
    const when = dayText(c.from, { month: 'long', year: 'numeric' });
    const won = !c.of ? `No leads since ${when}.` : `${fmt(c.done)} of ${count(c.of, 'lead', 'leads')} since ${when} won${c.percent == null ? '' : `, ${fmt(c.percent)}%`}. Newer leads can still be won.`;
    return `<section class="sh-block"><div class="cs-section-head"><h3>Lead and pipeline intelligence</h3><span class="sh-sub">${count(p.openLeads, 'open lead', 'open leads')}, ${count(p.openDeals, 'open proposal', 'open proposals')}</span></div>
      <div class="sh-box"><ul class="sh-hbars">${p.stages.map((s) => hbar(s.label, s.count, max, s.value ? cash(s.value, d.currency) : '')).join('')}</ul>
      <small>${won}${p.others ? ` ${count(p.others, 'more open proposal belongs', 'more open proposals belong')} to people who are not on the leaderboard.` : ''}${p.stale ? ' The latest copy from the LMS did not go through; these are the last good numbers.' : ''}</small></div></section>`;
  }

  function closeHtml(p, m, d) {
    const money = (n) => (n == null ? '<span class="is-zero">No value</span>' : cash(n, d.currency));
    const top = p.deals.slice(0, 5);
    return `<section class="sh-block"><div class="cs-section-head"><h3>Closure prediction</h3></div>
      <div class="sh-box">${!p.openDeals ? '<p class="sh-noscore">No open proposals, so nothing is expected to close this month.</p>' : `
        <p class="sh-money"><strong>${cash(p.expected, d.currency)}</strong> likely to close this month</p>
        <div class="sh-scroll is-flat" tabindex="0" role="region" aria-label="Largest open proposals"><table class="sh-table">
          <thead><tr><th scope="col">Open proposal</th><th scope="col">Value</th><th scope="col" class="is-text">Stage</th><th scope="col">Chance</th></tr></thead>
          <tbody>${top.map((x) => `<tr><th scope="row">${dealName(x)}${m.own || !x.owner ? '' : `<small>${esc(x.owner)}</small>`}</th><td>${money(x.value)}</td><td class="is-text">${STAGE_NAME[x.stage]}</td><td>${fmt(x.chance)}%</td></tr>`).join('')}</tbody></table></div>
        <small>${p.openDeals > top.length ? `The ${top.length} largest of ${fmt(p.openDeals)}. ` : ''}Each value counts by the chance of its stage.${p.noValue ? ` ${count(p.noValue, 'proposal has', 'proposals have')} no value in the LMS and add nothing.` : ''}${p.closed ? ` In the LMS, ${fmt(p.closed.won)} of ${fmt(p.closed.of)} closed proposals were won (${Math.round((p.closed.won / p.closed.of) * 100)}%).` : ''}${d.can.admin ? ' Change the chances in <button type="button" class="sh-link" data-sh-tab="targets">Targets</button>.' : ''}</small>`}</div></section>`;
  }

  function ageHtml(p, m, d) {
    const max = Math.max(1, ...p.ages.map((a) => a.count));
    const at = state.ageGroup != null && p.ages[state.ageGroup] && p.ages[state.ageGroup].count ? state.ageGroup : null;
    const list = at == null ? [] : p.deals.filter((x) => x.group === at).sort((a, b) => b.age - a.age);
    return `<section class="sh-block"><div class="cs-section-head"><h3>Opportunity ageing</h3></div>
      <div class="sh-box">${!p.openDeals ? '<p class="sh-noscore">No open proposals are waiting.</p>' : `
        <p class="sh-money"><strong>${fmt(p.old.count)}</strong> open ${p.old.count === 1 ? 'proposal is' : 'proposals are'} older than ${p.old.days} days${p.old.value ? `, worth ${cash(p.old.value, d.currency)}` : ''}</p>
        <div class="sh-hbars">${p.ages.map((a, i) => hbar(a.label, a.count, max, a.value ? cash(a.value, d.currency) : '', `data-sh-age="${i}" aria-expanded="${i === at}" ${a.count ? '' : 'disabled'}`)).join('')}</div>
        ${list.length ? `<ul class="sh-deals">${list.slice(0, 50).map((x) => `<li><span><strong>${dealName(x)}</strong><small>${m.own || !x.owner ? '' : `${esc(x.owner)}, `}${STAGE_NAME[x.stage].toLowerCase()}</small></span><span>${x.value == null ? 'No value' : cash(x.value, d.currency)}<small>${count(x.age, 'day', 'days')}</small></span></li>`).join('')}</ul>${list.length > 50 ? `<small>The 50 oldest of ${fmt(list.length)}.</small>` : ''}` : ''}
        <small>${list.length ? '' : 'Choose a bar to see the proposals. '}Counted from the day the proposal was sent, or created if it is not sent yet.</small>`}</div></section>`;
  }
  const dealsHtml = (d) => (d.pipeline ? `${pipeHtml(d.pipeline, d.month, d)}<div class="sh-two">${closeHtml(d.pipeline, d.month, d)}${ageHtml(d.pipeline, d.month, d)}</div>` : '');
  const pipeProblem = (d) => (d.freshness.pipelineError ? `<div class="sh-note" role="status">${icon('info')}<p>${esc(d.freshness.pipelineError)}</p></div>` : '');

  /* ---------------- AI Sales Advisor ---------------- */
  function adviceHtml() {
    const a = state.advice;
    const refresh = `<button type="button" class="utility-secondary sh-tool" data-sh-advice ${state.adviceBusy ? 'disabled' : ''}>${icon('refresh')}${state.adviceBusy ? 'Writing…' : 'Refresh'}</button>`;
    let body;
    if (!a) body = `<p class="sh-noscore" role="status">${state.adviceError ? esc(state.adviceError) : 'Writing today\'s tips…'}</p>`;
    else if (!a.tips.length) body = '<p class="sh-noscore">Nothing needs attention right now.</p>';
    else {
      body = `<ul class="sh-advice">${a.tips.map((t) => `<li>
        <div><strong>${esc(t.title)}</strong>${t.priority === 'high' ? `<span class="ex-chip is-err sh-status">${icon('priority_high')}High priority</span>` : ''}<p>${esc(t.text)}</p></div>
        ${t.taskId ? `<span class="ex-chip is-ok sh-status">${icon('check_circle')}Task created</span>` : (t.canTask ? `<button type="button" class="utility-secondary" data-sh-tip="${esc(t.id)}">Create task</button>` : '<small>No Studio account for a task</small>')}
      </li>`).join('')}</ul>`;
    }
    const when = a ? `Written ${new Date(a.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}${a.tips.some((t) => t.ai) ? ', worded by AI from the numbers above' : ''}.` : '';
    return `<section class="sh-block"><div class="cs-section-head"><h3>Aculyze AI Sales Advisor</h3>${refresh}</div>
      <div class="sh-box">${body}${when ? `<small>${when}</small>` : ''}</div></section>`;
  }

  async function loadAdvice(refresh = false) {
    if (state.adviceBusy) return;
    state.adviceBusy = true; state.adviceError = '';
    if (refresh) render();
    try { state.advice = (await healthAdvice(refresh)).advice; } catch (err) { state.adviceError = err.message || 'The tips could not be written.'; }
    state.adviceBusy = false;
    if (state.tab === 'overview') render();
  }

  /* ---------------- revenue per month ---------------- */
  const monthName = (m, o = { month: 'short' }) => dayText(`${m}-01`, o);

  /** Won sales per month as columns; this month adds what open proposals are still likely to bring. */
  function revenueChart(r, cur) {
    const rows = r.months;
    const money = (n) => cash(n, cur);
    const { top, ticks } = scale(Math.max(4, ...rows.map((x) => x.won + (x.expected || 0))));
    const at = addTips(rows.map((x) => ({ tip: `<strong>${monthName(x.month, { month: 'long', year: 'numeric' })}${x.current ? ', so far' : ''}</strong><span>Won ${money(x.won)}</span>${x.expected ? `<span>Still expected ${money(x.expected)}</span>` : ''}<span>${count(x.sales, 'sale', 'sales')}</span>` })));
    const expected = rows.some((x) => x.expected);
    const words = rows.map((x) => `${monthName(x.month, { month: 'long' })} ${money(x.won)}${x.expected ? ` won and ${money(x.expected)} expected` : ''}`).join(', ');
    return `<figure class="sh-chart sh-rev">
      <figcaption>Revenue won per month<span class="sh-lines"><span class="is-won">Won</span>${expected ? '<span class="is-exp">Still expected</span>' : ''}</span></figcaption>
      <div class="sh-plot" role="img" aria-label="Revenue won per month: ${words}.">
        ${ticks.map((t) => `<span class="sh-grid" style="bottom:${(t / top) * 100}%"><i>${money(t)}</i></span>`).join('')}
        <div class="sh-bars">${rows.map((x, i) => `<span class="sh-col" data-tip="${at + i}"><span class="sh-stack">${x.expected ? `<b class="is-exp" style="height:${(x.expected / top) * 100}%"></b>` : ''}${x.won ? `<b style="height:${(x.won / top) * 100}%"></b>` : ''}</span></span>`).join('')}</div>
        <div class="sh-tip" hidden></div>
      </div>
      <div class="sh-axis" aria-hidden="true">${rows.map((x, i) => `<span${(rows.length - 1 - i) % 2 === 1 ? ' class="is-extra"' : ''}>${monthName(x.month)}</span>`).join('')}</div>
    </figure>`;
  }

  function revenueHtml(r, d) {
    const money = (n) => cash(n, d.currency);
    const now = r.months[r.months.length - 1];
    const change = r.change == null ? '' : `<span class="sh-lab">Forecast against ${monthName(r.lastMonth, { month: 'long' })}</span><p class="sh-money"><strong>${r.change > 0 ? '+' : ''}${fmt(r.change)}%</strong></p>`;
    const past = r.months.filter((x) => !x.current);
    const needs = r.withSales < r.needs && d.month.sales.target
      ? `<small>The chance to reach the target appears after ${r.needs} full months with sales. ${r.withSales ? `There ${r.withSales === 1 ? 'is' : 'are'} ${r.withSales} so far.` : 'There are none so far.'}</small>` : '';
    return `<section class="sh-block"><div class="cs-section-head"><h3>Revenue intelligence</h3><span class="sh-sub">Won sales, from the LMS</span></div>
      <div class="sh-target-grid"><div class="sh-box sh-rev-box"><h4>${monthName(now.month, { month: 'long' })} so far</h4>
        <span class="sh-lab">Sales won</span><p class="sh-money"><strong>${fmt(now.sales)}</strong></p>
        <span class="sh-lab">Average sale</span><p class="sh-money"><strong>${now.average == null ? '–' : money(now.average)}</strong></p>
        ${change}${needs}</div>${revenueChart(r, d.currency)}</div>
      ${past.length ? '' : '<p class="ex-note sh-foot">Earlier months appear as the Studio copies them from the LMS.</p>'}
      <details class="sh-log"><summary>Numbers per month</summary><div class="sh-scroll" tabindex="0" role="region" aria-label="Revenue per month"><table class="sh-table">
        <thead><tr><th scope="col">Month</th><th scope="col">Won</th><th scope="col">Sales</th><th scope="col">Average sale</th></tr></thead>
        <tbody>${r.months.slice().reverse().map((x) => `<tr><th scope="row">${monthName(x.month, { month: 'long', year: 'numeric' })}${x.current ? '<small>So far</small>' : ''}</th><td class="${x.won ? '' : 'is-zero'}">${money(x.won)}</td><td class="${x.sales ? '' : 'is-zero'}">${fmt(x.sales)}</td><td>${x.sales ? money(Math.round(x.won / x.sales)) : '<span class="is-zero">–</span>'}</td></tr>`).join('')}</tbody>
      </table></div></details></section>`;
  }

  /** 01 to 08 as in the concept, once every section is on the page. */
  function numbered(html, d) {
    if (!(d.pipeline && d.revenue && d.month.team.length)) return html;
    let n = 0;
    return html.replace(/<div class="cs-section-head"><h3>/g, () => `<div class="cs-section-head"><h3><span class="sh-no">0${++n}</span>`);
  }

  const monthHtml = (d) => (d.month ? numbered(`${healthHtml(d.month, d)}${targetHtml(d.month, d)}${pipeProblem(d)}${dealsHtml(d)}${d.month.team.length ? peopleHtml(d.month, d) : ''}${d.revenue ? revenueHtml(d.revenue, d) : ''}${adviceHtml()}`, d) : '');

  /* ---------------- overview ---------------- */
  function boardHtml(d) {
    const today = state.period === 'today';
    return `<section class="sh-block"><div class="cs-section-head"><h3>Leaderboard</h3><span class="sh-sub">${today ? 'Ranked by calls today' : 'Ranked by score'}</span></div>
      <ol class="sh-board">${d.leaderboard.map((r) => `<li class="${r.you ? 'is-you' : ''}">
        <span class="sh-rank">${r.rank || '–'}</span>
        <span class="sh-name">${esc(r.name)}${r.you ? ' <em>You</em>' : ''}</span>
        <span class="sh-board-nums">${fmt(r.calls)} calls, ${fmt(r.appointments)} appointments</span>
        <strong class="sh-board-score">${today ? fmt(r.calls) : (r.score == null ? '–' : r.score)}</strong>
      </li>`).join('')}</ol></section>`;
  }

  function teamHtml(d) {
    const title = d.can.admin ? 'Everyone' : 'Your team';
    if (!d.team.length) return `<section class="sh-block"><div class="cs-section-head"><h3>${title}</h3></div><p class="ex-empty">${d.can.admin ? 'Nobody is on the leaderboard yet. Choose who appears in People and settings.' : 'Nobody reports to you yet. An admin can set who reports to you in Admin.'}</p></section>`;
    return `<section class="sh-block"><div class="cs-section-head"><h3>${title}</h3><span class="sh-sub">Choose a name for the full picture</span></div>
      <div class="sh-scroll" tabindex="0" role="region" aria-label="${title}"><table class="sh-table">
        <thead><tr><th scope="col">Name</th><th scope="col">Score</th><th scope="col" class="is-text">Status</th><th scope="col">Overdue</th><th scope="col">Calls</th><th scope="col">Connected</th><th scope="col">Appointments</th><th scope="col">Proposals</th><th scope="col">Sales value</th></tr></thead>
        <tbody>${d.team.map((t) => `<tr><th scope="row"><button type="button" class="sh-link" data-sh-person="${esc(t.id)}">${esc(t.name)}</button></th>
          <td><strong>${t.score == null ? '–' : t.score}</strong></td><td class="is-text">${statusChip(t.status) || '–'}</td>
          <td class="${t.overdue ? 'is-late' : 'is-zero'}">${fmt(t.overdue)}</td>
          ${[t.calls, t.connected, t.appointments, t.proposals].map((n) => `<td class="${n ? '' : 'is-zero'}">${fmt(n)}</td>`).join('')}
          <td class="${t.salesValue ? '' : 'is-zero'}">${cash(t.salesValue, d.currency)}</td></tr>`).join('')}</tbody>
      </table></div></section>`;
  }

  function overviewHtml(d) {
    if (!d.hasData) {
      return `<div class="ex-empty"><p><strong>No activity has arrived from the LMS yet.</strong></p>
        <p>${d.can.admin ? esc(d.freshness.error || 'The first sync starts within a minute of the server starting.') : 'An admin needs to finish connecting the LMS.'}</p>
        ${d.can.admin ? '<button type="button" class="utility-primary" data-sh-tab="setup">Open People and settings</button>' : ''}</div>`;
    }
    const gap = d.noCallsSince ? `<div class="sh-note" role="status">${icon('info')}<p><strong>${d.noCallsSince.last ? `No calls have been logged in the LMS since ${dayText(d.noCallsSince.last, { day: 'numeric', month: 'long', year: 'numeric' })}.` : 'No calls have been logged in the LMS in the last 90 days.'}</strong> Scores need daily call records in the LMS.</p></div>` : '';
    const month = state.person ? '' : `${gap}${monthHtml(d)}`;
    const buttons = `${month}${month ? '<div class="cs-section-head"><h3>Activity and follow-ups</h3></div>' : ''}<div class="sh-periods" role="group" aria-label="Period">${[...PERIODS, ['custom', 'Custom dates']].map(([k, l]) => `<button type="button" data-sh-period="${k}" aria-pressed="${k === state.period}">${l}</button>`).join('')}</div>`;
    // Numbers on screen always belong to the chosen dates: until they arrive (or if they were refused) show none.
    const stale = state.period === 'custom' && state.range && (d.period.from !== state.range.from || d.period.to !== state.range.to);
    if (stale) return `${buttons}${state.error ? datesForm() : '<p class="ex-note" role="status">Loading…</p>'}`;
    const chips = `${buttons}${state.period === 'custom' ? datesForm() : ''}`;
    if (state.person && state.personData) {
      return `${chips}<button type="button" class="utility-secondary sh-back" data-sh-back>${icon('arrow_back')}Back to the team</button>
        ${personHtml(state.personData.person, state.personData.currency, false)}`;
    }
    const me = d.me ? personHtml(d.me, d.currency, true)
      : (d.can.lead ? '' : '<div class="ex-empty"><p><strong>Your account is not linked to your LMS profile yet.</strong></p><p>Ask an admin to link you in Sales Health. Your numbers will appear here right after.</p></div>');
    return `${chips}${d.can.lead ? teamHtml(d) : ''}${me}${d.leaderboard.length ? boardHtml(d) : ''}`;
  }

  /* ---------------- execution scorecard ---------------- */
  function executionMetric(n) { return n == null ? '—' : `${fmt(n)}%`; }
  function executionHtml(x, d) {
    if (!x) return '<p class="ex-note" role="status">Loading…</p>';
    const p = { from: x.from, to: x.to };
    const person = x.people && x.people.length === 1 && state.executionPersonId ? x.people[0] : null;
    const title = person ? `${esc(person.name)}’s execution` : 'Sales execution';
    const people = x.people || [];
    const rows = people.map((r) => `<tr><th scope="row">${esc(r.name || 'User')}</th><td>${fmt(r.assigned)}</td><td>${fmt(r.completed)}</td><td>${executionMetric(r.completionRate)}</td><td>${executionMetric(r.onTimeRate)}</td><td>${fmt(r.overdue)}</td><td><button type="button" class="sh-link" data-sh-execution-person="${esc(r.id)}">View</button></td></tr>`).join('');
    const days = (x.days || []).map((r) => `<tr><th scope="row">${dayText(r.date, { day: 'numeric', month: 'short' })}</th><td>${fmt(r.assigned)}</td><td>${fmt(r.completed)}</td><td>${executionMetric(r.completionRate)}</td><td>${fmt(r.overdue)}</td></tr>`).join('');
    const t = x.totals || {};
    return `<section class="sh-block"><div class="cs-section-head"><div><h3>${title}</h3><span class="sh-sub">Human tasks assigned in ${rangeText(p)}</span></div>${person ? '<button type="button" class="utility-secondary" data-sh-execution-back>All people</button>' : ''}</div>
      <form class="sh-row-form" id="shExecutionDates" novalidate><label class="ex-field">From<input type="date" name="from" value="${esc(x.from)}"></label><label class="ex-field">To<input type="date" name="to" value="${esc(x.to)}"></label><button type="submit" class="utility-secondary">Update</button><button type="button" class="utility-secondary" data-sh-execution-range="7">7 days</button><button type="button" class="utility-secondary" data-sh-execution-range="30">30 days</button>${d.can.admin && !person ? '<button type="button" class="utility-secondary" data-sh-execution-export="csv">Download CSV</button><button type="button" class="utility-secondary" data-sh-execution-export="xlsx">Download Excel</button>' : ''}</form>
      <div class="sh-kpis"><div class="sh-card"><small>Assigned</small><strong>${fmt(t.assigned)}</strong></div><div class="sh-card"><small>Completed</small><strong>${fmt(t.completed)}</strong></div><div class="sh-card"><small>On time</small><strong>${executionMetric(t.completionRate)}</strong></div><div class="sh-card"><small>Open overdue</small><strong>${fmt(t.overdue)}</strong></div></div>
      ${person ? `<div class="sh-card"><h4 class="sh-h4">Person summary</h4><p>${fmt(person.completedOnTime)} of ${fmt(person.assigned)} assigned tasks were completed on time. ${fmt(person.overdue)} remain overdue.</p></div>` : `<div class="sh-card"><h4 class="sh-h4">People</h4><div class="ex-table-wrap"><table class="ex-table"><thead><tr><th scope="col">Person</th><th scope="col">Assigned</th><th scope="col">Completed</th><th scope="col">On time</th><th scope="col">Completion</th><th scope="col">Overdue</th><th scope="col"><span class="sr-only">Open</span></th></tr></thead><tbody>${rows || '<tr><td colspan="7">No human tasks were assigned in this period.</td></tr>'}</tbody></table></div></div>`}
      <div class="sh-card"><h4 class="sh-h4">Daily trend</h4><div class="ex-table-wrap"><table class="ex-table"><thead><tr><th scope="col">Day</th><th scope="col">Assigned</th><th scope="col">Completed</th><th scope="col">On time</th><th scope="col">Overdue</th></tr></thead><tbody>${days}</tbody></table></div></div></section>`;
  }

  /* ---------------- date reports ---------------- */
  function datesForm() {
    const { min, max } = state.data.bounds;
    const r = state.range || state.data.period;
    return `<form class="sh-row-form sh-dates" id="shDates" novalidate>
      <label class="ex-field">From<input type="date" name="from" value="${esc(r.from)}" min="${min}" max="${max}"></label>
      <label class="ex-field">To<input type="date" name="to" value="${esc(r.to)}" min="${min}" max="${max}"></label>
      <button type="submit" class="utility-primary">Show</button></form>`;
  }
  function dateBar() {
    const r = state.range || {};
    return `<div class="sh-periods" role="group" aria-label="Quick dates">${shortcuts(state.data.bounds).map((s) => `<button type="button" data-sh-range="${s.from}|${s.to}" aria-pressed="${s.from === r.from && s.to === r.to}">${s.label}</button>`).join('')}</div>${datesForm()}`;
  }
  /** An ideal of 100 or more is shown without a decimal; the gap is taken from the number shown. */
  const whole = (n) => (n >= 100 ? Math.round(n) : n);
  const signed = (n, show) => (n > 0 ? `+${show(n)}` : (n < 0 ? `−${show(Math.abs(n))}` : show(0)));
  const changeText = (c) => (c == null ? '' : (c === 0 ? 'no change' : `${c > 0 ? 'up' : 'down'} ${fmt(Math.abs(c))}%`));
  const pointsText = (c) => (c == null ? '' : (c === 0 ? 'Same as the previous period' : `${Math.abs(c)} point${Math.abs(c) === 1 ? '' : 's'} ${c > 0 ? 'up' : 'down'} from the previous period`));
  const pctText = (p) => (p == null ? '<span class="is-zero">Not counted</span>' : `${fmt(p)}%`);
  const partNote = (period, bounds) => (period.to === bounds.max ? ' Today counts by the part of the workday that has passed.' : '');

  function reportHtml(data, d) {
    const bar = dateBar();
    if (!data || (state.range && (data.period.from !== state.range.from || data.period.to !== state.range.to))) return `${bar}${state.error ? '' : '<p class="ex-note" role="status">Loading…</p>'}`;
    const picker = d.can.lead && data.people.length ? `<label class="ex-field sh-who">Employee<select id="shReportPerson">${data.people.map((p) => `<option value="${esc(p.id)}" ${data.report && p.id === data.report.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : '';
    const r = data.report;
    if (!r) return `${bar}<p class="ex-empty">${d.can.lead ? (d.can.admin ? 'Nobody is on the leaderboard yet. Choose who appears in People and settings.' : 'Nobody reports to you yet.') : 'Your account is not linked to your LMS profile yet. Ask an admin to link you.'}</p>`;
    const cur = data.currency;
    const show = (g) => (n) => (g.money ? cash(n, cur) : fmt(n));
    const prev = data.previous;
    const before = (value, text) => (prev ? `<td>${value}${text ? `<small>${text}</small>` : ''}</td>` : '');
    const fu = r.followUps;
    const off = r.daysOff.length ? `${r.daysOff.slice(0, 6).map((x) => `${dayText(x.date)} (${esc(x.reason)})`).join(', ')}${r.daysOff.length > 6 ? ` and ${r.daysOff.length - 6} more` : ''}` : '';
    const unit = { day: 'day', week: 'week', month: 'month' }[r.breakdown.unit];
    const rows = r.breakdown.rows;
    const label = (x, full) => (unit === 'month' ? dayText(x.from, { month: 'short', year: full ? 'numeric' : '2-digit' }) : (unit === 'week' && full && x.from !== x.to ? `${dayText(x.from)} to ${dayText(x.to)}` : dayText(x.from, full ? { weekday: 'short', day: 'numeric', month: 'short' } : undefined)));
    const callsOf = (x) => x.goals.find((g) => g.key === 'calls');
    return `${bar}${picker}
      <section class="sh-person" aria-label="Report for ${esc(r.name)}">
        <div class="sh-rep-head">
          <div><h3>${esc(r.name)}</h3><p>${rangeText(data.period)}</p></div>
          ${r.score != null ? `<p class="sh-score-num"><strong>${r.score}</strong><span>out of 100</span></p><div class="sh-rep-status">${statusChip(r.status)}<small>${pointsText(r.scoreChange)}</small></div>` : `<p class="sh-noscore">${NO_SCORE[r.reason] || ''}</p>`}
          <button type="button" class="utility-secondary sh-tool" data-sh-print>${icon('print')}Print or save as PDF</button>
        </div>
        <p class="sh-rep-note"><strong>${fmt(r.workdays)} workday${r.workdays === 1 ? '' : 's'} counted.</strong>${off ? ` Days off: ${off}.` : ''}${r.startDate ? ` Counted from the start date, ${longDay(r.startDate)}.` : ''}${partNote(data.period, data.bounds)}${prev ? '' : ' There is no earlier data to compare with.'}</p>
        <div class="sh-scroll is-flat" tabindex="0" role="region" aria-label="Ideal against actual"><table class="sh-table">
          <thead><tr><th scope="col">Measure</th><th scope="col">Ideal</th><th scope="col">Actual</th><th scope="col">Gap</th><th scope="col">Achieved</th>${prev ? `<th scope="col">Previous period<small>${dayText(prev.from)} to ${dayText(prev.to)}</small></th>` : ''}</tr></thead>
          <tbody>${r.goals.map((g) => { const n = show(g); return `<tr><th scope="row">${g.label}${g.changed ? '<small>The target changed in this period</small>' : ''}</th>
            <td>${g.expected ? n(whole(g.expected)) : '–'}</td><td><strong>${n(g.actual)}</strong></td><td>${g.gap == null ? '–' : signed(Math.round((g.actual - whole(g.expected)) * 10) / 10, n)}</td><td><strong>${pctText(g.percent)}</strong></td>${before(n(g.before), changeText(g.change))}</tr>`; }).join('')}
            <tr><th scope="row">Follow-ups on time${r.overdue ? `<small class="is-late">${fmt(r.overdue)} overdue now</small>` : ''}</th><td>${fu.completed ? fmt(fu.completed) : '–'}</td><td><strong>${fmt(fu.onTime)}</strong></td><td>${fu.completed ? signed(fu.onTime - fu.completed, fmt) : '–'}</td><td><strong>${pctText(fu.percent)}</strong></td>${before(fu.before ? fmt(fu.before.onTime) : '–', fu.before && fu.before.completed ? `of ${fmt(fu.before.completed)} done` : '')}</tr>
          </tbody></table></div>
        ${rows.length > 1 ? plotHtml({
    title: `Calls per ${unit}`, key: 'Ideal', about: rangeText(data.period),
    rows: rows.map((x) => { const c = callsOf(x); return { label: label(x), value: c.actual, ideal: c.ideal, tip: `<strong>${fmt(c.actual)} calls</strong><span>Ideal ${fmt(c.ideal)}</span><span>${label(x, true)}${x.off ? `, ${esc(x.off)}` : ''}</span>` }; }),
  }) : ''}
        <details class="sh-log" open><summary>By ${unit}</summary><div class="sh-scroll" tabindex="0" role="region" aria-label="Breakdown by ${unit}"><table class="sh-table">
          <thead><tr><th scope="col">${unit[0].toUpperCase()}${unit.slice(1)}</th>${unit === 'day' ? '' : '<th scope="col">Workdays</th>'}${r.goals.map((g) => `<th scope="col">${g.key === 'calls_connected' ? 'Connected' : g.label}<small>actual / ideal</small></th>`).join('')}<th scope="col">Follow-ups<small>on time / done</small></th></tr></thead>
          <tbody>${rows.slice().reverse().map((x) => `<tr><th scope="row">${label(x, true)}${x.off ? `<small>${esc(x.off)}</small>` : ''}</th>${unit === 'day' ? '' : `<td>${fmt(x.workdays)}</td>`}${x.goals.map((g) => { const n = show(g); return `<td><strong>${n(g.actual)}</strong>${g.ideal ? ` / ${n(whole(g.ideal))}` : ''}</td>`; }).join('')}<td><strong>${fmt(x.followUps.onTime)}</strong> / ${fmt(x.followUps.completed)}</td></tr>`).join('') || '<tr><td colspan="8">No workdays in these dates.</td></tr>'}</tbody>
        </table></div></details>
      </section>`;
  }

  function overallHtml(o, d) {
    const bar = dateBar();
    if (!o || (state.range && (o.period.from !== state.range.from || o.period.to !== state.range.to))) return `${bar}${state.error ? '' : '<p class="ex-note" role="status">Loading…</p>'}`;
    if (!o.rows.length) return `${bar}<p class="ex-empty">${d.can.admin ? 'Nobody is on the leaderboard yet. Choose who appears in People and settings.' : 'Nobody reports to you yet. An admin can set who reports to you in Admin.'}</p>`;
    const show = (g, n) => (g.money ? cash(n, o.currency) : fmt(n));
    const used = o.total.filter((t) => t.ideal || t.actual || !t.money); // no empty sales column
    const pick = { name: (r) => r.name.toLowerCase(), score: (r) => r.score, workdays: (r) => r.workdays, followups: (r) => r.followUps.percent };
    const value = pick[state.sort.key] || ((r) => { const g = r.goals.find((x) => x.key === state.sort.key); return g ? (g.percent == null ? null : g.percent) : null; });
    const rows = o.rows.slice().sort((a, b) => {
      const x = value(a); const y = value(b);
      if (x == null || y == null) return (x == null) - (y == null) || a.name.localeCompare(b.name);
      return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir || a.name.localeCompare(b.name);
    });
    const th = (key, text) => `<th scope="col" ${state.sort.key === key ? `aria-sort="${state.sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button type="button" class="sh-sort" data-sh-sort="${key}">${text}${state.sort.key === key ? icon(state.sort.dir > 0 ? 'arrow_upward' : 'arrow_downward') : ''}</button></th>`;
    return `${bar}
      <section class="sh-block"><div class="cs-section-head"><h3>${d.can.admin ? 'Everyone' : 'Your team'}, ${rangeText(o.period)}</h3><button type="button" class="utility-secondary sh-tool" data-sh-excel>${icon('download')}Download Excel</button></div>
        <ul class="sh-totals">${used.map((t) => `<li><span>${t.label}</span><strong>${t.percent == null ? show(t, t.actual) : `${fmt(t.percent)}%`}</strong><small>${t.percent == null ? 'no target' : `${show(t, t.actual)} of ${show(t, whole(t.ideal))} ideal`}</small>${t.change == null ? '' : `<small>${changeText(t.change)} from the previous period</small>`}</li>`).join('')}</ul></section>
      <section class="sh-block"><div class="cs-section-head"><h3>Ideal against actual</h3><span class="sh-sub">Choose a name for the report</span></div>
        <div class="sh-scroll" tabindex="0" role="region" aria-label="Ideal against actual, per person"><table class="sh-table sh-overall">
          <thead><tr>${th('name', 'Name')}${th('score', 'Score')}${th('workdays', 'Workdays')}${used.map((t) => th(t.key, t.key === 'calls_connected' ? 'Connected' : t.label)).join('')}${th('followups', 'Follow-ups on time')}</tr></thead>
          <tbody>${rows.map((r) => `<tr><th scope="row"><button type="button" class="sh-link" data-sh-report="${esc(r.id)}">${esc(r.name)}</button></th>
            <td><strong>${r.score == null ? '–' : r.score}</strong>${r.status ? `<small>${STATUS[r.status][0]}</small>` : ''}</td><td>${fmt(r.workdays)}</td>
            ${used.map((t) => { const g = r.goals.find((x) => x.key === t.key); return `<td><strong>${g.percent == null ? '–' : `${fmt(g.percent)}%`}</strong><small>${show(g, g.actual)}${g.ideal ? ` of ${show(g, Math.round(g.ideal))}` : ''}</small></td>`; }).join('')}
            <td><strong>${r.followUps.percent == null ? '–' : `${r.followUps.percent}%`}</strong><small>${fmt(r.followUps.onTime)} of ${fmt(r.followUps.completed)}</small></td></tr>`).join('')}</tbody>
        </table></div>
        <p class="ex-note sh-foot">The ideal is each person's target for every workday, without their holidays and leave.${partNote(o.period, o.bounds)}</p></section>`;
  }

  /* ---------------- targets ---------------- */
  function targetsHtml(t, admin) {
    const val = (v) => (v == null ? '' : v);
    const inputs = (row, label, def) => TARGETS.map(([k, name]) => `<td><input type="number" inputmode="decimal" min="0" step="1" name="${k}" value="${val(row[k])}" ${def ? 'required' : `placeholder="${val(t.default[k])}"`} aria-label="${esc(label)}: ${name.toLowerCase()}"></td>`).join('');
    return `<section class="sh-block">
      ${t.default.starter ? `<div class="sh-note">${icon('info')}<p><strong>These are starter values.</strong> ${admin ? 'Check the company default and save it to confirm.' : 'An admin has not confirmed the company default yet.'}</p></div>` : ''}
      <p class="ex-note">Leave a box empty to use the company default. Enter 0 to leave that number out of the score. A change applies from today; earlier days keep the target they had. Sales value is in ${esc(t.currency)}.</p>
      <div class="sh-scroll" tabindex="0" role="region" aria-label="Targets"><table class="sh-table sh-targets">
        <thead><tr><th scope="col">Name</th>${TARGETS.map(([, n, per]) => `<th scope="col">${n}<small>${per}</small></th>`).join('')}<th scope="col" aria-label="Save"></th></tr></thead>
        <tbody>
          ${admin ? `<tr class="is-default" data-sh-target="default"><th scope="row">Company default</th>${inputs(t.default, 'Company default', true)}<td><button type="button" class="utility-primary" data-sh-save="target">Save</button></td></tr>`
    : `<tr class="is-default"><th scope="row">Company default</th>${TARGETS.map(([k]) => `<td>${fmt(t.default[k])}</td>`).join('')}<td></td></tr>`}
          ${t.people.map((p) => `<tr data-sh-target="${esc(p.id)}"><th scope="row">${esc(p.name)}</th>${inputs(p, p.name)}<td><button type="button" class="utility-secondary" data-sh-save="target" aria-label="Save targets for ${esc(p.name)}">Save</button></td></tr>`).join('')}
        </tbody></table></div>
      ${t.people.length ? '' : `<p class="ex-note">${admin ? 'Nobody is on the leaderboard yet.' : 'Nobody reports to you yet.'}</p>`}</section>
      <section class="sh-block"><div class="cs-section-head"><h3>Chance of closing</h3></div>
        <p class="ex-note">How likely an open proposal becomes a sale, per stage in the LMS. The revenue forecast uses these.</p>
        <form class="sh-row-form" id="shChances" novalidate>${t.chances.map((c) => `<label class="ex-field">${c.label} (%)<input type="number" inputmode="numeric" min="0" max="100" step="1" name="${c.key}" value="${c.percent}" ${admin ? '' : 'disabled'}></label>`).join('')}
        ${admin ? '<button type="submit" class="utility-primary" data-sh-save="chances">Save chances</button>' : ''}</form></section>`;
  }

  /* ---------------- days off ---------------- */
  function daysOffHtml(c, admin) {
    const span = (l) => (l.from === l.to ? `${longDay(l.from)}${l.half ? ', half day' : ''}` : `${longDay(l.from)} to ${longDay(l.to)}`);
    const leaveForm = c.people.length ? `<form class="sh-row-form" id="shLeave" novalidate>
        <label class="ex-field">Person<select name="personId" required><option value="">Choose a person</option>${c.people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
        <label class="ex-field">First day<input type="date" name="from" required></label>
        <label class="ex-field">Last day<input type="date" name="to"></label>
        <label class="sh-inline"><input type="checkbox" name="half"> Half day</label>
        <button type="submit" class="utility-primary" data-sh-save="leave">Add leave</button></form>` : '<p class="ex-empty">Nobody reports to you yet.</p>';
    return `<section class="sh-block"><div class="cs-section-head"><h3>Leave</h3></div>
        <p class="ex-note">Leave days are taken out of that person's target, and they get no alerts on those days. For a single day, leave the last day empty.</p>
        ${leaveForm}
        ${c.leave.length ? `<ul class="sh-list">${c.leave.map((l) => `<li><strong>${esc(l.name)}</strong><span>${span(l)}</span><button type="button" class="utility-secondary" data-sh-save="unleave" data-id="${esc(l.id)}" aria-label="Remove leave: ${esc(l.name)}, ${span(l)}">Remove</button></li>`).join('')}</ul>` : (c.people.length ? '<p class="ex-note">No leave added yet.</p>' : '')}</section>
      <section class="sh-block"><div class="cs-section-head"><h3>Company holidays</h3></div>
        <p class="ex-note">On a holiday nobody has a target, and no alerts are sent.${admin ? '' : ' An admin keeps this list.'}</p>
        ${admin ? `<form class="sh-row-form" id="shHoliday" novalidate><label class="ex-field">Date<input type="date" name="date" required></label><label class="ex-field">Name<input type="text" name="name" maxlength="60" placeholder="Republic Day" required></label>
        <button type="submit" class="utility-primary" data-sh-save="holiday">Add holiday</button></form>` : ''}
        ${c.holidays.length ? `<ul class="sh-list">${c.holidays.map((h) => `<li><strong>${esc(h.name)}</strong><span>${longDay(h.date)}</span>${admin ? `<button type="button" class="utility-secondary" data-sh-save="unholiday" data-id="${esc(h.date)}" aria-label="Remove ${esc(h.name)}">Remove</button>` : ''}</li>`).join('')}</ul>` : '<p class="ex-note">No holidays added yet.</p>'}</section>`;
  }

  /* ---------------- people and settings (admins) ---------------- */
  function setupHtml(a) {
    const s = a.status;
    const name = new Map(a.people.map((p) => [p.id, p.name]));
    const taken = new Set(a.users.map((u) => u.linkedTo).filter(Boolean));
    const options = (u) => `<option value="">Not linked</option>${a.people.filter((p) => p.id === u.linkedTo || !taken.has(p.id))
      .map((p) => `<option value="${esc(p.id)}" ${p.id === u.linkedTo ? 'selected' : ''}>${esc(p.name)} (${esc(p.role)})</option>`).join('')}`;
    const working = s.lastSuccessAt ? `${icon('check_circle')}<span>Working. Last update ${relativeTime(s.lastSuccessAt)}. It updates every 15 minutes.</span>` : `${icon('schedule')}<span>Waiting for the first sync.</span>`;
    const importPreview = state.importPreview;
    const importRows = importPreview ? importPreview.rows.map((r) => `<tr><td>${esc(r.source_id)}</td><td>${esc(r.company_name || r.customer_name || '')}</td><td>${esc(r.status || '')}</td><td>${esc(r.owner_source_id || '')}</td></tr>`).join('') : '';
    const importBox = `<section class="sh-block"><div class="cs-section-head"><h3>Import sales CSV</h3></div>
      <p class="ex-note">Import a CSV exported from Excel. Choose Leads or Opportunities. Every row must have a stable ID; imports update only CSV records and never change the LMS.</p>
      <div class="sh-row-form"><label class="ex-field">Record type<select id="shImportEntity"><option value="leads">Leads</option><option value="opportunities">Opportunities</option></select></label>
        <label class="ex-field">CSV file<input id="shImportFile" type="file" accept=".csv,text/csv"></label>
        <button type="button" class="utility-secondary" data-sh-import="preview" ${state.importCsv ? '' : 'disabled'}>Preview</button></div>
      ${importPreview ? `<div class="sh-import-preview" role="status"><p><strong>${fmt(importPreview.validRows)} of ${fmt(importPreview.totalRows)} rows ready</strong>${importPreview.duplicateRows ? ` · ${fmt(importPreview.duplicateRows)} duplicate rows rejected` : ''}</p>
        ${importPreview.errors.length ? `<p class="tm-form-error">${importPreview.errors.slice(0, 3).map((e) => `Row ${e.row}: ${esc(e.message)}`).join('<br>')}</p>` : `<div class="sh-scroll" tabindex="0" role="region" aria-label="Import preview"><table class="sh-table"><thead><tr><th>ID</th><th>Company</th><th>Status</th><th>Owner</th></tr></thead><tbody>${importRows}</tbody></table></div><button type="button" class="utility-primary" data-sh-import="confirm">Import ${fmt(importPreview.validRows)} rows</button>`}</div>` : ''}</section>`;
    return `<section class="sh-block"><div class="cs-section-head"><h3>LMS connection</h3><button type="button" class="utility-primary" data-sh-save="sync">Sync now</button></div>
        <p class="sh-sync ${s.error ? 'is-err' : ''}">${s.error ? `${icon('error')}<span>${esc(s.error)}</span>` : working}</p>
        ${s.history.from ? `<p class="sh-sync ${s.historyError && !s.history.done ? 'is-err' : ''}">${s.history.done ? `${icon('history')}<span>History is complete from ${longDay(s.history.from)}.</span>`
    : `${icon(s.historyError ? 'error' : 'history')}<span>Copying older months. Ready from ${longDay(s.history.from)}, going back to ${longDay(s.history.goal)}.${s.historyError ? ` It paused and will continue at the next update. ${esc(s.historyError)}` : ''}</span>`}</p>` : ''}</section>${importBox}
      <section class="sh-block"><div class="cs-section-head"><h3>Link accounts</h3></div>
        <p class="ex-note">Connect each Studio user to the same person in the LMS. People see their own numbers only after they are linked.</p>
        ${a.people.length ? `<div class="sh-scroll" tabindex="0" role="region" aria-label="Link accounts"><table class="sh-table sh-people"><thead><tr><th scope="col">Studio user</th><th scope="col" class="is-text">Role</th><th scope="col" class="is-text">LMS person</th></tr></thead><tbody>
          ${a.users.map((u) => `<tr><th scope="row">${esc(u.name)}<small>${esc(u.email)}</small></th><td class="is-text">${esc(u.role)}</td>
            <td class="is-text"><span class="sh-linkcell"><select data-sh-linkuser="${esc(u.id)}" aria-label="LMS person for ${esc(u.name)}">${options(u)}</select>
            ${u.suggestion ? `<button type="button" class="utility-secondary" data-sh-suggest="${esc(u.suggestion)}" data-user="${esc(u.id)}">Link to ${esc(name.get(u.suggestion))} (same email)</button>` : ''}</span></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="ex-empty">LMS people appear here after the first sync.</p>'}</section>
      ${a.people.length ? `<section class="sh-block"><div class="cs-section-head"><h3>Leaderboard and start dates</h3></div><p class="ex-note">LMS employees are on the leaderboard by default. Set a start date for someone new, so the days before it don't count against them.</p>
        <div class="sh-scroll" tabindex="0" role="region" aria-label="Leaderboard and start dates"><table class="sh-table"><thead><tr><th scope="col">LMS person</th><th scope="col" class="is-text">Role</th><th scope="col" class="is-text">On the leaderboard</th><th scope="col" class="is-text">Start date</th></tr></thead><tbody>
          ${a.people.map((p) => `<tr><th scope="row">${esc(p.name)}</th><td class="is-text">${esc(p.role)}</td>
            <td class="is-text"><input type="checkbox" data-sh-onboard="${esc(p.id)}" ${p.onBoard ? 'checked' : ''} aria-label="${esc(p.name)} on the leaderboard"></td>
            <td class="is-text"><input type="date" class="sh-date" data-sh-start="${esc(p.id)}" value="${esc(p.startDate || '')}" aria-label="Start date for ${esc(p.name)}"></td></tr>`).join('')}
        </tbody></table></div></section>` : ''}
      <section class="sh-block"><div class="cs-section-head"><h3>Workdays and alerts</h3></div>
        <form class="sh-settings" id="shSettings" novalidate>
          <fieldset class="ex-field ex-days"><legend>Workdays</legend>${DAYS.map(([v, l]) => `<label><input type="checkbox" name="workdays" value="${v}" ${a.settings.workdays.includes(v) ? 'checked' : ''}> ${l}</label>`).join('')}</fieldset>
          <div class="sh-times"><label class="ex-field">Day starts<input type="time" name="dayStart" value="${esc(a.settings.dayStart)}"></label><label class="ex-field">Day ends<input type="time" name="dayEnd" value="${esc(a.settings.dayEnd)}"></label></div>
          <div class="sh-alerts">${ALERTS.map(([k, l, d]) => `<div><label><input type="checkbox" name="${k}-on" ${a.settings.alerts[k].on ? 'checked' : ''}> <span><strong>${l}</strong><small>${d}</small></span></label><input type="time" name="${k}-time" value="${esc(a.settings.alerts[k].time)}" aria-label="${l}: time"></div>`).join('')}</div>
          <p class="ex-note">Times are in ${esc(s.timezone || 'Asia/Kolkata')}. Alerts arrive in the Inbox from the Executive Agent, on workdays only.</p>
          <button type="submit" class="utility-primary" data-sh-save="settings">Save settings</button>
        </form></section>${state.mail ? mailHtml(state.mail) : ''}`;
  }

  function mailAccountHtml(m) {
    const g = m.gmail;
    const button = (what, label, cls = 'utility-secondary') => `<button type="button" class="${cls}" data-sh-save="${what}">${label}</button>`;
    /** tone: ok | off | err. acts sit on the right, or below on a phone. */
    const row = (tone, ic, title, chip, text, acts = '') => `<li class="settings-row sh-set is-${tone}"><div class="sh-set-main"><span class="sh-set-icon">${icon(ic)}</span><div><strong>${title}${chip ? `<span class="ex-chip ${{ ok: 'is-ok', off: 'is-muted', err: 'is-err' }[tone]}">${chip}</span>` : ''}</strong><small>${text}</small></div></div>${acts ? `<div class="sh-set-acts">${acts}</div>` : ''}</li>`;
    const test = button('mailtest', 'Send me a test');
    const leave = button('maildisconnect', 'Disconnect');
    let account;
    if (!g.configured) account = row('err', 'mail', 'Gmail account', 'Not available', 'Google is not set up on this server, so Gmail cannot be connected.');
    else if (!g.connected) account = row('off', 'mail', 'Gmail account', 'Not connected', 'Use an account that is only for these reports. The Studio can send from it, but cannot read it.', button('mailconnect', 'Connect Gmail', 'utility-primary'));
    else if (g.problem) account = row('err', 'mail', 'Gmail account', 'Not working', `<b>${esc(g.account)}</b>: ${esc(g.problem.message)}${m.on ? ' Until then, managers and admins get the report in their Inbox.' : ''}`, button('mailconnect', 'Connect again', 'utility-primary') + test + leave);
    else account = row('ok', 'mail', 'Gmail account', 'Connected', `Sends from <b>${esc(g.account)}</b>`, test + leave);
    const sending = m.on
      ? row('ok', 'send', 'Evening email', 'On', m.next ? `Next email: ${longDay(m.next)}, ${esc(m.time)}` : 'No workday in the next 60 days.', button('mailoff', 'Turn off'))
      : row('off', 'send', 'Evening email', 'Off', g.connected ? 'Nobody gets it. Send yourself a test first, then turn it on.' : 'Nobody gets it. You can turn it on after you connect Gmail.', g.connected ? button('mailon', 'Turn on', 'utility-primary') : '');
    const time = `<li class="settings-row sh-set is-off"><div class="sh-set-main"><span class="sh-set-icon">${icon('schedule')}</span><div><strong>Send time</strong><small>On workdays, ${esc(m.timeZone)} time</small></div></div>
      <form class="sh-set-acts" id="shMailTime" novalidate><input type="time" name="time" value="${esc(m.time)}" aria-label="Send time"><button type="submit" class="utility-secondary" data-sh-save="mailtime">Save time</button></form></li>`;
    return `<ul class="settings-list">${account}${sending}${time}</ul>`;
  }

  function mailLogHtml(m) {
    if (!m.log.length) return '<h4 class="sh-h4">Last 14 days</h4><div class="sh-card"><p class="sh-card-empty">No emails yet. Every email and test shows up here.</p></div>';
    const time = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: m.timeZone });
    const chip = (r) => `<span class="ex-chip ${MAIL_STATUS[r.status][1]}">${MAIL_STATUS[r.status][0]}</span>`;
    const sum = (rows) => {
      const day = rows.find((r) => r.kind === 'day');
      if (day) return MAIL_STATUS[day.status][0];
      const real = rows.filter((r) => r.kind !== 'test');
      if (!real.length) return rows.length === 1 ? 'Test' : `${rows.length} tests`;
      const sent = real.filter((r) => r.status === 'sent').length;
      return `${sent} of ${real.length} sent`;
    };
    return `<h4 class="sh-h4">Last 14 days</h4><div class="sh-card">${m.log.map((d, i) => `<details class="sh-log" ${i ? '' : 'open'}><summary>${longDay(d.date)}<span class="sh-sub">${sum(d.rows)}</span></summary>
      <ul class="sh-list sh-mail-log">${d.rows.map((r) => `<li><strong>${r.kind === 'day' ? 'Daily email' : `${esc(r.name || r.email)}${r.name ? `<small>${esc(r.email)}</small>` : ''}`}</strong><span>${r.kind === 'test' ? 'Test. ' : ''}${time(r.at)}${r.error ? `. ${esc(r.error)}` : ''}${r.inbox ? ' A copy is in their Inbox.' : ''}</span>${chip(r)}</li>`).join('')}</ul></details>`).join('')}</div>`;
  }

  function mailHtml(m) {
    const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;
    const saved = oldAddress();
    const old = saved && !m.extra.includes(saved) && !m.receivers.some((r) => r.email.toLowerCase() === saved) ? saved : '';
    const p = state.preview;
    const chosen = p || { user: (m.receivers.find((r) => !r.skip) || m.receivers[0] || {}).id, date: m.today };
    return `<section class="sh-block"><div class="cs-section-head"><h3>Daily email</h3></div>
        <p class="ex-note">A sales report about the same day, on workdays. Managers get their own team. Admins get everyone.</p>
        ${mailAccountHtml(m)}
        <h4 class="sh-h4">Who gets it</h4>
        <div class="sh-card"><ul class="sh-list sh-mail-list">${m.receivers.map((r) => `<li><strong>${esc(r.name)}<small>${esc(r.email)}</small></strong><span>${r.skip ? `Gets no email. ${esc(r.skip)}.` : `${r.everyone ? 'Everyone' : 'Their team'}, ${people(r.people)}`}</span></li>`).join('')}
          ${m.extra.map((e) => `<li><strong>${esc(e)}</strong><span>Everyone, extra address</span><button type="button" class="utility-secondary" data-sh-save="unmail" data-id="${esc(e)}" aria-label="Remove ${esc(e)}">Remove</button></li>`).join('')}</ul>
        ${old ? `<div class="sh-mail-old">${icon('info')}<p><strong>${esc(old)}</strong> was saved in Command Centre in this browser. That box is gone; it never sent anything.</p><button type="button" class="utility-secondary" data-sh-save="mailold">Add it here</button><button type="button" class="utility-secondary" data-sh-save="mailforget">Ignore</button></div>` : ''}
        <form class="sh-row-form sh-mail-add" id="shMailAdd" novalidate><label class="ex-field">Another address<input type="email" name="email" maxlength="254" placeholder="name@company.com" autocomplete="off"></label>
          <button type="submit" class="utility-secondary" data-sh-save="mailadd">Add address</button></form></div>
        <h4 class="sh-h4">Preview</h4>
        <div class="sh-card"><form class="sh-row-form" id="shMailPreview" novalidate>
          <label class="ex-field">Report for<select name="user">${m.receivers.map((r) => `<option value="${esc(r.id)}" ${r.id === chosen.user ? 'selected' : ''}>${esc(r.name)}${r.everyone ? ' (everyone)' : ' (their team)'}</option>`).join('')}</select></label>
          <label class="ex-field">Day<input type="date" name="date" value="${esc(chosen.date)}" min="${esc(m.min)}" max="${esc(m.today)}"></label>
          <button type="submit" class="utility-primary" data-sh-save="preview">Show preview</button></form>
        ${p ? `<div class="sh-mail">
          ${p.dayOff ? `<div class="sh-note">${icon('event_busy')}<p><strong>No email goes out for this day.</strong> ${esc(p.dayOff)}.</p></div>` : ''}
          <p class="sh-mail-head"><span><small>Subject</small>${esc(p.subject)}</span><button type="button" class="utility-secondary sh-tool" data-sh-mailexcel>${icon('download')}Attached Excel file</button></p>
          <iframe title="Preview of the email" sandbox="allow-same-origin" srcdoc="${esc(p.html)}"></iframe></div>` : ''}</div>
        ${mailLogHtml(m)}</section>`;
  }

  /* ---------------- draw ---------------- */
  function render() {
    const d = state.data;
    state.tips = [];
    if (!d) {
      root.innerHTML = state.error ? `<p class="tm-form-error" role="alert">${esc(state.error)}</p><button type="button" class="utility-secondary" data-sh-retry>Try again</button>` : '<p class="ex-note" role="status">Loading…</p>';
      return;
    }
    const fresh = d.freshness.lastSuccessAt;
    summary.textContent = fresh ? `From the LMS activity log, updated ${relativeTime(fresh)}.${d.freshness.problem ? ' The latest update did not go through.' : ''}` : 'Your calls, follow-ups and results from the LMS, compared with your targets.';
    const tabs = d.can.lead || d.linked ? `<div class="cs-tabs" role="tablist" aria-label="Sales Health">
      ${[...d.can.lead ? [['overview', 'Overview'], ['overall', 'Overall performance'], ['execution', 'Execution scorecard'], ['report', 'Employee report'], ['targets', 'Targets'], ['daysoff', 'Days off']] : [['overview', 'Overview'], ['execution', 'My execution'], ['report', 'My report']], ...(d.can.admin ? [['setup', 'People and settings']] : [])].map(([k, l]) => `<button type="button" role="tab" id="shTab-${k}" aria-controls="shPanel" data-sh-tab="${k}" aria-selected="${k === state.tab}" ${k === state.tab ? '' : 'tabindex="-1"'}>${l}</button>`).join('')}</div>` : '';
    const err = state.error ? `<p class="tm-form-error" role="alert">${esc(state.error)}</p>` : '';
    let body = '';
    if (state.tab === 'overview') body = overviewHtml(d);
    else if (state.tab === 'report') body = reportHtml(state.report, d);
    else if (state.tab === 'overall') body = overallHtml(state.overall, d);
    else if (state.tab === 'execution') body = executionHtml(state.executionPerson || state.execution, d);
    else if (state.tab === 'targets') body = state.targets ? targetsHtml(state.targets, d.can.admin) : '';
    else if (state.tab === 'daysoff') body = state.cal ? daysOffHtml(state.cal, d.can.admin) : '';
    else body = state.admin ? setupHtml(state.admin) : '';
    // A refresh that arrives while someone is choosing dates must not undo them.
    const form = document.getElementById('shDates');
    const typing = form && form.contains(document.activeElement) ? { name: document.activeElement.name, from: form.elements.from.value, to: form.elements.to.value } : null;
    root.innerHTML = `${tabs}${err}<div id="shPanel" ${tabs ? `role="tabpanel" aria-labelledby="shTab-${state.tab}"` : ''}>${body || (err ? '' : '<p class="ex-note" role="status">Loading…</p>')}</div>`;
    // No scripts run in the preview; same-origin only lets us read its height.
    const frame = root.querySelector('.sh-mail iframe');
    if (frame) {
      const fit = () => { const doc = frame.contentDocument; if (doc && doc.body) frame.style.height = `${doc.body.scrollHeight}px`; };
      frame.addEventListener('load', () => { fit(); new ResizeObserver(fit).observe(frame); });
    }
    const again = document.getElementById('shDates');
    if (typing && again) {
      again.elements.from.value = typing.from;
      again.elements.to.value = typing.to;
      (typing.name ? again.elements[typing.name] : again.querySelector('button')).focus();
    }
  }

  async function setTab(tab) {
    state.tab = tab;
    state.person = null; state.personData = null;
    state.executionPersonId = null;
    state.executionPerson = null;
    render();
    document.getElementById(`shTab-${tab}`)?.focus();
    await load();
    if (document.activeElement === document.body) document.getElementById(`shTab-${tab}`)?.focus();
  }

  /** Saves one part of the daily email settings; a time that is typed but not saved stays in its box. */
  async function saveMail(change, done) {
    const typed = root.querySelector('#shMailTime [name="time"]').value;
    const { on, time, extra } = state.mail;
    const ok = await act(async () => { state.mail = await healthSaveDailyEmail({ on, time, extra, ...change }); }, done);
    const box = root.querySelector('#shMailTime [name="time"]');
    if (ok && box) box.value = typed;
    return ok;
  }

  async function addAddress(email) {
    const yes = await confirm({ title: `Add ${email}?`, detail: `${state.mail.on ? 'This' : 'Once sending is on, this'} address gets the names and sales numbers of everyone on the leaderboard, every workday. Anyone who can read that mailbox can see them, also without a Studio account.`, okLabel: 'Add address' });
    return !!yes && saveMail({ extra: [...state.mail.extra, email] }, 'Address added.');
  }

  async function mailAction(what, b) {
    const m = state.mail;
    if (what === 'mailconnect') {
      await act(async () => { const { url } = await healthConnectMail(); window.location.assign(url); });
    } else if (what === 'mailtest') {
      b.textContent = 'Sending…';
      const ok = await act(async () => { state.mail = await healthTestMail(); }, 'Test sent. It should be in your mailbox in a minute. Look in the spam folder too.');
      if (!ok) { state.mail = await healthDailyEmail().catch(() => state.mail); render(); } // the log has the reason
    } else if (what === 'maildisconnect') {
      const yes = await confirm({ title: `Disconnect ${m.gmail.account}?`, detail: 'This also turns sending off. Nobody gets the daily email until you connect an account and turn it on again.', okLabel: 'Disconnect' });
      if (yes) await act(async () => { state.mail = await healthDisconnectMail(); }, 'Gmail disconnected. Sending is off.');
    } else if (what === 'mailon') {
      const n = m.receivers.filter((r) => !r.skip).length + m.extra.length;
      const yes = await confirm({ title: 'Turn on the daily email?', detail: `Every workday at ${m.time}, ${n} ${n === 1 ? 'person gets' : 'people get'} the report from ${m.gmail.account}. If today's time has passed, it starts on the next workday.`, okLabel: 'Turn on' });
      if (yes) await saveMail({ on: true }, 'Sending is on.');
    } else if (what === 'mailoff') await saveMail({ on: false }, 'Sending is off.');
    else if (what === 'mailold') { const old = oldAddress(); if (await addAddress(old)) { forgetOldAddress(); render(); } }
    else if (what === 'mailforget') { forgetOldAddress(); render(); }
  }

  /* ---------------- events ---------------- */
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const ds = b.dataset;
    if (ds.shTab) await setTab(ds.shTab);
    else if ('shRetry' in ds) load();
    else if (ds.shImport === 'preview') {
      if (!state.importCsv) { toast('Choose a CSV file first.'); return; }
      const entity = root.querySelector('#shImportEntity')?.value || 'leads';
      try { state.importPreview = await healthImportPreview(entity, state.importCsv); render(); } catch (err) { toast(err.message || 'The CSV could not be previewed.', 'error'); }
    } else if (ds.shImport === 'confirm') {
      if (!state.importCsv || !state.importPreview || state.importPreview.errors.length) return;
      const entity = state.importPreview.entity;
      try {
        const result = await healthImport(entity, state.importCsv, state.importPreview.mapping);
        toast(`Imported ${Object.values(result.imported).reduce((a, n) => a + Number(n || 0), 0)} rows.`);
        state.importCsv = ''; state.importPreview = null;
        await load();
      } catch (err) { toast(err.message || 'The CSV could not be imported.', 'error'); }
    }
    else if (ds.shPeriod) {
      state.period = ds.shPeriod;
      root.querySelectorAll('[data-sh-period]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      await load();
      root.querySelector(`[data-sh-period="${state.period}"]`)?.focus();
    } else if (ds.shRange) {
      const [from, to] = ds.shRange.split('|');
      Object.assign(state, { range: { from, to }, period: 'custom' });
      await load();
      root.querySelector(`[data-sh-range="${CSS.escape(ds.shRange)}"]`)?.focus();
    } else if (ds.shReport) {
      state.reportId = ds.shReport;
      setTab('report');
    } else if ('shPrint' in ds) {
      window.print(); // 'beforeprint' below makes the page
    } else if ('shExcel' in ds) {
      const { from, to } = state.overall.period;
      b.disabled = true;
      try {
        saveFile(await healthOverallExcel({ from, to }), `sales-health_${from}_to_${to}.xlsx`);
      } catch (err) { toast(err.message); } finally { b.disabled = false; }
    } else if ('shMailexcel' in ds) {
      const { user, date } = state.preview;
      b.disabled = true;
      try { saveFile(await healthEmailExcel(user, date), `sales-report_${date}.xlsx`); } catch (err) { toast(err.message); } finally { b.disabled = false; }
    } else if (ds.shExecutionRange) {
      const to = state.execution?.to || state.data?.period?.to;
      if (to) state.executionRange = { from: addDays(to, -Number(ds.shExecutionRange) + 1), to };
      await load();
      root.querySelector(`[data-sh-execution-range="${ds.shExecutionRange}"]`)?.focus();
    } else if ('shExecutionPerson' in ds) {
      state.executionPersonId = ds.shExecutionPerson;
      await load();
      root.querySelector('[data-sh-execution-back]')?.focus();
    } else if ('shExecutionBack' in ds) {
      state.executionPersonId = null;
      state.executionPerson = null;
      await load();
    } else if (ds.shExecutionExport) {
      const range = { from: state.execution?.from, to: state.execution?.to };
      b.disabled = true;
      try { saveFile(await (ds.shExecutionExport === 'csv' ? healthExecutionCsv(range) : healthExecutionExcel(range)), `sales-execution_${range.from}_to_${range.to}.${ds.shExecutionExport === 'csv' ? 'csv' : 'xlsx'}`); } catch (err) { toast(err.message); } finally { b.disabled = false; }
    } else if (/^mail(connect|test|disconnect|on|off|old|forget)$/.test(ds.shSave || '')) {
      await mailAction(ds.shSave, b);
      (root.querySelector(`[data-sh-save="${ds.shSave}"]`) || root.querySelector(ds.shSave === 'mailon' ? '[data-sh-save="mailoff"]' : '[data-sh-save="mailon"], [data-sh-save="mailconnect"]'))?.focus({ preventScroll: true });
    } else if (ds.shSave === 'unmail') {
      saveMail({ extra: state.mail.extra.filter((x) => x !== ds.id) }, 'Address removed.');
    } else if ('shAdvice' in ds) {
      await loadAdvice(true);
      root.querySelector('[data-sh-advice]')?.focus({ preventScroll: true });
    } else if (ds.shTip) {
      const tip = state.advice.tips.find((t) => t.id === ds.shTip);
      const due = new Date(`${tip.due}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
      if (!(await confirm({ title: tip.title, detail: `For ${tip.assignee === 'You' ? 'you' : tip.assignee}, due ${due}.${tip.priority === 'high' ? ' High priority.' : ''} It goes to the Tasks page.`, okLabel: 'Create task' }))) return;
      const ok = await act(async () => { state.advice = (await healthAdviceTask(tip.id)).advice; }, 'Task created. It is in Tasks.');
      if (ok) root.querySelector('.sh-advice')?.focus?.();
    } else if (ds.shAge) {
      state.ageGroup = state.ageGroup === Number(ds.shAge) ? null : Number(ds.shAge);
      render();
      root.querySelector(`[data-sh-age="${ds.shAge}"]`)?.focus({ preventScroll: true });
    } else if (ds.shSort) {
      state.sort = { key: ds.shSort, dir: state.sort.key === ds.shSort ? -state.sort.dir : (ds.shSort === 'name' ? 1 : -1) };
      render();
      root.querySelector(`[data-sh-sort="${ds.shSort}"]`)?.focus();
    } else if (ds.shPerson) {
      state.person = ds.shPerson;
      await load();
      root.querySelector('[data-sh-back]')?.focus();
    } else if ('shBack' in ds) {
      const id = state.person;
      state.person = null; state.personData = null;
      render();
      root.querySelector(`[data-sh-person="${CSS.escape(id)}"]`)?.focus();
    } else if (ds.shSuggest) {
      actAdmin(() => healthLink(ds.user, ds.shSuggest), 'Linked.');
    } else if (ds.shSave === 'target') {
      const row = b.closest('tr');
      const body = Object.fromEntries([...row.querySelectorAll('input')].map((i) => [i.name, i.value.trim() === '' ? null : Number(i.value)]));
      // Keep what is typed in the other rows: only this row is saved.
      const others = [...root.querySelectorAll('[data-sh-target]')].filter((r) => r !== row).map((r) => [r.dataset.shTarget, [...r.querySelectorAll('input')].map((i) => i.value)]);
      const ok = await act(async () => { state.targets = await healthSaveTargets(row.dataset.shTarget, body); }, 'Targets saved.');
      if (ok) for (const [key, values] of others) root.querySelectorAll(`[data-sh-target="${CSS.escape(key)}"] input`).forEach((i, n) => { i.value = values[n]; });
    } else if (ds.shSave === 'unleave') {
      act(async () => { state.cal = await healthRemoveLeave(ds.id); }, 'Leave removed.');
    } else if (ds.shSave === 'unholiday') {
      act(async () => { state.cal = await healthRemoveHoliday(ds.id); }, 'Holiday removed.');
    } else if (ds.shSave === 'sync') {
      b.textContent = 'Syncing…';
      await act(() => healthSync(), 'Up to date with the LMS.');
      await load();
      root.querySelector('[data-sh-save="sync"]')?.focus();
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.target.getAttribute('role') !== 'tab' || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const tabs = [...root.querySelectorAll('[role="tab"]')];
    setTab(tabs[(tabs.indexOf(e.target) + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length].dataset.shTab);
  });
  root.addEventListener('change', async (e) => {
    const el = e.target;
    let ok = true;
    if (el.id === 'shImportFile') {
      const file = el.files && el.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => { state.importCsv = String(reader.result || ''); state.importPreview = null; render(); };
      reader.onerror = () => toast('The CSV file could not be read.', 'error');
      reader.readAsText(file);
      return;
    }
    if (el.dataset.shStart && el.value && el.value < '2000') return; // the year is still being typed
    if (el.id === 'shReportPerson') {
      state.reportId = el.value;
      await load();
      document.getElementById('shReportPerson')?.focus();
    } else if (el.dataset.shLinkuser) ok = await actAdmin(() => healthLink(el.dataset.shLinkuser, el.value || null), el.value ? 'Linked.' : 'Link removed.');
    else if (el.dataset.shOnboard) ok = await actAdmin(() => healthOnBoard(el.dataset.shOnboard, el.checked), 'Leaderboard updated.');
    else if (el.dataset.shStart) ok = await actAdmin(() => healthStartDate(el.dataset.shStart, el.value || null), el.value ? 'Start date saved.' : 'Start date removed.');
    if (!ok) render(); // put the control back to what is saved
  });
  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (e.target.id === 'shDates') {
      const range = { from: f.get('from'), to: f.get('to') };
      if (!range.from || !range.to) { toast('Choose both dates.'); return; }
      Object.assign(state, { range, period: 'custom' });
      load();
      return;
    }
    if (e.target.id === 'shExecutionDates') {
      const from = f.get('from'); const to = f.get('to');
      if (!from || !to) { toast('Choose both dates.'); return; }
      if (from > to) { toast('The from-date must not be after the to-date.'); return; }
      if (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`) > 90 * 86400000) { toast('Choose a period of 91 days or less.'); return; }
      state.executionRange = { from, to };
      await load();
      return;
    }
    if (e.target.id === 'shLeave') {
      if (!f.get('personId') || !f.get('from')) { toast('Choose a person and the first day.'); return; }
      act(async () => { state.cal = await healthAddLeave({ personId: f.get('personId'), from: f.get('from'), to: f.get('to') || null, half: f.get('half') === 'on' }); }, 'Leave added.');
      return;
    }
    if (e.target.id === 'shChances') {
      const body = Object.fromEntries([...f].map(([k, v]) => [k, String(v).trim() === '' ? null : Number(v)]));
      if (Object.values(body).some((v) => v == null || !(v >= 0 && v <= 100))) { toast('Enter a chance from 0 to 100 for every stage.'); return; }
      act(async () => { state.targets = await healthSaveChances(body); }, 'Chances saved.');
      return;
    }
    if (e.target.id === 'shHoliday') {
      if (!f.get('date') || !f.get('name').trim()) { toast('Enter the date and the name of the holiday.'); return; }
      act(async () => { state.cal = await healthSaveHoliday(f.get('date'), f.get('name')); }, 'Holiday added.');
      return;
    }
    if (e.target.id === 'shMailTime') {
      if (!f.get('time')) { toast('Enter the time of the email.'); return; }
      saveMail({ time: f.get('time') }, 'Time saved.');
      return;
    }
    if (e.target.id === 'shMailAdd') {
      const email = f.get('email').trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) { toast('Enter a full email address.'); return; }
      if (state.mail.extra.includes(email)) { toast('That address is already in the list.'); return; }
      if (await addAddress(email)) root.querySelector('#shMailAdd input')?.focus();
      return;
    }
    if (e.target.id === 'shMailPreview') {
      const user = f.get('user'); const date = f.get('date');
      if (!date) { toast('Choose a day.'); return; }
      if (await act(async () => { state.preview = { user, ...await healthEmailPreview(user, date) }; })) root.querySelector('#shMailPreview button')?.focus();
      return;
    }
    if (e.target.id !== 'shSettings') return;
    const body = {
      workdays: f.getAll('workdays').map(Number), dayStart: f.get('dayStart'), dayEnd: f.get('dayEnd'),
      alerts: Object.fromEntries(ALERTS.map(([k]) => [k, { on: f.get(`${k}-on`) === 'on', time: f.get(`${k}-time`) }])),
    };
    actAdmin(() => healthSaveSettings(body), 'Settings saved.');
  });

  /* ---------------- paper ---------------- */
  // Printing an open employee report prints a white copy of it, and nothing else of the app.
  // Some phones report "done" before they have read the page, so the (hidden) copy stays until the next touch or key.
  let endPrint = null;
  window.addEventListener('beforeprint', () => {
    if (endPrint) endPrint();
    const report = state.tab === 'report' && root.offsetParent && root.querySelector('.sh-rep-head')?.closest('.sh-person');
    if (!report) return;
    const copy = report.cloneNode(true);
    copy.querySelectorAll('button, .sh-tip').forEach((x) => x.remove());
    copy.querySelectorAll('details').forEach((x) => { x.open = true; });
    copy.querySelectorAll('[tabindex]').forEach((x) => x.removeAttribute('tabindex'));
    const page = document.createElement('div');
    page.id = 'shPaper';
    const fresh = state.data.freshness.lastSuccessAt;
    page.innerHTML = `<style>@page { size: A4; margin: 12mm; }</style><p class="sh-paper-top"><strong>Sales Health report</strong><span>${fresh ? `LMS data updated ${esc(new Date(fresh).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}` : ''}</span></p>`;
    page.append(copy);
    document.body.append(page);
    document.body.classList.add('sh-printing');
    const { title } = document;
    const { period } = state.report;
    document.title = `Sales Health - ${state.report.report.name} - ${period.from} to ${period.to}`; // the PDF's file name
    endPrint = () => {
      page.remove();
      document.body.classList.remove('sh-printing');
      document.title = title;
      ['pointerdown', 'keydown'].forEach((k) => document.removeEventListener(k, endPrint, true));
      endPrint = null;
    };
    ['pointerdown', 'keydown'].forEach((k) => document.addEventListener(k, endPrint, true));
  });

  // Chart tooltip: the whole column is the target, not just the bar.
  function hideTip() {
    root.querySelectorAll('.sh-tip').forEach((tip) => { tip.hidden = true; });
    root.querySelector('.sh-col.is-on')?.classList.remove('is-on');
  }
  root.addEventListener('pointerover', (e) => {
    hideTip();
    const col = e.target.closest('.sh-col');
    if (!col) return;
    const text = state.tips[Number(col.dataset.tip)];
    const tip = col.closest('.sh-plot').querySelector('.sh-tip');
    if (!text || !tip) return;
    col.classList.add('is-on');
    tip.innerHTML = text;
    tip.hidden = false;
    const plot = tip.parentElement.getBoundingClientRect();
    const c = col.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(plot.width - tip.offsetWidth, c.left - plot.left + c.width / 2 - tip.offsetWidth / 2))}px`;
  });
  root.addEventListener('pointerleave', hideTip);

  return {
    onOpen() { render(); load(); },
    async openSettings() {
      await setTab('setup');
      root.querySelector('#shMailTime')?.closest('.sh-block').scrollIntoView({ block: 'start' });
    },
  };
}
