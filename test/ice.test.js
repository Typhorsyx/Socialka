'use strict';
// Запуск: node --test test/ice.test.js
const test = require('node:test');
const assert = require('node:assert');
const { createIceProvider, DEFAULT_ICE_SERVERS } = require('../ice');

const turnReply = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }] };
const okFetch = (calls) => async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => turnReply }; };

test('without keys only STUN is returned and Cloudflare is not called', async () => {
  const calls = [];
  const ice = createIceProvider({ env: {}, fetchImpl: okFetch(calls) });
  const result = await ice.get();
  assert.deepStrictEqual(result.iceServers, DEFAULT_ICE_SERVERS);
  assert.strictEqual(result.relay, false);
  assert.strictEqual(calls.length, 0);
});

test('with keys it asks Cloudflare and returns TURN credentials', async () => {
  const calls = [];
  const ice = createIceProvider({ env: { TURN_KEY_ID: 'KEY', TURN_KEY_API_TOKEN: 'TOKEN' }, fetchImpl: okFetch(calls) });
  const result = await ice.get();
  assert.strictEqual(result.relay, true);
  assert.ok(result.iceServers.some((s) => s.username === 'u' && s.credential === 'c'));
  assert.strictEqual(calls[0].url, 'https://rtc.live.cloudflare.com/v1/turn/keys/KEY/credentials/generate-ice-servers');
  assert.strictEqual(calls[0].options.headers.Authorization, 'Bearer TOKEN');
  assert.strictEqual(JSON.parse(calls[0].options.body).ttl, 86400);
});

test('credentials are cached and refreshed after the cache time', async () => {
  const calls = [];
  let time = 0;
  const ice = createIceProvider({ env: { TURN_KEY_ID: 'K', TURN_KEY_API_TOKEN: 'T' }, fetchImpl: okFetch(calls), now: () => time, cacheMs: 1000 });
  await ice.get(); await ice.get();
  assert.strictEqual(calls.length, 1);
  time = 1500; await ice.get();
  assert.strictEqual(calls.length, 2);
});

test('parallel requests share one Cloudflare call', async () => {
  const calls = [];
  const ice = createIceProvider({ env: { TURN_KEY_ID: 'K', TURN_KEY_API_TOKEN: 'T' }, fetchImpl: okFetch(calls) });
  await Promise.all([ice.get(), ice.get(), ice.get()]);
  assert.strictEqual(calls.length, 1);
});

test('on Cloudflare error it falls back to STUN, then keeps old credentials', async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    let fail = true; let time = 0;
    const fetchImpl = async () => (fail ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, json: async () => turnReply });
    const ice = createIceProvider({ env: { TURN_KEY_ID: 'K', TURN_KEY_API_TOKEN: 'T' }, fetchImpl, now: () => time, cacheMs: 1000 });
    assert.deepStrictEqual((await ice.get()).iceServers, DEFAULT_ICE_SERVERS);
    fail = false; assert.strictEqual((await ice.get()).relay, true);
    fail = true; time = 5000;
    assert.strictEqual((await ice.get()).relay, true);
  } finally { console.warn = warn; }
});

test('Metered: asks metered.live with the api key and accepts a plain array', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { ok: true, json: async () => [{ urls: 'turn:global.relay.metered.ca:80', username: 'u', credential: 'c' }] }; };
  const ice = createIceProvider({ env: { METERED_APP_NAME: 'myapp.metered.live', METERED_API_KEY: 'KEY' }, fetchImpl });
  const result = await ice.get();
  assert.strictEqual(result.relay, true);
  assert.strictEqual(calls[0], 'https://myapp.metered.live/api/v1/turn/credentials?apiKey=KEY');
  assert.ok(result.iceServers.some((s) => s.username === 'u'));
});
