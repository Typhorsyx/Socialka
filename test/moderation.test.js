'use strict';
// Запуск: node --test test/moderation.test.js
// Бан при удалении, жалобы на участников, антиспам чата и лимит треков на человека (настоящий сервер).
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

// ip: адрес клиента через X-Forwarded-For (так сервер видит IP за прокси Render)
function client(port, ip) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, ip ? { headers: { 'x-forwarded-for': ip } } : {});
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const waiter = waiters.find((candidate) => candidate.match(message));
    if (waiter) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); } else inbox.push(message);
  });
  const opened = new Promise((resolve) => ws.on('open', resolve));
  return {
    ws, opened,
    send: (message) => ws.send(JSON.stringify(message)),
    next: (type, filter = () => true) => new Promise((resolve, reject) => {
      const found = inbox.find((message) => message.type === type && filter(message));
      if (found) { inbox.splice(inbox.indexOf(found), 1); return resolve(found); }
      waiters.push({ match: (message) => message.type === type && filter(message), resolve });
      setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 4000);
    }),
    // true, если за короткое время сообщения такого типа не пришло
    silent: async (type) => { await new Promise((resolve) => setTimeout(resolve, 250)); return !inbox.some((message) => message.type === type); }
  };
}

async function withServer(fn) {
  const port = 3890 + Math.floor(Math.random() * 100);
  const server = await startServer(port);
  const opened = [];
  const make = (ip) => { const c = client(port, ip); opened.push(c); return c; };
  try { await fn(make); } finally { for (const c of opened) c.ws.close(); server.kill(); }
}

async function newRoom(make, hostIp) {
  const host = make(hostIp);
  await host.opened;
  host.send({ type: 'create-room', name: 'Host', roomName: 'T', maxParticipants: 8, defaultMode: 'voice', clientId: 'c-host' });
  const created = await host.next('created');
  return { host, created };
}

async function join(make, code, name, clientId, ip) {
  const guest = make(ip);
  await guest.opened;
  guest.send({ type: 'join', roomCode: code, name, clientId });
  return guest;
}

test('удалённый не может вернуться: бан по clientId и по IP, хозяин может разбанить', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make, '10.0.0.1');
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob', '10.0.0.2');
    const bobJoined = await bob.next('joined');
    host.send({ type: 'kick', target: bobJoined.peerId });
    await bob.next('kicked');
    const bans = await host.next('bans');
    assert.equal(bans.bans.length, 1);
    assert.equal(bans.bans[0].name, 'Bob');
    assert.ok(!('clientId' in bans.bans[0]) && !('ip' in bans.bans[0]), 'хозяину не отдаём clientId и IP');

    // тот же clientId с другого IP
    const sameClient = await join(make, created.roomCode, 'Bob', 'c-bob', '10.0.0.9');
    assert.equal((await sameClient.next('error')).code, 'banned');
    // новый clientId с того же IP (сбросил данные браузера)
    const sameIp = await join(make, created.roomCode, 'Bob', 'c-bob-2', '10.0.0.2');
    assert.equal((await sameIp.next('error')).code, 'banned');
    // посторонний человек заходит свободно
    const carol = await join(make, created.roomCode, 'Carol', 'c-carol', '10.0.0.3');
    await carol.next('joined');

    // не хозяин не может разбанить
    carol.send({ type: 'unban', id: bans.bans[0].id });
    assert.equal((await carol.next('error')).code, 'not-host');

    host.send({ type: 'unban', id: bans.bans[0].id });
    assert.equal((await host.next('bans')).bans.length, 0);
    const again = await join(make, created.roomCode, 'Bob', 'c-bob', '10.0.0.2');
    await again.next('joined');
  });
});

test('общий IP с хозяином: баним только clientId, домашняя сеть не страдает', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make, '10.0.1.1');
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob', '10.0.1.1');
    const bobJoined = await bob.next('joined');
    host.send({ type: 'kick', target: bobJoined.peerId });
    await bob.next('kicked');
    await host.next('bans');
    const sameClient = await join(make, created.roomCode, 'Bob', 'c-bob', '10.0.1.1');
    assert.equal((await sameClient.next('error')).code, 'banned');
    const roommate = await join(make, created.roomCode, 'Roommate', 'c-room', '10.0.1.1');
    await roommate.next('joined');
  });
});

test('жалоба: уходит хозяину, один раз от человека, на себя/хозяина/от хозяина нельзя', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make);
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob');
    const bobJoined = await bob.next('joined');
    const carol = await join(make, created.roomCode, 'Carol', 'c-carol');
    const carolJoined = await carol.next('joined');

    bob.send({ type: 'report', target: carolJoined.peerId });
    assert.equal((await bob.next('report-ok')).target, carolJoined.peerId);
    const first = await host.next('report');
    assert.equal(first.count, 1);
    assert.equal(first.name, 'Carol');

    bob.send({ type: 'report', target: carolJoined.peerId });
    assert.equal((await bob.next('error')).code, 'already-reported');
    assert.ok(await host.silent('report'), 'повтор хозяину не уходит');

    carol.send({ type: 'report', target: bobJoined.peerId });
    await carol.next('report-ok');
    bob.send({ type: 'report', target: bobJoined.peerId }); // на себя
    assert.equal((await bob.next('error')).code, 'invalid-input');
    bob.send({ type: 'report', target: created.peerId }); // на хозяина
    assert.equal((await bob.next('error')).code, 'invalid-input');
    host.send({ type: 'report', target: bobJoined.peerId }); // хозяин сам удаляет
    assert.equal((await host.next('error')).code, 'invalid-input');
    bob.send({ type: 'report', target: 'no-such-peer' });
    assert.equal((await bob.next('error')).code, 'invalid-input');

    // обычному участнику счётчики жалоб не отдаём, хозяин получает их при входе
    assert.deepEqual(created.bans, []);
    assert.deepEqual(created.reports, {});
    const late = await join(make, created.roomCode, 'Dave', 'c-dave');
    const lateJoined = await late.next('joined');
    assert.ok(!('reports' in lateJoined), 'обычному участнику счётчики жалоб не отдаём');
  });
});

test('антиспам чата: повтор и флуд дают предупреждения, затем временный мьют', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make);
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob');
    await bob.next('joined');

    bob.send({ type: 'chat', text: 'hello' });
    await host.next('chat');
    bob.send({ type: 'chat', text: 'hello' });
    assert.equal((await bob.next('error')).code, 'chat-duplicate');
    assert.ok(await host.silent('chat'), 'дубль не рассылается');

    // 5 разных сообщений добирают окно (6 за 10 с). Повтор выше уже был 1-м нарушением,
    // флуд — 2-е (предупреждение) и 3-е (мьют); дальше ответ «вы в мьюте».
    for (let i = 0; i < 5; i += 1) bob.send({ type: 'chat', text: `m${i}` });
    for (let i = 0; i < 3; i += 1) bob.send({ type: 'chat', text: `flood${i}` });
    const codes = [];
    for (let i = 0; i < 3; i += 1) codes.push((await bob.next('error')).code);
    assert.deepEqual(codes, ['chat-rate', 'chat-muted', 'chat-muted']);
    bob.send({ type: 'chat', text: 'still muted' });
    const muted = await bob.next('error');
    assert.equal(muted.code, 'chat-muted');
    assert.ok(muted.params.seconds >= 1 && muted.params.seconds <= 60);
    // хозяин (другой участник) пишет свободно
    host.send({ type: 'chat', text: 'host is fine' });
    assert.equal((await bob.next('chat', (m) => m.message.text === 'host is fine')).message.name, 'Host');
  });
});

test('мьют чата не снимается выходом и повторным входом', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make);
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob');
    await bob.next('joined');
    for (let i = 0; i < 6; i += 1) bob.send({ type: 'chat', text: `m${i}` });
    for (let i = 0; i < 3; i += 1) bob.send({ type: 'chat', text: `flood${i}` });
    const codes = [];
    for (let i = 0; i < 3; i += 1) codes.push((await bob.next('error')).code);
    assert.ok(codes.includes('chat-muted'));
    bob.send({ type: 'leave' });
    await host.next('peer-left');
    const again = await join(make, created.roomCode, 'Bob', 'c-bob');
    await again.next('joined');
    again.send({ type: 'chat', text: 'i am back' });
    assert.equal((await again.next('error')).code, 'chat-muted');
  });
});

test('хозяин останавливает чужой показ экрана; обычный участник не может', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make);
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob');
    const joined = await bob.next('joined');
    const carol = await join(make, created.roomCode, 'Carol', 'c-carol');
    await carol.next('joined');
    bob.send({ type: 'screen-start', audio: false });
    await host.next('screens', (m) => m.screens.length === 1);
    // не хозяин: отказ, показ продолжается
    carol.send({ type: 'screen-kick', target: joined.peerId });
    assert.equal((await carol.next('error')).code, 'not-host');
    // хозяин: Bob получает уведомление, список пустеет, Bob остаётся в комнате
    host.send({ type: 'screen-kick', target: joined.peerId });
    await bob.next('screen-stopped-by-host');
    await host.next('screens', (m) => m.screens.length === 0);
    bob.send({ type: 'chat', text: 'still here' });
    assert.equal((await host.next('chat', (m) => m.message.text === 'still here')).message.name, 'Bob');
  });
});

test('хозяин отключает чат участнику; это переживает перезаход, не-хозяин не может', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make);
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob');
    const joined = await bob.next('joined');
    const carol = await join(make, created.roomCode, 'Carol', 'c-carol');
    await carol.next('joined');
    carol.send({ type: 'chat-mute', target: joined.peerId, muted: true });
    assert.equal((await carol.next('error')).code, 'not-host');
    host.send({ type: 'chat-mute', target: joined.peerId, muted: true });
    assert.equal((await bob.next('chat-host-muted')).muted, true);
    assert.deepEqual((await host.next('chat-mutes', (m) => m.peers.length === 1)).peers, [joined.peerId]);
    bob.send({ type: 'chat', text: 'hi' });
    assert.equal((await bob.next('error')).code, 'chat-host-muted');
    bob.send({ type: 'leave' });
    await host.next('peer-left');
    const again = await join(make, created.roomCode, 'Bob', 'c-bob');
    const back = await again.next('joined');
    again.send({ type: 'chat', text: 'hi again' });
    assert.equal((await again.next('error')).code, 'chat-host-muted');
    host.send({ type: 'chat-mute', target: back.peerId, muted: false });
    await again.next('chat-host-muted');
    again.send({ type: 'chat', text: 'free now' });
    assert.equal((await host.next('chat', (m) => m.message.text === 'free now')).message.name, 'Bob');
  });
});

test('очередь музыки: один человек не занимает больше 30 мест', async () => {
  await withServer(async (make) => {
    const { host, created } = await newRoom(make);
    const bob = await join(make, created.roomCode, 'Bob', 'c-bob');
    await bob.next('joined');
    for (let i = 0; i < 31; i += 1) bob.send({ type: 'music-add', trackId: `t${i}`, title: `T${i}`, duration: 100 });
    const error = await bob.next('error');
    assert.equal(error.code, 'queue-member-limit');
    assert.equal(error.params.max, 30);
    // другому участнику места хватает
    host.send({ type: 'music-add', trackId: 'h1', title: 'H1', duration: 100 });
    assert.ok(await host.silent('error'));
  });
});
