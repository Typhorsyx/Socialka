'use strict';
// Запуск: node --test test/ban-uid.test.js (бан по аккаунту: смена clientId и IP не помогает)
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
    setTimeout(() => reject(new Error(`server did not start: ${log}`)), 8000);
  });
}

function client(port, ip) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { 'x-forwarded-for': ip } });
  const inbox = [];
  ws.on('message', (raw) => inbox.push(JSON.parse(raw.toString())));
  return {
    ws, opened: new Promise((resolve) => ws.on('open', resolve)),
    send: (message) => ws.send(JSON.stringify(message)),
    next: async (type) => {
      for (let i = 0; i < 100; i += 1) {
        const index = inbox.findIndex((message) => message.type === type);
        if (index >= 0) return inbox.splice(index, 1)[0];
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error(`timeout waiting for ${type}`);
    }
  };
}

test('removed account cannot come back with a new clientId and a new IP', async () => {
  const port = 38700 + Math.floor(Math.random() * 200);
  const server = await startServer(port);
  const sockets = [];
  try {
    const open = async (ip) => { const c = client(port, ip); sockets.push(c.ws); await c.opened; return c; };
    const host = await open('10.5.0.1');
    host.send({ type: 'create-room', name: 'Host', roomName: 'T', maxParticipants: 4, defaultMode: 'voice', clientId: 'h1' });
    const created = await host.next('created');

    const guest = await open('10.5.0.2');
    guest.send({ type: 'join', roomCode: created.roomCode, name: 'Al', clientId: 'g1' });
    const joined = await guest.next('joined');
    guest.send({ type: 'identify', token: 'tok-a' });
    await guest.next('peer-avatar');

    host.send({ type: 'kick', target: joined.peerId });
    await guest.next('kicked');

    // другой clientId и другой IP: вход сначала проходит (анонимная комната), но после identify человека выставляют
    const again = await open('10.5.0.3');
    again.send({ type: 'join', roomCode: created.roomCode, name: 'Al', clientId: 'g2' });
    await again.next('joined');
    again.send({ type: 'identify', token: 'tok-a' });
    await again.next('kicked');

    // другой человек (аккаунт b) с новым clientId заходит без проблем
    const other = await open('10.5.0.4');
    other.send({ type: 'join', roomCode: created.roomCode, name: 'Bo', clientId: 'g3' });
    await other.next('joined');
    other.send({ type: 'identify', token: 'tok-b' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.strictEqual(other.ws.readyState, WebSocket.OPEN);
  } finally {
    for (const ws of sockets) ws.close();
    server.kill();
  }
});
