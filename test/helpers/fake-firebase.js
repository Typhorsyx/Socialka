'use strict';
// Подключается через `node -r`: подменяет firebase-admin заглушкой, чтобы проверить сервер с аккаунтами без настоящего Firebase.
// Токены: "tok-a" и "tok-b" — подтверждённые пользователи a и b, "tok-c" — неподтверждённый. У пользователя a уже есть фото.
const Module = require('node:module');
const data = new Map();
const photo = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x4A, 0x46, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0xC0, 0x00, 0xC0, 0x01, 0x01, 0x11, 0x00]), Buffer.alloc(40, 7), Buffer.from([0xFF, 0xD9])]);
data.set('users/a', { nick: 'Alice', nickLower: 'alice', avatar: photo, avatarAt: 111 });
if (process.env.FAKE_ANIM_FILE) { const fs = require('node:fs'); data.get('users/a').avatarAnim = fs.readFileSync(process.env.FAKE_ANIM_FILE); }
data.set('users/b', { nick: 'Bob', nickLower: 'bob' });
data.set('users/c', { nick: 'Carl', nickLower: 'carl' });
const users = {
  'tok-a': { uid: 'a', email: 'a@x.com', email_verified: true },
  'tok-b': { uid: 'b', email: 'b@x.com', email_verified: true },
  'tok-c': { uid: 'c', email: 'c@x.com', email_verified: false }
};
const query = () => ({ where: () => query(), get: async () => ({ docs: [], empty: true }), limit: () => query() });
const db = {
  collection: (col) => ({
    doc: (id) => ({ key: `${col}/${id}`, get: async () => ({ exists: data.has(`${col}/${id}`), data: () => data.get(`${col}/${id}`) }), set: async (value, options) => { data.set(`${col}/${id}`, options?.merge ? { ...(data.get(`${col}/${id}`) || {}), ...value } : value); } }),
    where: () => query()
  })
};
const fakes = {
  'firebase-admin/app': { cert: (x) => x, initializeApp: () => ({}) },
  'firebase-admin/auth': { getAuth: () => ({ verifyIdToken: async (token) => { if (!users[token.replace(/^tok-/, 'tok-')]) throw new Error('bad'); return users[token]; } }) },
  'firebase-admin/firestore': { getFirestore: () => db },
  'firebase-admin/messaging': { getMessaging: () => null }
};
const originalLoad = Module._load;
Module._load = function patched(request, ...rest) { return fakes[request] || originalLoad.call(this, request, ...rest); };
