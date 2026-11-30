/**
 * Data analysis engine (Phase 04.5.3). The AI decides WHAT to compute; this
 * module computes it deterministically from the real rows, so numbers are
 * never invented by the model.
 *
 *   profile(columns, rows)  → column types + stats (what the AI plans against)
 *   suggestQuestions(profile) → a few natural starter questions
 *   normalizePlan(plan, profile) → clamp the AI's plan to real columns/ops
 *   runPlan(profile, rows, plan) → { kind, chart{labels,series}, table, value }
 *
 * Idea from starter_ai_agents/ai_data_analysis_agent + ai_data_visualisation_agent
 * in Shubhamsaboo/awesome-llm-apps (Apache-2.0); no code copied.
 */

const AGGS = ['sum', 'avg', 'count', 'min', 'max', 'median', 'distinct'];
const CHART_TYPES = ['bar', 'line', 'pie', 'table', 'kpi'];
const OPS = ['=', '!=', '>', '>=', '<', '<=', 'contains'];
const MAX_GROUPS = 50;

function isBlank(v) { return v === null || v === undefined || (typeof v === 'string' && v.trim() === ''); }

/** Parse a cell to a number if it clearly is one ("1,234", "₹1.2k", "45%"). */
function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim().replace(/[,\s₹$€£]/g, '');
  let mult = 1;
  if (/%$/.test(s)) { mult = 0.01; s = s.slice(0, -1); }
  else if (/k$/i.test(s)) { mult = 1e3; s = s.slice(0, -1); }
  else if (/m$/i.test(s)) { mult = 1e6; s = s.slice(0, -1); }
  if (s === '' || !/^-?\d*\.?\d+$/.test(s)) return null;
  const n = Number(s) * mult;
  return Number.isFinite(n) ? n : null;
}

const DATE_RE = /^\d{4}-\d{1,2}-\d{1,2}([ T]\d{1,2}:\d{2}|$)|^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/;
function toDate(v) {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v !== 'string' || !DATE_RE.test(v.trim())) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Infer each column's type and basic stats. */
function profile(columns, rows) {
  const cols = (columns || []).map((c) => String(c));
  const n = rows.length;
  const out = cols.map((name) => {
    let nums = 0;
    let dates = 0;
    let nonNull = 0;
    const distinct = new Set();
    for (const r of rows) {
      const v = r[name];
      if (isBlank(v)) continue;
      nonNull++;
      if (toNum(v) !== null) nums++;
      else if (toDate(v) !== null) dates++;
      if (distinct.size <= MAX_GROUPS + 1) distinct.add(typeof v === 'string' ? v.trim() : v);
    }
    let type = 'text';
    if (nonNull > 0 && nums / nonNull >= 0.8) type = 'number';
    else if (nonNull > 0 && dates / nonNull >= 0.8) type = 'date';
    else if (distinct.size <= Math.max(20, Math.min(MAX_GROUPS, n * 0.5))) type = 'category';
    const col = { name, type, nonNull, nullCount: n - nonNull, distinct: distinct.size };
    if (type === 'number') {
      const vals = rows.map((r) => toNum(r[name])).filter((x) => x !== null);
      col.min = vals.length ? Math.min(...vals) : null;
      col.max = vals.length ? Math.max(...vals) : null;
      col.sum = vals.reduce((a, b) => a + b, 0);
      col.avg = vals.length ? col.sum / vals.length : null;
    } else if (type === 'category') {
      const counts = new Map();
      for (const r of rows) { const v = r[name]; if (!isBlank(v)) { const k = String(v).trim(); counts.set(k, (counts.get(k) || 0) + 1); } }
      col.top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value, count]) => ({ value, count }));
    }
    return col;
  });
  return { rowCount: n, columns: out };
}

function col(profileObj, name) { return profileObj.columns.find((c) => c.name === name) || null; }

/** A few natural questions to get the user started. */
function suggestQuestions(p) {
  const nums = p.columns.filter((c) => c.type === 'number');
  const cats = p.columns.filter((c) => c.type === 'category');
  const dates = p.columns.filter((c) => c.type === 'date');
  const q = [];
  if (nums[0] && cats[0]) q.push(`Total ${nums[0].name} by ${cats[0].name}`);
  if (cats[0]) q.push(`How many rows for each ${cats[0].name}?`);
  if (nums[0] && dates[0]) q.push(`${nums[0].name} over ${dates[0].name}`);
  if (nums[0] && cats[1]) q.push(`Average ${nums[0].name} by ${cats[1].name}`);
  if (nums[0]) q.push(`What is the total ${nums[0].name}?`);
  if (cats[0] && nums[0]) q.push(`Top 5 ${cats[0].name} by ${nums[0].name}`);
  return [...new Set(q)].slice(0, 5);
}

const num = (v) => { const x = toNum(v); return x === null ? 0 : x; };
function aggregate(values, agg) {
  const nums = values.map(num);
  switch (agg) {
    case 'count': return values.length;
    case 'distinct': return new Set(values.map((v) => (isBlank(v) ? '' : String(v).trim()))).size;
    case 'sum': return round(nums.reduce((a, b) => a + b, 0));
    case 'avg': return nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length) : 0;
    case 'min': return nums.length ? Math.min(...nums) : 0;
    case 'max': return nums.length ? Math.max(...nums) : 0;
    case 'median': { if (!nums.length) return 0; const s = [...nums].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2); }
    default: return round(nums.reduce((a, b) => a + b, 0));
  }
}
function round(n) { return Math.round(n * 1e4) / 1e4; }

function applyFilters(rows, filters, p) {
  if (!Array.isArray(filters) || !filters.length) return rows;
  return rows.filter((r) => filters.every((f) => {
    if (!f || !col(p, f.column)) return true;
    const cell = r[f.column];
    const isNum = col(p, f.column).type === 'number';
    const a = isNum ? num(cell) : String(isBlank(cell) ? '' : cell).toLowerCase().trim();
    const b = isNum ? num(f.value) : String(f.value ?? '').toLowerCase().trim();
    switch (f.op) {
      case '=': return a === b;
      case '!=': return a !== b;
      case '>': return a > b;
      case '>=': return a >= b;
      case '<': return a < b;
      case '<=': return a <= b;
      case 'contains': return String(a).includes(String(b));
      default: return true;
    }
  }));
}

/**
 * Clamp an AI plan to real columns / allowed ops. Returns a safe plan, or
 * { error } when it can't be made sensible.
 */
function normalizePlan(plan, p) {
  const pl = plan && typeof plan === 'object' ? plan : {};
  let type = CHART_TYPES.includes(pl.type) ? pl.type : 'bar';
  const dimension = col(p, pl.dimension) ? pl.dimension : null;
  const measure = col(p, pl.measure) ? pl.measure : null;
  let agg = AGGS.includes(pl.agg) ? pl.agg : (measure && col(p, measure).type === 'number' ? 'sum' : 'count');
  const filters = Array.isArray(pl.filters) ? pl.filters.filter((f) => f && col(p, f.column) && OPS.includes(f.op)).slice(0, 5) : [];
  const sort = ['asc', 'desc'].includes(pl.sort) ? pl.sort : 'desc';
  const limit = Number.isFinite(Number(pl.limit)) ? Math.max(1, Math.min(100, Math.round(Number(pl.limit)))) : 20;

  if (type === 'kpi') {
    if (!measure && agg !== 'count') agg = 'count';
    return { type, title: String(pl.title || '').slice(0, 120), measure, agg, filters };
  }
  if (type === 'table') {
    const cols = Array.isArray(pl.columns) ? pl.columns.filter((c) => col(p, c)).slice(0, 12) : p.columns.map((c) => c.name).slice(0, 8);
    return { type, title: String(pl.title || '').slice(0, 120), columns: cols, filters, sort: ['asc', 'desc'].includes(pl.sort) ? pl.sort : null, sortBy: col(p, pl.sortBy) ? pl.sortBy : null, limit: limit || 50 };
  }
  // bar / line / pie need a dimension to group by.
  if (!dimension) {
    const firstCat = p.columns.find((c) => c.type === 'category' || c.type === 'date');
    if (!firstCat) return { type: 'kpi', title: String(pl.title || '').slice(0, 120), measure, agg: agg || 'count', filters };
    return { type, title: String(pl.title || '').slice(0, 120), dimension: firstCat.name, measure, agg, filters, sort, limit };
  }
  return { type, title: String(pl.title || '').slice(0, 120), dimension, measure, agg, filters, sort, limit };
}

/** Execute a normalized plan over the rows. */
function runPlan(p, rows, plan) {
  const filtered = applyFilters(rows, plan.filters, p);

  if (plan.type === 'kpi') {
    const vals = plan.measure ? filtered.map((r) => r[plan.measure]) : filtered.map(() => 1);
    return { kind: 'kpi', title: plan.title, value: aggregate(vals, plan.agg), label: plan.measure ? `${plan.agg} of ${plan.measure}` : 'row count', rowsUsed: filtered.length };
  }
  if (plan.type === 'table') {
    let out = filtered;
    if (plan.sortBy && plan.sort) {
      const isNum = col(p, plan.sortBy).type === 'number';
      out = [...out].sort((a, b) => { const x = isNum ? num(a[plan.sortBy]) : String(a[plan.sortBy] ?? ''); const y = isNum ? num(b[plan.sortBy]) : String(b[plan.sortBy] ?? ''); return (x < y ? -1 : x > y ? 1 : 0) * (plan.sort === 'asc' ? 1 : -1); });
    }
    return { kind: 'table', title: plan.title, columns: plan.columns, rows: out.slice(0, plan.limit).map((r) => plan.columns.map((c) => r[c])), rowsUsed: filtered.length };
  }

  // Group by dimension, aggregate measure.
  const groups = new Map();
  for (const r of filtered) {
    const key = isBlank(r[plan.dimension]) ? '(blank)' : String(r[plan.dimension]).trim();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(plan.measure ? r[plan.measure] : 1);
  }
  let entries = [...groups.entries()].map(([label, vals]) => ({ label, value: aggregate(vals, plan.agg) }));
  // Dates sort chronologically; everything else by value.
  if (col(p, plan.dimension) && col(p, plan.dimension).type === 'date') entries.sort((a, b) => new Date(a.label) - new Date(b.label));
  else entries.sort((a, b) => (plan.sort === 'asc' ? a.value - b.value : b.value - a.value));
  const truncated = entries.length > plan.limit;
  entries = entries.slice(0, plan.limit);

  return {
    kind: 'chart',
    chartType: plan.type,
    title: plan.title,
    measureLabel: plan.measure ? `${plan.agg} of ${plan.measure}` : 'count',
    labels: entries.map((e) => e.label),
    series: entries.map((e) => e.value),
    groups: entries.length,
    truncated,
    rowsUsed: filtered.length,
  };
}

module.exports = { profile, suggestQuestions, normalizePlan, runPlan, toNum, toDate, aggregate, AGGS, CHART_TYPES, OPS };
