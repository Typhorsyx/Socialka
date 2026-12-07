// Bumped for the Stage 8b music queue and Stage 9 chat.
const CACHE_VERSION = 'socialka-stage-10-wake-audio';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});
