'use strict';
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
    inbox.push(message);
    for (const waiter of [...waiters]) if (waiter.match(message)) { waiters.splice(waiters.indexOf(waiter), 1); inbox.splice(inbox.indexOf(message), 1); waiter.resolve(message); break; }
  });
  const opened = new Promise((resolve) => ws.on('open', resolve));
  return {
    ws, inbox, opened,
    send: (message) => ws.send(JSON.stringify(message)),
    next: (type) => new Promise((resolve, reject) => {
      const found = inbox.find((message) => message.type === type);
      if (found) { inbox.splice(inbox.indexOf(found), 1); return resolve(found); }
      const waiter = { match: (message) => message.type === type, resolve };
      waiters.push(waiter);
      setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 4000);
    })
  };
}

test('mute: другие видят состояние микрофона, новичок получает его при входе, повтор не рассылается', async () => {
  const port = 3800 + Math.floor(Math.random() * 90);
  const server = await startServer(port);
  const a = client(port); const b = client(port); const c = client(port);
  try {
    await Promise.all([a.opened, b.opened, c.opened]);
    a.send({ type: 'create-room', name: 'A', roomName: 'T', maxParticipants: 4, defaultMode: 'voice', clientId: 'ca' });
    const created = await a.next('created');
    b.send({ type: 'join', roomCode: created.roomCode, name: 'B', clientId: 'cb' });
    await b.next('joined');
    a.send({ type: 'mute', muted: true });
    const seen = await b.next('peer-muted');
    assert.equal(seen.muted, true);
    assert.equal(seen.peerId, created.peerId);
    a.send({ type: 'mute', muted: true }); // повтор: ничего нового
    a.send({ type: 'mute', muted: 'yes' }); // мусор: игнорируется
    c.send({ type: 'join', roomCode: created.roomCode, name: 'C', clientId: 'cc' });
    const joined = await c.next('joined');
    assert.equal(joined.peers.find((peer) => peer.peerId === created.peerId).muted, true);
    assert.equal(joined.peers.find((peer) => peer.name === 'B').muted, false);
    a.send({ type: 'mute', muted: false });
    assert.equal((await b.next('peer-muted')).muted, false);
    assert.equal(b.inbox.filter((message) => message.type === 'peer-muted').length, 0);
  } finally { for (const x of [a, b, c]) x.ws.close(); server.kill(); }
});

test('/api/rooms/:code: после 30 запросов в минуту отвечает 429', async () => {
  const port = 3700 + Math.floor(Math.random() * 90);
  const server = await startServer(port);
  try {
    let last = 0;
    for (let i = 0; i < 31; i += 1) last = (await fetch(`http://127.0.0.1:${port}/api/rooms/ABCDEF`)).status;
    assert.equal(last, 429);
  } finally { server.kill(); }
});
