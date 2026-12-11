'use strict';
// Запуск: node --test test/friends.test.js (заглушки Firestore и сокетов, firebase-admin не нужен)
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

function setup() {
  const data = new Map();
  for (const [uid, nick, email] of [['a', 'Anna', 'anna@x.com'], ['b', 'Boris', 'boris@x.com'], ['c', 'Clara', 'clara@x.com']]) {
    data.set(`users/${uid}`, { nick, nickLower: nick.toLowerCase(), emailLower: email });
    data.set(`nicks/${nick.toLowerCase()}`, { uid });
  }
  const accounts = {
    verifyToken: async (token) => { if (!token) throw Object.assign(new Error('x'), { code: 'no-token' }); const [uid, verified] = String(token).split(':');  return { uid, email: `${uid}@x.com`, emailVerified: verified !== 'unverified' }; },
    getProfile: async (user) => ({ uid: user.uid, nick: data.get(`users/${user.uid}`)?.nick || null })
  };
  const hub = createFriendHub({ db: fakeDb(data), accounts });
  const connect = async (token) => {
    const socket = new EventEmitter();
    socket.out = [];
    socket.send = (text) => socket.out.push(JSON.parse(text));
    hub.handleConnection(socket);
    socket.say = async (message) => { socket.emit('message', JSON.stringify(message)); await new Promise((resolve) => setTimeout(resolve, 20)); };
    await socket.say({ type: 'auth', token });
    socket.last = (type) => [...socket.out].reverse().find((message) => message.type === type);
    return socket;
  };
  return { data, hub, connect };
}

test('auth rules', async () => {
  const { connect } = setup();
  assert.strictEqual((await connect('')).last('auth-error').code, 'no-token');
  assert.strictEqual((await connect('a:unverified')).last('auth-error').code, 'email-not-verified');
  assert.strictEqual((await connect('zz')).last('auth-error').code, 'profile-incomplete');
  const ok = await connect('a');
  assert.strictEqual(ok.last('auth-ok').nick, 'Anna');
  const stranger = new EventEmitter(); stranger.out = []; stranger.send = (t) => stranger.out.push(JSON.parse(t));
  const { hub } = setup(); hub.handleConnection(stranger); stranger.emit('message', JSON.stringify({ type: 'friends-get' }));
  assert.strictEqual(stranger.out[0].code, 'not-authed');
});

test('search by nick only, exact, email search is closed, never exposes email', async () => {
  const { connect } = setup();
  const a = await connect('a');
  await a.say({ type: 'friends-search', query: 'BORIS', id: 1 });
  assert.deepStrictEqual(a.last('search-result').results, [{ uid: 'b', nick: 'Boris', relation: 'none' }]);
  await a.say({ type: 'friends-search', query: 'Boris@X.com', id: 2 });
  assert.deepStrictEqual(a.last('search-result').results, []);
  assert.ok(!JSON.stringify(a.out).includes('boris@x.com'));
  await a.say({ type: 'friends-search', query: 'Bor', id: 3 });
  assert.deepStrictEqual(a.last('search-result').results, []);
  await a.say({ type: 'friends-search', query: 'Anna', id: 4 });
  assert.deepStrictEqual(a.last('search-result').results, []);
  await a.say({ type: 'friends-search', query: 'ab', id: 5 });
  assert.strictEqual(a.last('error').code, 'query-short');
});

test('request, accept, presence, remove', async () => {
  const { connect, data } = setup();
  const a = await connect('a');
  const b = await connect('b');
  await a.say({ type: 'friend-request', uid: 'b' });
  assert.strictEqual(a.last('friend-result').result, 'sent');
  assert.deepStrictEqual(a.last('friends').outgoing, [{ uid: 'b', nick: 'Boris' }]);
  assert.deepStrictEqual(b.last('friends').incoming, [{ uid: 'a', nick: 'Anna' }]);
  await a.say({ type: 'friend-request', uid: 'b' });
  assert.strictEqual(a.last('friend-result').result, 'exists');
  await a.say({ type: 'friend-accept', uid: 'b' }); // отправитель не может принять свой запрос
  assert.strictEqual(a.last('error').code, 'not-found');
  await b.say({ type: 'friend-accept', uid: 'a' });
  assert.deepStrictEqual(b.last('friends').friends, [{ uid: 'a', nick: 'Anna', online: true }]);
  assert.deepStrictEqual(a.last('friends').friends, [{ uid: 'b', nick: 'Boris', online: true }]);
  b.emit('close');
  assert.deepStrictEqual(a.last('presence'), { type: 'presence', uid: 'b', online: false });
  const b2 = await connect('b');
  assert.deepStrictEqual(a.last('presence'), { type: 'presence', uid: 'b', online: true });
  assert.strictEqual(b2.last('friends').friends[0].online, true);
  await a.say({ type: 'friend-remove', uid: 'b' });
  assert.deepStrictEqual(a.last('friends').friends, []);
  assert.ok(![...data.keys()].some((key) => key.startsWith('friendships/')));
});

test('decline, cancel, mutual request auto-accepts, limits', async () => {
  const { connect, data } = setup();
  const a = await connect('a'); const b = await connect('b'); const c = await connect('c');
  await a.say({ type: 'friend-request', uid: 'b' });
  await b.say({ type: 'friend-decline', uid: 'a' });
  assert.deepStrictEqual(b.last('friends').incoming, []);
  await a.say({ type: 'friend-request', uid: 'c' });
  await a.say({ type: 'friend-cancel', uid: 'c' });
  assert.deepStrictEqual(c.last('friends').incoming, []);
  await a.say({ type: 'friend-request', uid: 'b' });
  await b.say({ type: 'friend-request', uid: 'a' });
  assert.strictEqual(b.last('friend-result').result, 'accepted');
  assert.strictEqual(a.last('friends').friends.length, 1);
  await a.say({ type: 'friend-request', uid: 'a' });
  assert.strictEqual(a.last('error').code, 'self');
  await a.say({ type: 'friend-request', uid: 'ghost' });
  assert.strictEqual(a.last('error').code, 'user-not-found');
  for (let i = 0; i < 200; i += 1) data.set(`friendships/a_x${i}`, { users: ['a', `x${i}`], status: 'pending', from: 'a' });
  await a.say({ type: 'friend-request', uid: 'c' });
  assert.strictEqual(a.last('error').code, 'friends-limit');
});

test('rate limit', async () => {
  const { connect } = setup();
  const a = await connect('a');
  for (let i = 0; i < 45; i += 1) a.emit('message', JSON.stringify({ type: 'friends-get' }));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(a.out.some((message) => message.code === 'rate-limit'));
});
