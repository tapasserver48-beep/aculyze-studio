/*
 * Aculyze Studio service worker (Phase: PWA).
 *
 * Deliberately conservative so the app is never stuck on stale code or data:
 *   - API calls (/api/*), WebSockets and non-GET requests are never cached —
 *     always go to the network.
 *   - Navigations (the HTML shell) are network-first, falling back to the
 *     cached shell only when offline.
 *   - Versioned static assets (css/js/img with ?v=) are cache-first; others
 *     are stale-while-revalidate.
 * Bump CACHE to force a refresh of the precached shell.
 */
const CACHE = 'aculyze-v45'; // v4: Lead Finder source integration and handoff actions
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

function isStatic(url) {
  return /\.(css|js|mjs|png|jpe?g|webp|svg|gif|ico|woff2?|ttf|mp4|webm)$/i.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // never cache writes
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;           // let cross-origin (CDN/API) pass through
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return; // live data only

  // Navigations: network-first, offline → cached shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => { caches.open(CACHE).then((c) => c.put('/index.html', res.clone())).catch(() => {}); return res; })
        .catch(() => caches.match(req).then((m) => m || caches.match('/index.html'))),
    );
    return;
  }

  if (!isStatic(url)) return; // everything else: default network

  // Versioned assets (?v=…) can be cached hard; others revalidate in the background.
  const versioned = url.search.includes('v=');
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone())).catch(() => {});
        return res;
      }).catch(() => cached);
      if (cached && versioned) return cached;          // cache-first for versioned
      return cached ? (network, cached) : network;     // stale-while-revalidate for the rest
    }),
  );
});
