'use strict';
// Запуск: node --test test/avatar-gate.test.js (загрузка аватарки: без токена тело не читается, ответ 401)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const http = require('node:http');

const PORT = 3900 + Math.floor(Math.random() * 90);
const STUB = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ private_key: 'x', client_email: 'x@x' }), FIREBASE_WEB_CONFIG: '{"apiKey":"a","projectId":"p","appId":"i"}' };

function put(headers, bodyBytes) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/account/avatar', method: 'PUT', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', (error) => (error.code === 'ECONNRESET' ? resolve(0) : reject(error)));
    req.end(Buffer.alloc(bodyBytes, 1));
  });
}

test('avatar upload checks the token before reading the body', async (t) => {
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'fake-firebase.js'), path.join(__dirname, '..', 'server.js')], { env: { ...process.env, ...STUB, PORT: String(PORT) } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));
  assert.strictEqual(await put({ 'content-type': 'image/gif', 'x-forwarded-for': '10.8.0.1' }, 2 * 1024 * 1024), 401);
  assert.strictEqual(await put({ 'content-type': 'image/gif', authorization: 'Bearer nope', 'x-forwarded-for': '10.8.0.1' }, 1024), 401);
  let last = 0;
  for (let i = 0; i < 32; i += 1) last = await put({ 'content-type': 'image/gif', 'x-forwarded-for': '10.8.0.2' }, 100);
  assert.strictEqual(last, 429);
});
