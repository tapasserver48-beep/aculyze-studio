// In-memory sliding-window rate limiter (per Node instance). Keyed by
// user id (or IP for anonymous). Returns whether the call is allowed and when
// to retry. For multi-instance deployments, back this with Redis instead.
const hits = new Map(); // key -> number[] (timestamps, ms)
let lastSweep = 0;

export function rateLimit(key, { limit = 30, windowMs = 60000 } = {}) {
  const now = Date.now();
  const since = now - windowMs;
  const arr = (hits.get(key) || []).filter((t) => t > since);
  if (arr.length >= limit) {
    const retryAfter = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
    hits.set(key, arr);
    return { ok: false, remaining: 0, retryAfter };
  }
  arr.push(now);
  hits.set(key, arr);

  // Occasional sweep so the Map doesn't grow unbounded.
  if (now - lastSweep > 60000) {
    lastSweep = now;
    for (const [k, v] of hits) { const f = v.filter((t) => t > now - windowMs); if (f.length) hits.set(k, f); else hits.delete(k); }
  }
  return { ok: true, remaining: limit - arr.length, retryAfter: 0 };
}

/** Client IP (best-effort, behind a proxy). */
export function clientIp(req) {
  const xf = req.headers.get('x-forwarded-for');
  if (xf) return xf.split(',')[0].trim();
  return req.headers.get('x-real-ip') || 'local';
}

/** Standard 429 response. */
export function tooMany(retryAfter) {
  return Response.json(
    { error: `You're going a bit fast — try again in ${retryAfter}s.` },
    { status: 429, headers: { 'Retry-After': String(retryAfter) } },
  );
}
