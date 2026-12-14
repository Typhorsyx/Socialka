'use strict';
// Запуск: node --test test/ice-access.test.js (настоящий сервер: Origin и лимит у /api/ice)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const http = require('node:http');

const PORT = 3700 + Math.floor(Math.random() * 90);
const get = (headers) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: '/api/ice', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
});

test('/api/ice checks Origin and limits requests', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));
  const host = `127.0.0.1:${PORT}`;
  assert.strictEqual(await get({ 'x-forwarded-for': '10.9.0.1' }), 200);
  assert.strictEqual(await get({ 'x-forwarded-for': '10.9.0.1', origin: `http://${host}` }), 200);
  assert.strictEqual(await get({ 'x-forwarded-for': '10.9.0.1', origin: 'https://evil.example' }), 403);
  assert.strictEqual(await get({ 'x-forwarded-for': '10.9.0.1', 'sec-fetch-site': 'cross-site' }), 403);
  let last = 200;
  for (let i = 0; i < 62; i += 1) last = await get({ 'x-forwarded-for': '10.9.0.2' });
  assert.strictEqual(last, 429);
  assert.strictEqual(await get({ 'x-forwarded-for': '10.9.0.3' }), 200);
});
