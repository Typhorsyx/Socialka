'use strict';
// Запуск: node --test test/screen.test.js (настоящий сервер: показ экрана, лимит, пересылка screen-watch)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 4000 + Math.floor(Math.random() * 90);
const open = () => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  ws.log = [];
  ws.on('message', (raw) => ws.log.push(JSON.parse(raw)));
  ws.once('open', () => resolve(ws));
  ws.once('error', reject);
});
const waitFor = async (ws, predicate, ms = 2000) => {
  const start = Date.now();
  for (;;) {
    const index = ws.log.findIndex(predicate);
    if (index >= 0) return ws.log.splice(index, 1)[0];
    if (Date.now() - start > ms) throw new Error(`timeout; got ${JSON.stringify(ws.log.map((m) => m.type))}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const send = (ws, message) => ws.send(JSON.stringify(message));

test('screen sharing signaling', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), MAX_SCREEN_SHARES: '2' } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));

  const sockets = [];
  const a = await open(); sockets.push(a);
  send(a, { type: 'create-room', maxParticipants: 4, defaultMode: 'voice' });
  const created = await waitFor(a, (m) => m.type === 'created');
  assert.deepStrictEqual(created.screens, []);
  assert.strictEqual(created.screenMax, 2);
  const people = [a];
  const ids = [created.peerId];
  for (let i = 0; i < 2; i += 1) {
    const ws = await open(); sockets.push(ws);
    send(ws, { type: 'join', roomCode: created.roomCode });
    const joined = await waitFor(ws, (m) => m.type === 'joined');
    people.push(ws); ids.push(joined.peerId);
  }
  const [x, y, z] = people;
  t.after(() => sockets.forEach((ws) => ws.close()));

  // not in a room: nothing happens; a stranger socket gets an error
  const stranger = await open(); sockets.push(stranger);
  send(stranger, { type: 'screen-start', audio: true });
  assert.strictEqual((await waitFor(stranger, (m) => m.type === 'error')).code, 'not-in-room');

  // everybody sees who shares
  send(x, { type: 'screen-start', audio: true });
  for (const ws of people) {
    const m = await waitFor(ws, (msg) => msg.type === 'screens' && msg.screens.length === 1);
    assert.strictEqual(m.screens[0].peerId, ids[0]);
    assert.strictEqual(m.screens[0].audio, true);
    assert.strictEqual(m.max, 2);
  }
  // the second share is fine, the third hits the limit and gets an error
  send(y, { type: 'screen-start', audio: false });
  for (const ws of people) await waitFor(ws, (msg) => msg.type === 'screens' && msg.screens.length === 2);
  send(z, { type: 'screen-start', audio: false });
  const limit = await waitFor(z, (m) => m.type === 'error');
  assert.strictEqual(limit.code, 'screen-limit');
  assert.strictEqual(limit.params.max, 2);

  // a viewer's wish reaches only a person who is really sharing
  send(z, { type: 'screen-watch', target: ids[0], watching: false });
  assert.deepStrictEqual(await waitFor(x, (m) => m.type === 'screen-watch'), { type: 'screen-watch', from: ids[2], watching: false });
  send(z, { type: 'screen-watch', target: ids[2], watching: false }); // not a sharer, ignored
  send(x, { type: 'screen-watch', target: ids[0], watching: false }); // oneself, ignored
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(!y.log.some((m) => m.type === 'screen-watch') && !z.log.some((m) => m.type === 'screen-watch'));

  // stopping frees a slot; a share ends when its owner leaves the room
  send(x, { type: 'screen-stop' });
  for (const ws of [y, z]) await waitFor(ws, (msg) => msg.type === 'screens' && msg.screens.length === 1);
  send(z, { type: 'screen-start', audio: true });
  await waitFor(y, (msg) => msg.type === 'screens' && msg.screens.length === 2);
  send(y, { type: 'leave' });
  await waitFor(z, (msg) => msg.type === 'screens' && msg.screens.length === 1 && msg.screens[0].peerId === ids[2]);
});
