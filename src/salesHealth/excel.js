/**
 * The overall report as an Excel file: sheet 1 one row per person, sheet 2 the
 * same numbers by day, week or month.
 *
 * Text is always written as an inline string, never as a formula, so a name
 * like "=1+1" stays a name.
 */
const JSZip = require('jszip');

// Places in the cellXfs list below.
const ST = { title: 1, note: 2, head: 3, text: 4, int: 5, dec: 6, pct: 7, date: 8, totalText: 9, totalInt: 10, totalDec: 11, totalPct: 12 };
const STATUS = { on_track: 'On track', watch: 'At risk', needs_help: 'Needs help' };

const clean = (s) => String(s == null ? '' : s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '') // not allowed in XML, even escaped
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1');
const xml = (s) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const serial = (ymd) => Math.round(Date.parse(`${ymd}T00:00:00Z`) / 86400000) + 25569;

function column(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A cell is [value, style]. Null or undefined leaves it empty. */
function cellXml([value, style], ref) {
  if (value == null) return `<c r="${ref}" s="${style}"/>`;
  if (typeof value === 'number') return Number.isFinite(value) ? `<c r="${ref}" s="${style}"><v>${value}</v></c>` : `<c r="${ref}" s="${style}"/>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}

/** { name, intro: [cell], head: [text], widths, rows: [[cell]], total: [cell] | null } */
function sheetXml(s, first) {
  const headRow = s.intro.length + 2;
  const all = [...s.intro.map((c) => [c]), [], s.head.map((h) => [h, ST.head]), ...s.rows, ...(s.total ? [s.total] : [])];
  const last = column(s.head.length - 1);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" ${first ? 'tabSelected="1" ' : ''}workbookViewId="0"><pane xSplit="1" ySplit="${headRow}" topLeftCell="B${headRow + 1}" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="B${headRow + 1}" sqref="B${headRow + 1}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${all.map((cells, r) => `<row r="${r + 1}"${r + 1 === headRow ? ' ht="32" customHeight="1"' : ''}>${cells.map((c, i) => cellXml(c, column(i) + (r + 1))).join('')}</row>`).join('')}</sheetData><autoFilter ref="A${headRow}:${last}${headRow + s.rows.length}"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

function stylesXml() {
  const line = '<border><left/><right/><top/><bottom style="thin"><color rgb="FFD9DCE3"/></bottom><diagonal/></border>';
  const top = '<border><left/><right/><top style="thin"><color rgb="FF4B5563"/></top><bottom/><diagonal/></border>';
  const xf = (num, font, fill, border, align = '') => `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"${align ? ` applyAlignment="1">${align}</xf>` : '/>'}`;
  const font = (size, color, bold) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="${color}"/><name val="Calibri"/><family val="2"/></font>`;
  const numbers = [3, 164, 9];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.0"/><numFmt numFmtId="165" formatCode="d\\ mmm\\ yyyy"/></numFmts><fonts count="4">${font(11, 'FF111827')}${font(15, 'FF111827', true)}${font(11, 'FF4B5563')}${font(11, 'FF111827', true)}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EAFB"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>${line}${top}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="13">${xf(0, 0, 0, 0)}${xf(0, 1, 0, 0)}${xf(0, 2, 0, 0)}${xf(0, 3, 2, 1, '<alignment vertical="center" wrapText="1"/>')}${xf(0, 0, 0, 1)}${numbers.map((n) => xf(n, 0, 0, 1)).join('')}${xf(165, 0, 0, 1, '<alignment horizontal="left"/>')}${xf(0, 3, 0, 2)}${numbers.map((n) => xf(n, 3, 0, 2)).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

async function workbook(sheets) {
  const zip = new JSZip();
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const part = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  zip.file('[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${part}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${part}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${part}.worksheet+xml"/>`).join('')}</Types>`);
  zip.file('_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  const names = sheets.map((s, i) => {
    const row = s.intro.length + 2;
    return `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${s.name}'!$A$${row}:$${column(s.head.length - 1)}$${row + s.rows.length}</definedName>`;
  }).concat(sheets.map((s, i) => `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${s.name}'!$${s.intro.length + 2}:$${s.intro.length + 2}</definedName>`));
  zip.file('xl/workbook.xml', `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${office}"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${names.join('')}</definedNames></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${office}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${office}/styles" Target="styles.xml"/></Relationships>`);
  zip.file('xl/styles.xml', stylesXml());
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, i === 0)));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/* ---------------- the two sheets ---------------- */

const round1 = (n) => Math.round(n * 10) / 10;
const gapOf = (g) => (g.ideal > 0 ? round1(g.actual - g.ideal) : null);
const share = (p) => (p == null ? null : p / 100);
const textDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Ideal, actual, gap and % for one measure. No ideal leaves the other three empty. */
const four = (g, showPercent = true) => [[g.ideal > 0 ? g.ideal : null, g.money ? ST.int : ST.dec], [g.actual, ST.int], [gapOf(g), g.money ? ST.int : ST.dec], [showPercent ? share(g.percent) : null, ST.pct]];
/** Calls to appointments, then leads to sales. Under 10 calls or leads the percentage stays empty. */
const CONVERSION = ['Calls to appointments %', 'Leads received', 'Sales won', 'Leads to sales %'];
const convert = (c, int = ST.int, pct = ST.pct) => [[share(c.calls.percent), pct], [c.leads.of, int], [c.leads.done, int], [share(c.leads.percent), pct]];
const three = (f) => [[f.completed, ST.int], [f.onTime, ST.int], [share(f.percent), ST.pct]];

/** data: overallReport(…, { breakdown: true }) plus { who, updated, today }. */
function overallWorkbook(data) {
  const dates = data.period.from === data.period.to ? textDay(data.period.from) : `${textDay(data.period.from)} to ${textDay(data.period.to)}`;
  const heads = data.total.flatMap((t) => {
    const name = t.money ? `${t.label} (${data.currency})` : t.label;
    return [`${name}: ideal`, `${name}: actual`, `${name}: gap`, `${name}: achieved`];
  }).concat('Follow-ups done', 'Follow-ups on time', 'On time %');
  const widths = data.total.flatMap((t) => (t.money ? [18, 18, 18, 18] : [13, 13, 13, 13])).concat(12, 12, 10);
  const intro = (title) => [
    [title, ST.title],
    [`${data.who}, ${dates}`, ST.note],
    [`Data last updated from the LMS: ${data.updated}`, ST.note],
    [`Ideal = the target for every counted workday, without holidays and leave.${data.today ? ' Today counts by the part of the workday that has passed.' : ''} An empty ideal means no target or no counted workdays.`, ST.note],
  ];
  const rows = data.rows.slice().sort((a, b) => (a.score == null) - (b.score == null) || b.score - a.score || a.name.localeCompare(b.name));
  const unit = rows.length ? rows[0].breakdown.unit : 'day';

  const sumOf = (key, f) => round1(data.rows.reduce((a, r) => a + (f(r.goals.find((g) => g.key === key)) || 0), 0));
  const done = data.rows.reduce((a, r) => a + r.followUps.completed, 0);
  const onTime = data.rows.reduce((a, r) => a + r.followUps.onTime, 0);
  const total = [['Total', ST.totalText], [null, ST.totalText], [null, ST.totalText], [null, ST.totalText],
    ...data.total.flatMap((t) => [
      [t.ideal > 0 ? t.ideal : null, t.money ? ST.totalInt : ST.totalDec], [t.actual, ST.totalInt],
      // Like the percentage, the gap leaves out people who have no target.
      [t.ideal > 0 ? sumOf(t.key, gapOf) : null, t.money ? ST.totalInt : ST.totalDec], [share(t.percent), ST.totalPct],
    ]),
    [done, ST.totalInt], [onTime, ST.totalInt], [done ? Math.round((onTime / done) * 100) / 100 : null, ST.totalPct],
    ...convert(data.conversion, ST.totalInt, ST.totalPct)];

  const perDay = unit === 'day';
  return workbook([
    {
      name: 'Overall', intro: intro('Sales Health: overall performance'),
      head: ['Name', 'Score', 'Status', 'Workdays counted', ...heads, ...CONVERSION], widths: [32, 9, 13, 12, ...widths, 15, 11, 9, 11],
      rows: rows.map((r) => [[r.name, ST.text], [r.score, ST.int], [STATUS[r.status] || 'No score', ST.text], [r.workdays, ST.dec], ...r.goals.flatMap((g) => four(g)), ...three(r.followUps), ...convert(r.conversion)]),
      total: rows.length ? total : null,
    },
    {
      name: 'Breakdown', // Early in the day the ideal is close to 0, and one proposal would read as 10,000%.
      intro: [...intro(`Sales Health: by ${unit}`), ['Achieved is left empty when less than half a workday is counted.', ST.note]],
      head: ['Name', ...(perDay ? ['Date', 'Day off'] : ['From', 'To']), 'Workdays counted', ...heads], widths: [32, 14, perDay ? 20 : 14, 12, ...widths],
      rows: rows.flatMap((r) => r.breakdown.rows.map((x) => [
        [r.name, ST.text], [serial(x.from), ST.date], perDay ? [x.off || null, ST.text] : [serial(x.to), ST.date], [x.workdays, ST.dec], ...x.goals.flatMap((g) => four(g, x.workdays >= 0.5)), ...three(x.followUps),
      ])),
      total: null,
    },
  ]);
}

/** The internal task-execution scorecard: one sheet for people and one by day. */
function executionWorkbook(data) {
  const note = `Tasks due ${data.from} to ${data.to}; completion means completed on or before due date.`;
  const people = (data.people || []).map((p) => [
    [p.name || 'User', ST.text], [p.assigned, ST.int], [p.completed, ST.int], [p.completedOnTime, ST.int],
    [p.completionRate == null ? null : p.completionRate / 100, ST.pct], [p.onTimeRate == null ? null : p.onTimeRate / 100, ST.pct], [p.overdue, ST.int],
  ]);
  const days = (data.days || []).map((d) => [
    [serial(d.date), ST.date], [d.assigned, ST.int], [d.completed, ST.int], [d.completedOnTime, ST.int],
    [d.completionRate == null ? null : d.completionRate / 100, ST.pct], [d.overdue, ST.int],
  ]);
  return workbook([
    { name: 'People', intro: [['Sales execution scorecard', ST.title], [note, ST.note]], head: ['Name', 'Assigned', 'Completed', 'Completed on time', 'Completion rate', 'On-time rate', 'Open overdue'], widths: [28, 12, 12, 18, 16, 14, 14], rows: people, total: null },
    { name: 'Daily', intro: [['Daily task execution', ST.title], [note, ST.note]], head: ['Date', 'Assigned', 'Completed', 'Completed on time', 'Completion rate', 'Open overdue'], widths: [16, 12, 12, 18, 16, 14], rows: days, total: null },
  ]);
}

module.exports = { overallWorkbook, executionWorkbook, column };
