/**
 * Login and sessions. Runs twice: JSON files, then Postgres (pg-mem).
 *   - accounts: checks on name, email and password; no plain password is ever stored or sent
 *   - the signed session cookie: tampering, expiry, a deleted account
 *   - register, login, me and logout over HTTP
 *
 *   node test/auth.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const PG = process.env.AUTH_TEST_PG === '1';
delete process.env.DATABASE_URL;
delete process.env.AUTH_SESSION_KEY;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
process.env.ACULYZE_DATA_DIR = dataDir;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack}`); process.exitCode = 1; }
}
const realNow = Date.now;

(async () => {
  if (PG) {
    const { newDb } = require('pg-mem');
    const pgPath = require.resolve('pg');
    require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: newDb().adapters.createPg() };
    await require('../src/db/pg').init('postgres://test@localhost/test');
    await require('../src/db/docstore').init(dataDir);
  }
  console.log(`storage: ${PG ? 'Postgres (pg-mem)' : 'files'}`);
  const store = require('../src/auth/store');
  const session = require('../src/auth/session');
  const { createAuthRouter } = require('../src/auth/routes');

  console.log('accounts');
  let asha;
  await test('create: the password is stored only as a scrypt hash, and never sent back', async () => {
    asha = await store.createUser(dataDir, { name: '  Asha  ', email: ' Asha@X.Test ', password: 'Password123!' });
    assert.deepStrictEqual([asha.name, asha.email, asha.role, asha.pw.algo], ['Asha', 'asha@x.test', 'employee', 'scrypt']);
    assert.ok(!JSON.stringify(asha).includes('Password123!'));
    const pub = store.publicUser(asha);
    assert.ok(!('pw' in pub) && !JSON.stringify(pub).includes(asha.pw.hash));
    assert.ok(!JSON.stringify(await store.listUsers(dataDir)).includes(asha.pw.hash));
    if (!PG) assert.ok(!fs.readdirSync(dataDir, { recursive: true }).some((f) => /\.json$/.test(f) && fs.readFileSync(path.join(dataDir, f), 'utf8').includes('Password123!')));
  });
  await test('create: name, email and password are checked; the same email twice is refused in any case', async () => {
    const tries = [
      [{ name: '', email: 'a@x.test', password: 'Password123!' }, 422],
      [{ name: 'A', email: 'not-an-email', password: 'Password123!' }, 422],
      [{ name: 'A', email: 'b@x.test', password: 'short' }, 422],
      [{ name: 'A', email: 'c@x.test', password: 'x'.repeat(201) }, 422],
      [{ name: 'Other', email: 'ASHA@x.test', password: 'Password123!' }, 409],
    ];
    for (const [input, status] of tries) {
      await assert.rejects(store.createUser(dataDir, input), (e) => e.status === status, JSON.stringify(input));
    }
  });
  await test('login: right password only; the email is matched in any case; very long passwords refused', async () => {
    assert.strictEqual((await store.authenticate(dataDir, 'ASHA@x.test', 'Password123!')).id, asha.id);
    assert.strictEqual(await store.authenticate(dataDir, 'asha@x.test', 'password123!'), null);
    assert.strictEqual(await store.authenticate(dataDir, 'nobody@x.test', 'Password123!'), null);
    assert.strictEqual(await store.authenticate(dataDir, 'asha@x.test', 'x'.repeat(5000)), null);
  });

  console.log('session cookie');
  await test('a signed session names its account; any change to it is refused', async () => {
    const token = session.signSession(dataDir, asha.id);
    assert.strictEqual(session.verifySession(dataDir, token), asha.id);
    const [uid, exp, sig] = token.split('.');
    const flip = (s) => s.slice(0, -1) + (s.slice(-1) === 'A' ? 'B' : 'A');
    for (const bad of [`${uid}.${exp}.${flip(sig)}`, `${uid}.${Number(exp) + 1}.${sig}`, `someone-else-1.${exp}.${sig}`, `${uid}.${exp}`, '', 'a.b.c', null]) {
      assert.strictEqual(session.verifySession(dataDir, bad), null, String(bad));
    }
    assert.throws(() => session.signSession(dataDir, '../etc'));
  });
  await test('a session ends after 7 days', async () => {
    const token = session.signSession(dataDir, asha.id);
    try {
      Date.now = () => realNow() + session.SESSION_TTL_MS - 60000;
      assert.strictEqual(session.verifySession(dataDir, token), asha.id);
      Date.now = () => realNow() + session.SESSION_TTL_MS + 60000;
      assert.strictEqual(session.verifySession(dataDir, token), null);
    } finally { Date.now = realNow; }
  });

  console.log('over HTTP');
  const app = express();
  app.use(express.json());
  app.use(session.attachAuth(dataDir));
  app.use('/api/auth', createAuthRouter({ dataDir, allowPublicRegistration: true }));
  app.use('/api/auth-default', createAuthRouter({ dataDir }));
  app.get('/api/private', session.requireUser, (req, res) => res.json({ id: req.user.id }));
  const server = app.listen(0);
  const call = async (method, url, { cookie, body } = {}) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => ({})), setCookie: r.headers.get('set-cookie') || '' };
  };
  const cookieOf = (r) => (r.setCookie.match(/zara_session=[^;]*/) || [''])[0];

  let cookie;
  await test('public registration is disabled by default', async () => {
    const r = await call('POST', '/api/auth-default/register', { body: { name: 'Public', email: 'public@x.test', password: 'Password123!' } });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.body.code, 'registration_disabled');
  });
  await test('register signs the new person in with an httpOnly cookie', async () => {
    const r = await call('POST', '/api/auth/register', { body: { name: 'Ravi', email: 'ravi@x.test', password: 'Password123!' } });
    assert.strictEqual(r.status, 201);
    assert.match(r.setCookie, /HttpOnly/i);
    assert.match(r.setCookie, /SameSite=Lax/i);
    assert.ok(!('pw' in r.body.user));
    cookie = cookieOf(r);
    assert.strictEqual((await call('GET', '/api/auth/me', { cookie })).body.user.email, 'ravi@x.test');
    assert.strictEqual((await call('POST', '/api/auth/register', { body: { name: 'Ravi', email: 'RAVI@x.test', password: 'Password123!' } })).status, 409);
  });
  await test('login: one message for a wrong password and an unknown email', async () => {
    const wrong = await call('POST', '/api/auth/login', { body: { email: 'ravi@x.test', password: 'nope-nope-nope' } });
    const unknown = await call('POST', '/api/auth/login', { body: { email: 'ghost@x.test', password: 'nope-nope-nope' } });
    assert.deepStrictEqual([wrong.status, unknown.status, wrong.body.error], [401, 401, unknown.body.error]);
    assert.strictEqual(cookieOf(wrong), '');
    const ok = await call('POST', '/api/auth/login', { body: { email: 'Ravi@x.test', password: 'Password123!' } });
    assert.strictEqual(ok.status, 200);
    assert.ok(cookieOf(ok));
  });
  await test('signed out, a forged cookie or a deleted account: no access', async () => {
    assert.strictEqual((await call('GET', '/api/private')).status, 401);
    assert.strictEqual((await call('GET', '/api/private', { cookie: `${cookie}x` })).status, 401);
    assert.strictEqual((await call('GET', '/api/private', { cookie: `zara_session=${session.signSession(dataDir, 'not-an-account-1')}` })).status, 401);
    assert.strictEqual((await call('GET', '/api/private', { cookie })).status, 200);
    const ravi = await store.findByEmail(dataDir, 'ravi@x.test');
    await store.deleteUser(dataDir, ravi.id);
    assert.strictEqual((await call('GET', '/api/private', { cookie })).status, 401);
    assert.strictEqual((await call('GET', '/api/auth/me', { cookie })).body.user, null);
  });
  await test('logout clears the cookie', async () => {
    const r = await call('POST', '/api/auth/logout', { cookie });
    assert.strictEqual(r.status, 200);
    assert.match(r.setCookie, /zara_session=;/);
  });

  await test('an administrator can revoke all sessions for a user', async () => {
    const user = await store.createUser(dataDir, { name: 'Session User', email: 'session-user@x.test', password: 'Password123!' });
    const token = session.signSession(dataDir, user.id, user.sessionVersion);
    assert.strictEqual(session.verifySession(dataDir, token, user.sessionVersion), user.id);
    const version = await store.revokeUserSessions(dataDir, user.id);
    assert.strictEqual(version, 1);
    assert.strictEqual(session.verifySession(dataDir, token, version), null);
    const fresh = await store.findById(dataDir, user.id);
    const freshToken = session.signSession(dataDir, fresh.id, fresh.sessionVersion);
    assert.strictEqual(session.verifySession(dataDir, freshToken, fresh.sessionVersion), fresh.id);
    assert.strictEqual((await call('GET', '/api/private', { cookie: `zara_session=${freshToken}` })).status, 200);
  });

  await test('failed logins are throttled after repeated attempts', async () => {
    const email = 'throttle@x.test';
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/api/auth/login', { body: { email, password: 'wrong-password' } });
      assert.strictEqual(r.status, 401);
    }
    const blocked = await call('POST', '/api/auth/login', { body: { email, password: 'wrong-password' } });
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual(blocked.body.code, 'too_many_attempts');
  });

  server.close();
  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}`);
  if (!PG) {
    const r = require('child_process').spawnSync(process.execPath, [__filename], { env: { ...process.env, AUTH_TEST_PG: '1' }, stdio: 'inherit' });
    if (r.status) process.exitCode = 1;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
