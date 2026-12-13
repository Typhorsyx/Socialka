'use strict';
// Аватарки в комнате: сервер проверяет токен (identify), рассылает номер версии фото, отдаёт картинку по коду комнаты и peerId.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

function startServer(port) {
  const env = {
    ...process.env, PORT: String(port),
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ private_key: 'k', client_email: 'e@x.com' }),
    FIREBASE_WEB_CONFIG: JSON.stringify({ apiKey: 'k', projectId: 'p', appId: 'a' })
  };
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'fake-firebase.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env });
  return new Promise((resolve, reject) => {
    let log = '';
    child.stdout.on('data', (data) => { log += data; if (log.includes('listening')) resolve(child); });
    child.stderr.on('data', (data) => { log += data; });
    child.on('error', reject);
    setTimeout(() => reject(new Error(`server did not start: ${log}`)), 8000);
  });
}

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const waiter = waiters.find((item) => item.match(message));
    if (waiter) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); } else inbox.push(message);
  });
  return {
    ws, opened: new Promise((resolve) => ws.on('open', resolve)),
    send: (message) => ws.send(JSON.stringify(message)),
    next: (type, filter = () => true) => new Promise((resolve, reject) => {
      const found = inbox.find((message) => message.type === type && filter(message));
      if (found) { inbox.splice(inbox.indexOf(found), 1); return resolve(found); }
      waiters.push({ match: (message) => message.type === type && filter(message), resolve });
      setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 4000);
    }),
    quiet: (type, ms = 400) => new Promise((resolve, reject) => {
      if (inbox.some((message) => message.type === type)) return reject(new Error(`unexpected ${type}`));
      const waiter = { match: (message) => message.type === type, resolve: () => reject(new Error(`unexpected ${type}`)) };
      waiters.push(waiter);
      setTimeout(() => { waiters.splice(waiters.indexOf(waiter), 1); resolve(); }, ms);
    })
  };
}

test('аватарки в комнате: identify, рассылка, адрес по peerId, защита от подделки', async () => {
  const port = 38100 + Math.floor(Math.random() * 500);
  const server = await startServer(port);
  const sockets = [];
  try {
    const open = async () => { const c = client(port); sockets.push(c.ws); await c.opened; return c; };
    const a = await open();
    const b = await open();
    a.send({ type: 'create-room', name: 'Alice', roomName: 'T', maxParticipants: 4, defaultMode: 'voice', clientId: 'ca' });
    const created = await a.next('created');
    b.send({ type: 'join', roomCode: created.roomCode, name: 'Bob', clientId: 'cb' });
    const joinedB = await b.next('joined');
    await a.next('peer-joined');

    // Гость без токена и неподтверждённый/поддельный токен: ничего не меняется.
    a.send({ type: 'identify' });
    a.send({ type: 'identify', token: 'tok-zzz' });
    b.send({ type: 'identify', token: 'tok-c' });
    await a.quiet('peer-avatar');
    await b.quiet('peer-avatar');

    // У Alice есть фото: узнают и она сама, и Bob. uid наружу не уходит.
    a.send({ type: 'identify', token: 'tok-a' });
    const forB = await b.next('peer-avatar');
    const forA = await a.next('peer-avatar');
    assert.strictEqual(forB.peerId, created.peerId);
    assert.strictEqual(forB.avatar, 111);
    assert.strictEqual(forA.avatar, 111);
    assert.ok(!JSON.stringify(forB).includes('"a"'));

    // Картинка по коду комнаты и peerId.
    const url = (code, peer, extra = '') => `http://127.0.0.1:${port}/api/room-avatar/${code}/${peer}?v=111${extra}`;
    const ok = await fetch(url(created.roomCode, created.peerId));
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.headers.get('content-type'), 'image/jpeg');
    assert.match(ok.headers.get('cache-control'), /immutable/);
    await ok.arrayBuffer();
    // у Bob нет фото, чужая комната и неизвестный peerId: 404
    for (const bad of [url(created.roomCode, joinedB.peerId), url('ZZZZZZ', created.peerId), url(created.roomCode, 'nope')]) {
      const res = await fetch(bad);
      assert.strictEqual(res.status, 404);
      await res.arrayBuffer();
    }

    // Новичок видит фото уже вошедших прямо в сообщении о входе, а вошедший позже получает его в peer-joined.
    const c = await open();
    c.send({ type: 'join', roomCode: created.roomCode, name: 'Carol', clientId: 'cc' });
    const joinedC = await c.next('joined');
    assert.strictEqual(joinedC.peers.find((peer) => peer.peerId === created.peerId).avatar, 111);
    assert.strictEqual(joinedC.peers.find((peer) => peer.peerId === joinedB.peerId).avatar, undefined);
  } finally {
    for (const ws of sockets) ws.terminate();
    server.kill();
  }
});
