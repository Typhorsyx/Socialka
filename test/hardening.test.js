'use strict';
// Запуск: node --test test/hardening.test.js (настоящий сервер: лимит создания комнат, пароли через async scrypt, устойчивость к мусору)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 3900 + Math.floor(Math.random() * 90);
const open = (ip) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { 'x-forwarded-for': ip } });
  ws.inbox = [];
  ws.on('message', (raw) => ws.inbox.push(JSON.parse(raw)));
  ws.once('open', () => resolve(ws));
});
const waitFor = async (ws, predicate) => {
  for (let i = 0; i < 100; i += 1) {
    const found = ws.inbox.find(predicate);
    if (found) { ws.inbox.length = 0; return found; }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('timeout');
};
const create = { type: 'create-room', name: 'A', maxParticipants: 4, defaultMode: 'voice' };

test('hardening', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), ROOM_CREATE_PER_MIN: '3' } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));

  await t.test('room creation is limited per IP', async () => {
    const ws = await open('10.1.0.1');
    for (let i = 0; i < 3; i += 1) {
      ws.send(JSON.stringify(create));
      await waitFor(ws, (m) => m.type === 'created');
      ws.send(JSON.stringify({ type: 'leave' }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    ws.send(JSON.stringify(create));
    assert.strictEqual((await waitFor(ws, (m) => m.type === 'error')).code, 'rate-limit');
    const other = await open('10.1.0.2');
    other.send(JSON.stringify(create));
    await waitFor(other, (m) => m.type === 'created');
    ws.close(); other.close();
  });

  await t.test('password rooms: create, wrong, right, settings', async () => {
    const host = await open('10.2.0.1');
    host.send(JSON.stringify({ ...create, password: 'secret1' }));
    const created = await waitFor(host, (m) => m.type === 'created');
    assert.strictEqual(created.settings.hasPassword, true);
    const guest = await open('10.2.0.2');
    guest.send(JSON.stringify({ type: 'join', roomCode: created.roomCode, password: 'nope-nope' }));
    assert.strictEqual((await waitFor(guest, (m) => m.type === 'error')).code, 'wrong-password');
    guest.send(JSON.stringify({ type: 'join', roomCode: created.roomCode }));
    assert.strictEqual((await waitFor(guest, (m) => m.type === 'error')).code, 'password-required');
    guest.send(JSON.stringify({ type: 'join', roomCode: created.roomCode, password: 'secret1' }));
    assert.strictEqual((await waitFor(guest, (m) => m.type === 'joined')).roomCode, created.roomCode);
    host.send(JSON.stringify({ type: 'update-room-settings', passwordAction: 'set', password: 'newpass1' }));
    await waitFor(host, (m) => m.type === 'room-settings' && /password/i.test(m.summary));
    const late = await open('10.2.0.3');
    late.send(JSON.stringify({ type: 'join', roomCode: created.roomCode, password: 'secret1' }));
    assert.strictEqual((await waitFor(late, (m) => m.type === 'error')).code, 'wrong-password');
    late.send(JSON.stringify({ type: 'join', roomCode: created.roomCode, password: 'newpass1' }));
    await waitFor(late, (m) => m.type === 'joined');
    for (const ws of [host, guest, late]) ws.close();
  });

  await t.test('garbage messages do not kill the server', async () => {
    const ws = await open('10.3.0.1');
    ws.send(JSON.stringify({ type: 'create-room', name: 'A', maxParticipants: 4, defaultMode: 'voice', password: null }));
    await waitFor(ws, (m) => m.type === 'created' || m.type === 'error');
    for (const type of ['join', 'kick', 'music-cmd', 'music-add', 'chat', 'report', 'screen-watch', 'update-room-settings']) {
      for (const value of [null, [], {}, 1e999, 'x']) ws.send(JSON.stringify({ type, target: value, text: value, action: value, roomCode: value, trackId: value }));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    const probe = await open('10.3.0.2');
    probe.send(JSON.stringify({ type: 'ping' }));
    await waitFor(probe, (m) => m.type === 'pong');
    ws.close(); probe.close();
  });
});
