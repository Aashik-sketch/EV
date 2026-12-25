// Offline shell: cache the app's own files; never cache API, AI or companion traffic.
const CACHE = 'jarvis-v1';
const SHELL = ['/', '/index.html', '/css/jarvis.css', '/manifest.webmanifest', '/assets/icon.svg',
  '/js/app.js', '/js/ui.js', '/js/panels.js', '/js/actions.js', '/js/brain.js', '/js/voice.js', '/js/memory.js', '/js/settings.js',
  '/js/companion.js', '/js/research.js', '/js/calendar.js', '/js/vision.js', '/js/tools.js',
  '/js/core/intents.js', '/js/core/mathx.js', '/js/core/bm25.js', '/js/core/ics.js', '/js/core/sites.js',
  '/js/nn/engine.js', '/js/nn/datasets.js', '/js/nn/spec.js', '/js/nn/worker.js', '/js/nn/studio.js'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (so updates arrive immediately), cache as the offline fallback.
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/bridge/')) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then((m) => m || caches.match('/index.html'))));
});
