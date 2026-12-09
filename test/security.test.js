'use strict';
// Запуск: node --test test/security.test.js (поднимает настоящий сервер на свободном порту)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 3900 + Math.floor(Math.random() * 90);
const open = (urlPath = '') => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${urlPath}`);
  ws.once('open', () => resolve(ws));
  ws.once('error', reject);
});
const ask = (ws, message, types = ['created', 'joined', 'error']) => new Promise((resolve) => {
  const onMessage = (raw) => {
    const reply = JSON.parse(raw);
    if (!types.includes(reply.type)) return;
    ws.off('message', onMessage);
    resolve(reply);
  };
  ws.on('message', onMessage);
  ws.send(JSON.stringify(message));
});
const create = (password) => ({ type: 'create-room', maxParticipants: 4, defaultMode: 'voice', password });

test('server limits', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) } });
  let exited = false;
  child.once('exit', () => { exited = true; });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));

  const host = await open();

  // пароль короче 4 символов не принимается при создании
  const tooShort = await ask(host, create('abc'));
  assert.strictEqual(tooShort.type, 'error');
  assert.strictEqual(tooShort.code, 'invalid-input');
  const room = await ask(host, create('secret1'));
  assert.strictEqual(room.type, 'created');

  // и при смене в настройках комнаты (остаётся прежний пароль)
  const shortSet = await ask(host, { type: 'update-room-settings', passwordAction: 'set', password: 'abc' }, ['error', 'room-settings']);
  assert.strictEqual(shortSet.type, 'error');
  assert.strictEqual(shortSet.code, 'invalid-input');

  // каждая попытка с нового соединения: лимит на соединение это обходил, лимит на комнату нет
  const guess = async (password) => {
    const ws = await open();
    const reply = await ask(ws, { type: 'join', roomCode: room.roomCode, password });
    ws.close();
    return reply;
  };
  for (let i = 0; i < 20; i += 1) assert.strictEqual((await guess(`bad${i}`)).code, 'wrong-password');
  assert.strictEqual((await guess('secret1')).code, 'password-cooldown');

  // комната: больше 64 КБ закрывает только это соединение (код 1009)
  const big = await open();
  const bigClosed = new Promise((resolve) => big.once('close', resolve));
  big.send('x'.repeat(70 * 1024));
  assert.strictEqual(await bigClosed, 1009);

  // аккаунт: больше 8 КБ тоже (если аккаунты выключены, путь закрыт, ветка пропускается)
  const account = await open('/ws/account').catch(() => null);
  if (account) {
    const accountClosed = new Promise((resolve) => account.once('close', resolve));
    account.send('x'.repeat(10 * 1024));
    assert.strictEqual(await accountClosed, 1009);
  }

  assert.strictEqual(exited, false);
  assert.strictEqual((await ask(host, { type: 'ping' }, ['pong'])).type, 'pong');
});
