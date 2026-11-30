/**
 * Data analysis planner (Phase 04.5.3): the AI turns a question + the dataset's
 * schema into a structured analysis plan (which columns, aggregation, chart).
 * The engine then computes it from the real rows — the model never does math.
 */

const { normalizePlan, runPlan, suggestQuestions } = require('./engine');

function parseJson(raw) {
  const s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a === -1 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

/** Compact schema the planner reasons over (column types + stats + a few sample rows). */
function schemaText(dataset) {
  const lines = [`Dataset "${dataset.name}" — ${dataset.profile.rowCount} rows. Columns:`];
  for (const c of dataset.profile.columns) {
    let bit = `- ${c.name} (${c.type}`;
    if (c.type === 'number') bit += `, min ${c.min}, max ${c.max}, avg ${round(c.avg)}`;
    else if (c.type === 'category') bit += `, ${c.distinct} distinct${c.top && c.top.length ? `, e.g. ${c.top.slice(0, 3).map((t) => t.value).join(', ')}` : ''}`;
    else if (c.type === 'date') bit += ', date';
    lines.push(`${bit})`);
  }
  const sample = dataset.rows.slice(0, 3).map((r) => dataset.profile.columns.map((c) => `${c.name}=${fmt(r[c.name])}`).join(', '));
  if (sample.length) lines.push('', 'Sample rows:', ...sample.map((s) => `  ${s}`));
  return lines.join('\n');
}
function round(n) { return n == null ? n : Math.round(n * 100) / 100; }
function fmt(v) { const s = v == null ? '' : String(v); return s.length > 24 ? `${s.slice(0, 24)}…` : s; }

const PROMPT = `You turn a question about a spreadsheet into a strict analysis plan. You do NOT do arithmetic — a separate engine computes the numbers from the real rows using your plan.

Choose using ONLY the exact column names given:
- A single total/average/count → "kpi" (set measure + agg; agg "count" needs no measure).
- A comparison across a category → "bar" (dimension = the category, measure = the number, agg).
- A value over time → "line" (dimension = the date column).
- Parts of a whole (few categories) → "pie".
- Raw records the user asked to see → "table" (list the columns). For "top/highest/largest N" or "bottom/lowest N", ALSO set "sortBy" to the number column and "sort" ("desc" for top/highest, "asc" for bottom/lowest) and "limit" to N.
agg is one of: sum, avg, count, min, max, median, distinct.
Add filters only if the question restricts the data. Use real column names exactly.

Reply with JSON only:
{"answer":"one short sentence describing what the chart/number shows, with NO specific figures","type":"kpi|bar|line|pie|table","title":"...","dimension":"column or null","measure":"column or null","agg":"sum|avg|count|min|max|median|distinct","filters":[{"column":"","op":"=|!=|>|>=|<|<=|contains","value":""}],"sort":"asc|desc","limit":20,"columns":["for table only"],"sortBy":"column to sort a table by, or null"}`;

/**
 * @returns {Promise<{ answer, plan, result }>}
 */
async function analyze({ dataset, question, llm, signal = null }) {
  const q = String(question || '').trim().slice(0, 500);
  if (!q) throw new Error('A question is required.');
  if (!llm) throw new Error('No AI model is configured.');

  let out;
  try {
    out = await llm.sendMessage({
      messages: [
        { role: 'system', content: `${PROMPT}\n\n${schemaText(dataset)}` },
        { role: 'user', content: q },
      ],
      temperature: 0, max_tokens: 500, thinking: false, timeoutMs: 40000, signal,
    });
  } catch (err) {
    if (signal && signal.aborted) throw err;
    throw new Error(`The AI model could not plan the analysis: ${err.message}`);
  }
  const raw = parseJson(out && out.content);
  if (!raw) throw new Error('The AI returned an unreadable plan. Try rephrasing the question.');

  const plan = normalizePlan(raw, dataset.profile);
  // Defensive: a "top/highest/lowest/bottom N" table the model forgot to sort —
  // rank by the first number column mentioned in the question, else any number column.
  if (plan.type === 'table' && !plan.sortBy && /\b(top|highest|largest|most|bottom|lowest|smallest|least)\b/i.test(q)) {
    const nums = dataset.profile.columns.filter((c) => c.type === 'number');
    const mentioned = nums.find((c) => new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(q)) || nums[0];
    if (mentioned) { plan.sortBy = mentioned.name; plan.sort = /\b(bottom|lowest|smallest|least)\b/i.test(q) ? 'asc' : 'desc'; }
  }
  const result = runPlan(dataset.profile, dataset.rows, plan);
  const answer = String(raw.answer || plan.title || 'Here is the result.').slice(0, 300);
  return { answer, plan, result };
}

module.exports = { analyze, schemaText, suggestQuestions };
