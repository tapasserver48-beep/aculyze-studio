/**
 * Data Analyst page (Phase 04.5.3): upload a CSV/Excel file, ask questions in
 * plain English, and get answers with charts. The file is parsed in the
 * browser; the server plans the analysis with AI and computes every number
 * from the real rows (never guessed).
 */

import { dataUpload, dataAnalyze, dataDeleteDataset } from './api.js';
import { escapeHtml as esc } from './work-ui.js';

const CHART_JS = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
const XLSX_JS = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';

function loadScript(src, globalName) {
  if (window[globalName]) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) { existing.addEventListener('load', resolve); existing.addEventListener('error', reject); return; }
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load a required library. Check your connection.'));
    document.head.appendChild(s);
  });
}

/** Minimal robust CSV/TSV parser (quoted fields, embedded commas/newlines). */
function parseDelimited(text, delim) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] && r[0].trim() !== ''));
}

async function parseFile(file) {
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (ext === 'csv' || ext === 'tsv') {
    const text = await file.text();
    const matrix = parseDelimited(text, ext === 'tsv' ? '\t' : ',');
    if (matrix.length < 2) throw new Error('The file has no data rows.');
    const headers = matrix[0].map((h, i) => String(h || `Column ${i + 1}`).trim() || `Column ${i + 1}`);
    const rows = matrix.slice(1).map((r) => { const o = {}; headers.forEach((h, i) => { o[h] = r[i] !== undefined ? r[i] : ''; }); return o; });
    return { name, columns: headers, rows };
  }
  if (ext === 'xlsx' || ext === 'xls') {
    await loadScript(XLSX_JS, 'XLSX');
    const buf = await file.arrayBuffer();
    const wb = window.XLSX.read(buf, { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const matrix = window.XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: '' });
    if (matrix.length < 2) throw new Error('The first sheet has no data rows.');
    const headers = matrix[0].map((h, i) => String(h || `Column ${i + 1}`).trim() || `Column ${i + 1}`);
    const rows = matrix.slice(1).map((r) => { const o = {}; headers.forEach((h, i) => { o[h] = r[i] !== undefined ? r[i] : ''; }); return o; });
    return { name, columns: headers, rows };
  }
  throw new Error('Unsupported file type. Upload a .csv, .tsv or .xlsx file.');
}

export function initDataView({ toast }) {
  const $ = (id) => document.getElementById(id);
  const root = $('view-data');
  if (!root) return { onOpen: () => {} };

  const state = { datasetId: null, data: null, profile: null, busy: false, charts: [] };

  function fmtNum(n) {
    if (typeof n !== 'number') return esc(String(n));
    if (Math.abs(n) >= 1e7) return (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1) + 'k';
    return (Math.round(n * 100) / 100).toLocaleString();
  }

  function showError(msg) { const e = $('dataError'); e.textContent = msg; e.hidden = !msg; }

  /* ---------------- upload ---------------- */
  async function handleFile(file) {
    if (!file) return;
    showError('');
    $('dataDrop').classList.add('is-loading');
    try {
      const parsed = await parseFile(file);
      if (!parsed.rows.length) throw new Error('No data rows found.');
      const up = await dataUpload(parsed);
      state.datasetId = up.datasetId;
      state.data = parsed;
      state.profile = up.profile;
      renderDataset(up.suggestions || []);
    } catch (err) {
      showError(err.message || 'Could not read that file.');
    } finally {
      $('dataDrop').classList.remove('is-loading');
    }
  }

  $('dataPick').addEventListener('click', () => $('dataFile').click());
  $('dataFile').addEventListener('change', (e) => { handleFile(e.target.files[0]); e.target.value = ''; });
  $('dataChange').addEventListener('click', () => $('dataFile').click());
  const drop = $('dataDrop');
  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag-over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag-over'); }));
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });

  /* ---------------- dataset view ---------------- */
  function renderDataset(suggestions) {
    $('dataDrop').hidden = true;
    $('dataWork').hidden = false;
    $('dataChange').hidden = false;
    const p = state.profile;
    $('dataBar').innerHTML = `<div class="data-bar-name"><span class="material-symbols-outlined" aria-hidden="true">table_chart</span><strong>${esc(state.data.name)}</strong></div><div class="data-bar-meta">${p.rowCount.toLocaleString()} rows · ${p.columns.length} columns</div>`;

    $('dataCols').innerHTML = p.columns.map((c) => `<span class="data-col-chip data-type-${c.type}">${esc(c.name)}<small>${c.type}</small></span>`).join('');
    const prev = state.data.rows.slice(0, 8);
    $('dataPreview').innerHTML = `<thead><tr>${p.columns.map((c) => `<th>${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${prev.map((r) => `<tr>${p.columns.map((c) => `<td>${esc(String(r[c.name] ?? ''))}</td>`).join('')}</tr>`).join('')}</tbody>`;

    $('dataSuggestions').innerHTML = suggestions.map((s) => `<button type="button" class="data-chip" data-q="${esc(s)}">${esc(s)}</button>`).join('');
    $('dataResults').innerHTML = '';
    for (const c of state.charts) { try { c.destroy(); } catch { /* gone */ } }
    state.charts = [];
  }

  $('dataSuggestions').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-q]');
    if (!chip || state.busy) return;
    $('dataAsk').value = chip.dataset.q;
    ask(chip.dataset.q);
  });

  /* ---------------- ask ---------------- */
  $('dataAskForm').addEventListener('submit', (e) => { e.preventDefault(); ask($('dataAsk').value.trim()); });

  async function ask(question) {
    if (!question || state.busy || !state.datasetId) return;
    state.busy = true;
    $('dataAskBtn').disabled = true;
    const card = document.createElement('div');
    card.className = 'data-card';
    card.innerHTML = `<div class="data-q">${esc(question)}</div><div class="data-a data-loading">Analysing…</div>`;
    $('dataResults').prepend(card);
    try {
      const out = await dataAnalyze(state.datasetId, question);
      renderResult(card, out);
    } catch (err) {
      card.querySelector('.data-a').outerHTML = `<div class="data-a data-err">${esc(err.message || 'Could not analyse that.')}${/upload the file again/.test(err.message || '') ? '' : ''}</div>`;
      if (/Dataset not found/.test(err.message || '')) { state.datasetId = null; }
    } finally {
      state.busy = false;
      $('dataAskBtn').disabled = false;
      $('dataAsk').value = '';
    }
  }

  function renderResult(card, out) {
    const r = out.result;
    const a = card.querySelector('.data-a');
    a.classList.remove('data-loading');
    let bodyHtml = `<p class="data-narrative">${esc(out.answer)}</p>`;
    if (r.kind === 'kpi') {
      bodyHtml += `<div class="data-kpi"><span class="data-kpi-value">${fmtNum(r.value)}</span><span class="data-kpi-label">${esc(r.title || r.label)}</span></div>`;
      a.innerHTML = bodyHtml;
    } else if (r.kind === 'table') {
      bodyHtml += `<div class="tm-table-wrap data-preview-wrap"><table class="tm-table"><thead><tr>${r.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${r.rows.map((row) => `<tr>${row.map((v) => `<td>${esc(String(v ?? ''))}</td>`).join('')}</tr>`).join('')}</tbody></table></div><small class="data-note">${r.rowsUsed.toLocaleString()} matching rows${r.rows.length < r.rowsUsed ? `, showing ${r.rows.length}` : ''}</small>`;
      a.innerHTML = bodyHtml;
    } else {
      const id = `chart-${Math.random().toString(36).slice(2, 8)}`;
      bodyHtml += `<div class="data-chart-wrap"><canvas id="${id}"></canvas></div><small class="data-note">${r.measureLabel} · ${r.groups} group${r.groups === 1 ? '' : 's'}${r.truncated ? ' (top shown)' : ''}, from ${r.rowsUsed.toLocaleString()} rows</small>`;
      a.innerHTML = bodyHtml;
      drawChart($(id), r);
    }
  }

  async function drawChart(canvas, r) {
    try {
      await loadScript(CHART_JS, 'Chart');
    } catch { canvas.closest('.data-chart-wrap').innerHTML = '<p class="data-note">Chart library unavailable; see the numbers in the summary.</p>'; return; }
    const css = getComputedStyle(document.documentElement);
    const accent = (css.getPropertyValue('--agent-data') || '#c026d3').trim();
    const ink = (css.getPropertyValue('--text') || '#111').trim();
    const grid = (css.getPropertyValue('--border') || '#ddd').trim();
    const palette = ['#c026d3', '#2563eb', '#059669', '#d97706', '#dc2626', '#0891b2', '#7c3aed', '#db2777', '#65a30d', '#0f766e'];
    const isPie = r.chartType === 'pie';
    const Chart = window.Chart;
    const chart = new Chart(canvas.getContext('2d'), {
      type: r.chartType === 'line' ? 'line' : r.chartType === 'pie' ? 'doughnut' : 'bar',
      data: {
        labels: r.labels,
        datasets: [{
          label: r.measureLabel,
          data: r.series,
          backgroundColor: isPie ? r.labels.map((_, i) => palette[i % palette.length]) : accent,
          borderColor: accent,
          borderWidth: r.chartType === 'line' ? 2 : 0,
          fill: false,
          tension: 0.25,
          borderRadius: 4,
          maxBarThickness: 64,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: isPie, position: 'right', labels: { color: ink, boxWidth: 12 } } },
        scales: isPie ? {} : { x: { ticks: { color: ink, maxRotation: 55, autoSkip: true }, grid: { display: false } }, y: { ticks: { color: ink }, grid: { color: grid } } },
      },
    });
    state.charts.push(chart);
  }

  return {
    onOpen() {
      // If the server lost the dataset (restart) but the page still shows it, the
      // next question returns 404 and we prompt a re-upload — handled in ask().
    },
  };
}
