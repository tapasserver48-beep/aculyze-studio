// Device-only model: the server stores nothing and has no accounts. This guard
// only protects the API from abuse with an in-memory, per-IP, per-feature rate
// limit (ephemeral RAM — nothing persisted). The real per-user daily token
// budget is tracked on the device (see the client).
import { rateLimit, clientIp, tooMany } from './ratelimit';

export function gate(req, { bucket = 'api', limit = 30, windowMs = 60000 } = {}) {
  const rl = rateLimit(`${clientIp(req)}:${bucket}`, { limit, windowMs });
  if (!rl.ok) return { res: tooMany(rl.retryAfter) };
  return {};
}
