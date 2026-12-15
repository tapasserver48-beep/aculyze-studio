/**
 * Sales Health page (Phase 05.3).
 *
 *  Everyone: own score, progress against targets, daily calls, activity log, leaderboard.
 *  Managers: their team, each person in detail, their targets and leave.
 *  Admins:   everyone, company targets, holidays, account linking, sync and alert settings.
 *
 * The server decides what each role receives; this file only draws it.
 */
import {
  healthOverview, healthPerson, healthTargets, healthSaveTargets,
  healthAdmin, healthSync, healthLink, healthOnBoard, healthSaveSettings,
  healthStartDate, healthCalendar, healthSaveHoliday, healthRemoveHoliday, healthAddLeave, healthRemoveLeave,
} from './api.js';
import { escapeHtml as esc, relativeTime } from './work-ui.js';

const PERIODS = [['today', 'Today'], ['7d', 'Last 7 days'], ['month', 'This month'], ['last_month', 'Last month']];
const STATUS = {
  on_track: ['On track', 'check_circle', 'is-ok'],
  watch: ['Watch', 'visibility', 'is-warn'],
  needs_help: ['Needs help', 'flag', 'is-err'],
};
const NO_SCORE = {
  today: 'There is no score for a single day. Choose Last 7 days or This month.',
  away: 'No counted workdays in this period because of leave or the start date, so there is no score.',
  too_early: 'The score starts after one full workday in this period.',
  idle: 'Nobody on the team has logged activity in this period, so there is no score yet.',
  no_targets: 'No targets are set, so there is nothing to score against.',
};
const TARGETS = [
  ['calls_day', 'Calls', 'a day'], ['connected_day', 'Connected', 'a day'],
  ['appointments_month', 'Appointments', 'a month'], ['proposals_month', 'Proposals', 'a month'], ['sales_value_month', 'Sales value', 'a month'],
];
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const ALERTS = [
  ['overdue', 'Overdue follow-ups', 'To the person, when a follow-up is overdue'],
  ['behind', 'Behind target', 'To the person, when calls are below 60% of the pace'],
  ['summary', 'Team summary', "To the manager, with the team's numbers for the day"],
];

const icon = (n) => `<span class="material-symbols-outlined" aria-hidden="true">${n}</span>`;
const fmt = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });
const dayText = (d, o = { day: 'numeric', month: 'short' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
const longDay = (d) => dayText(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
function cash(n, cur) {
  try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR', maximumFractionDigits: 0, notation: Math.abs(n) >= 100000 ? 'compact' : 'standard' }).format(n || 0); } catch { return fmt(n); }
}
const statusChip = (s) => (STATUS[s] ? `<span class="ex-chip sh-status ${STATUS[s][2]}">${icon(STATUS[s][1])}${STATUS[s][0]}</span>` : '');

export function initSalesHealthView({ toast }) {
  const root = document.getElementById('shRoot');
  if (!root) return { onOpen() {} };
  const summary = document.getElementById('shSummary');
  const state = { tab: 'overview', period: 'month', data: null, person: null, personData: null, targets: null, admin: null, cal: null, error: '', busy: false };
  let loadNo = 0;

  /* ---------------- loading ---------------- */
  async function load() {
    const mine = ++loadNo;
    state.error = '';
    try {
      const data = await healthOverview(state.period);
      const person = state.person ? await healthPerson(state.person, state.period).catch(() => null) : null;
      let { targets, admin, cal } = state;
      if (state.tab === 'targets') targets = await healthTargets();
      if (state.tab === 'setup') admin = await healthAdmin();
      if (state.tab === 'daysoff') cal = await healthCalendar();
      if (mine !== loadNo) return; // a newer choice was made meanwhile
      Object.assign(state, { data, targets, admin, cal, personData: person, person: person ? state.person : null });
    } catch (err) {
      if (mine !== loadNo) return;
      state.error = err.message || 'Could not load Sales Health.';
    }
    render();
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

  /* ---------------- one person ---------------- */
  function goalHtml(g, cur) {
    const show = (n) => (g.money ? cash(n, cur) : fmt(n));
    if (!g.target && !g.expected) return `<li class="sh-goal"><span class="sh-goal-name">${g.label}</span><span class="sh-goal-val"><strong>${show(g.actual)}</strong> <small>no target</small></span></li>`;
    const due = show(Math.round(g.expected));
    const note = state.period === 'last_month' ? `of ${due} planned` : `of ${due} expected by now`;
    return `<li class="sh-goal">
      <span class="sh-goal-name">${g.label}</span>
      <span class="sh-goal-val"><strong>${show(g.actual)}</strong> <small>${note}</small></span>
      <span class="sh-meter" role="img" aria-label="${g.percent == null ? 'Not started' : `${g.percent}% of the pace`}"><span style="width:${Math.min(100, g.percent || 0)}%"></span></span>
      <small class="sh-goal-target">Target ${show(g.target)} a ${g.per}${g.changed ? '. It changed during this period; each day uses its own target.' : ''}</small>
    </li>`;
  }

  function chartHtml(p) {
    const max = Math.max(p.callsTarget, ...p.days.map((d) => d.calls), 4);
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find((s) => max / s <= 4) || Math.ceil(max / 4);
    const top = Math.ceil((max * 1.04) / step) * step;
    const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
    const every = Math.ceil(p.days.length / 8);
    return `<figure class="sh-chart">
      <figcaption>Calls per day${p.callsTarget ? `<span class="sh-key">Target ${fmt(p.callsTarget)}</span>` : ''}</figcaption>
      <div class="sh-plot" role="img" aria-label="Calls per day, ${dayText(p.days[0].date)} to ${dayText(p.days[p.days.length - 1].date)}. The numbers are in the activity log below.">
        ${ticks.map((t) => `<span class="sh-grid" style="bottom:${(t / top) * 100}%"><i>${fmt(t)}</i></span>`).join('')}
        <div class="sh-bars">${p.days.map((d, i) => `<span class="sh-col" data-day="${i}"><b style="height:${(d.calls / top) * 100}%"></b></span>`).join('')}</div>
        ${p.callsTarget ? `<span class="sh-target" style="bottom:${(p.callsTarget / top) * 100}%"></span>` : ''}
        <div class="sh-tip" hidden></div>
      </div>
      <div class="sh-axis" aria-hidden="true">${p.days.map((d, i) => `<span${(i / every) % 2 === 1 ? ' class="is-extra"' : ''}>${i % every === 0 ? dayText(d.date) : ''}</span>`).join('')}</div>
    </figure>`;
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
      ${p.days.length > 1 ? chartHtml(p) : ''}
      ${logHtml(p, cur)}
    </section>`;
  }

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
    const chips = `<div class="sh-periods" role="group" aria-label="Period">${PERIODS.map(([k, l]) => `<button type="button" data-sh-period="${k}" aria-pressed="${k === state.period}">${l}</button>`).join('')}</div>`;
    if (state.person && state.personData) {
      return `${chips}<button type="button" class="utility-secondary sh-back" data-sh-back>${icon('arrow_back')}Back to the team</button>
        ${personHtml(state.personData.person, state.personData.currency, false)}`;
    }
    const gap = d.noCallsSince ? `<div class="sh-note" role="status">${icon('info')}<p><strong>${d.noCallsSince.last ? `No calls have been logged in the LMS since ${dayText(d.noCallsSince.last, { day: 'numeric', month: 'long', year: 'numeric' })}.` : 'No calls have been logged in the LMS in the last 90 days.'}</strong> Scores need daily call records in the LMS.</p></div>` : '';
    const me = d.me ? personHtml(d.me, d.currency, true)
      : (d.can.lead ? '' : '<div class="ex-empty"><p><strong>Your account is not linked to your LMS profile yet.</strong></p><p>Ask an admin to link you in Sales Health. Your numbers will appear here right after.</p></div>');
    return `${chips}${gap}${d.can.lead ? teamHtml(d) : ''}${me}${d.leaderboard.length ? boardHtml(d) : ''}`;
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
      ${t.people.length ? '' : `<p class="ex-note">${admin ? 'Nobody is on the leaderboard yet.' : 'Nobody reports to you yet.'}</p>`}</section>`;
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
    return `<section class="sh-block"><div class="cs-section-head"><h3>LMS connection</h3><button type="button" class="utility-primary" data-sh-save="sync">Sync now</button></div>
        <p class="sh-sync ${s.error ? 'is-err' : ''}">${s.error ? `${icon('error')}<span>${esc(s.error)}</span>` : working}</p>
        ${s.history.from ? `<p class="sh-sync ${s.historyError && !s.history.done ? 'is-err' : ''}">${s.history.done ? `${icon('history')}<span>History is complete from ${longDay(s.history.from)}.</span>`
    : `${icon(s.historyError ? 'error' : 'history')}<span>Copying older months. Ready from ${longDay(s.history.from)}, going back to ${longDay(s.history.goal)}.${s.historyError ? ` It paused and will continue at the next update. ${esc(s.historyError)}` : ''}</span>`}</p>` : ''}</section>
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
        </form></section>`;
  }

  /* ---------------- draw ---------------- */
  function render() {
    const d = state.data;
    if (!d) {
      root.innerHTML = state.error ? `<p class="tm-form-error" role="alert">${esc(state.error)}</p><button type="button" class="utility-secondary" data-sh-retry>Try again</button>` : '<p class="ex-note" role="status">Loading…</p>';
      return;
    }
    const fresh = d.freshness.lastSuccessAt;
    summary.textContent = fresh ? `From the LMS activity log, updated ${relativeTime(fresh)}.${d.freshness.problem ? ' The latest update did not go through.' : ''}` : 'Your calls, follow-ups and results from the LMS, compared with your targets.';
    const tabs = d.can.lead ? `<div class="cs-tabs" role="tablist" aria-label="Sales Health">
      ${[['overview', 'Overview'], ['targets', 'Targets'], ['daysoff', 'Days off'], ...(d.can.admin ? [['setup', 'People and settings']] : [])].map(([k, l]) => `<button type="button" role="tab" id="shTab-${k}" aria-controls="shPanel" data-sh-tab="${k}" aria-selected="${k === state.tab}" ${k === state.tab ? '' : 'tabindex="-1"'}>${l}</button>`).join('')}</div>` : '';
    const err = state.error ? `<p class="tm-form-error" role="alert">${esc(state.error)}</p>` : '';
    let body = '';
    if (state.tab === 'overview') body = overviewHtml(d);
    else if (state.tab === 'targets') body = state.targets ? targetsHtml(state.targets, d.can.admin) : '';
    else if (state.tab === 'daysoff') body = state.cal ? daysOffHtml(state.cal, d.can.admin) : '';
    else body = state.admin ? setupHtml(state.admin) : '';
    root.innerHTML = `${tabs}${err}<div id="shPanel" ${tabs ? `role="tabpanel" aria-labelledby="shTab-${state.tab}"` : ''}>${body || (err ? '' : '<p class="ex-note" role="status">Loading…</p>')}</div>`;
  }

  async function setTab(tab) {
    state.tab = tab;
    state.person = null; state.personData = null;
    render();
    document.getElementById(`shTab-${tab}`)?.focus();
    await load();
    document.getElementById(`shTab-${tab}`)?.focus();
  }

  /* ---------------- events ---------------- */
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const ds = b.dataset;
    if (ds.shTab) await setTab(ds.shTab);
    else if ('shRetry' in ds) load();
    else if (ds.shPeriod) {
      state.period = ds.shPeriod;
      root.querySelectorAll('[data-sh-period]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      await load();
      root.querySelector(`[data-sh-period="${state.period}"]`)?.focus();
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
      act(async () => { state.admin = await healthLink(ds.user, ds.shSuggest); }, 'Linked.');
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
    if (el.dataset.shStart && el.value && el.value < '2000') return; // the year is still being typed
    if (el.dataset.shLinkuser) ok = await act(async () => { state.admin = await healthLink(el.dataset.shLinkuser, el.value || null); }, el.value ? 'Linked.' : 'Link removed.');
    else if (el.dataset.shOnboard) ok = await act(async () => { state.admin = await healthOnBoard(el.dataset.shOnboard, el.checked); }, 'Leaderboard updated.');
    else if (el.dataset.shStart) ok = await act(async () => { state.admin = await healthStartDate(el.dataset.shStart, el.value || null); }, el.value ? 'Start date saved.' : 'Start date removed.');
    if (!ok) render(); // put the control back to what is saved
  });
  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (e.target.id === 'shLeave') {
      if (!f.get('personId') || !f.get('from')) { toast('Choose a person and the first day.'); return; }
      act(async () => { state.cal = await healthAddLeave({ personId: f.get('personId'), from: f.get('from'), to: f.get('to') || null, half: f.get('half') === 'on' }); }, 'Leave added.');
      return;
    }
    if (e.target.id === 'shHoliday') {
      if (!f.get('date') || !f.get('name').trim()) { toast('Enter the date and the name of the holiday.'); return; }
      act(async () => { state.cal = await healthSaveHoliday(f.get('date'), f.get('name')); }, 'Holiday added.');
      return;
    }
    if (e.target.id !== 'shSettings') return;
    const body = {
      workdays: f.getAll('workdays').map(Number), dayStart: f.get('dayStart'), dayEnd: f.get('dayEnd'),
      alerts: Object.fromEntries(ALERTS.map(([k]) => [k, { on: f.get(`${k}-on`) === 'on', time: f.get(`${k}-time`) }])),
    };
    act(async () => { state.admin = await healthSaveSettings(body); }, 'Settings saved.');
  });

  // Chart tooltip: the whole column is the target, not just the bar.
  function hideTip() {
    const tip = root.querySelector('.sh-tip');
    if (tip) tip.hidden = true;
    root.querySelector('.sh-col.is-on')?.classList.remove('is-on');
  }
  root.addEventListener('pointerover', (e) => {
    hideTip();
    const col = e.target.closest('.sh-col');
    if (!col) return;
    const p = state.personData ? state.personData.person : state.data.me;
    const day = p && p.days[Number(col.dataset.day)];
    const tip = root.querySelector('.sh-tip');
    if (!day || !tip) return;
    col.classList.add('is-on');
    tip.innerHTML = `<strong>${fmt(day.calls)} calls</strong><span>${fmt(day.calls_connected)} connected</span>${p.callsTarget ? `<span>Target ${fmt(p.callsTarget)}</span>` : ''}<span>${dayText(day.date, { weekday: 'short', day: 'numeric', month: 'short' })}${day.off ? `, ${esc(day.off)}` : (day.workday ? '' : ', day off')}</span>`;
    tip.hidden = false;
    const plot = tip.parentElement.getBoundingClientRect();
    const c = col.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(plot.width - tip.offsetWidth, c.left - plot.left + c.width / 2 - tip.offsetWidth / 2))}px`;
  });
  root.addEventListener('pointerleave', hideTip);

  return { onOpen() { render(); load(); } };
}
