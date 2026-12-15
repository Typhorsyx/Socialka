'use strict';
// Запуск: node --test test/board.test.js
// Общая доска: слайды, штрихи в реальном времени, отмена, очистка, права и лимиты (настоящий сервер).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

function startServer(port) {
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port) } });
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (data) => String(data).includes('listening') && resolve(child));
    child.on('error', reject);
    setTimeout(() => reject(new Error('server did not start')), 8000);
  });
}

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const waiter = waiters.find((candidate) => candidate.match(message));
    if (waiter) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); } else inbox.push(message);
  });
  return {
    ws,
    opened: new Promise((resolve) => ws.on('open', resolve)),
    send: (message) => ws.send(JSON.stringify(message)),
    next: (type, filter = () => true) => new Promise((resolve, reject) => {
      const found = inbox.find((message) => message.type === type && filter(message));
      if (found) { inbox.splice(inbox.indexOf(found), 1); return resolve(found); }
      waiters.push({ match: (message) => message.type === type && filter(message), resolve });
      setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 4000);
    })
  };
}


test('whiteboard: sync, strokes, undo, clear, slides, permissions', async () => {
  const port = 4090 + Math.floor(Math.random() * 100);
  const server = await startServer(port);
  const sockets = [];
  try {
    const host = client(port); sockets.push(host); await host.opened;
    host.send({ type: 'create-room', name: 'Host', roomName: 'T', maxParticipants: 8, defaultMode: 'voice', clientId: 'c-host' });
    const created = await host.next('created');
    const bob = client(port); sockets.push(bob); await bob.opened;
    bob.send({ type: 'join', roomCode: created.roomCode, name: 'Bob', clientId: 'c-bob' });
    await bob.next('joined');

    host.send({ type: 'board-sync' });
    const state = await host.next('board-state');
    assert.equal(state.slides.length, 1);
    const first = state.slides[0].id;

    // a stroke reaches the other person, not the author; values are clamped and chunks are capped
    host.send({ type: 'board-stroke', slide: first, id: 's1', color: '#ff0000', width: 0.5, points: [[0.1, 0.2], [2, -1], ['x', 1], ...Array.from({ length: 200 }, () => [0.5, 0.5])] });
    // the first stroke after a quiet time announces itself once, only to the others
    assert.equal((await bob.next('board-activity')).name, 'Host');
    const chunk = await bob.next('board-stroke');
    assert.equal(chunk.stroke.color, '#ff0000');
    assert.equal(chunk.stroke.width, 0.04);
    assert.equal(chunk.points.length, 79); // first 80 sent points, one of them invalid
    assert.deepEqual(chunk.points[1], [1, 0]);
    // continuing the same stroke; someone else cannot extend it
    host.send({ type: 'board-stroke', slide: first, id: 's1', points: [[0.3, 0.3]] });
    assert.equal((await bob.next('board-stroke')).points.length, 1);
    assert.equal(await Promise.race([bob.next('board-activity').then(() => 'again'), new Promise((resolve) => setTimeout(() => resolve('quiet'), 300))]), 'quiet');
    bob.send({ type: 'board-stroke', slide: first, id: 's1', points: [[0.9, 0.9]] });
    bob.send({ type: 'board-stroke', slide: first, id: 's2', color: 'bad', points: [[0.4, 0.4]] });
    assert.equal((await host.next('board-stroke')).stroke.color, '#ffffff');

    // late joiner gets everything with sync
    bob.send({ type: 'board-sync' });
    const synced = await bob.next('board-state');
    assert.deepEqual(synced.slides[0].strokes.map((stroke) => stroke.id), ['s1', 's2']);
    assert.equal(synced.slides[0].strokes[0].points.length, 80);

    // undo removes only my last stroke
    bob.send({ type: 'board-undo', slide: first });
    assert.equal((await host.next('board-stroke-remove')).id, 's2');

    // slides: Bob adds one; Bob can clear his slide, not the first one (made by nobody = host only)
    bob.send({ type: 'board-slide-add' });
    const added = await host.next('board-slide');
    assert.equal(added.slide.strokes.length, 0);
    bob.send({ type: 'board-clear', slide: first });
    host.send({ type: 'board-slide-remove', slide: added.slide.id });
    assert.equal((await bob.next('board-slide-remove')).id, added.slide.id);
    host.send({ type: 'board-clear', slide: first });
    assert.equal((await bob.next('board-clear')).slide, first);
    // the last slide is never removed, only cleared
    host.send({ type: 'board-slide-remove', slide: first });
    assert.equal((await bob.next('board-clear')).slide, first);

    // slide limit
    for (let index = 0; index < 25; index += 1) host.send({ type: 'board-slide-add' });
    assert.equal((await host.next('error', (m) => m.code === 'board-full')).code, 'board-full');
  } finally {
    for (const socket of sockets) socket.ws.close();
    server.kill();
  }
});
