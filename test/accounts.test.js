'use strict';
// Запуск: node --test test/accounts.test.js   (нужен только Node 18+, firebase-admin не нужен: используется заглушка)
const test = require('node:test');
const assert = require('node:assert');
const { createAccounts, parseWebConfig, parseServiceAccount, normalizeNick } = require('../accounts');

function fakeDb() {
  const data = new Map();
  const ref = (col, id) => ({ col, id, key: `${col}/${id}` });
  const snap = (key) => ({ exists: data.has(key), data: () => structuredClone(data.get(key)) });
  const db = {
    collection: (col) => ({ doc: (id) => ({ ...ref(col, id), get: async () => snap(`${col}/${id}`) }) }),
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        get: async (r) => snap(r.key),
        set: (r, value, options) => writes.push(() => data.set(r.key, options?.merge ? { ...(data.get(r.key) || {}), ...value } : value)),
        delete: (r) => writes.push(() => data.delete(r.key))
      };
      await fn(tx);
      for (const apply of writes) apply();
    }
  };
  return { db, data };
}

const users = {
  a: { uid: 'a', email: 'A@Example.com', email_verified: true },
  b: { uid: 'b', email: 'b@example.com', email_verified: true },
  c: { uid: 'c', email: 'c@example.com', email_verified: false }
};
const auth = { verifyIdToken: async (token) => { if (!users[token]) throw new Error('bad'); return users[token]; } };
const req = (token) => ({ headers: token ? { authorization: `Bearer ${token}` } : {} });

test('nick rules', () => {
  assert.strictEqual(normalizeNick(' Ярик_7 ').nickLower, 'ярик_7');
  for (const bad of ['ab', 'a b c', 'x'.repeat(21), 'a/b', '__abc__', 'Admin', '']) assert.throws(() => normalizeNick(bad));
});

test('config parsing', () => {
  const js = 'const firebaseConfig = {\n  apiKey: "AIza123",\n  authDomain: "x.firebaseapp.com",\n  projectId: "x",\n  appId: "1:2:web:3"\n};';
  assert.deepStrictEqual(parseWebConfig(js), { apiKey: 'AIza123', authDomain: 'x.firebaseapp.com', projectId: 'x', appId: '1:2:web:3' });
  assert.strictEqual(parseWebConfig('{"apiKey":"k","projectId":"p","appId":"a","evil":"x"}').evil, undefined);
  assert.strictEqual(parseWebConfig('nonsense'), null);
  const key = { private_key: 'k', client_email: 'e@x' };
  assert.ok(parseServiceAccount(JSON.stringify(key)));
  assert.ok(parseServiceAccount(Buffer.from(JSON.stringify(key)).toString('base64')));
  assert.strictEqual(parseServiceAccount('{}'), null);
});

test('profile and nickname flow', async () => {
  const { db, data } = fakeDb();
  const accounts = createAccounts({ auth, db, webConfig: {} });
  await assert.rejects(accounts.authenticate(req()), { status: 401 });
  await assert.rejects(accounts.authenticate(req('zzz')), { status: 401 });
  const a = await accounts.authenticate(req('a'));
  assert.strictEqual((await accounts.getProfile(a)).nick, null);
  assert.strictEqual((await accounts.setNick(a, 'Yarik')).nick, 'Yarik');
  assert.strictEqual(data.get('users/a').emailLower, 'a@example.com');
  assert.deepStrictEqual(data.get('nicks/yarik'), { uid: 'a' });
  // чужой ник занят, регистр не важен
  const b = await accounts.authenticate(req('b'));
  await assert.rejects(accounts.setNick(b, 'YARIK'), { code: 'nick-taken' });
  // свой ник можно менять на тот же регистр, смена освобождает старый
  await accounts.setNick(a, 'YARIK');
  await accounts.setNick(a, 'Yarik2');
  assert.ok(!data.has('nicks/yarik'));
  assert.strictEqual((await accounts.setNick(b, 'yarik')).nick, 'yarik');
  // без подтверждённой почты ник нельзя
  const c = await accounts.authenticate(req('c'));
  await assert.rejects(accounts.setNick(c, 'Carl'), { code: 'email-not-verified' });
});

test('setupAccounts: модульный загрузчик включает аккаунты', () => {
  const { setupAccounts } = require('../accounts');
  const routes = [];
  const app = { get: (p) => routes.push(p), use: (p) => routes.push(p) };
  const express = { Router: () => ({ use() {}, get() {}, post() {} }), json: () => () => {} };
  const sa = JSON.stringify({ private_key: 'k', client_email: 'e@x' });
  const web = JSON.stringify({ apiKey: 'a', projectId: 'p', appId: 'i' });
  const log = console.log; const lines = []; console.log = (l) => lines.push(l);
  try {
    const ok = setupAccounts(app, express, { FIREBASE_SERVICE_ACCOUNT: sa, FIREBASE_WEB_CONFIG: web }, () => ({ init: () => ({ auth: {}, db: {} }) }));
    assert.ok(ok && ok.enabled);
    assert.ok(lines.some((l) => l.includes('[account] enabled')));
    const bad = setupAccounts(app, express, { FIREBASE_SERVICE_ACCOUNT: sa, FIREBASE_WEB_CONFIG: web }, () => { throw new Error('unsupported'); });
    assert.equal(bad, null);
    assert.ok(lines.some((l) => l.includes('load failed')));
  } finally { console.log = log; }
});

test('desktop token: только для вошедшего и только для своего uid', async () => {
  const { db } = fakeDb();
  const minted = [];
  const accounts = createAccounts({ auth: { ...auth, createCustomToken: async (uid) => { minted.push(uid); return `custom-${uid}`; } }, db, webConfig: {} });
  const a = await accounts.authenticate(req('a'));
  assert.strictEqual(await accounts.desktopToken(a), 'custom-a');
  assert.deepStrictEqual(minted, ['a']);
  const c = await accounts.authenticate(req('c')); // почта не подтверждена
  await assert.rejects(accounts.desktopToken(c), { status: 403, code: 'email-not-verified' });
  assert.deepStrictEqual(minted, ['a']);
  for (let i = 0; i < 9; i += 1) await accounts.desktopToken(a); // всего 10 в минуту
  await assert.rejects(accounts.desktopToken(a), { status: 429 });
});
