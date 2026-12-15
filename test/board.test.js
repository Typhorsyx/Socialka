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


test('whiteboard objects: add, clamp, move, permissions, remove, clear', async () => {
  const port = 4200 + Math.floor(Math.random() * 100);
  const server = await startServer(port);
  const sockets = [];
  try {
    const host = client(port); sockets.push(host); await host.opened;
    host.send({ type: 'create-room', name: 'Host', roomName: 'T', maxParticipants: 8, defaultMode: 'voice', clientId: 'c-host' });
    const created = await host.next('created');
    const bob = client(port); sockets.push(bob); await bob.opened;
    bob.send({ type: 'join', roomCode: created.roomCode, name: 'Bob', clientId: 'c-bob' });
    await bob.next('joined');
    bob.send({ type: 'board-sync' });
    const slideId = (await bob.next('board-state')).slides[0].id;

    // Bob adds a shape: values are clamped, the owner is set by the server, the author does not get an echo
    bob.send({ type: 'board-object-add', slide: slideId, object: { id: 'o1', kind: 'rect', cx: 3, cy: -1, w: 9, h: 0, color: 'red', owner: 'someone-else' } });
    const added = await host.next('board-object');
    assert.equal(added.object.kind, 'rect');
    assert.equal(added.object.cx, 1);
    assert.equal(added.object.cy, 0);
    assert.equal(added.object.w, 1);
    assert.equal(added.object.h, 0.03);
    assert.equal(added.object.color, '#ffffff');
    assert.notEqual(added.object.owner, 'someone-else');
    assert.equal((await host.next('board-activity')).name, 'Bob');

    // bad objects are ignored, text and stickers are cleaned
    bob.send({ type: 'board-object-add', slide: slideId, object: { id: 'bad1', kind: 'triangle', cx: 0.5, cy: 0.5 } });
    bob.send({ type: 'board-object-add', slide: slideId, object: { id: 'bad2', kind: 'text', cx: 0.5, cy: 0.5, text: '   ' } });
    bob.send({ type: 'board-object-add', slide: slideId, object: { id: 'o2', kind: 'text', cx: 0.5, cy: 0.5, text: `  hi\n${'x'.repeat(200)}`, size: 5, color: '#FF0000' } });
    const text = await host.next('board-object');
    assert.equal(text.object.id, 'o2');
    assert.equal(text.object.text.length, 80);
    assert.equal(text.object.size, 0.25);
    assert.equal(text.object.color, '#ff0000');
    bob.send({ type: 'board-object-add', slide: slideId, object: { id: 'o3', kind: 'sticker', cx: 0.2, cy: 0.2, emoji: '🎉' } });
    assert.equal((await host.next('board-object')).object.emoji, '🎉');

    // move: only the fields in the patch change; the host may move anything; kind and owner cannot be changed
    bob.send({ type: 'board-object-update', slide: slideId, id: 'o1', patch: { cx: 0.4, kind: 'text', owner: 'x' } });
    const moved = await host.next('board-object', (m) => m.object.id === 'o1');
    assert.equal(moved.object.cx, 0.4);
    assert.equal(moved.object.kind, 'rect');
    host.send({ type: 'board-object-update', slide: slideId, id: 'o1', patch: { cy: 0.7 } });
    assert.equal((await bob.next('board-object')).object.cy, 0.7);

    // a late joiner sees the objects with the slide
    host.send({ type: 'board-sync' });
    assert.deepEqual((await host.next('board-state')).slides[0].objects.map((item) => item.id), ['o1', 'o2', 'o3']);

    // somebody else's object cannot be changed or removed by a non-owner who is not the host
    const carl = client(port); sockets.push(carl); await carl.opened;
    carl.send({ type: 'join', roomCode: created.roomCode, name: 'Carl', clientId: 'c-carl' });
    await carl.next('joined');
    carl.send({ type: 'board-object-update', slide: slideId, id: 'o1', patch: { cx: 0.9 } });
    carl.send({ type: 'board-object-remove', slide: slideId, id: 'o1' });
    host.send({ type: 'board-sync' });
    const unchanged = (await host.next('board-state')).slides[0].objects.find((item) => item.id === 'o1');
    assert.equal(unchanged.cx, 0.4);

    // the owner removes; everyone gets it. Clear wipes the remaining objects.
    bob.send({ type: 'board-object-remove', slide: slideId, id: 'o1' });
    assert.equal((await host.next('board-object-remove')).id, 'o1');
    host.send({ type: 'board-clear', slide: slideId });
    await bob.next('board-clear');
    host.send({ type: 'board-sync' });
    assert.equal((await host.next('board-state')).slides[0].objects.length, 0);

    // limit per slide
    for (let index = 0; index < 70; index += 1) host.send({ type: 'board-object-add', slide: slideId, object: { id: `m${index}`, kind: 'sticker', cx: 0.5, cy: 0.5, emoji: '⭐' } });
    assert.equal((await host.next('error', (m) => m.code === 'board-full')).code, 'board-full');
  } finally {
    for (const socket of sockets) socket.ws.close();
    server.kill();
  }
});

test('whiteboard presentation: only the host, follows slides, ends with the host', async () => {
  const port = 4300 + Math.floor(Math.random() * 100);
  const server = await startServer(port);
  const sockets = [];
  try {
    const host = client(port); sockets.push(host); await host.opened;
    host.send({ type: 'create-room', name: 'Host', roomName: 'T', maxParticipants: 8, defaultMode: 'voice', clientId: 'c-host' });
    const created = await host.next('created');
    const bob = client(port); sockets.push(bob); await bob.opened;
    bob.send({ type: 'join', roomCode: created.roomCode, name: 'Bob', clientId: 'c-bob' });
    assert.equal((await bob.next('joined')).boardPresent, null);
    host.send({ type: 'board-sync' });
    const first = (await host.next('board-state')).slides[0].id;

    // a guest cannot start it
    bob.send({ type: 'board-present', on: true, slide: first });
    host.send({ type: 'board-present', on: true, slide: 'nope' });
    host.send({ type: 'board-present', on: true, slide: first });
    const started = await bob.next('board-present');
    assert.equal(started.slide, first);

    // a person who joins later is told what is on show, and the state of the board says it too
    const carl = client(port); sockets.push(carl); await carl.opened;
    carl.send({ type: 'join', roomCode: created.roomCode, name: 'Carl', clientId: 'c-carl' });
    assert.equal((await carl.next('joined')).boardPresent, first);
    carl.send({ type: 'board-sync' });
    assert.equal((await carl.next('board-state')).present, first);

    // the host moves to another slide; removing the slide on show moves the presentation to the neighbour
    host.send({ type: 'board-slide-add' });
    const second = (await bob.next('board-slide')).slide.id;
    host.send({ type: 'board-present', on: true, slide: second });
    assert.equal((await bob.next('board-present', (m) => m.slide === second)).slide, second);
    host.send({ type: 'board-slide-remove', slide: second });
    assert.equal((await bob.next('board-present', (m) => m.slide === first)).slide, first);

    // stopping, then the presentation ends when the host leaves
    host.send({ type: 'board-present', on: false });
    assert.equal((await bob.next('board-present')).slide, null);
    host.send({ type: 'board-present', on: true, slide: first });
    await bob.next('board-present', (m) => m.slide === first);
    host.ws.close();
    assert.equal((await bob.next('board-present', (m) => m.slide === null)).slide, null);
  } finally {
    for (const socket of sockets) socket.ws.close();
    server.kill();
  }
});
