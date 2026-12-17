/**
 * The daily sales report as an email (Phase 05.5). Pure: data in, { subject, html, text } out.
 * Mail programs ignore most CSS, so styles are inline and the layout is tables.
 * Every name comes from the LMS and is escaped.
 */
const MAX_PEOPLE = 60; // Gmail cuts off an email above about 102 KB
const MAX_ATTENTION = 15;
const STATUS = { on_track: ['On track', '#047857'], watch: ['At risk', '#b45309'], needs_help: ['Needs help', '#b91c1c'] };
const SHORT = { calls_connected: 'Connected' };
const INK = '#1e1b4b'; const SUB = '#57536b'; const LINE = '#e5e3f1'; const LATE = '#b91c1c';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });
const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;
const day = (d, o) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o }).replace(',', '');
function money(n, currency) {
  const big = Math.abs(n) >= 100000;
  try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: big ? 2 : 0, notation: big ? 'compact' : 'standard' }).format(n || 0); } catch { return fmt(n); }
}

/** Who needs a look, worst first. People who are away are left out. */
function attention(data) {
  return data.people.filter((p) => !p.away).map((p) => {
    const why = [];
    if (!data.idle && p.callsTarget > 0) {
      if (!p.calls) why.push('no calls logged');
      else if (p.callsPercent < data.behindAt) why.push(`${plural(p.calls, 'call')}, ${p.callsPercent}% of target`);
    }
    if (p.overdue) why.push(plural(p.overdue, 'overdue follow-up'));
    return { name: p.name, why, weight: (why.length ? 1000 - Math.min(999, p.calls) : 0) + (p.overdue || 0) };
  }).filter((x) => x.why.length).sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
}

/** data: service.dailyReport(); who: 'Everyone' | 'Your team'; link: the Studio's address. */
function reportEmail(data, { who, link }) {
  const calls = data.total.find((t) => t.key === 'calls');
  const readAt = data.lastSuccessAt ? new Date(data.lastSuccessAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: data.timeZone }) : '';
  let headline = `${plural(calls.actual, 'call')}${calls.percent == null ? '' : `, ${calls.percent}% of target`}`;
  if (data.idle) headline = data.stale ? 'the LMS numbers are out of date' : 'nothing logged';
  const subject = `Sales report, ${day(data.date, { weekday: 'short', day: 'numeric', month: 'short' })}: ${headline}`;
  const title = day(data.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  const show = (t, n) => (t.money ? money(n, data.currency) : fmt(n));
  const totals = data.total.filter((t) => t.ideal || t.actual || !t.money);
  const sales = totals.some((t) => t.money);
  const people = data.idle ? [] : data.people.slice(0, MAX_PEOPLE);
  const hidden = data.idle ? 0 : data.people.length - people.length;
  const look = attention(data);
  const lookMore = look.length - MAX_ATTENTION;
  const stale = data.stale ? (readAt ? `The LMS was last read on ${readAt}. Anything logged after that is missing here.` : 'The LMS has not been read yet, so these numbers are not complete.') : '';
  const empty = data.idle ? (data.stale ? 'No activity was found in the numbers we have.' : 'Nobody logged any activity in the LMS on this day.') : '';
  const note = 'Targets are for the full day. Monthly targets are shared over the workdays. The score is for this month up to this day.';

  /* ---------- plain text ---------- */
  const columns = (p) => [
    p.away ? (p.off || 'Away') : `${plural(p.calls, 'call')}${p.callsTarget ? ` of ${fmt(p.callsTarget)}` : ''}${p.off ? ` (${p.off.toLowerCase()})` : ''}`,
    ...(p.away && !p.calls ? [] : [`${fmt(p.connected)} connected`, plural(p.appointments, 'appointment'), plural(p.proposals, 'proposal'), ...(sales ? [`${money(p.salesValue, data.currency)} sales`] : [])]),
    ...(p.overdue ? [`${fmt(p.overdue)} overdue`] : []), ...(p.score == null ? [] : [`score ${p.score}`]),
  ].join(', ');
  const text = [
    `Sales report, ${title}`, who, '',
    ...(stale ? [stale, ''] : []), ...(empty ? [empty, ''] : []),
    ...(data.idle ? [] : [...totals.map((t) => `${t.label}: ${show(t, t.actual)}${t.ideal ? ` of ${show(t, t.ideal)} (${t.percent}%)` : ''}`), '']),
    ...(look.length ? ['Needs attention', ...look.slice(0, MAX_ATTENTION).map((x) => `- ${x.name}: ${x.why.join('; ')}`), ...(lookMore > 0 ? [`- and ${lookMore} more`] : []), ''] : []),
    ...(people.length ? ['Each person', ...people.map((p) => `- ${p.name}: ${columns(p)}`), ...(hidden ? [`- and ${hidden} more in the Excel file`] : []), ''] : []),
    ...(data.idle ? [] : [note]), ...(readAt ? [`LMS last read: ${readAt} (${data.timeZone}).`] : []), `Open the Studio: ${link}`,
  ].join('\n');

  /* ---------- HTML ---------- */
  const td = (html, { left, bold, color, hide } = {}) => `<td${hide ? ' class="x"' : ''} style="padding:8px 6px;border-top:1px solid ${LINE};text-align:${left ? 'left' : 'right'};${bold ? 'font-weight:700;' : ''}${color ? `color:${color};` : ''}">${html}</td>`;
  const th = (label, { left, hide } = {}) => `<th${hide ? ' class="x"' : ''} style="padding:6px;text-align:${left ? 'left' : 'right'};color:${SUB};font-size:12px;font-weight:600">${label}</th>`;
  const table = (head, rows) => `<table class="t" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;line-height:1.35"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
  const h2 = (t) => `<h2 style="margin:26px 0 8px;font-size:16px;color:${INK}">${t}</h2>`;
  const small = (t) => `<br><span style="font-size:12px;font-weight:400;color:${SUB}">${t}</span>`;
  const box = (t, bg, ink) => `<p style="margin:16px 0 0;padding:12px 14px;border-radius:8px;background:${bg};color:${ink};font-size:14px">${t}</p>`;

  const totalRows = totals.map((t) => `<tr>${td(t.label, { left: true })}${td(show(t, t.actual), { bold: true })}${td(t.ideal ? show(t, t.ideal) : '–', { color: SUB })}${td(t.percent == null ? '–' : `${t.percent}%`, { bold: true, color: t.percent != null && t.percent < data.behindAt ? LATE : '' })}</tr>`).join('');
  const overdue = data.isToday;
  const personRow = (p) => {
    const zero = (n, s = fmt(n)) => [s, { color: n ? '' : SUB }];
    const blank = p.away && !p.calls;
    return `<tr>${td(`${esc(p.name)}${p.off ? small(esc(p.off)) : ''}`, { left: true, bold: true })}
${td(blank ? '–' : `<b>${fmt(p.calls)}</b>${p.callsTarget ? small(`of&nbsp;${fmt(p.callsTarget)}`) : ''}`)}
${td(...(blank ? ['–', { hide: true }] : [fmt(p.connected), { hide: true, color: p.connected ? '' : SUB }]))}
${td(...(blank ? ['–'] : zero(p.appointments)))}
${td(...(blank ? ['–', { hide: true }] : [fmt(p.proposals), { hide: true, color: p.proposals ? '' : SUB }]))}
${sales ? td(...(blank ? ['–'] : zero(p.salesValue, money(p.salesValue, data.currency)))) : ''}
${overdue ? td(fmt(p.overdue), { color: p.overdue ? LATE : SUB, bold: !!p.overdue }) : ''}
${td(p.score == null ? '–' : `<b>${p.score}</b>${STATUS[p.status] ? `<br><span style="font-size:12px;color:${STATUS[p.status][1]}">${STATUS[p.status][0]}</span>` : ''}`)}</tr>`;
  };
  const personHead = `${th('Name', { left: true })}${th('Calls')}${th('Connected', { hide: true })}${th('Appoint&shy;ments')}${th('Proposals', { hide: true })}${sales ? th('Sales') : ''}${overdue ? th('Overdue') : ''}${th('Score')}`;

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title>
<style>@media (max-width:480px){.x{display:none!important}.card{padding:18px 12px!important}.t td,.t th{padding:7px 3px!important;font-size:12px!important;overflow-wrap:anywhere}.t td+td,.t th+th{overflow-wrap:normal}}</style></head>
<body style="margin:0;padding:0;background:#f4f3fb"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3fb"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border:1px solid ${LINE};border-radius:12px"><tr><td class="card" style="padding:24px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">
<h1 style="margin:0;font-size:21px;line-height:1.3;color:${INK}">Sales report</h1>
<p style="margin:4px 0 0;font-size:14px;color:${SUB}">${title}. ${esc(who)}.</p>
${stale ? box(esc(stale), '#fef3c7', '#78350f') : ''}${empty ? box(empty, '#eef0ff', INK) : ''}
${data.idle ? '' : `${h2('Totals against target')}${table(`${th('Measure', { left: true })}${th('Done')}${th('Target')}${th('Achieved')}`, totalRows)}`}
${look.length ? `${h2('Needs attention')}<ul style="margin:0;padding:0 0 0 20px;font-size:14px;line-height:1.6">${look.slice(0, MAX_ATTENTION).map((x) => `<li><b>${esc(x.name)}</b>: ${esc(x.why.join('; '))}</li>`).join('')}${lookMore > 0 ? `<li>and ${lookMore} more</li>` : ''}</ul>` : ''}
${people.length ? `${h2('Each person')}${table(personHead, people.map(personRow).join(''))}${hidden ? `<p style="margin:8px 0 0;font-size:13px;color:${SUB}">And ${hidden} more in the Excel file.</p>` : ''}` : ''}
<p style="margin:24px 0 0"><a href="${esc(link)}" style="display:inline-block;padding:11px 18px;border-radius:8px;background:#4f46e5;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none">Open Aculyze Studio</a></p>
<p style="margin:18px 0 0;font-size:12px;line-height:1.5;color:${SUB}">${data.idle ? '' : `${note} `}${readAt ? `LMS last read: ${readAt} (${esc(data.timeZone)}).` : ''}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, html, text };
}

module.exports = { reportEmail, attention };
