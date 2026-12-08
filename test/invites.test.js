'use strict';
// Запуск: node --test test/invites.test.js (заглушки Firestore и сокетов, firebase-admin не нужен)
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createFriendHub } = require('../friends');

function fakeDb(data) {
  const matches = (col) => [...data.keys()].filter((key) => key.startsWith(`${col}/`));
  const snapOf = (key) => ({ id: key.split('/')[1], exists: data.has(key), data: () => structuredClone(data.get(key)) });
  const query = (col, filters, max) => ({
    where: (field, op, value) => query(col, [...filters, { field, op, value }], max),
    limit: (n) => query(col, filters, n),
    get: async () => {
      const docs = matches(col).map(snapOf).filter((doc) => filters.every(({ field, op, value }) => (op === '==' ? doc.data()[field] === value : doc.data()[field]?.includes(value))));
      return { docs: max ? docs.slice(0, max) : docs };
    }
  });
  return {
    collection: (col) => ({ ...query(col, [], 0), doc: (id) => ({ col, id, key: `${col}/${id}`, get: async () => snapOf(`${col}/${id}`) }) }),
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

// Фальшивые часы и сервер комнат: room code -> { name, hasPassword, locked, max, members: Set<clientId> }.
function setup() {
  const data = new Map();
  for (const [uid, nick] of [['a', 'Anna'], ['b', 'Boris'], ['c', 'Clara'], ['d', 'Dan']]) {
    data.set(`users/${uid}`, { nick, nickLower: nick.toLowerCase(), emailLower: `${uid}@x.com` });
    data.set(`nicks/${nick.toLowerCase()}`, { uid });
  }
  for (const [x, y] of [['a', 'b'], ['a', 'd']]) data.set(`friendships/${[x, y].sort().join('_')}`, { users: [x, y].sort(), status: 'accepted' });
  data.set('friendships/a_c', { users: ['a', 'c'], status: 'pending', from: 'a' });
  const accounts = {
    verifyToken: async (token) => ({ uid: String(token), email: `${token}@x.com`, emailVerified: true }),
    getProfile: async (user) => ({ uid: user.uid, nick: data.get(`users/${user.uid}`)?.nick || null })
  };
  const clock = { t: 1000000 };
  const rooms = new Map([['ROOM01', { name: 'Evening', hasPassword: true, locked: false, full: false, clients: new Set(['tab-a']) }]]);
  const gate = {
    member: (code, clientId) => { const r = rooms.get(String(code).trim().toUpperCase()); return r && r.clients.has(clientId) ? { code: String(code).trim().toUpperCase(), name: r.name, hasPassword: r.hasPassword, locked: r.locked, full: r.full } : null; },
    exists: (code) => rooms.has(code)
  };
  const hub = createFriendHub({ db: fakeDb(data), accounts, rooms: gate, now: () => clock.t });
  const connect = async (token) => {
    const socket = new EventEmitter();
    socket.out = [];
    socket.send = (text) => socket.out.push(JSON.parse(text));
    hub.handleConnection(socket);
    socket.say = async (message) => { socket.emit('message', JSON.stringify(message)); await new Promise((resolve) => setTimeout(resolve, 15)); };
    socket.all = (type) => socket.out.filter((message) => message.type === type);
    socket.last = (type) => [...socket.out].reverse().find((message) => message.type === type);
    await socket.say({ type: 'auth', token });
    return socket;
  };
  return { hub, rooms, clock, connect };
}
const send = (to, extra = {}) => ({ type: 'invite-send', uid: to, roomCode: 'ROOM01', clientId: 'tab-a', ...extra });

test('invite goes to an online friend and carries room info', async () => {
  const { hub, connect } = setup();
  const a = await connect('a'); const b = await connect('b');
  await a.say(send('b'));
  assert.deepStrictEqual(a.last('invite-result'), { type: 'invite-result', uid: 'b', result: 'sent' });
  const { invite } = b.last('invite');
  assert.strictEqual(invite.nick, 'Anna'); assert.strictEqual(invite.roomCode, 'ROOM01'); assert.strictEqual(invite.roomName, 'Evening');
  assert.strictEqual(invite.hasPassword, true); assert.strictEqual(invite.expiresInMs, 600000);
  assert.ok(!JSON.stringify(invite).includes('tab-a'), 'clientId is never sent to the friend');
  hub.close();
});

test('rejects: not in room, stranger clientId, not friends, pending request, offline, self', async () => {
  const { hub, rooms, connect } = setup();
  const a = await connect('a'); const b = await connect('b'); const c = await connect('c'); await connect('d');
  await a.say(send('b', { clientId: 'someone-else' }));
  assert.strictEqual(a.last('error').code, 'not-in-room');
  await a.say(send('b', { roomCode: 'NOPE99' }));
  assert.strictEqual(a.last('error').code, 'not-in-room');
  await a.say(send('c'));
  assert.strictEqual(a.last('error').code, 'not-friends', 'pending request is not friendship');
  await c.say(send('a'));
  assert.strictEqual(c.last('error').code, 'not-friends', 'even with a leaked clientId a non-friend cannot invite');
  await a.say(send('a'));
  assert.strictEqual(a.last('error').code, 'invalid');
  await a.say({ type: 'invite-send', uid: 'b', roomCode: 'ROOM01' });
  assert.strictEqual(a.last('error').code, 'invalid');
  rooms.get('ROOM01').locked = true;
  await a.say(send('b'));
  assert.strictEqual(a.last('error').code, 'room-locked');
  rooms.get('ROOM01').locked = false; rooms.get('ROOM01').full = true;
  await a.say(send('b'));
  assert.strictEqual(a.last('error').code, 'room-full');
  rooms.get('ROOM01').full = false;
  b.emit('close');
  await a.say(send('b'));
  assert.strictEqual(a.last('error').code, 'friend-offline');
  assert.strictEqual(b.all('invite').length, 0);
  hub.close();
});

test('cooldown for the same friend, rate limit overall, pending cap', async () => {
  const { hub, clock, connect } = setup();
  const a = await connect('a'); const b = await connect('b');
  await a.say(send('b'));
  await a.say(send('b'));
  assert.strictEqual(a.last('error').code, 'invite-cooldown');
  clock.t += 21000;
  await a.say(send('b'));
  assert.strictEqual(a.all('invite-result').length, 2);
  assert.strictEqual(b.all('invite-cancel').filter((m) => m.reason === 'replaced').length, 1, 'new invite replaces the old one');
  // общий лимит: 10 в минуту (два уже потрачены)
  let limited = false;
  for (let i = 0; i < 12 && !limited; i += 1) { clock.t += 21000 * 0; await a.say(send('d')); if (a.last('error')?.code === 'rate-limit') limited = true; }
  assert.ok(limited, 'rate limit kicks in');
  hub.close();
});

test('invite lives limited time and disappears when the room is closed', async () => {
  const { hub, rooms, clock, connect } = setup();
  const a = await connect('a'); const b = await connect('b'); const d = await connect('d');
  await a.say(send('b'));
  clock.t += 601000;
  hub.sweepInvites();
  assert.strictEqual(b.last('invite-cancel').reason, 'expired');
  clock.t += 25000;
  await a.say(send('b')); await a.say(send('d'));
  hub.roomClosed('ROOM01');
  assert.strictEqual(b.all('invite-cancel').at(-1).reason, 'closed');
  assert.strictEqual(d.last('invite-cancel').reason, 'closed');
  // сервер подметает приглашения в комнаты, которых нет, даже без явного события
  clock.t += 25000;
  await a.say(send('b'));
  rooms.delete('ROOM01');
  hub.sweepInvites();
  assert.strictEqual(b.all('invite-cancel').at(-1).reason, 'closed');
  hub.close();
});

test('decline, reconnect delivers pending invites, unfriend drops them', async () => {
  const { hub, clock, connect } = setup();
  const a = await connect('a'); const b = await connect('b');
  await a.say(send('b'));
  const id = b.last('invite').invite.id;
  await b.say({ type: 'invite-decline', id: 'nope' });
  assert.strictEqual(b.last('error').code, 'not-found');
  await a.say({ type: 'invite-decline', id });
  assert.strictEqual(a.last('error').code, 'not-found', 'only the recipient can decline');
  // b переподключается (второе соединение): приглашение приходит списком
  b.emit('close');
  const b2 = await connect('b');
  assert.strictEqual(b2.last('invites').invites[0].id, id);
  await b2.say({ type: 'invite-decline', id });
  assert.strictEqual(b2.last('invite-cancel').reason, 'declined');
  await b2.say({ type: 'invite-decline', id });
  assert.strictEqual(b2.last('error').code, 'not-found');
  // дружба закончилась: приглашения между ними исчезают
  clock.t += 21000;
  await a.say(send('b'));
  assert.strictEqual(a.last('invite-result').result, 'sent');
  await a.say({ type: 'friend-remove', uid: 'b' });
  assert.strictEqual(b2.all('invite-cancel').at(-1).reason, 'unfriended');
  clock.t += 21000;
  await a.say(send('b'));
  assert.strictEqual(a.last('error').code, 'not-friends');
  hub.close();
});

test('invites are disabled without a rooms gate', async () => {
  const data = new Map([['users/a', { nick: 'Anna' }], ['users/b', { nick: 'Boris' }], ['friendships/a_b', { users: ['a', 'b'], status: 'accepted' }]]);
  const accounts = { verifyToken: async (t) => ({ uid: t, emailVerified: true }), getProfile: async (u) => ({ nick: data.get(`users/${u.uid}`).nick }) };
  const hub = createFriendHub({ db: fakeDb(data), accounts });
  const socket = new EventEmitter(); socket.out = []; socket.send = (t) => socket.out.push(JSON.parse(t));
  hub.handleConnection(socket);
  socket.emit('message', JSON.stringify({ type: 'auth', token: 'a' })); await new Promise((r) => setTimeout(r, 15));
  socket.emit('message', JSON.stringify(send('b'))); await new Promise((r) => setTimeout(r, 15));
  assert.strictEqual(socket.out.at(-1).code, 'invalid');
  hub.close();
});
