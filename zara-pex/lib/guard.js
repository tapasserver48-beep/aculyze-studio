// One call to protect a feature route: require a signed-in user, then apply a
// per-user, per-bucket rate limit. Returns { user } to proceed, or { res } with
// a 401/429 Response to return immediately.
import { requireUser } from './auth';
import { rateLimit, tooMany } from './ratelimit';

export function gate(req, { bucket = 'api', limit = 30, windowMs = 60000 } = {}) {
  const { user, res } = requireUser(req);
  if (res) return { res };
  const rl = rateLimit(`u:${user.id}:${bucket}`, { limit, windowMs });
  if (!rl.ok) return { res: tooMany(rl.retryAfter) };
  return { user };
}
