// Minimal file-backed user store for Zara Pex (no external DB). Users live in
// data/users.json; a signing secret in data/secret. Good for a single Node
// instance; for multi-instance or ephemeral-disk hosting, mount a persistent
// disk or swap this for a database.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const DIR = process.env.ZPEX_DATA_DIR || path.join(process.cwd(), 'data');
const USERS = path.join(DIR, 'users.json');
const SECRET = path.join(DIR, 'secret');

function ensureDir() { try { fs.mkdirSync(DIR, { recursive: true }); } catch {} }

export function readUsers() {
  try { const d = JSON.parse(fs.readFileSync(USERS, 'utf8')); return Array.isArray(d.users) ? d.users : []; } catch { return []; }
}
function writeUsers(users) {
  ensureDir();
  const tmp = `${USERS}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ users }, null, 2));
  fs.renameSync(tmp, USERS);
}

const normEmail = (e) => String(e || '').trim().toLowerCase();
export function findByEmail(email) { const e = normEmail(email); return readUsers().find((u) => u.email === e) || null; }
export function findById(id) { return readUsers().find((u) => u.id === id) || null; }

/** Create a user. Throws { code } on validation / duplicate. */
export function createUser({ name, email, password }) {
  const e = normEmail(email);
  const nm = String(name || '').trim().slice(0, 80);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw Object.assign(new Error('Enter a valid email.'), { code: 'bad_email' });
  if (String(password || '').length < 8) throw Object.assign(new Error('Password must be at least 8 characters.'), { code: 'weak_password' });
  const users = readUsers();
  if (users.some((u) => u.email === e)) throw Object.assign(new Error('An account with this email already exists.'), { code: 'exists' });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  const user = { id: crypto.randomUUID(), name: nm || e.split('@')[0], email: e, salt, hash, createdAt: Date.now() };
  users.push(user);
  writeUsers(users);
  return user;
}

export function verifyPassword(user, password) {
  if (!user || !user.salt || !user.hash) return false;
  const h = crypto.scryptSync(String(password || ''), user.salt, 64).toString('hex');
  const a = Buffer.from(h, 'hex');
  const b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Public (safe) view of a user — never exposes salt/hash. */
export function publicUser(u) { return u ? { id: u.id, name: u.name, email: u.email, createdAt: u.createdAt } : null; }

/** Persistent signing secret (env wins; else generated once and stored). */
export function sessionSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  try { const s = fs.readFileSync(SECRET, 'utf8').trim(); if (s) return s; } catch {}
  ensureDir();
  const s = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(SECRET, s, { mode: 0o600 }); } catch {}
  return s;
}
