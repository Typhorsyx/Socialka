'use strict';
// Запуск: node --test test/rooms.test.js (настоящий сервер: настройки комнаты, смена хозяина, возврат после обрыва, чат, очередь музыки, сигналинг)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 39100 + Math.floor(Math.random() * 400);
let ipCounter = 0;
function client() {
  ipCounter += 1;
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { 'x-forwarded-for': `10.20.${Math.floor(ipCounter / 250)}.${ipCounter % 250 + 1}` } });
  const inbox = [];
  ws.on('message', (raw) => inbox.push(JSON.parse(raw.toString())));
  const api = {
    ws, inbox,
    opened: new Promise((resolve) => ws.on('open', resolve)),
    send: (message) => ws.send(JSON.stringify(message)),
    next: async (type, filter = () => true) => {
      for (let i = 0; i < 100; i += 1) {
        const index = inbox.findIndex((message) => message.type === type && filter(message));
        if (index >= 0) return inbox.splice(index, 1)[0];
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      throw new Error(`timeout waiting for ${type}`);
    },
    none: async (type, ms = 300) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      assert.ok(!inbox.some((message) => message.type === type), `unexpected ${type}`);
    },
    error: async (code) => api.next('error', (message) => message.code === code)
  };
  return api;
}

async function setup(t, extra = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), ROOM_CREATE_PER_MIN: '100', ...extra } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));
}
const open = async (t) => { const c = client(); t.after(() => c.ws.close()); await c.opened; return c; };
async function makeRoom(t, { max = 4, names = ['Host'] } = {}) {
  const host = await open(t);
  host.send({ type: 'create-room', name: names[0], roomName: 'R', maxParticipants: max, defaultMode: 'voice', clientId: `host-${ipCounter}` });
  const created = await host.next('created');
  return { host, created };
}
async function joinRoom(t, code, name, clientId = `c-${name}-${ipCounter}`) {
  const guest = await open(t);
  guest.send({ type: 'join', roomCode: code, name, clientId });
  const joined = await guest.next('joined');
  return { guest, joined, clientId };
}

test('rooms', async (t) => {
  await setup(t);

  await t.test('settings: lock, limit, host-only', async () => {
    const { host, created } = await makeRoom(t, { max: 3 });
    const { guest } = await joinRoom(t, created.roomCode, 'Ann');
    guest.send({ type: 'update-room-settings', locked: true });
    await guest.error('not-host');
    host.send({ type: 'update-room-settings', locked: true });
    await host.next('room-settings', (m) => m.settings.locked === true);
    const late = await open(t);
    late.send({ type: 'join', roomCode: created.roomCode, name: 'Late', clientId: 'late-1' });
    await late.error('room-locked');
    host.send({ type: 'update-room-settings', locked: false, maxParticipants: 2 });
    await host.next('room-settings', (m) => m.settings.maxParticipants === 2);
    late.send({ type: 'join', roomCode: created.roomCode, name: 'Late', clientId: 'late-1' });
    await late.error('room-full');
    host.send({ type: 'update-room-settings', maxParticipants: 8 });
    await host.next('room-settings', (m) => m.settings.maxParticipants === 8);
    host.send({ type: 'update-room-settings', maxParticipants: 1 });
    await host.error('invalid-input');
    await joinRoom(t, created.roomCode, 'Zed');
    await joinRoom(t, created.roomCode, 'Yan');
    host.send({ type: 'update-room-settings', maxParticipants: 2 });
    await host.error('limit-too-small');
  });

  await t.test('host leaves: the role passes to the next person', async () => {
    const { host, created } = await makeRoom(t);
    const { guest, joined } = await joinRoom(t, created.roomCode, 'Ann');
    host.send({ type: 'leave' });
    const settings = await guest.next('room-settings', (m) => m.settings.hostId === joined.peerId);
    assert.strictEqual(settings.settings.hostName, 'Ann');
    guest.send({ type: 'update-room-settings', locked: true });
    await guest.next('room-settings', (m) => m.settings.locked === true);
  });

  await t.test('reconnect with the same clientId within the grace time resumes the same person', async () => {
    const { created } = await makeRoom(t);
    const first = await joinRoom(t, created.roomCode, 'Ann', 'ann-stable');
    first.guest.ws.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const again = await open(t);
    again.send({ type: 'join', roomCode: created.roomCode, name: 'Ann', clientId: 'ann-stable' });
    const joined = await again.next('joined');
    assert.strictEqual(joined.resumed, true);
    assert.strictEqual(joined.peerId, first.joined.peerId);
  });

  await t.test('chat: history for newcomers, trimmed, length-capped, control characters removed', async () => {
    const { host, created } = await makeRoom(t);
    host.send({ type: 'chat', text: '   hello\u0007 world  ' });
    const echoed = await host.next('chat');
    assert.strictEqual(echoed.message.text, 'hello world');
    host.send({ type: 'chat', text: 'x'.repeat(900) });
    assert.strictEqual((await host.next('chat')).message.text.length, 500);
    host.send({ type: 'chat', text: '   ' });
    host.send({ type: 'chat', text: 42 });
    await host.error('invalid-input');
    await host.none('chat');
    const { joined } = await joinRoom(t, created.roomCode, 'Late');
    assert.deepStrictEqual(joined.chat.map((entry) => entry.text.length), [11, 500]);
  });

  await t.test('music: queue, host-only control, switch of control mode, auto-advance, owner leaves', async () => {
    const { host, created } = await makeRoom(t);
    const { guest } = await joinRoom(t, created.roomCode, 'Ann');
    await host.next('peer-joined').catch(() => {});
    host.send({ type: 'music-add', trackId: 'h1', title: 'Host song', duration: 100 });
    guest.send({ type: 'music-add', trackId: 'g1', title: 'Guest song', duration: 50 });
    const state = await host.next('music', (m) => m.music.queue.length === 2);
    const [hostItem, guestItem] = state.music.queue;
    assert.deepStrictEqual([hostItem.title, guestItem.title], ['Host song', 'Guest song']);

    // обычный участник не управляет, пока хозяин не разрешил
    guest.send({ type: 'music-cmd', action: 'play', itemId: hostItem.id });
    await guest.error('music-not-allowed');
    host.send({ type: 'music-cmd', action: 'play', itemId: hostItem.id });
    const load = await host.next('music-load');
    assert.strictEqual(load.trackId, 'h1');
    host.send({ type: 'music-control-mode', mode: 'all' });
    await guest.next('music', (m) => m.music.controlMode === 'all');

    // трек доиграл: играет следующий, он с устройства гостя
    host.send({ type: 'music-ended', itemId: hostItem.id });
    const guestLoad = await guest.next('music-load');
    assert.strictEqual(guestLoad.trackId, 'g1');
    assert.strictEqual(guestLoad.autoplay, true);

    // гость вышел: его треки пропали из очереди
    host.inbox.length = 0;
    guest.send({ type: 'leave' });
    const after = await host.next('music', (m) => m.music.queue.every((item) => item.title !== 'Guest song'));
    assert.strictEqual(after.music.queue.length, 1);
    assert.strictEqual(after.music.currentId, null);
  });

  await t.test('signaling: offers reach only the chosen person, with the sender id', async () => {
    const { host, created } = await makeRoom(t);
    const a = await joinRoom(t, created.roomCode, 'Ann');
    const b = await joinRoom(t, created.roomCode, 'Bob');
    host.send({ type: 'offer', target: a.joined.peerId, description: { type: 'offer', sdp: 'v=0' } });
    const offer = await a.guest.next('offer');
    assert.strictEqual(offer.from, created.peerId);
    assert.strictEqual(offer.description.sdp, 'v=0');
    await b.guest.none('offer');
    host.send({ type: 'offer', target: 'nobody', description: { type: 'offer', sdp: 'x' } });
    await host.none('error');
    const outsider = await open(t);
    outsider.send({ type: 'offer', target: a.joined.peerId, description: {} });
    await outsider.error('not-in-room');
  });
});
