/* Offline cache for Remember-All. Bump CACHE whenever any file changes. */
const CACHE = 'remember-all-v12';
const SHELL = ['./', './index.html', './manifest.webmanifest', './css/styles.css', './js/orb.js', './js/sync.js', './js/voice.js', './js/joy.js', './js/gcal.js', './js/app.js', './firebase-config.js',
  './lib/firebase/firebase-app-compat.js', './lib/firebase/firebase-auth-compat.js', './lib/firebase/firebase-firestore-compat.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // the Firebase settings are always fetched fresh when online, so editing them on GitHub takes effect at once
  if (new URL(e.request.url).pathname.endsWith('/firebase-config.js')) {
    e.respondWith(fetch(e.request, { cache: 'no-store' }).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('./firebase-config.js', copy)); } return res; })
      .catch(() => caches.match('./firebase-config.js', { ignoreSearch: true })));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match('./index.html'))));
});
