/* PlanAhead service worker — two jobs:
   1. Push notifications (unchanged from before).
   2. Make the app installable + usable with flaky conference wifi: cache the
      app shell and the CDN libraries (QR code, OCR) the first time they load,
      so later visits (and the OCR/QR features) work from cache if offline. */

const CACHE_NAME = 'planahead-shell-v3';
const SHELL_FILES = [
  '/', '/index.html', '/voice-reader.js', '/manifest.json',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isApi = url.pathname.startsWith('/auth/') || url.pathname.startsWith('/users/') ||
    url.pathname.startsWith('/inbox/') || url.pathname.startsWith('/slots/') || url.pathname.startsWith('/contacts');
  if (isApi) return; // never cache live data — network only

  const isCdnLib = url.hostname.includes('cdn.jsdelivr.net') || url.hostname.includes('unpkg.com') || url.hostname.includes('cdnjs.cloudflare.com');
  if (isCdnLib) {
    // CDN libraries (Tesseract OCR, QR code) rarely change for a pinned version — cache-first so OCR/QR still work offline once loaded.
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        return res;
      }).catch(() => cached))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    // App shell: try the network first (so you get updates), fall back to cache if offline.
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        return res;
      }).catch(() => caches.match(req).then((cached) => cached || caches.match('/index.html')))
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'PlanAhead', body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'PlanAhead';
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png'
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window' }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow('/');
    })
  );
});
