'use strict';
// Запуск: node --test test/camera.test.js (настоящий сервер: камера в комнате, лимит, camera-watch, выключение хозяином)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 4100 + Math.floor(Math.random() * 90);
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
const quiet = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

test('camera signaling', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), MAX_CAMERAS: '2' } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));

  const sockets = [];
  const host = await open(); sockets.push(host);
  send(host, { type: 'create-room', maxParticipants: 4, defaultMode: 'voice' });
  const created = await waitFor(host, (m) => m.type === 'created');
  assert.deepStrictEqual(created.cameras, []);
  assert.strictEqual(created.cameraMax, 2);
  const people = [host];
  const ids = [created.peerId];
  for (let i = 0; i < 2; i += 1) {
    const ws = await open(); sockets.push(ws);
    send(ws, { type: 'join', roomCode: created.roomCode });
    const joined = await waitFor(ws, (m) => m.type === 'joined');
    people.push(ws); ids.push(joined.peerId);
  }
  const [x, y, z] = people;
  t.after(() => sockets.forEach((ws) => ws.close()));

  // outside a room nothing is possible
  const stranger = await open(); sockets.push(stranger);
  send(stranger, { type: 'camera-start' });
  assert.strictEqual((await waitFor(stranger, (m) => m.type === 'error')).code, 'not-in-room');

  // everybody sees who has a camera on; a repeated start changes nothing
  send(y, { type: 'camera-start' });
  for (const ws of people) {
    const m = await waitFor(ws, (msg) => msg.type === 'cameras' && msg.cameras.length === 1);
    assert.strictEqual(m.cameras[0].peerId, ids[1]);
    assert.strictEqual(m.max, 2);
  }
  send(y, { type: 'camera-start' });
  await quiet();
  assert.ok(!x.log.some((m) => m.type === 'cameras'));

  // the limit: the third camera is refused with an error and the current list
  send(z, { type: 'camera-start' });
  for (const ws of people) await waitFor(ws, (msg) => msg.type === 'cameras' && msg.cameras.length === 2);
  send(x, { type: 'camera-start' });
  const limit = await waitFor(x, (m) => m.type === 'error');
  assert.strictEqual(limit.code, 'camera-limit');
  assert.strictEqual(limit.params.max, 2);

  // a viewer's wish reaches only the owner of a camera that is really on
  send(x, { type: 'camera-watch', target: ids[1], watching: false });
  assert.deepStrictEqual(await waitFor(y, (m) => m.type === 'camera-watch'), { type: 'camera-watch', from: ids[0], watching: false });
  send(x, { type: 'camera-watch', target: ids[0], watching: false }); // oneself, ignored
  send(y, { type: 'camera-watch', target: ids[0], watching: false }); // camera is off, ignored
  send(y, { type: 'camera-watch', target: ids[2], watching: 'no' }); // not a boolean, ignored
  await quiet();
  assert.ok(!x.log.some((m) => m.type === 'camera-watch') && !z.log.some((m) => m.type === 'camera-watch'));

  // only the host can turn somebody else's camera off
  send(y, { type: 'camera-kick', target: ids[2] });
  assert.strictEqual((await waitFor(y, (m) => m.type === 'error')).code, 'not-host');
  send(x, { type: 'camera-kick', target: ids[2] });
  assert.deepStrictEqual(await waitFor(z, (m) => m.type === 'camera-stopped-by-host'), { type: 'camera-stopped-by-host' });
  for (const ws of people) await waitFor(ws, (msg) => msg.type === 'cameras' && msg.cameras.length === 1);

  // stopping frees a slot; a camera ends when its owner leaves the room
  send(y, { type: 'camera-stop' });
  for (const ws of people) await waitFor(ws, (msg) => msg.type === 'cameras' && msg.cameras.length === 0);
  send(z, { type: 'camera-start' });
  await waitFor(x, (msg) => msg.type === 'cameras' && msg.cameras.length === 1 && msg.cameras[0].peerId === ids[2]);
  send(z, { type: 'leave' });
  await waitFor(x, (msg) => msg.type === 'cameras' && msg.cameras.length === 0);

  // a newcomer gets the current list in the join message
  send(y, { type: 'camera-start' });
  await waitFor(x, (msg) => msg.type === 'cameras' && msg.cameras.length === 1);
  const late = await open(); sockets.push(late);
  send(late, { type: 'join', roomCode: created.roomCode });
  const joinedLate = await waitFor(late, (m) => m.type === 'joined');
  assert.deepStrictEqual(joinedLate.cameras.map((entry) => entry.peerId), [ids[1]]);
  assert.strictEqual(joinedLate.cameraMax, 2);
});
