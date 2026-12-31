// Offline shell: cache the app's own files; never cache API, AI or companion traffic.
const CACHE = 'ev-v4';
const SHELL = ['/', '/index.html', '/css/ev.css', '/manifest.webmanifest', '/assets/icon.svg',
  '/js/app.js', '/js/ui.js', '/js/panels.js', '/js/actions.js', '/js/brain.js', '/js/llm/registry.js', '/js/agents.js', '/js/voice.js', '/js/memory.js', '/js/settings.js',
  '/js/companion.js', '/js/research.js', '/js/calendar.js', '/js/vision.js', '/js/tools.js', '/js/analyze.js', '/js/reader.js', '/js/tutor.js',
  '/js/study.js', '/js/conceptnet.js', '/js/datalab.js', '/js/create.js', '/js/hologram.js',
  '/js/core/intents.js', '/js/core/mathx.js', '/js/core/bm25.js', '/js/core/ics.js', '/js/core/sites.js', '/js/core/lang.js', '/js/core/classifier.js',
  '/js/core/bkt.js', '/js/core/bandit.js', '/js/core/anomaly.js', '/js/core/summarize.js', '/js/core/conceptnets.js',
  '/js/nn/engine.js', '/js/nn/datasets.js', '/js/nn/spec.js', '/js/nn/worker.js', '/js/nn/studio.js',
  '/js/scheduler.js', '/js/privacy.js', '/js/power.js', '/js/verify.js', '/js/mastery-store.js', '/js/features.js', '/js/sync.js', '/js/core/wake.js',
  '/js/mastery/learner.js', '/js/mastery/radar.js', '/js/mastery/xgb.js', '/js/mastery/errordna.js', '/js/mastery/compiler.js', '/js/mastery/types.js',
  '/js/screens/radar.js', '/js/screens/arena.js', '/js/screens/vault.js', '/js/screens/city3d.js', '/js/ownmodel/gpt.js', '/js/ownmodel/worker.js'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (so updates arrive immediately), cache as the offline fallback.
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/bridge/') || u.pathname.startsWith('/models/')) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then((m) => m || caches.match('/index.html'))));
});
