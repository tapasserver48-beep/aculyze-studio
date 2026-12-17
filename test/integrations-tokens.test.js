/**
 * Gmail and other app connections: how their tokens are kept and refreshed.
 *   - tokens are encrypted on disk; a changed value never decrypts; nothing secret reaches the page
 *   - the signed sign-in "state" cannot be changed, reused for someone else, or used late
 *   - an expiring Gmail token is refreshed once, even when asked for twice at the same time
 *   - a short Google outage does not disconnect Gmail; only a refused token does
 *
 *   node test/integrations-tokens.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

delete process.env.DATABASE_URL;
delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokens-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}
const realNow = Date.now;

// A mock Google token endpoint: answers from a list, the last one repeating.
let answers = [];
let refreshCalls = 0;
const google = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    refreshCalls++;
    const [status, json] = answers.length > 1 ? answers.shift() : answers[0];
    setTimeout(() => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); }, 50);
  });
});

(async () => {
  await require('../src/db/docstore').init(dataDir);
  const store = require('../src/integrations/store');
  const { IntegrationManager } = require('../src/integrations/manager');
  await new Promise((r) => google.listen(0, r));
  const env = { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', GOOGLE_TOKEN_URL: `http://127.0.0.1:${google.address().port}/token` };
  const manager = new IntegrationManager({ dataDir, env });
  const uid = 'user-asha-0001';

  console.log('stored tokens');
  await test('encrypted with a fresh IV each time; a changed value or a foreign format gives nothing', async () => {
    const a = store.encrypt(dataDir, 'ya29.secret-token');
    const b = store.encrypt(dataDir, 'ya29.secret-token');
    assert.notStrictEqual(a, b);
    assert.ok(a.startsWith('v1.') && !a.includes('secret-token'));
    assert.strictEqual(store.decrypt(dataDir, a), 'ya29.secret-token');
    const parts = a.split('.');
    const ct = Buffer.from(parts[3], 'base64');
    ct[0] ^= 1;
    assert.strictEqual(store.decrypt(dataDir, [parts[0], parts[1], parts[2], ct.toString('base64')].join('.')), '');
    for (const bad of ['', null, 'plain-token', 'v2.a.b.c', 'v1.x']) assert.strictEqual(store.decrypt(dataDir, bad), '');
    assert.strictEqual(store.encrypt(dataDir, ''), null);
  });
  await test('the encryption key is kept, so tokens survive a restart', async () => {
    const keyFile = path.join(dataDir, '.integrations-key');
    assert.ok(fs.existsSync(keyFile));
    assert.match(fs.readFileSync(keyFile, 'utf8').trim(), /^[0-9a-f]{64}$/);
  });
  await test('a user id cannot point outside the connections folder', async () => {
    for (const bad of ['../../etc/passwd', 'a/b', 'short', '', null]) {
      assert.deepStrictEqual(store.loadUser(dataDir, bad), { connections: {}, pending: {} });
      assert.throws(() => store.saveUser(dataDir, bad, {}));
    }
  });

  console.log('sign-in state');
  await test('the state names its user; changed, borrowed or late states are refused', async () => {
    const s = store.signState(dataDir, uid);
    assert.strictEqual(store.verifyState(dataDir, s), uid);
    const [u, exp, sig] = s.split('.');
    for (const bad of [`user-ravi-0002.${exp}.${sig}`, `${u}.${Number(exp) + 1000}.${sig}`, `${u}.${exp}.${sig.slice(1)}x`, `${u}.${exp}`, '']) {
      assert.strictEqual(store.verifyState(dataDir, bad), null, bad);
    }
    try {
      Date.now = () => realNow() + 16 * 60 * 1000;
      assert.strictEqual(store.verifyState(dataDir, s), null);
    } finally { Date.now = realNow; }
  });

  // A Gmail connection as the callback stores it.
  const connect = (expiresInMs, extra = {}) => {
    const user = store.loadUser(dataDir, uid);
    user.connections.gmail = {
      account: 'asha@x.test', status: 'connected', scopes: [], granted: [],
      accessToken: store.encrypt(dataDir, 'access-old'), refreshToken: store.encrypt(dataDir, 'refresh-1'),
      tokenExpiresAt: Date.now() + expiresInMs, connectedAt: new Date().toISOString(), ...extra,
    };
    store.saveUser(dataDir, uid, user);
  };
  const statusNow = () => store.loadUser(dataDir, uid).connections.gmail.status;

  console.log('Gmail tokens');
  await test('nothing secret reaches the page, and the file on disk holds no plain token', async () => {
    connect(3600 * 1000);
    const view = JSON.stringify(manager.appView(uid, 'gmail'));
    assert.ok(!/access-old|refresh-1|accessToken|refreshToken|v1\./.test(view), view);
    assert.strictEqual(JSON.parse(view).status, 'connected');
    const onDisk = fs.readdirSync(dataDir, { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(dataDir, f), 'utf8')).join('');
    assert.ok(onDisk.includes('asha@x.test') && !onDisk.includes('access-old') && !onDisk.includes('refresh-1'));
  });
  await test('a token that is still good is used as it is', async () => {
    connect(3600 * 1000);
    refreshCalls = 0;
    assert.strictEqual(await manager.getToken(uid, 'gmail'), 'access-old');
    assert.strictEqual(refreshCalls, 0);
  });
  await test('an expiring token is refreshed once, even when two parts ask at the same time', async () => {
    connect(30 * 1000);
    answers = [[200, { access_token: 'access-new', expires_in: 3600 }]];
    refreshCalls = 0;
    const [a, b] = await Promise.all([manager.getToken(uid, 'gmail'), manager.getToken(uid, 'gmail')]);
    assert.deepStrictEqual([a, b, refreshCalls], ['access-new', 'access-new', 1]);
    const c = store.loadUser(dataDir, uid).connections.gmail;
    assert.strictEqual(store.decrypt(dataDir, c.refreshToken), 'refresh-1'); // Google kept the same refresh token
    assert.ok(c.tokenExpiresAt > Date.now() + 3000 * 1000);
  });
  await test('Google down or busy: a clear "try again" error, and Gmail stays connected', async () => {
    for (const status of [500, 503, 429]) {
      connect(30 * 1000);
      answers = [[status, { error: 'backendError' }]];
      await assert.rejects(manager.getToken(uid, 'gmail'), (e) => e.code === 'temporary' && /try again/i.test(e.message), String(status));
      assert.strictEqual(statusNow(), 'connected', String(status));
    }
  });
  await test('no network at all: also temporary, still connected', async () => {
    const off = new IntegrationManager({ dataDir, env: { ...env, GOOGLE_TOKEN_URL: 'http://127.0.0.1:9/token' } });
    connect(30 * 1000);
    await assert.rejects(off.getToken(uid, 'gmail'), (e) => e.code === 'temporary');
    assert.strictEqual(statusNow(), 'connected');
  });
  await test('a refused refresh token: "reconnect", and it stays that way until reconnected', async () => {
    connect(30 * 1000);
    answers = [[400, { error: 'invalid_grant' }]];
    await assert.rejects(manager.getToken(uid, 'gmail'), (e) => e.code === 'reauth');
    assert.strictEqual(statusNow(), 'reauth');
    refreshCalls = 0;
    await assert.rejects(manager.getToken(uid, 'gmail'), (e) => e.code === 'reauth');
    assert.strictEqual(refreshCalls, 0);
  });
  await test('not connected, or a token that cannot be read: a clear error', async () => {
    await assert.rejects(manager.getToken('user-nobody-01', 'gmail'), (e) => e.code === 'not_connected');
    connect(3600 * 1000, { accessToken: 'v1.broken.token.value' });
    await assert.rejects(manager.getToken(uid, 'gmail'), (e) => e.code === 'reauth');
  });

  google.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
