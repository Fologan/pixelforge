// Modo sin conexión: guarda los archivos de la app y los sirve desde la caché cuando no
// hay red. Primero intenta la red para que una versión nueva se vea en cuanto se publica.
const CACHE = 'pixel-forge-v11';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'i18n.js', 'core.js', 'grid.js', 'worker.js', 'favicon.svg', 'landing/space.webp', 'landing/space-pixel.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(request)
    .then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(request, copy));
      }
      return response;
    })
    .catch(() => caches.match(request, { ignoreSearch: true })));
});
