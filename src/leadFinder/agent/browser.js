/**
 * The Lead finder's own browser (plan: docs/plan-lead-engine.md, "Our own browsing agent", part 2).
 * Opens public web pages safely and politely:
 *   - http and https on the normal ports only; no local, private or cloud-metadata addresses.
 *     The address is checked at the moment of connecting (a custom DNS lookup), so a name that
 *     changes its address between check and use (DNS rebinding) is still refused. Every
 *     redirect is checked again.
 *   - follows robots.txt (our name, then "*"); one page a second per site; at most 1.5 MB a page
 *   - says who it is (User-Agent AculyzeStudio-LeadFinder)
 *   - spots "are you a robot?" pages (Cloudflare, SiteGround) and reports them as blocked
 *
 * createBrowser({ transport, wait, now }) → { get(url) }. `transport` and `wait` are swapped for
 * fakes in tests; the real transport is httpGet below.
 */
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const { UA } = require('../sources');

const MAX_BYTES = 1.5 * 1024 * 1024;
const TIMEOUT_MS = 12000;
const MAX_REDIRECTS = 4;
const PACE_MS = 1000;
const ROBOTS_MS = 24 * 3600000;

/** True for an address anyone on the internet can reach (not this machine, a LAN or a cloud's metadata). */
function isPublicIp(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return false;
    // An IPv4 address carried inside IPv6 (::ffff:a.b.c.d, or NAT64 64:ff9b::/96 used by some
    // networks): judge the IPv4 address inside.
    const dotted = s.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) return isPublicIp(dotted[1]);
    const hex = s.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) { const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16); return isPublicIp(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`); }
    if (/^::ffff:/.test(s) || /^64:ff9b:/.test(s)) return false;
    if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s) || /^2001:db8:/.test(s)) return false;
    return true;
  }
  return false;
}

const blocked = (msg) => Object.assign(new Error(msg), { code: 'EBLOCKED' });

/** Throws unless `url` is an http(s) address on a normal port with a public host. Returns the URL. */
function checkUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw blocked('not a web address'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw blocked('only web pages can be opened');
  if (u.username || u.password) throw blocked('addresses with a password are not opened');
  if (u.port && !['80', '443'].includes(u.port)) throw blocked('only the normal web ports are opened');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.') && !net.isIP(host)) throw blocked('not a public site');
  if (net.isIP(host) && !isPublicIp(host)) throw blocked('not a public address');
  return u;
}

/** dns.lookup that refuses any answer pointing inside (used by every real connection). */
function guardedLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) return cb(blocked('not a public address'));
    if (options && options.all) return cb(null, addrs);
    return cb(null, addrs[0].address, addrs[0].family);
  });
}

/** One real GET, no redirects followed: { status, headers, body, truncated }. */
function httpGet(url, { timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  const u = checkUrl(url);
  const mod = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(u, {
      method: 'GET',
      lookup: guardedLookup,
      timeout: timeoutMs,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1', 'Accept-Language': 'en-IN,en;q=0.8' },
    }, (res) => {
      const chunks = [];
      let size = 0, truncated = false;
      res.on('data', (c) => {
        if (truncated) return;
        size += c.length;
        if (size > maxBytes) { truncated = true; chunks.push(c.subarray(0, c.length - (size - maxBytes))); res.destroy(); return; }
        chunks.push(c);
      });
      const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), truncated });
      res.on('end', done);
      res.on('close', () => { if (truncated) done(); });
      res.on('error', (e) => (truncated ? done() : reject(e)));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end();
  });
}

/** robots.txt rules for us: the group naming us, else "*". Returns [{ allow, path }]. */
function parseRobots(text) {
  const groups = [];
  let cur = null, lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!cur) continue;
      if (key === 'disallow' && val) cur.rules.push({ allow: false, path: val });
      if (key === 'allow' && val) cur.rules.push({ allow: true, path: val });
    }
  }
  const ours = groups.find((g) => g.agents.some((a) => a !== '*' && 'aculyzestudio-leadfinder'.startsWith(a.replace(/\/.*/, ''))));
  const any = groups.find((g) => g.agents.includes('*'));
  return (ours || any || { rules: [] }).rules;
}

/** Longest matching rule wins; `*` and `$` are understood. */
function robotsAllows(rules, pathAndQuery) {
  let best = null;
  for (const r of rules) {
    const re = new RegExp('^' + r.path.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$|\$$/, '$'));
    if (re.test(pathAndQuery) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

const CHALLENGE = /(just a moment\.\.\.|attention required! \| cloudflare|cf-browser-verification|challenge-platform|sgcaptcha|ddos protection by|are you a robot|verify you are human)/i;
const looksLikeChallenge = (status, body) => CHALLENGE.test(String(body || '').slice(0, 20000)) && (status === 403 || status === 503 || status === 429 || status === 200 && String(body).length < 30000);

function createBrowser({ transport = httpGet, wait = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  const robots = new Map();   // origin → { rules, at }
  const lastHit = new Map();  // host → time of the last request

  async function pace(host) {
    const t = lastHit.get(host) || 0;
    const gap = t + PACE_MS - now();
    lastHit.set(host, Math.max(now(), t + PACE_MS));
    if (gap > 0) await wait(gap);
  }

  async function rulesFor(u) {
    const hit = robots.get(u.origin);
    if (hit && now() - hit.at < ROBOTS_MS) return hit.rules;
    let rules = [];
    try {
      await pace(u.host);
      const r = await transport(`${u.origin}/robots.txt`, { maxBytes: 256 * 1024 });
      if (r.status === 401 || r.status === 403) rules = [{ allow: false, path: '/' }];
      else if (r.status >= 200 && r.status < 300) rules = parseRobots(r.body);
    } catch { /* no robots.txt answer: allowed */ }
    robots.set(u.origin, { rules, at: now() });
    return rules;
  }

  /**
   * Opens a page. Returns { ok, url, status, html } or { ok:false, reason } where reason is
   * 'blocked' (a robot check), 'robots' (the site asks us not to), 'unsafe', 'not_html',
   * 'error' or 'http_<status>'.
   */
  async function get(url) {
    let u;
    try { u = checkUrl(url); } catch { return { ok: false, reason: 'unsafe', url }; }
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!robotsAllows(await rulesFor(u), u.pathname + u.search)) return { ok: false, reason: 'robots', url: u.href };
      await pace(u.host);
      let r;
      try { r = await transport(u.href, {}); } catch (err) { return { ok: false, reason: err.code === 'EBLOCKED' ? 'unsafe' : 'error', url: u.href }; }
      if (r.status >= 300 && r.status < 400 && r.headers && r.headers.location) {
        try { u = checkUrl(new URL(r.headers.location, u).href); } catch { return { ok: false, reason: 'unsafe', url: u.href }; }
        continue;
      }
      if (looksLikeChallenge(r.status, r.body)) return { ok: false, reason: 'blocked', url: u.href };
      if (r.status < 200 || r.status >= 300) return { ok: false, reason: `http_${r.status}`, url: u.href };
      const type = String((r.headers && r.headers['content-type']) || 'text/html');
      if (!/html|text\/plain|xml/i.test(type)) return { ok: false, reason: 'not_html', url: u.href };
      return { ok: true, url: u.href, status: r.status, html: String(r.body || '') };
    }
    return { ok: false, reason: 'error', url: u.href };
  }

  return { get };
}

module.exports = { createBrowser, httpGet, isPublicIp, checkUrl, guardedLookup, parseRobots, robotsAllows, looksLikeChallenge };
