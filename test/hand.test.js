'use strict';
// Запуск: node --test test/hand.test.js (настоящий сервер: поднятая рука доходит до остальных, видна новичкам, не дублируется, ограничена по частоте)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 39600 + Math.floor(Math.random() * 300);
let ipCounter = 0;
function client() {
  ipCounter += 1;
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { 'x-forwarded-for': `10.30.${Math.floor(ipCounter / 250)}.${ipCounter % 250 + 1}` } });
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
    }
  };
  return api;
}
async function setup(t) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), ROOM_CREATE_PER_MIN: '100' } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));
}
const open = async (t) => { const c = client(); t.after(() => c.ws.close()); await c.opened; return c; };
async function room(t) {
  const host = await open(t);
  host.send({ type: 'create-room', name: 'Host', roomName: 'R', maxParticipants: 4, defaultMode: 'voice', clientId: `h-${ipCounter}` });
  const created = await host.next('created');
  const guest = await open(t);
  guest.send({ type: 'join', roomCode: created.roomCode, name: 'Ann', clientId: `g-${ipCounter}` });
  const joined = await guest.next('joined');
  await host.next('peer-joined');
  return { host, guest, created, joined };
}

test('hand', async (t) => {
  await setup(t);

  await t.test('рука доходит до остальных, но не возвращается тому, кто её поднял', async () => {
    const { host, guest } = await room(t);
    guest.send({ type: 'hand', raised: true });
    const message = await host.next('peer-hand');
    assert.strictEqual(message.raised, true);
    assert.ok(message.peerId);
    await guest.none('peer-hand');
    guest.send({ type: 'hand', raised: false });
    assert.strictEqual((await host.next('peer-hand')).raised, false);
  });

  await t.test('повтор того же состояния не рассылается, мусор игнорируется', async () => {
    const { host, guest } = await room(t);
    guest.send({ type: 'hand', raised: true });
    await host.next('peer-hand');
    guest.send({ type: 'hand', raised: true });
    guest.send({ type: 'hand', raised: 'yes' });
    guest.send({ type: 'hand' });
    await host.none('peer-hand');
  });

  await t.test('новичок сразу видит поднятую руку, а старожилы видят руку вошедшего', async () => {
    const { host, created } = await room(t);
    host.send({ type: 'hand', raised: true });
    const late = await open(t);
    late.send({ type: 'join', roomCode: created.roomCode, name: 'Late', clientId: `l-${ipCounter}` });
    const joined = await late.next('joined');
    const hostEntry = joined.peers.find((peer) => peer.name === 'Host');
    assert.strictEqual(hostEntry.hand, true);
    assert.ok(joined.peers.filter((peer) => peer.name !== 'Host').every((peer) => peer.hand === false));
  });

  await t.test('вне комнаты сообщение ничего не делает', async () => {
    const loner = await open(t);
    loner.send({ type: 'hand', raised: true });
    await loner.none('error');
  });

  await t.test('частые переключения ограничены', async () => {
    const { guest } = await room(t);
    for (let i = 0; i < 12; i += 1) guest.send({ type: 'hand', raised: i % 2 === 0 });
    const error = await guest.next('error', (message) => message.code === 'rate-limit');
    assert.ok(error);
  });
});
