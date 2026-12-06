// Bumped for the Stage 8a music player and redesigned multilingual client.
const CACHE_VERSION = 'socialka-stage-8a-ui';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});
