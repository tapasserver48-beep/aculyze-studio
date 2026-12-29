/**
 * The LMS connection (src/lms/client.js) against a mock LMS.
 *   - each LMS answer becomes the right error category; the key never appears in a message
 *   - one retry for a busy or failing server, none for a refused key
 *   - only allowed query fields are sent; dates and page sizes are checked
 *   - the short cache never mixes two keys (all live keys start with "ak_live_")
 *
 *   node test/lms-client.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lms-client-'));
process.env.ACULYZE_DATA_DIR = dataDir;
const lms = require('../src/lms/client');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}

const KEY_A = 'ak_live_AAAAAAAAAAAAAAAAAAAA';
const KEY_B = 'ak_live_BBBBBBBBBBBBBBBBBBBB'; // same start and length as KEY_A

// Each path answers from a script: a list of [status, body] used in turn, the last one repeating.
const hits = [];
let script = {};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  hits.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization });
  if (url.pathname === '/slow') return setTimeout(() => { res.writeHead(200); res.end('{}'); }, 1500);
  if (url.pathname === '/api/v1/employees') {
    // Answers depend on the key, to show the cache keeps keys apart.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true, data: [{ id: 1, name: req.headers.authorization.endsWith('A') ? 'Company A' : 'Company B' }] }));
  }
  const list = script[url.pathname.replace(/^\/api\/v1/, '')] || [[404, { success: false, error: { message: 'no route' } }]];
  const [status, body] = list.length > 1 ? list.shift() : list[0];
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
});

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = (p, o = {}) => lms.lmsRequest(p, { baseUrl: base, apiKey: KEY_A, noCache: true, ...o });
  const failsWith = async (promise, category) => {
    let err;
    try { await promise; } catch (e) { err = e; }
    assert.ok(err, 'expected an error');
    assert.strictEqual(err.category, category, err.message);
    assert.ok(!err.message.includes(KEY_A) && !String(err.detail || '').includes(KEY_A), 'key in the message');
    return err;
  };
  const count = (p) => hits.filter((h) => h.path === `/api/v1${p}`).length;

  console.log('answers and errors');
  await test('no key: "not connected", and nothing is asked', async () => {
    const before = hits.length;
    await failsWith(lms.lmsRequest('/sales', { baseUrl: base, apiKey: '  ' }), 'not_connected');
    assert.strictEqual(hits.length, before);
  });
  await test('the key goes in the header; the answer comes back with its pages', async () => {
    script['/sales'] = [[200, { success: true, data: [{ id: 1 }], pagination: { current_page: 1, per_page: 100, total: 1, last_page: 1 } }]];
    const r = await get('/sales');
    assert.deepStrictEqual([r.ok, r.json.data.length, r.pagination.lastPage], [true, 1, 1]);
    assert.strictEqual(hits[hits.length - 1].auth, `Bearer ${KEY_A}`);
  });
  await test('each refusal has its own category, and is not retried', async () => {
    for (const [status, category] of [[401, 'invalid_key'], [403, 'permission'], [404, 'not_found'], [422, 'validation']]) {
      script['/leads'] = [[status, { success: false, error: { message: `said ${status}` } }]];
      const before = count('/leads');
      const err = await failsWith(get('/leads'), category);
      assert.match(err.message, new RegExp(`said ${status}`));
      assert.strictEqual(count('/leads') - before, 1, `${status} retried`);
    }
  });
  await test('a failing or busy server is tried once more; a second failure is reported', async () => {
    script['/customers'] = [[500, 'oops'], [200, { success: true, data: [] }]];
    let before = count('/customers');
    assert.strictEqual((await get('/customers')).ok, true);
    assert.strictEqual(count('/customers') - before, 2);
    script['/customers'] = [[429, { error: 'slow down' }]];
    before = count('/customers');
    await failsWith(get('/customers'), 'rate_limited');
    assert.strictEqual(count('/customers') - before, 2);
  });
  await test('"success": false in a 200 answer is an error, not an empty list', async () => {
    script['/lms/summary'] = [[200, { success: false, error: { message: 'bad date' } }]];
    await failsWith(get('/lms/summary'), 'validation');
  });
  await test('no server, or too slow: "server unavailable", after one more try', async () => {
    const closed = http.createServer();
    await new Promise((r) => closed.listen(0, r));
    const deadBase = `http://127.0.0.1:${closed.address().port}/api/v1`;
    await new Promise((r) => closed.close(r));
    await failsWith(lms.lmsRequest('/sales', { baseUrl: deadBase, apiKey: KEY_A, noCache: true }), 'server_unavailable');
    const t = Date.now();
    await failsWith(lms.lmsRequest('/slow', { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: KEY_A, noCache: true, timeoutMs: 200 }), 'server_unavailable');
    assert.ok(Date.now() - t < 1500, 'waited for the slow answer');
  });

  console.log('what is sent');
  await test('only allowed fields; page size at most 100; page at least 1', async () => {
    script['/sales'] = [[200, { success: true, data: [] }]];
    await get('/sales', { query: { status: 'open', per_page: 500, page: -3, secret: 'x', employee: '' } });
    assert.deepStrictEqual(hits[hits.length - 1].query, { status: 'open', per_page: '100', page: '1' });
  });
  await test('lead dashboard filters forward employee and temperature safely', async () => {
    script['/leads'] = [[200, { success: true, data: [] }]];
    await get('/leads', { query: { employee: '7', temperature: 'hot', secret: 'x' } });
    assert.deepStrictEqual(hits[hits.length - 1].query, { employee: '7', temperature: 'hot' });
  });
  await test('a date must be YYYY-MM-DD, checked before anything is sent', async () => {
    const before = hits.length;
    await failsWith(get('/sales', { query: { date_from: '16/12/2026' } }), 'validation');
    assert.strictEqual(hits.length, before);
  });
  await test('the base address must be http or https', async () => {
    await failsWith(get('/sales', { baseUrl: 'file:///etc/passwd' }), 'validation');
  });

  console.log('cache');
  await test('the same question within a minute is answered from the cache', async () => {
    const before = count('/employees');
    const a1 = await lms.lmsRequest('/employees', { baseUrl: base, apiKey: KEY_A });
    const a2 = await lms.lmsRequest('/employees', { baseUrl: base, apiKey: KEY_A });
    assert.strictEqual(count('/employees') - before, 1);
    assert.deepStrictEqual(a1.json, a2.json);
  });
  await test('two keys with the same start and length never share an answer', async () => {
    const a = await lms.lmsRequest('/employees', { baseUrl: base, apiKey: KEY_A });
    const b = await lms.lmsRequest('/employees', { baseUrl: base, apiKey: KEY_B });
    assert.deepStrictEqual([a.json.data[0].name, b.json.data[0].name], ['Company A', 'Company B']);
  });
  await test('"no store" answers are neither cached nor written to disk', async () => {
    const before = count('/activity/daily');
    script['/activity/daily'] = [[200, { success: true, data: { employees: [{ email: 'private@x.test' }] } }]];
    await lms.lmsRequest('/activity/daily', { baseUrl: base, apiKey: KEY_A, noStore: true });
    await lms.lmsRequest('/activity/daily', { baseUrl: base, apiKey: KEY_A, noStore: true });
    assert.strictEqual(count('/activity/daily') - before, 2);
    const file = path.join(dataDir, 'lms-cache.json');
    assert.ok(!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').includes('private@x.test'));
  });

  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
