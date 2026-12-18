/**
 * The Gmail account that sends the daily sales report (Phase 05.5).
 *
 * One connection for the whole Studio, apart from people's own Gmail connections.
 * It asks Google only for "send email" and the address; it cannot read the mailbox.
 * The long-lived Google key is stored encrypted and never leaves the server.
 */
const crypto = require('crypto');
const path = require('path');
const docstore = require('../db/docstore');
const { GoogleProvider } = require('../integrations/providers/google');
const { encrypt, decrypt, loadUser } = require('../integrations/store');
const { listUsers } = require('../auth/store');
const { isAdmin } = require('./service');

const SEND = 'https://www.googleapis.com/auth/gmail.send';
const PENDING_MS = 15 * 60 * 1000;
const DOC = (dataDir, name) => path.join(dataDir, 'sales-health', `${name}.json`);
const google = () => new GoogleProvider(process.env);
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');

/**
 * kind: reauth     someone has to connect the account again
 *       setup      something is off in the Google Cloud project
 *       retry      certainly not sent; trying again later makes sense
 *       refused    certainly not sent; trying again does not help
 *       unclear    Google may have accepted it, so it is never sent again
 */
const fail = (kind, message) => Object.assign(new Error(message), { kind });

/* ---------------- connection ---------------- */

const tokens = new Map(); // dataDir → { token, until }: the short-lived key, only in memory
const read = (dataDir) => docstore.readJson(dataDir, DOC(dataDir, 'report-gmail'), null);
const write = (dataDir, c) => docstore.writeJson(dataDir, DOC(dataDir, 'report-gmail'), c);

/** What the page may know: never the key. */
function connection(dataDir) {
  const c = read(dataDir);
  return { configured: google().configured, connected: !!c, account: c ? c.account : '', connectedAt: c ? c.connectedAt : null, problem: c ? c.problem || null : null };
}
const studioLink = (dataDir) => String(process.env.AUTH_REDIRECT_BASE || process.env.INTEGRATIONS_REDIRECT_BASE || process.env.RENDER_EXTERNAL_URL || (read(dataDir) || {}).link || 'http://localhost:3000').replace(/\/+$/, '');

function setProblem(dataDir, err) {
  const c = read(dataDir);
  if (!c) return;
  const problem = err && ['reauth', 'setup'].includes(err.kind) ? { kind: err.kind, message: err.message, at: Date.now() } : null;
  if (!problem && (err || !c.problem)) return;
  write(dataDir, { ...c, problem });
}

/** Starts connecting: returns Google's address for the admin's browser. */
function startConnect(dataDir, user, origin) {
  const g = google();
  const state = crypto.randomBytes(32).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const redirectUri = `${origin}/api/integrations/reportmail/callback`;
  docstore.writeJson(dataDir, DOC(dataDir, 'report-gmail-pending'), { state: hash(state), verifier: encrypt(dataDir, verifier), userId: String(user.id), redirectUri, origin, exp: Date.now() + PENDING_MS });
  const u = new URL(g.authUrl);
  // No include_granted_scopes: rights this account gave the Studio elsewhere (like reading email) must not come along.
  for (const [k, v] of Object.entries({
    client_id: g.clientId, redirect_uri: redirectUri, response_type: 'code', scope: `${SEND} email`, state,
    access_type: 'offline', prompt: 'consent select_account', code_challenge: hash(verifier), code_challenge_method: 'S256',
  })) u.searchParams.set(k, v);
  return u.toString();
}

/** Google sends the admin back here. Returns 'connected', 'denied', 'noscope', 'not_admin' or 'failed'. */
async function finishConnect(dataDir, user, query) {
  const file = DOC(dataDir, 'report-gmail-pending');
  const pending = docstore.readJson(dataDir, file, null);
  if (!user || !isAdmin(user)) return 'not_admin';
  if (!pending || pending.state !== hash(query.state || '') || pending.userId !== String(user.id)) return 'failed';
  docstore.remove(dataDir, file); // works once
  if (Date.now() > pending.exp) return 'failed';
  if (query.error) return query.error === 'access_denied' ? 'denied' : 'failed';
  const g = google();
  const t = await g.exchangeCode({ code: String(query.code || ''), redirectUri: pending.redirectUri, codeVerifier: decrypt(dataDir, pending.verifier) });
  if (!String(t.scope).split(/\s+/).includes(SEND)) return 'noscope'; // the box on Google's page was not ticked
  const account = String(await g.fetchAccount(t.accessToken)).toLowerCase();
  if (!t.refreshToken || !/^[^\s@<>"]+@[^\s@<>"]+$/.test(account)) return 'failed';
  write(dataDir, { account, refresh: encrypt(dataDir, t.refreshToken), connectedAt: Date.now(), connectedBy: String(user.id), link: pending.origin, problem: null });
  tokens.delete(dataDir);
  await docstore.flush();
  return 'connected';
}

/** Removes the key here, and at Google unless someone uses the same account elsewhere in the Studio. */
async function disconnect(dataDir) {
  const c = read(dataDir);
  if (!c) return;
  docstore.remove(dataDir, DOC(dataDir, 'report-gmail'));
  tokens.delete(dataDir);
  await docstore.flush();
  // Google ends every permission of the account at once, so a shared account must not be revoked.
  const shared = (await listUsers(dataDir)).some((u) => String(u.email || '').toLowerCase() === c.account
    || Object.values(loadUser(dataDir, u.id).connections).some((x) => x && String(x.account || '').toLowerCase() === c.account));
  if (!shared && !process.env.GOOGLE_TOKEN_URL) await google().revoke(decrypt(dataDir, c.refresh));
}

/* ---------------- sending ---------------- */

const NOT_REACHED = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

async function call(url, init, timeoutMs) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, text: text.slice(0, 2000), json };
}

async function accessToken(dataDir) {
  const c = read(dataDir);
  if (!c) throw fail('reauth', 'No Gmail account is connected.');
  const known = tokens.get(dataDir);
  if (known && known.until > Date.now()) return known.token;
  const key = decrypt(dataDir, c.refresh);
  if (!key) throw fail('reauth', 'The saved Gmail key cannot be read any more. Connect the account again.');
  const g = google();
  let r;
  try {
    r = await call(g.tokenUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: key, client_id: g.clientId, client_secret: g.clientSecret, grant_type: 'refresh_token' }).toString(),
    }, 15000);
  } catch { throw fail('retry', 'Google could not be reached.'); }
  if (!r.ok || !(r.json && r.json.access_token)) {
    if (r.json && r.json.error === 'invalid_grant') throw fail('reauth', 'Google ended the connection. Connect the Gmail account again.');
    if (r.status === 400 || r.status === 401) throw fail('setup', 'Google refused the Studio. Check the Google client ID and secret.');
    throw fail('retry', `Google is having trouble (HTTP ${r.status}).`);
  }
  const token = r.json.access_token;
  tokens.set(dataDir, { token, until: Date.now() + ((Number(r.json.expires_in) || 3600) - 120) * 1000 });
  return token;
}

function explainRefusal({ status, text }) {
  if (status === 401) return fail('reauth', 'Google no longer accepts the connection. Connect the Gmail account again.');
  if (/accessNotConfigured|SERVICE_DISABLED|has not been used in project/i.test(text)) return fail('setup', 'The Gmail API is switched off in the Google Cloud project.');
  if (status === 429 || /rateLimit|quotaExceeded|dailyLimit|RESOURCE_EXHAUSTED/i.test(text)) return fail('retry', 'Gmail is limiting how much can be sent right now.');
  if (status === 403) return fail('reauth', 'The connection may not send email. Connect the Gmail account again and allow sending.');
  if (status >= 500) return fail('unclear', `Gmail answered with an error (HTTP ${status}), so it is not known whether the email was sent.`);
  return fail('refused', `Gmail refused this email (HTTP ${status}).`);
}

const wrap76 = (buf) => Buffer.from(buf).toString('base64').replace(/.{76}/g, '$&\r\n');
/** RFC 2047, in pieces that stay under the 75 characters a header word may have. */
function headerText(s) {
  const clean = String(s).replace(/[\r\n]+/g, ' ');
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const parts = [];
  let part = '';
  for (const ch of clean) {
    if (Buffer.byteLength(part + ch) > 42) { parts.push(part); part = ''; }
    part += ch;
  }
  return parts.concat(part).map((p) => `=?UTF-8?B?${Buffer.from(p).toString('base64')}?=`).join('\r\n ');
}

/** The whole email: plain text, the page, and the Excel file when there is one. */
function buildMessage({ from, to, subject, text, html, attachment }) {
  const mixed = `mix-${crypto.randomBytes(12).toString('hex')}`;
  const alt = `alt-${crypto.randomBytes(12).toString('hex')}`;
  const part = (type, body, more = []) => [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', ...more, '', wrap76(body)];
  return [
    `From: Aculyze Studio <${from}>`, `To: <${to}>`, `Subject: ${headerText(subject)}`, 'MIME-Version: 1.0', 'Auto-Submitted: auto-generated',
    `Content-Type: multipart/mixed; boundary="${mixed}"`, '',
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, '',
    `--${alt}`, ...part('text/plain; charset=UTF-8', text),
    `--${alt}`, ...part('text/html; charset=UTF-8', html),
    `--${alt}--`,
    // The Excel file is optional: the morning plan email has none.
    ...(attachment ? [`--${mixed}`, ...part(`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="${attachment.name}"`, attachment.file, [`Content-Disposition: attachment; filename="${attachment.name}"`])] : []),
    `--${mixed}--`, '',
  ].join('\r\n');
}

/** One address only: a receiver never sees another, and nothing can be added to the headers. */
const ADDRESS = /^[^\s@<>(),;:"\\]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** Sends one email, or throws fail(kind, …). */
async function send(dataDir, { to, subject, text, html, attachment }) {
  if (!ADDRESS.test(to)) throw fail('refused', 'This is not a full email address.');
  const post = async () => {
    const token = await accessToken(dataDir);
    const c = read(dataDir);
    if (!c) throw fail('reauth', 'No Gmail account is connected.');
    const raw = Buffer.from(buildMessage({ from: c.account, to, subject, text, html, attachment })).toString('base64url');
    try {
      return await call(`${google().base('gmail')}/users/me/messages/send`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }) }, 45000);
    } catch (err) {
      if (NOT_REACHED.has(err.cause && err.cause.code)) throw fail('retry', 'Gmail could not be reached.');
      throw fail('unclear', 'The connection to Gmail broke while sending, so it is not known whether the email was sent.');
    }
  };
  const started = Date.now();
  try {
    let r = await post();
    if (r.status === 401) { tokens.delete(dataDir); r = await post(); } // the short-lived key had just ended
    if (!r.ok) throw explainRefusal(r);
    setProblem(dataDir, null);
    require('../reliability/events').record({ kind: 'email', name: 'sales report', ms: Date.now() - started, detail: { attachment: !!attachment } });
  } catch (err) {
    setProblem(dataDir, err);
    require('../reliability/events').record({ kind: 'email', name: 'sales report', ok: false, ms: Date.now() - started, error: err, detail: { reason: err.kind || '' } });
    throw err;
  }
}

module.exports = { connection, studioLink, startConnect, finishConnect, disconnect, send, buildMessage };
