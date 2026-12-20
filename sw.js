// Offline cache for the dashboard SHELL only (static files of this site).
// Owner data is NEVER cached here: API paths and every non-shell same-origin request go straight to the network.
// Cross-origin requests (the Worker on workers.dev) are not cached either.
const CACHE = 'mw-dashboard-v4';
const SHELL = ['./', './index.html', './manifest.json', './icon.svg', './backup.js'];
// Paths of the Worker API. Denied even if the page is served from the Worker host (same origin).
const API_PATH = /(^|\/)(likes|profile|models|comments|sync|sync-comments|me|auth)(\/|$)/;

const isShell = (pathname) => pathname.endsWith('/') || pathname.endsWith('/index.html')
  || pathname.endsWith('/manifest.json') || pathname.endsWith('/icon.svg') || pathname.endsWith('/backup.js');

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('mw-dashboard-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // cross-origin: network only
  if (API_PATH.test(url.pathname)) return;                  // owner data: network only, never stored

  if (req.mode === 'navigate' || url.pathname.endsWith('/index.html') || url.pathname.endsWith('/')) {
    // Network first so updates are never hidden; the shell page is the offline fallback.
    event.respondWith(
      fetch(req).then(res => {
        if (res.ok) caches.open(CACHE).then(c => c.put(req, res.clone()));
        return res;
      }).catch(() => caches.match(req).then(c => c || caches.match('./index.html')))
    );
    return;
  }

  if (isShell(url.pathname)) {
    // Static shell files: cache first.
    event.respondWith(
      caches.match(req).then(cached => cached || fetch(req).then(res => {
        if (res.ok) caches.open(CACHE).then(c => c.put(req, res.clone()));
        return res;
      }))
    );
  }
  // Anything else same-origin: network only (not stored).
});
