'use strict';
/**
 * Reliable structured (JSON) output from the LLM.
 *
 * Models — especially ones that emit hidden reasoning — routinely wrap JSON in
 * prose, code fences or <think> blocks, and produce trailing commas, smart
 * quotes, or real newlines inside string values (which JSON.parse rejects).
 * Every AI feature used to re-solve this ad hoc (the old sdr parseEmail, the
 * research query planner, the data planner…), so one model quirk broke one
 * feature at a time and outputs came out "un-aligned".
 *
 * This centralises it:
 *   1. extractJson(raw)       — find + repair + parse the JSON in a reply
 *   2. coerce(value, schema)  — validate / clamp / default against a tiny schema
 *   3. generateJson({...})    — call the LLM, parse, validate, and retry once
 *                               with the error fed back when the first try is bad
 *
 * The schema is a dependency-free spec (no ajv/zod):
 *   { fields: { name: { type, required, default, maxLen, min, max, enum,
 *                       integer, of } } }
 *   type ∈ 'string' | 'number' | 'boolean' | 'array' | 'object' | 'any'
 *   `of` describes array items (a nested field spec).
 */

/** Strip reasoning blocks and code fences the model wraps around JSON. */
function stripWrappers(raw) {
  return String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .replace(/```(?:json|javascript|js)?/gi, '')
    .replace(/[“”„‟]/g, '"') // smart double quotes
    .replace(/[‘’‚‛]/g, "'") // smart single quotes
    .trim();
}

/**
 * Find the first balanced {...} or [...] span, ignoring braces inside strings.
 * Returns the substring, or '' if none is balanced.
 */
function firstJsonSpan(s) {
  const start = (() => {
    const o = s.indexOf('{');
    const a = s.indexOf('[');
    if (o === -1) return a;
    if (a === -1) return o;
    return Math.min(o, a);
  })();
  if (start === -1) return '';
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return s.slice(start, i + 1); }
  }
  return s.slice(start); // unbalanced — let repair/parse try anyway
}

/**
 * Repair common model mistakes that break JSON.parse:
 *   - raw control chars (newline/tab/CR) inside string values → escaped
 *   - trailing commas before } or ]
 */
function repairJson(span) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < span.length; i++) {
    const c = span[i];
    if (inStr) {
      if (esc) { out += c; esc = false; continue; }
      if (c === '\\') { out += c; esc = true; continue; }
      if (c === '"') { out += c; inStr = false; continue; }
      if (c === '\n') { out += '\\n'; continue; }
      if (c === '\r') { out += '\\r'; continue; }
      if (c === '\t') { out += '\\t'; continue; }
      out += c;
      continue;
    }
    if (c === '"') { out += c; inStr = true; continue; }
    out += c;
  }
  return out.replace(/,\s*([}\]])/g, '$1'); // trailing commas
}

/** Extract a parsed JS value from a raw model reply. Throws if nothing parses. */
function extractJson(raw) {
  const cleaned = stripWrappers(raw);
  const span = firstJsonSpan(cleaned) || cleaned;
  try { return JSON.parse(span); } catch { /* try repair */ }
  try { return JSON.parse(repairJson(span)); } catch (err) {
    throw new Error(`No valid JSON in model reply: ${err.message}`);
  }
}

function clampStr(v, max) {
  const s = typeof v === 'string' ? v : String(v == null ? '' : v);
  const t = s.trim();
  return max ? t.slice(0, max) : t;
}

/** Validate + coerce one value against a field spec. */
function coerceField(value, spec, path, errors) {
  const type = spec.type || 'any';
  const missing = value === undefined || value === null || value === '';
  if (missing) {
    if (spec.required) errors.push(`${path} is required`);
    return spec.default !== undefined ? spec.default : (spec.required ? undefined : value);
  }
  if (type === 'string') {
    let s = clampStr(value, spec.maxLen);
    if (spec.enum && !spec.enum.includes(s)) {
      errors.push(`${path} must be one of ${spec.enum.join(', ')}`);
      return spec.default !== undefined ? spec.default : s;
    }
    return s;
  }
  if (type === 'number') {
    let n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.eE+-]/g, ''));
    if (!Number.isFinite(n)) { errors.push(`${path} must be a number`); return spec.default; }
    if (spec.integer) n = Math.round(n);
    if (spec.min !== undefined && n < spec.min) n = spec.min;
    if (spec.max !== undefined && n > spec.max) n = spec.max;
    return n;
  }
  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    const s = String(value).toLowerCase();
    if (['true', 'yes', '1'].includes(s)) return true;
    if (['false', 'no', '0'].includes(s)) return false;
    errors.push(`${path} must be a boolean`);
    return spec.default;
  }
  if (type === 'array') {
    let arr = Array.isArray(value) ? value : [value];
    if (spec.of) arr = arr.map((v, i) => coerceField(v, spec.of, `${path}[${i}]`, errors)).filter((v) => v !== undefined && v !== '');
    if (spec.max !== undefined) arr = arr.slice(0, spec.max);
    if (spec.min !== undefined && arr.length < spec.min) errors.push(`${path} needs at least ${spec.min} item(s)`);
    return arr;
  }
  if (type === 'object') {
    if (typeof value !== 'object' || Array.isArray(value)) { errors.push(`${path} must be an object`); return spec.default || {}; }
    return spec.fields ? coerce(value, spec).value : value;
  }
  return value; // 'any'
}

/**
 * Validate + coerce a parsed object against a schema.
 * @returns {{ ok:boolean, value:object, errors:string[] }}
 */
function coerce(obj, schema) {
  const errors = [];
  const src = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  const value = {};
  const fields = (schema && schema.fields) || {};
  for (const [name, spec] of Object.entries(fields)) {
    const out = coerceField(src[name], spec, name, errors);
    if (out !== undefined) value[name] = out;
  }
  return { ok: errors.length === 0, value, errors };
}

/** One-line description of the expected shape, for the corrective retry prompt. */
function schemaHint(schema) {
  const parts = Object.entries((schema && schema.fields) || {}).map(([name, spec]) => {
    let t = spec.type || 'any';
    if (spec.type === 'array') t = `array of ${spec.of ? (spec.of.type || 'any') : 'any'}`;
    if (spec.enum) t = spec.enum.map((e) => JSON.stringify(e)).join(' | ');
    return `"${name}": ${t}${spec.required ? ' (required)' : ''}`;
  });
  return `{ ${parts.join(', ')} }`;
}

/**
 * Generate validated JSON from the LLM, with one corrective retry.
 *
 * @param {object}   o
 * @param {object}   o.llm          provider with sendMessage()
 * @param {string}   o.system       system prompt (should ask for JSON only)
 * @param {string}   o.user         user message
 * @param {object}   o.schema       field spec (see module docs)
 * @param {number}  [o.temperature=0.3]
 * @param {number}  [o.max_tokens=700]
 * @param {boolean} [o.thinking=false]  disable hidden reasoning by default
 * @param {number}  [o.timeoutMs]
 * @param {AbortSignal} [o.signal]
 * @param {string}  [o.model]
 * @returns {Promise<{ ok:boolean, value:object, raw:string, errors:string[], attempts:number }>}
 */
async function generateJson(o) {
  const {
    llm, system, user, schema, model,
    temperature = 0.3, max_tokens = 700, thinking = false, timeoutMs, signal,
  } = o;
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  let raw = '';
  let last = { ok: false, value: {}, errors: ['no response'] };

  for (let attempt = 1; attempt <= 2; attempt++) {
    const out = await llm.sendMessage({ messages, model, temperature, max_tokens, thinking, timeoutMs, signal });
    raw = String((out && out.content) || '');
    let parsed = null;
    try { parsed = extractJson(raw); }
    catch (err) { last = { ok: false, value: {}, errors: [err.message] }; }
    if (parsed !== null) {
      last = coerce(parsed, schema);
      if (last.ok) return { ...last, raw, attempts: attempt };
    }
    if (attempt === 1) {
      // Feed the exact problem back and ask again — the single most effective
      // fix for malformed structured output.
      messages.push({ role: 'assistant', content: raw.slice(0, 2000) });
      messages.push({
        role: 'user',
        content: `That was not valid. Problem: ${last.errors.join('; ')}. `
          + `Reply with ONLY a JSON object of the exact shape ${schemaHint(schema)} and nothing else — no prose, no code fences.`,
      });
    }
  }
  return { ...last, raw, attempts: 2 };
}

module.exports = { extractJson, repairJson, firstJsonSpan, stripWrappers, coerce, coerceField, schemaHint, generateJson };
