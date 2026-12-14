'use strict';
// Запуск: node --test test/reactions.test.js (список реакций, анимации, сетка выбора и настоящий сервер: рассылка, фильтр, лимит)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const { REACTIONS, REACTION_COLUMNS, reactionIsAllowed, reactionAnimation, reactionGridIndex } = require('../public/reactions-core.js');

test('в списке от 20 до 30 разных эмодзи, у каждого есть своя анимация из CSS', () => {
  assert.ok(REACTIONS.length >= 20 && REACTIONS.length <= 30);
  assert.strictEqual(new Set(REACTIONS.map((item) => item.emoji)).size, REACTIONS.length);
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  for (const item of REACTIONS) assert.ok(css.includes(`data-anim="${item.anim}"`), `нет анимации ${item.anim}`);
  assert.ok(new Set(REACTIONS.map((item) => item.anim)).size >= 8, 'анимации разные');
});

test('разрешены только значки из списка', () => {
  assert.ok(reactionIsAllowed('🔥') && reactionIsAllowed('❤️'));
  for (const bad of ['', 'x', '<b>', '🔥🔥', '🔥\u0000', null, undefined, 5, {}, ['🔥']]) assert.ok(!reactionIsAllowed(bad), String(bad));
  assert.strictEqual(reactionAnimation('👏'), 'clap');
  assert.strictEqual(reactionAnimation('nope'), 'bounce');
});

test('сетка выбора: стрелки не выходят за края', () => {
  const n = REACTIONS.length;
  assert.strictEqual(reactionGridIndex(n, 0, 'ArrowLeft'), 0);
  assert.strictEqual(reactionGridIndex(n, 0, 'ArrowRight'), 1);
  assert.strictEqual(reactionGridIndex(n, 0, 'ArrowDown'), REACTION_COLUMNS);
  assert.strictEqual(reactionGridIndex(n, 2, 'ArrowUp'), 2);
  assert.strictEqual(reactionGridIndex(n, n - 1, 'ArrowRight'), n - 1);
  assert.strictEqual(reactionGridIndex(n, n - 1, 'ArrowDown'), n - 1);
  assert.strictEqual(reactionGridIndex(n, 3, 'Home'), 0);
  assert.strictEqual(reactionGridIndex(n, 3, 'End'), n - 1);
  assert.strictEqual(reactionGridIndex(n, -1, 'ArrowRight'), 1);
  assert.strictEqual(reactionGridIndex(n, 1, 'x'), -1);
  assert.strictEqual(reactionGridIndex(0, 0, 'Home'), -1);
});

const PORT = 39900 + Math.floor(Math.random() * 90);
let ipCounter = 0;
function client() {
  ipCounter += 1;
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { 'x-forwarded-for': `10.40.${Math.floor(ipCounter / 250)}.${ipCounter % 250 + 1}` } });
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
const open = async (t) => { const c = client(); t.after(() => c.ws.close()); await c.opened; return c; };
async function room(t) {
  const host = await open(t);
  host.send({ type: 'create-room', name: 'Host', roomName: 'R', maxParticipants: 4, defaultMode: 'voice', clientId: `rh-${ipCounter}` });
  const created = await host.next('created');
  const guest = await open(t);
  guest.send({ type: 'join', roomCode: created.roomCode, name: 'Ann', clientId: `rg-${ipCounter}` });
  await guest.next('joined');
  await host.next('peer-joined');
  return { host, guest };
}

test('server', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), ROOM_CREATE_PER_MIN: '100' } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));

  await t.test('реакция доходит до остальных и не возвращается отправителю', async () => {
    const { host, guest } = await room(t);
    guest.send({ type: 'reaction', emoji: '🎉' });
    const message = await host.next('peer-reaction');
    assert.strictEqual(message.emoji, '🎉');
    assert.ok(message.peerId);
    await guest.none('peer-reaction');
  });

  await t.test('чужие значки и мусор не пересылаются', async () => {
    const { host, guest } = await room(t);
    for (const emoji of ['<script>', 'hello', '🔥🔥', 42, null]) guest.send({ type: 'reaction', emoji });
    guest.send({ type: 'reaction' });
    await host.none('peer-reaction');
  });

  await t.test('вне комнаты сообщение ничего не делает', async () => {
    const loner = await open(t);
    loner.send({ type: 'reaction', emoji: '👍' });
    await loner.none('error');
  });

  await t.test('поток реакций ограничен', async () => {
    const { host, guest } = await room(t);
    for (let i = 0; i < 12; i += 1) guest.send({ type: 'reaction', emoji: '👍' });
    await guest.next('error', (message) => message.code === 'rate-limit');
    let received = 0;
    await new Promise((resolve) => setTimeout(resolve, 300));
    received = host.inbox.filter((message) => message.type === 'peer-reaction').length;
    assert.strictEqual(received, 8);
  });
});
