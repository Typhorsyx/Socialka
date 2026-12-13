'use strict';
// Запуск: node --test test/push.test.js (заглушки Firestore, FCM и сокетов, firebase-admin не нужен)
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createPush, CHANNEL_ID } = require('../push');
const { createFriendHub } = require('../friends');

function fakeDb(data = new Map()) {
  const matches = (col) => [...data.keys()].filter((key) => key.startsWith(`${col}/`));
  const snapOf = (key) => ({ id: key.slice(key.indexOf('/') + 1), exists: data.has(key), data: () => structuredClone(data.get(key)) });
  const query = (col, filters) => ({
    where: (field, op, value) => query(col, [...filters, { field, op, value }]),
    get: async () => ({ docs: matches(col).map(snapOf).filter((doc) => filters.every(({ field, op, value }) => (op === '==' ? doc.data()[field] === value : doc.data()[field]?.includes(value)))) })
  });
  const docRef = (col, id) => ({
    col, id, key: `${col}/${id}`,
    get: async () => snapOf(`${col}/${id}`),
    set: async (value) => { data.set(`${col}/${id}`, structuredClone(value)); },
    delete: async () => { data.delete(`${col}/${id}`); }
  });
  return {
    data,
    collection: (col) => ({ ...query(col, []), doc: (id) => docRef(col, id) }),
    async runTransaction(fn) {
      const writes = [];
      await fn({
        get: async (ref) => snapOf(ref.key),
        set: (ref, value, options) => writes.push(() => data.set(ref.key, options?.merge ? { ...(data.get(ref.key) || {}), ...value } : value)),
        delete: (ref) => writes.push(() => data.delete(ref.key))
      });
      writes.forEach((apply) => apply());
    }
  };
}

const TOKEN_A = `${'a'.repeat(30)}:APA91b${'x'.repeat(40)}`;
const TOKEN_B = `${'b'.repeat(30)}:APA91b${'y'.repeat(40)}`;

function pushSetup({ fail = {} } = {}) {
  const db = fakeDb();
  const sent = [];
  const clock = { t: 1000000 };
  const messaging = {
    send: async (message) => {
      if (fail[message.token]) throw Object.assign(new Error('boom'), { code: fail[message.token] });
      sent.push(message);
    }
  };
  const push = createPush({ db, messaging, now: () => clock.t });
  return { db, push, sent, clock };
}

test('register: only real-looking tokens, one token belongs to one account, language is stored', async () => {
  const { db, push } = pushSetup();
  assert.strictEqual(await push.register('u1', 'short', 'uk'), false);
  assert.strictEqual(await push.register('u1', 123, 'uk'), false);
  assert.strictEqual(await push.register('u1', 'x y z '.repeat(8), 'uk'), false);
  assert.strictEqual(await push.register('u1', TOKEN_A, 'uk'), true);
  assert.strictEqual(await push.register('u1', TOKEN_A, 'klingon'), true); // тот же токен: обновился язык, неизвестный язык -> en
  const rows = await push.tokensOf('u1');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].lang, 'en');
  // на телефоне вошёл другой человек: токен переходит к нему и у прежнего пропадает
  await push.register('u2', TOKEN_A, 'ru');
  assert.strictEqual((await push.tokensOf('u1')).length, 0);
  assert.strictEqual((await push.tokensOf('u2'))[0].lang, 'ru');
  // в базе нет сырого токена в имени документа
  assert.ok(![...db.data.keys()].some((key) => key.includes(TOKEN_A)));
});

test('register keeps at most 5 devices per person and drops the oldest', async () => {
  const { push, clock } = pushSetup();
  for (let i = 0; i < 7; i += 1) {
    clock.t += 1000;
    await push.register('u1', `${String(i).repeat(30)}:APA91b${'z'.repeat(30)}`, 'en');
  }
  const rows = await push.tokensOf('u1');
  assert.strictEqual(rows.length, 5);
  assert.ok(!rows.some((row) => row.token.startsWith('0'.repeat(30))));
  assert.ok(rows.some((row) => row.token.startsWith('6'.repeat(30))));
});

test('unregister removes the token only for its owner', async () => {
  const { push } = pushSetup();
  await push.register('u1', TOKEN_A, 'en');
  assert.strictEqual(await push.unregister('u2', TOKEN_A), false);
  assert.strictEqual(await push.has('u1'), true);
  assert.strictEqual(await push.unregister('u1', TOKEN_A), true);
  assert.strictEqual(await push.has('u1'), false);
  assert.strictEqual(await push.unregister('u1', 'nonsense'), false);
});

test('notify sends a localized message without secrets and with the right channel and ttl', async () => {
  const { push, sent } = pushSetup();
  await push.register('u1', TOKEN_A, 'uk');
  await push.register('u1', TOKEN_B, 'ru');
  assert.strictEqual(await push.notify('u1', 'invite', { nick: 'Anna', from: 'a' }), 2);
  const byToken = Object.fromEntries(sent.map((message) => [message.token, message]));
  assert.strictEqual(byToken[TOKEN_A].notification.body, 'Anna запрошує вас до кімнати');
  assert.strictEqual(byToken[TOKEN_B].notification.body, 'Anna приглашает вас в комнату');
  const message = byToken[TOKEN_A];
  assert.strictEqual(message.notification.title, 'Socialka');
  assert.deepStrictEqual(message.data, { type: 'invite' });
  assert.strictEqual(message.android.priority, 'high');
  assert.strictEqual(message.android.ttl, 10 * 60 * 1000);
  assert.strictEqual(message.android.notification.channelId, CHANNEL_ID);
  assert.ok(!/room|code|password/i.test(JSON.stringify(message.data)));
});

test('notify texts for every kind and language', async () => {
  for (const [lang, expected] of [
    ['en', ['Anna wants to add you as a friend', 'You are now friends with Anna', 'Anna invited you to a voice room']],
    ['uk', ['Anna хоче додати вас у друзі', 'Тепер ви друзі з Anna', 'Anna запрошує вас до кімнати']],
    ['ru', ['Anna хочет добавить вас в друзья', 'Теперь вы друзья с Anna', 'Anna приглашает вас в комнату']]
  ]) {
    const { push, sent } = pushSetup();
    await push.register('u1', TOKEN_A, lang);
    for (const kind of ['friend-request', 'friend-accepted', 'invite']) await push.notify('u1', kind, { nick: 'Anna', from: 'a' });
    assert.deepStrictEqual(sent.map((message) => message.notification.body), expected, lang);
  }
});

test('notify: cooldown per sender and kind, hourly cap, unknown kind, nothing without tokens', async () => {
  const { push, sent, clock } = pushSetup();
  assert.strictEqual(await push.notify('u1', 'invite', { nick: 'Anna', from: 'a' }), 0); // токенов нет
  await push.register('u1', TOKEN_A, 'en');
  assert.strictEqual(await push.notify('u1', 'bogus', { nick: 'Anna', from: 'a' }), 0);
  assert.strictEqual(await push.notify('u1', 'invite', { nick: 'Anna', from: 'a' }), 1);
  assert.strictEqual(await push.notify('u1', 'invite', { nick: 'Anna', from: 'a' }), 0); // слишком часто
  assert.strictEqual(await push.notify('u1', 'invite', { nick: 'Boris', from: 'b' }), 1); // другой человек можно
  clock.t += 31000;
  assert.strictEqual(await push.notify('u1', 'invite', { nick: 'Anna', from: 'a' }), 1);
  // общий потолок за час: 30 штук (3 уже отправлено выше)
  let more = 0;
  for (let i = 0; i < 40; i += 1) more += await push.notify('u1', 'invite', { nick: `N${i}`, from: `s${i}` });
  assert.strictEqual(more, 27);
  assert.strictEqual(sent.length, 30);
});

test('notify removes dead tokens and keeps going on other errors', async () => {
  const { push, sent } = pushSetup({ fail: { [TOKEN_A]: 'messaging/registration-token-not-registered', [TOKEN_B]: 'messaging/internal-error' } });
  await push.register('u1', TOKEN_A, 'en');
  await push.register('u1', TOKEN_B, 'en');
  const log = console.log; console.log = () => {};
  try { assert.strictEqual(await push.notify('u1', 'friend-request', { nick: 'Anna', from: 'a' }), 0); } finally { console.log = log; }
  assert.strictEqual(sent.length, 0);
  const left = await push.tokensOf('u1');
  assert.deepStrictEqual(left.map((row) => row.token), [TOKEN_B]); // мёртвый токен удалён, при временной ошибке токен остался
});

// ---------- хаб друзей с push ----------
function hubSetup({ withPush = true, tokens = [] } = {}) {
  const data = new Map();
  for (const [uid, nick] of [['a', 'Anna'], ['b', 'Boris'], ['c', 'Clara']]) {
    data.set(`users/${uid}`, { nick, nickLower: nick.toLowerCase() });
    data.set(`nicks/${nick.toLowerCase()}`, { uid });
  }
  data.set('friendships/a_b', { users: ['a', 'b'], status: 'accepted', from: 'a' });
  const accounts = {
    verifyToken: async (token) => ({ uid: String(token), email: `${token}@x.com`, emailVerified: true }),
    getProfile: async (user) => ({ uid: user.uid, nick: data.get(`users/${user.uid}`)?.nick || null, avatar: null })
  };
  const calls = { notify: [], register: [], unregister: [] };
  const push = withPush ? {
    has: async (uid) => tokens.includes(uid),
    notify: async (uid, kind, info) => { calls.notify.push({ uid, kind, ...info }); return 1; },
    register: async (uid, token, lang) => { calls.register.push({ uid, token, lang }); return true; },
    unregister: async (uid, token) => { calls.unregister.push({ uid, token }); return true; }
  } : null;
  const rooms = {
    member: (code, clientId) => (clientId === 'client-a' ? { code, name: 'Room', hasPassword: true, locked: false, full: false } : null),
    exists: () => true
  };
  const clock = { t: 5000000 };
  const hub = createFriendHub({ db: fakeDb(data), accounts, rooms, push, now: () => clock.t });
  const connect = async (token) => {
    const socket = new EventEmitter();
    socket.out = [];
    socket.send = (text) => socket.out.push(JSON.parse(text));
    hub.handleConnection(socket);
    socket.say = async (message) => { socket.emit('message', JSON.stringify(message)); await new Promise((resolve) => setTimeout(resolve, 20)); };
    socket.last = (type) => [...socket.out].reverse().find((message) => message.type === type);
    await socket.say({ type: 'auth', token });
    return socket;
  };
  return { hub, connect, calls, data, clock };
}

test('friend request to an offline person sends a push; to someone who is already a friend it does not', async () => {
  const { connect, calls } = hubSetup();
  const a = await connect('a');
  await a.say({ type: 'friend-request', uid: 'c' }); // Клара не в сети
  assert.deepStrictEqual(calls.notify, [{ uid: 'c', kind: 'friend-request', nick: 'Anna', from: 'a' }]);
  calls.notify.length = 0;
  await a.say({ type: 'friend-request', uid: 'b' }); // с Борисом они уже друзья
  assert.strictEqual(a.last('friend-result').result, 'friend');
  assert.strictEqual(calls.notify.length, 0);
});

test('friend request to an online person: no push while visible, push after minimizing', async () => {
  const { connect, calls, data } = hubSetup();
  data.delete('friendships/a_b');
  const a = await connect('a');
  const b = await connect('b');
  await a.say({ type: 'friend-request', uid: 'b' });
  assert.strictEqual(calls.notify.length, 0);
  await b.say({ type: 'friend-decline', uid: 'a' });
  await b.say({ type: 'visibility', visible: false });
  await a.say({ type: 'friend-request', uid: 'b' });
  assert.deepStrictEqual(calls.notify.map((call) => [call.uid, call.kind]), [['b', 'friend-request']]);
  await b.say({ type: 'visibility', visible: true });
  assert.strictEqual(b.last('error'), undefined); // visibility не отвечает ошибками
});

test('accepting a request and a mutual request both tell the other person by push', async () => {
  const { connect, calls, data } = hubSetup();
  data.delete('friendships/a_b');
  const a = await connect('a');
  await a.say({ type: 'friend-request', uid: 'c' });
  calls.notify.length = 0;
  const c = await connect('c');
  await c.say({ type: 'visibility', visible: false });
  await c.say({ type: 'friend-accept', uid: 'a' });
  await a.say({ type: 'visibility', visible: false });
  await c.say({ type: 'friend-remove', uid: 'a' });
  calls.notify.length = 0;
  await a.say({ type: 'friend-request', uid: 'c' }); // Анна снова просит
  assert.strictEqual(calls.notify.length, 1); // Клара свернула приложение: пуш о новой заявке
  calls.notify.length = 0;
  await c.say({ type: 'friend-request', uid: 'a' }); // встречная заявка: автоматически принята, Анна (свёрнута) получает пуш
  assert.deepStrictEqual(calls.notify.map((call) => [call.uid, call.kind, call.nick]), [['a', 'friend-accepted', 'Clara']]);
});

test('invite to an offline friend: allowed only if the friend has a device for push', async () => {
  const withTokens = hubSetup({ tokens: ['b'] });
  const a1 = await withTokens.connect('a');
  await a1.say({ type: 'invite-send', uid: 'b', roomCode: 'ABC', clientId: 'client-a' });
  assert.strictEqual(a1.last('invite-result').result, 'sent');
  assert.deepStrictEqual(withTokens.calls.notify.map((call) => [call.uid, call.kind, call.nick]), [['b', 'invite', 'Anna']]);
  // Борис открыл приложение: приглашение ждало его и приходит сразу
  const b = await withTokens.connect('b');
  assert.strictEqual(b.last('invites').invites.length, 1);
  assert.strictEqual(b.last('invites').invites[0].nick, 'Anna');

  const noTokens = hubSetup({ tokens: [] });
  const a2 = await noTokens.connect('a');
  await a2.say({ type: 'invite-send', uid: 'b', roomCode: 'ABC', clientId: 'client-a' });
  assert.strictEqual(a2.last('error').code, 'friend-offline');
  assert.strictEqual(noTokens.calls.notify.length, 0);

  const noPush = hubSetup({ withPush: false });
  const a3 = await noPush.connect('a');
  await a3.say({ type: 'invite-send', uid: 'b', roomCode: 'ABC', clientId: 'client-a' });
  assert.strictEqual(a3.last('error').code, 'friend-offline'); // без push всё как раньше
});

test('invite to an online friend: no push while the app is on screen, push once it is minimized', async () => {
  const { connect, calls, clock } = hubSetup({ tokens: ['b'] });
  const a = await connect('a');
  const b = await connect('b');
  await a.say({ type: 'invite-send', uid: 'b', roomCode: 'ABC', clientId: 'client-a' });
  assert.strictEqual(a.last('invite-result').result, 'sent');
  assert.strictEqual(b.last('invite').invite.nick, 'Anna'); // приглашение видно внутри приложения
  assert.strictEqual(calls.notify.length, 0);
  await b.say({ type: 'visibility', visible: false });
  clock.t += 21000; // пауза между приглашениями одному другу
  await a.say({ type: 'invite-send', uid: 'b', roomCode: 'ABC', clientId: 'client-a' });
  assert.strictEqual(a.last('invite-result').result, 'sent');
  assert.deepStrictEqual(calls.notify.map((call) => [call.uid, call.kind, call.nick]), [['b', 'invite', 'Anna']]);
});

test('push-register and push-unregister go to the push module under the authenticated uid; without push they are ignored silently', async () => {
  const { connect, calls } = hubSetup();
  const a = await connect('a');
  await a.say({ type: 'push-register', token: TOKEN_A, lang: 'uk', uid: 'someone-else' });
  await a.say({ type: 'push-unregister', token: TOKEN_A });
  assert.deepStrictEqual(calls.register, [{ uid: 'a', token: TOKEN_A, lang: 'uk' }]);
  assert.deepStrictEqual(calls.unregister, [{ uid: 'a', token: TOKEN_A }]);
  const stranger = new EventEmitter();
  stranger.out = []; stranger.send = (text) => stranger.out.push(JSON.parse(text));
  hubSetup().hub.handleConnection(stranger);
  stranger.emit('message', JSON.stringify({ type: 'push-register', token: TOKEN_A }));
  assert.strictEqual(stranger.out[0].code, 'not-authed'); // без входа токен не принимается

  const noPush = hubSetup({ withPush: false });
  const b = await noPush.connect('b');
  await b.say({ type: 'push-register', token: TOKEN_A, lang: 'en' });
  assert.strictEqual(b.last('error'), undefined);
});
