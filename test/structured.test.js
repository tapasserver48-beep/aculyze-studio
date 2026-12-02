/**
 * Structured LLM output — extraction, JSON repair, schema coercion, and the
 * generateJson() corrective-retry loop.
 * Run with: node test/structured.test.js
 */
const assert = require('assert');
const {
  extractJson, repairJson, firstJsonSpan, coerce, schemaHint, generateJson,
} = require('../src/services/ai/structured');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

(async () => {
  console.log('extraction');
  await test('pulls JSON out of prose, code fences and <think> blocks', () => {
    assert.deepStrictEqual(extractJson('Sure! ```json\n{"a":1}\n``` done'), { a: 1 });
    assert.deepStrictEqual(extractJson('<think>let me…</think>\n{"a":"b"}'), { a: 'b' });
    assert.deepStrictEqual(extractJson('noise {"a":[1,2]} trailing text'), { a: [1, 2] });
  });
  await test('balanced span ignores braces inside strings', () => {
    assert.strictEqual(firstJsonSpan('x {"t":"a } b"} y'), '{"t":"a } b"}');
  });
  await test('repairs real newlines inside string values (the email bug)', () => {
    const raw = '{"subject":"Hi there","body":"Line one\nLine two\n\nThanks"}';
    assert.throws(() => JSON.parse(raw)); // proves the raw form is invalid
    const o = extractJson(raw);
    assert.strictEqual(o.subject, 'Hi there');
    assert.strictEqual(o.body, 'Line one\nLine two\n\nThanks');
  });
  await test('repairs trailing commas and smart quotes', () => {
    assert.deepStrictEqual(extractJson('{“a”:1, “b”:[1,2,],}'), { a: 1, b: [1, 2] });
    assert.strictEqual(repairJson('{"a":1,}').includes(',}'), false);
  });
  await test('throws when there is no JSON at all', () => {
    assert.throws(() => extractJson('I cannot help with that.'), /No valid JSON/);
  });

  console.log('coercion');
  const emailSchema = { fields: {
    subject: { type: 'string', maxLen: 10, default: '' },
    body: { type: 'string', maxLen: 4000, required: true },
  } };
  await test('clamps strings and flags required fields', () => {
    const a = coerce({ subject: 'way too long a subject', body: 'hello' }, emailSchema);
    assert.strictEqual(a.value.subject, 'way too lo');
    assert.strictEqual(a.ok, true);
    const b = coerce({ subject: 'hi' }, emailSchema);
    assert.strictEqual(b.ok, false);
    assert.match(b.errors[0], /body is required/);
  });
  await test('numbers: coerces, rounds, clamps to range; enums validated', () => {
    const schema = { fields: {
      limit: { type: 'number', integer: true, min: 1, max: 100, default: 10 },
      sort: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
    } };
    const r = coerce({ limit: '250.7', sort: 'sideways' }, schema);
    assert.strictEqual(r.value.limit, 100);
    assert.strictEqual(r.value.sort, 'desc'); // bad enum → default
    assert.strictEqual(r.ok, false);
    const d = coerce({}, schema);
    assert.strictEqual(d.value.limit, 10);
  });
  await test('arrays: wraps a scalar, coerces items, applies min/max', () => {
    const schema = { fields: { queries: { type: 'array', of: { type: 'string', maxLen: 160 }, min: 1, max: 2 } } };
    const r = coerce({ queries: ['a', 'b', 'c'] }, schema);
    assert.deepStrictEqual(r.value.queries, ['a', 'b']);
    const scalar = coerce({ queries: 'solo' }, schema);
    assert.deepStrictEqual(scalar.value.queries, ['solo']);
  });
  await test('schemaHint describes the shape for the retry prompt', () => {
    assert.strictEqual(schemaHint(emailSchema), '{ "subject": string, "body": string (required) }');
  });

  console.log('generateJson');
  await test('returns validated value on a clean first reply', async () => {
    const llm = { sendMessage: async () => ({ content: '{"subject":"Quick idea","body":"Hello there"}' }) };
    const r = await generateJson({ llm, system: 's', user: 'u', schema: emailSchema });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.attempts, 1);
    assert.strictEqual(r.value.body, 'Hello there');
  });
  await test('retries once with the error fed back, then succeeds', async () => {
    const replies = ['not json at all', '{"subject":"Hi","body":"Second try works"}'];
    const seen = [];
    let i = 0;
    const llm = { sendMessage: async ({ messages }) => { seen.push(messages.length); return { content: replies[i++] }; } };
    const r = await generateJson({ llm, system: 's', user: 'u', schema: emailSchema });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.attempts, 2);
    assert.strictEqual(seen[0], 2); // system+user
    assert.strictEqual(seen[1], 4); // + assistant(bad) + corrective user
    assert.strictEqual(r.value.body, 'Second try works');
  });
  await test('after both tries fail, returns ok:false with best effort (caller falls back)', async () => {
    const llm = { sendMessage: async () => ({ content: 'sorry, no' }) };
    const r = await generateJson({ llm, system: 's', user: 'u', schema: emailSchema });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.attempts, 2);
  });

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
