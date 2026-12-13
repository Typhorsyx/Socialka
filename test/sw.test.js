'use strict';
// Запуск: node --test test/sw.test.js (service worker: экран ожидания только для навигации и только при 502/503/504 или обрыве сети)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(fetchImpl) {
  const listeners = {};
  const cache = new Map([['/offline.html', { page: true }]]);
  const self = { addEventListener: (type, fn) => { listeners[type] = fn; }, clients: { claim: async () => {} }, skipWaiting: async () => {} };
  const context = {
    self, fetch: fetchImpl, Response: class { constructor(body, init) { this.body = body; this.status = init?.status; } },
    caches: { match: async (url) => cache.get(url), open: async () => ({ addAll: async () => {} }), keys: async () => [], delete: async () => true }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8'), context);
  const run = async (request) => {
    let answer;
    let handled = false;
    listeners.fetch({ request, respondWith: (promise) => { handled = true; answer = promise; } });
    return handled ? await answer : 'passthrough';
  };
  return { run };
}

test('навигация: при 503 и при обрыве сети показывается экран ожидания, при 200 страница как есть', async () => {
  const nav = { mode: 'navigate', url: '/' };
  assert.deepStrictEqual(await load(async () => ({ status: 503 })).run(nav), { page: true });
  assert.deepStrictEqual(await load(async () => ({ status: 502 })).run(nav), { page: true });
  assert.deepStrictEqual(await load(async () => { throw new Error('offline'); }).run(nav), { page: true });
  const ok = { status: 200, body: 'app' };
  assert.strictEqual(await load(async () => ok).run(nav), ok);
  assert.strictEqual((await load(async () => ({ status: 404 })).run(nav)).status, 404);
});

test('остальные запросы (скрипты, api, WebSocket-рукопожатия) service worker не трогает', async () => {
  const sw = load(async () => { throw new Error('should not be called'); });
  assert.strictEqual(await sw.run({ mode: 'cors', url: '/api/ice' }), 'passthrough');
  assert.strictEqual(await sw.run({ mode: 'no-cors', url: '/app.js' }), 'passthrough');
});
