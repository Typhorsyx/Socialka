'use strict';
// Запуск: node --test test/account-ws-guard.test.js (сокет аккаунта без auth закрывается по таймауту; флуд закрывается)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 3800 + Math.floor(Math.random() * 90);
const FIREBASE_STUB = { FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ private_key: 'x', client_email: 'x@x' }), FIREBASE_WEB_CONFIG: '{"apiKey":"a","projectId":"p","appId":"i"}' };

function closeCode(ws) { return new Promise((resolve) => ws.on('close', (code) => resolve(code))); }

test('account WS guard: auth timeout ', async (t) => {
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'fake-firebase.js'), path.join(__dirname, '..', 'server.js')], { env: { ...process.env, ...FIREBASE_STUB, PORT: String(PORT), ACCOUNT_AUTH_TIMEOUT_MS: '300' } });
  t.after(() => child.kill());
  let out = '';
  await new Promise((resolve) => child.stdout.on('data', (data) => { out += data; if (out.includes('listening')) resolve(); }));
  assert.ok(out.includes('[account] enabled'), out);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/account`);
  await new Promise((resolve) => ws.on('open', resolve));
  assert.strictEqual(await closeCode(ws), 4008);
});

test('account WS guard: authed socket stays open, flood is closed', async (t) => {
  const port = PORT + 100;
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'fake-firebase.js'), path.join(__dirname, '..', 'server.js')], { env: { ...process.env, ...FIREBASE_STUB, PORT: String(port), ACCOUNT_AUTH_TIMEOUT_MS: '400' } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));
  const ok = new WebSocket(`ws://127.0.0.1:${port}/ws/account`);
  await new Promise((resolve) => ok.on('open', resolve));
  ok.send(JSON.stringify({ type: 'auth', token: 'tok-b' }));
  await new Promise((resolve) => ok.on('message', (raw) => String(raw).includes('auth-ok') && resolve()));
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.strictEqual(ok.readyState, WebSocket.OPEN);
  ok.close();
  const flood = new WebSocket(`ws://127.0.0.1:${port}/ws/account`);
  await new Promise((resolve) => flood.on('open', resolve));
  const closed = closeCode(flood);
  for (let i = 0; i < 400; i += 1) flood.send('{"type":"visibility","visible":true}');
  assert.strictEqual(await closed, 1008);
});
