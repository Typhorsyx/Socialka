'use strict';
// Запуск: node --test test/chat-files.test.js
// Файлы в чате (загрузка по HTTP, показ, Range, права) и правка/удаление/реакции/опросы (настоящий сервер).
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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3000, 1)]);

test('chat files, edit, delete, reactions, polls', async () => {
  const port = 3990 + Math.floor(Math.random() * 100);
  const server = await startServer(port);
  const base = `http://127.0.0.1:${port}`;
  const sockets = [];
  try {
    const host = client(port); sockets.push(host); await host.opened;
    host.send({ type: 'create-room', name: 'Host', roomName: 'T', maxParticipants: 8, defaultMode: 'voice', clientId: 'c-host' });
    const created = await host.next('created');
    const code = created.roomCode;
    const bob = client(port); sockets.push(bob); await bob.opened;
    bob.send({ type: 'join', roomCode: code, name: 'Bob', clientId: 'c-bob' });
    const joined = await bob.next('joined');

    const upload = (peerId, clientId, body, type, name = 'pic.png') => fetch(`${base}/api/chat-file/${code}`, { method: 'POST', headers: { 'Content-Type': type, 'X-Peer-Id': peerId, 'X-Client-Id': clientId, 'X-File-Name': encodeURIComponent(name) }, body });

    // wrong client id is refused
    assert.equal((await upload(created.peerId, 'wrong', PNG, 'image/png')).status, 403);
    // fake image (HTML pretending to be PNG) becomes a plain download, never inline
    const fakeRes = await upload(created.peerId, 'c-host', Buffer.from('<script>alert(1)</script>'), 'image/png', 'x.html');
    const fake = await fakeRes.json();
    assert.equal(fake.kind, 'file');
    // real image
    const okRes = await upload(created.peerId, 'c-host', PNG, 'image/png');
    assert.equal(okRes.status, 200);
    const uploaded = await okRes.json();
    assert.equal(uploaded.kind, 'image');
    // not downloadable until it is attached to a message
    assert.equal((await fetch(`${base}/api/chat-file/${code}/${uploaded.id}`)).status, 404);
    // another member cannot attach it
    bob.send({ type: 'chat', text: 'steal', file: uploaded.id });
    assert.equal((await bob.next('error')).code, 'invalid-input');
    host.send({ type: 'chat', text: 'look', file: uploaded.id });
    const message = (await bob.next('chat')).message;
    assert.equal(message.file.kind, 'image');
    const res = await fetch(`${base}/api/chat-file/${code}/${uploaded.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await res.arrayBuffer()).length, PNG.length);
    const part = await fetch(`${base}/api/chat-file/${code}/${uploaded.id}`, { headers: { Range: 'bytes=0-9' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 0-9/${PNG.length}`);
    // too big by declared length
    const big = await upload(created.peerId, 'c-host', Buffer.alloc(9 * 1024 * 1024, 1), 'video/mp4', 'big.mp4');
    assert.equal(big.status, 413);

    // reaction, edit by non-owner (ignored), edit by owner, reply snapshot with file name
    bob.send({ type: 'chat-react', id: message.id, emoji: '👍' });
    const reacted = (await host.next('chat-update', (m) => m.message.reactions)).message;
    assert.deepEqual(reacted.reactions['👍'], [joined.peerId]);
    bob.send({ type: 'chat-edit', id: message.id, text: 'hacked' });
    host.send({ type: 'chat-edit', id: message.id, text: 'look again' });
    const edited = (await bob.next('chat-update', (m) => m.message.edited)).message;
    assert.equal(edited.text, 'look again');
    bob.send({ type: 'chat', text: 'nice', replyTo: message.id });
    assert.equal((await host.next('chat', (m) => m.message.text === 'nice')).message.replyTo.id, message.id);

    // poll + vote
    host.send({ type: 'chat-poll', question: 'Pizza?', options: ['Yes', 'No', ''], multi: false });
    const poll = (await bob.next('chat', (m) => m.message.poll)).message;
    assert.equal(poll.poll.options.length, 2);
    bob.send({ type: 'chat-vote', id: poll.id, option: 1 });
    const voted = (await host.next('chat-update', (m) => m.message.poll)).message;
    assert.deepEqual(voted.poll.options[1].votes, [joined.peerId]);
    host.send({ type: 'chat-poll', question: 'Bad', options: ['only one'] });
    assert.equal((await host.next('error')).code, 'invalid-input');

    // deleting the message frees the file; non-owner cannot delete, host can
    bob.send({ type: 'chat-delete', id: message.id });
    host.send({ type: 'chat-delete', id: message.id });
    assert.equal((await bob.next('chat-delete')).id, message.id);
    assert.equal((await fetch(`${base}/api/chat-file/${code}/${uploaded.id}`)).status, 404);
  } finally {
    for (const socket of sockets) socket.ws.close();
    server.kill();
  }
});
