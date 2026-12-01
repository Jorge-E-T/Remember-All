/* Offline copy of Remember-All.
   When online, every file is fetched fresh from the website (so uploads to GitHub take effect at once);
   the saved copy is only used when there is no internet (or the network is very slow). */
const CACHE = 'remember-all-v24';
const SHELL = ['./', './index.html', './manifest.webmanifest', './css/styles.css', './js/orb.js', './js/sound.js', './js/sync.js', './js/voice.js', './js/joy.js', './js/gcal.js', './js/app.js', './firebase-config.js',
  './lib/firebase/firebase-app-compat.js', './lib/firebase/firebase-auth-compat.js', './lib/firebase/firebase-firestore-compat.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];
self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's own short-term cache, so the saved copy is the newest one
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => fetch(new Request(u, { cache: 'reload' })).then((r) => (r.ok ? c.put(u, r) : null)).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = e.request.mode === 'navigate' ? './index.html' : e.request;
    const net = fetch(e.request, { cache: 'no-cache' }).then((r) => { if (r && r.ok) cache.put(key, r.clone()); return r; });
    try {
      // very slow network: use the saved copy after 6 seconds (the fresh copy is still saved when it arrives)
      return await Promise.race([net, new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 6000))]);
    } catch (_) {
      const hit = (await cache.match(key, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? await cache.match('./') : null);
      return hit || net.catch(() => Response.error());
    }
  })());
});
