// Service worker: ничего не кэширует из приложения (обновления приходят сразу после git push), только запоминает экран ожидания.
// Если сервер спит (Render отвечает 502/503/504) или нет сети, вместо страницы с ошибкой открывается /offline.html,
// который сам проверяет /health и перезагружает страницу, когда сервер проснулся.
const CACHE_NAME = 'socialka-offline-1';
const OFFLINE_FILES = ['/offline.html', '/offline.js'];
const SLEEPING_STATUSES = [502, 503, 504];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try { await (await caches.open(CACHE_NAME)).addAll(OFFLINE_FILES); } catch { /* без экрана ожидания приложение работает как раньше */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE_NAME) await caches.delete(key);
    await self.clients.claim();
  })());
});

async function offlinePage() {
  const cached = await caches.match('/offline.html');
  return cached || new Response('Server is not reachable. Try again in a minute.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).then((response) => (SLEEPING_STATUSES.includes(response.status) ? offlinePage() : response)).catch(offlinePage));
});
