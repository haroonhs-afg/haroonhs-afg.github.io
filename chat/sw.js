/* Service worker — caches the app shell so the Services page opens offline.
   Bump CACHE_VERSION on every deploy so phones pick up the new version. */
const CACHE_VERSION = 'haroon-app-v107';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './firebase-config.js',
  './app-backend.js',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never cache Firebase / Google API traffic — chat data must stay live.
  if (url.origin !== self.location.origin) return;

  // Page navigations: network first (fresh app), fall back to cached shell offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('./index.html'))
    );
    return;
  }
  // App code: network first so fixes reach phones immediately,
  // cached copy only as offline fallback.
  event.respondWith(
    fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req))
  );
});

/* v90: tapping a message/call notification opens/focuses the app.
   Push handler ready for a future push server (none yet — alerts fire
   from the open/background page, closed-app ringing needs native APK). */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) { if ('focus' in c) return c.focus(); }
      return self.clients.openWindow('./');
    })
  );
});
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(data.title || '𓆩♡𓆪 هارون 𓆩♡𓆪', {
    body: data.body || 'نوی پیغام',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    vibrate: [300, 150, 300],
    tag: data.tag || 'haroon-chat'
  }));
});
