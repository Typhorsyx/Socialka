'use strict';
// Запуск: node --test test/account-delete.test.js
// Удаление аккаунта: чистятся профиль, ник, дружбы, push-токены, запись в Auth; чужие данные не трогаются.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const { createAccounts } = require('../accounts');
const { createFriendHub } = require('../friends');

function fakeDb(initial) {
  const data = new Map(Object.entries(initial));
  const docRef = (col, id) => ({
    get: async () => ({ exists: data.has(`${col}/${id}`), data: () => structuredClone(data.get(`${col}/${id}`)) }),
    set: async (value) => { data.set(`${col}/${id}`, value); },
    delete: async () => { data.delete(`${col}/${id}`); }
  });
  const db = {
    collection: (col) => ({
      doc: (id) => docRef(col, id),
      where: (field, op, value) => ({
        get: async () => ({
          docs: [...data.entries()].filter(([key, row]) => key.startsWith(`${col}/`) && (op === 'array-contains' ? row[field]?.includes(value) : row[field] === value))
            .map(([key, row]) => ({ id: key.slice(col.length + 1), data: () => row, ref: docRef(col, key.slice(col.length + 1)) }))
        })
      })
    })
  };
  return { db, data };
}

function setup() {
  const { db, data } = fakeDb({
    'users/a': { nick: 'Alice', nickLower: 'alice', avatar: Buffer.from('x') },
    'users/b': { nick: 'Bob', nickLower: 'bob' },
    'nicks/alice': { uid: 'a' },
    'nicks/bob': { uid: 'b' },
    'friendships/a_b': { users: ['a', 'b'], status: 'accepted' },
    'friendships/b_c': { users: ['b', 'c'], status: 'accepted' },
    'pushTokens/t1': { uid: 'a', token: 'x' },
    'pushTokens/t2': { uid: 'b', token: 'y' }
  });
  const deleted = [];
  const auth = {
    verifyIdToken: async (token) => { if (token === 'tok-a') return { uid: 'a', email: 'a@x.com', email_verified: true }; throw new Error('bad'); },
    deleteUser: async (uid) => { deleted.push(uid); }
  };
  const accounts = createAccounts({ auth, db, webConfig: { apiKey: 'k', projectId: 'p', appId: 'i' } });
  return { accounts, data, deleted };
}

test('deleteAccount: убирает всё своё и не трогает чужое', async () => {
  const { accounts, data, deleted } = setup();
  const hooked = [];
  accounts.onAccountDeleted = (uid) => hooked.push(uid);
  await accounts.deleteAccount({ uid: 'a', email: 'a@x.com', emailVerified: true });
  assert.deepEqual([...data.keys()].sort(), ['friendships/b_c', 'nicks/bob', 'pushTokens/t2', 'users/b']);
  assert.deepEqual(deleted, ['a']);
  assert.deepEqual(hooked, ['a']);
});

test('DELETE /api/account: нужен токен и подтверждение', async () => {
  const { accounts, data, deleted } = setup();
  const app = express();
  accounts.register(app, express);
  const server = await new Promise((resolve) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/account`;
  const call = (headers, body) => fetch(base, { method: 'DELETE', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    assert.equal((await call({}, { confirm: 'delete' })).status, 401);
    assert.equal((await call({ Authorization: 'Bearer nope' }, { confirm: 'delete' })).status, 401);
    const noConfirm = await call({ Authorization: 'Bearer tok-a' }, {});
    assert.equal(noConfirm.status, 400);
    assert.ok(data.has('users/a') && deleted.length === 0);
    const ok = await call({ Authorization: 'Bearer tok-a' }, { confirm: 'delete' });
    assert.equal(ok.status, 200);
    assert.ok(!data.has('users/a') && deleted[0] === 'a');
  } finally { server.close(); }
});

test('friendHub.accountDeleted: закрывает сокеты, снимает приглашения, друзьям приходит новый список', async () => {
  const { db } = fakeDb({
    'users/a': { nick: 'Alice' }, 'users/b': { nick: 'Bob' },
    'friendships/a_b': { users: ['a', 'b'], status: 'accepted' }
  });
  const accounts = { verifyToken: async (token) => ({ uid: token, email: '', emailVerified: true }), getProfile: async (user) => ({ uid: user.uid, nick: user.uid === 'a' ? 'Alice' : 'Bob', avatar: null }) };
  const hub = createFriendHub({ db, accounts });
  const mk = () => {
    const socket = { readyState: 1, sent: [], handlers: {}, closed: false,
      send(raw) { this.sent.push(JSON.parse(raw)); }, on(event, fn) { this.handlers[event] = fn; }, close() { this.closed = true; } };
    hub.handleConnection(socket);
    return socket;
  };
  const sa = mk(); const sb = mk();
  await sa.handlers.message(JSON.stringify({ type: 'auth', token: 'a' }));
  await sb.handlers.message(JSON.stringify({ type: 'auth', token: 'b' }));
  sb.sent.length = 0;
  // аккаунт удалён: запись дружбы уже стёрта сервером аккаунтов
  const friendshipGone = db.collection('friendships').doc('a_b').delete();
  await friendshipGone;
  hub.accountDeleted('a');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(sa.closed);
  assert.ok(sa.sent.some((m) => m.type === 'account-deleted'));
  const update = sb.sent.find((m) => m.type === 'friends');
  assert.ok(update && update.friends.length === 0);
  hub.close();
});
