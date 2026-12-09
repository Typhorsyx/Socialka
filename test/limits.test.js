'use strict';
// Запуск: node --test test/limits.test.js (настоящий сервер с малыми лимитами: 3 на IP, 5 всего)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 3800 + Math.floor(Math.random() * 90);
// IP клиента берётся из X-Forwarded-For, как за прокси Render
const connect = (ip) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { 'x-forwarded-for': ip } });
  ws.once('open', () => resolve({ ws }));
  ws.once('unexpected-response', (_req, res) => { resolve({ status: res.statusCode }); res.resume(); });
  ws.once('error', () => {});
});
const closeAndWait = async (ws) => {
  const closed = new Promise((resolve) => ws.once('close', resolve));
  ws.close();
  await closed;
  await new Promise((resolve) => setTimeout(resolve, 50));
};

test('connection limits', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), MAX_CONNECTIONS: '5', MAX_CONNECTIONS_PER_IP: '3' }
  });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));

  const a = [];
  for (let i = 0; i < 3; i += 1) { const r = await connect('10.0.0.1'); assert.ok(r.ws); a.push(r.ws); }
  assert.strictEqual((await connect('10.0.0.1')).status, 429);

  const b = [];
  for (let i = 0; i < 2; i += 1) { const r = await connect('10.0.0.2'); assert.ok(r.ws); b.push(r.ws); }
  assert.strictEqual((await connect('10.0.0.3')).status, 503);

  // закрытое соединение освобождает место и в общем счёте, и в счёте IP
  await closeAndWait(a.pop());
  const c = await connect('10.0.0.3');
  assert.ok(c.ws);
  assert.strictEqual((await connect('10.0.0.1')).status, 503);
  for (const ws of [...a, ...b, c.ws]) ws.close();
});
