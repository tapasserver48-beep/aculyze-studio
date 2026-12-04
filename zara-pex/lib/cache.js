// Tiny in-memory TTL cache with size cap (LRU-ish by insertion order).
// Used to avoid repeating expensive work (web research, image generation) for
// identical inputs within a short window.
const store = new Map(); // key -> { value, exp }
const MAX = 300;

export function cacheGet(key) {
  const hit = store.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.exp) { store.delete(key); return undefined; }
  // refresh recency
  store.delete(key); store.set(key, hit);
  return hit.value;
}

export function cacheSet(key, value, ttlMs) {
  store.set(key, { value, exp: Date.now() + ttlMs });
  if (store.size > MAX) { const oldest = store.keys().next().value; store.delete(oldest); }
}

export const cacheKey = (...parts) => parts.map((p) => String(p).toLowerCase().replace(/\s+/g, ' ').trim()).join('|');
