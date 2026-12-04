// Stateless signed session for Zara Pex. A signed cookie keeps the user logged
// in for 90 days across refreshes and restarts; the session only ends when the
// user explicitly logs out (which clears the cookie). No server-side session
// table to lose.
import crypto from 'crypto';
import { sessionSecret, findById, publicUser } from './store';

export const COOKIE = 'zpex_session';
const MAX_AGE = 90 * 24 * 60 * 60; // 90 days (seconds)

const b64url = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();
const hmac = (data) => crypto.createHmac('sha256', sessionSecret()).update(data).digest('hex');

export function signToken(userId) {
  const payload = `${userId}.${Date.now()}`;
  return `${b64url(payload)}.${hmac(payload)}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let payload;
  try { payload = unb64url(payloadB64); } catch { return null; }
  const expected = hmac(payload);
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const [userId, issued] = payload.split('.');
  if (!userId || Date.now() - Number(issued || 0) > MAX_AGE * 1000) return null;
  return { userId };
}

export function sessionCookie(token) {
  const secure = process.env.NODE_ENV === 'production' ? ' Secure;' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax;${secure} Max-Age=${MAX_AGE}`;
}
export function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function cookieFromReq(req) {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}

/** Current user id from the request cookie, or null. */
export function getUserId(req) {
  const t = verifyToken(cookieFromReq(req));
  return t ? t.userId : null;
}

/** Current user (public view) from the request, or null. */
export function getUser(req) {
  const id = getUserId(req);
  return id ? publicUser(findById(id)) : null;
}

/** Guard: returns { user } or a 401 Response. */
export function requireUser(req) {
  const user = getUser(req);
  if (!user) return { user: null, res: Response.json({ error: 'Please sign in.' }, { status: 401 }) };
  return { user, res: null };
}
