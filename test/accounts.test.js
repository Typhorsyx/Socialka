'use strict';
// Запуск: node --test test/accounts.test.js   (нужен только Node 18+, firebase-admin не нужен: используется заглушка)
const test = require('node:test');
const assert = require('node:assert');
const { createAccounts, parseWebConfig, parseServiceAccount, normalizeNick, inspectJpeg } = require('../accounts');

function fakeDb() {
  const data = new Map();
  const ref = (col, id) => ({ col, id, key: `${col}/${id}` });
  const snap = (key) => ({ exists: data.has(key), data: () => structuredClone(data.get(key)) });
  const db = {
    collection: (col) => ({ doc: (id) => ({ ...ref(col, id), get: async () => snap(`${col}/${id}`), set: async (value, options) => { data.set(`${col}/${id}`, options?.merge ? { ...(data.get(`${col}/${id}`) || {}), ...value } : value); } }) }),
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
  assert.strictEqual(data.get('users/a').emailLower, undefined);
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
  const express = { Router: () => ({ use() {}, get() {}, post() {}, put() {}, delete() {} }), json: () => () => {}, raw: () => () => {} };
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

// Минимальный настоящий JPEG нужного размера: SOI, SOF0 с размерами, заполнение, EOI.
function fakeJpeg(width = 192, height = 192, extra = 40) {
  const sof = Buffer.from([0xFF, 0xC0, 0x00, 0x0B, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x01, 0x01, 0x11, 0x00]);
  return Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x4A, 0x46]), sof, Buffer.alloc(extra, 7), Buffer.from([0xFF, 0xD9])]);
}

test('avatar: проверка JPEG', () => {
  assert.deepStrictEqual(inspectJpeg(fakeJpeg(192, 192)), { width: 192, height: 192 });
  assert.ok(inspectJpeg(fakeJpeg(256, 128)));
  assert.strictEqual(inspectJpeg(fakeJpeg(1024, 1024)), null); // слишком большая картинка
  assert.strictEqual(inspectJpeg(fakeJpeg(8, 8)), null);
  assert.strictEqual(inspectJpeg(fakeJpeg(192, 192, 50000)), null); // больше 40 КБ
  assert.strictEqual(inspectJpeg(Buffer.from('<svg onload=alert(1)></svg>'.repeat(3))), null);
  assert.strictEqual(inspectJpeg(Buffer.concat([fakeJpeg(), Buffer.from('x')])), null); // нет конца JPEG
  assert.strictEqual(inspectJpeg(Buffer.from([0x89, 0x50, 0x4E, 0x47, ...Buffer.alloc(40)])), null); // PNG
  assert.strictEqual(inspectJpeg('text'), null);
});

test('avatar: загрузка, выдача, удаление, оповещение друзей', async () => {
  const { db, data } = fakeDb();
  const accounts = createAccounts({ auth, db, webConfig: {} });
  const events = [];
  accounts.onAvatarChange = (uid, avatar) => events.push([uid, avatar]);
  const a = await accounts.authenticate(req('a'));
  assert.strictEqual((await accounts.getProfile(a)).avatar, null);
  assert.strictEqual(await accounts.getAvatar('a'), null);
  const photo = fakeJpeg();
  const profile = await accounts.setAvatar(a, photo);
  assert.ok(profile.avatar > 0);
  assert.deepStrictEqual(events, [['a', profile.avatar]]);
  assert.ok(Buffer.isBuffer(data.get('users/a').avatar) || data.get('users/a').avatar instanceof Uint8Array);
  const served = await accounts.getAvatar('a');
  assert.ok(Buffer.compare(served.bytes, photo) === 0);
  assert.strictEqual(served.at, profile.avatar);
  // ник и фото живут в одном документе и не затирают друг друга
  await accounts.setNick(a, 'Yarik');
  assert.strictEqual((await accounts.getProfile(a)).avatar, profile.avatar);
  assert.strictEqual(data.get('users/a').nick, 'Yarik');
  // чужие байты (не JPEG) не принимаются, документ не меняется
  await assert.rejects(accounts.setAvatar(a, Buffer.from('<html>'.repeat(20))), { status: 400, code: 'avatar-invalid' });
  assert.strictEqual((await accounts.getProfile(a)).avatar, profile.avatar);
  // без подтверждённой почты нельзя
  const c = await accounts.authenticate(req('c'));
  await assert.rejects(accounts.setAvatar(c, photo), { status: 403, code: 'email-not-verified' });
  // удаление
  assert.strictEqual((await accounts.removeAvatar(a)).avatar, null);
  assert.strictEqual(await accounts.getAvatar('a'), null);
  assert.deepStrictEqual(events[events.length - 1], ['a', null]);
  // ошибка в обработчике оповещения не ломает загрузку
  accounts.onAvatarChange = () => { throw new Error('boom'); };
  const log = console.log; console.log = () => {};
  try { assert.ok((await accounts.setAvatar(a, photo)).avatar); } finally { console.log = log; }
});

test('avatar: не больше 8 изменений в минуту', async () => {
  const { db } = fakeDb();
  const accounts = createAccounts({ auth, db, webConfig: {} });
  const a = await accounts.authenticate(req('a'));
  for (let i = 0; i < 8; i += 1) await accounts.setAvatar(a, fakeJpeg());
  await assert.rejects(accounts.setAvatar(a, fakeJpeg()), { status: 429 });
});

test('avatar: маршруты PUT / DELETE / GET через настоящий express', async () => {
  const express = require('express');
  const { db } = fakeDb();
  const accounts = createAccounts({ auth, db, webConfig: {}, clientIp: () => '1.2.3.4' });
  const app = express();
  accounts.register(app, express);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/account`;
  try {
    const photo = fakeJpeg();
    const headers = (token, type = 'image/jpeg') => ({ Authorization: `Bearer ${token}`, 'Content-Type': type });
    // без входа
    assert.strictEqual((await fetch(`${base}/avatar`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: photo })).status, 401);
    // не JPEG по типу содержимого
    assert.strictEqual((await fetch(`${base}/avatar`, { method: 'PUT', headers: headers('a', 'image/png'), body: photo })).status, 400);
    // слишком большое тело
    const big = await fetch(`${base}/avatar`, { method: 'PUT', headers: headers('a'), body: Buffer.alloc(60 * 1024, 1) });
    assert.strictEqual(big.status, 413);
    assert.strictEqual((await big.json()).error, 'too-large');
    // нормальная загрузка
    const put = await fetch(`${base}/avatar`, { method: 'PUT', headers: headers('a'), body: photo });
    assert.strictEqual(put.status, 200);
    const profile = await put.json();
    assert.ok(profile.avatar > 0);
    // выдача: правильная версия кэшируется надолго, неверная — нет
    const good = await fetch(`${base}/avatar/a?v=${profile.avatar}`);
    assert.strictEqual(good.status, 200);
    assert.strictEqual(good.headers.get('content-type'), 'image/jpeg');
    assert.match(good.headers.get('cache-control'), /immutable/);
    assert.ok(Buffer.compare(Buffer.from(await good.arrayBuffer()), photo) === 0);
    const stale = await fetch(`${base}/avatar/a?v=1`);
    assert.strictEqual(stale.headers.get('cache-control'), 'no-cache');
    await stale.arrayBuffer();
    // нет фото / странный uid
    assert.strictEqual((await fetch(`${base}/avatar/b`)).status, 404);
    assert.strictEqual((await fetch(`${base}/avatar/${'x'.repeat(200)}`)).status, 404);
    assert.strictEqual((await fetch(`${base}/avatar/a%2F..%2Fb`)).status, 404);
    // удаление: сначала нужен вход
    assert.strictEqual((await fetch(`${base}/avatar`, { method: 'DELETE' })).status, 401);
    const del = await fetch(`${base}/avatar`, { method: 'DELETE', headers: { Authorization: 'Bearer a' } });
    assert.strictEqual((await del.json()).avatar, null);
    assert.strictEqual((await fetch(`${base}/avatar/a`)).status, 404);
  } finally { server.close(); }
});

// Реальная анимированная гифка (sharp собирает её сам): 6 кадров 120x80.
async function makeGif(frames = 6) {
  const sharp = require('sharp');
  const raw = Buffer.alloc(120 * 80 * 4 * frames);
  for (let f = 0; f < frames; f += 1) {
    for (let i = 0; i < 120 * 80; i += 1) {
      const o = (f * 120 * 80 + i) * 4;
      raw[o] = (f * 40) % 256; raw[o + 1] = (i % 120) * 2; raw[o + 2] = 200; raw[o + 3] = 255;
    }
  }
  return sharp(raw, { raw: { width: 120, height: 80 * frames, channels: 4, pageHeight: 80 } }).gif({ loop: 0, delay: new Array(frames).fill(80) }).toBuffer();
}

test('avatar: GIF превращается в JPEG-кадр и анимированный WebP', async () => {
  const sharp = require('sharp');
  const { db, data } = fakeDb();
  const accounts = createAccounts({ auth, db, webConfig: {} });
  const a = await accounts.verifyToken('a');
  const gif = await makeGif();
  const profile = await accounts.setAvatar(a, gif);
  assert.ok(profile.avatar > 0);
  const doc = data.get('users/a');
  assert.ok(inspectJpeg(Buffer.from(doc.avatar)));
  const meta = await sharp(Buffer.from(doc.avatarAnim), { animated: true }).metadata();
  assert.strictEqual(meta.format, 'webp');
  assert.strictEqual(meta.pages, 6);
  assert.strictEqual(meta.width, 160);
  assert.ok(doc.avatarAnim.length < 300 * 1024);
  const served = await accounts.getAvatar('a');
  assert.ok(served.anim && served.bytes);
  // обычная фотка после гифки убирает анимацию, удаление чистит всё
  await accounts.setAvatar(a, fakeJpeg());
  assert.strictEqual(data.get('users/a').avatarAnim, null);
  await accounts.setAvatar(a, gif);
  await accounts.removeAvatar(a);
  assert.strictEqual(data.get('users/a').avatarAnim, null);
  // одиночный кадр: только JPEG, без анимации
  const still = await sharp({ create: { width: 90, height: 90, channels: 3, background: '#f00' } }).gif().toBuffer();
  await accounts.setAvatar(a, still);
  assert.strictEqual(data.get('users/a').avatarAnim, null);
  assert.ok(data.get('users/a').avatar);
  // битая «гифка» и слишком большая
  await assert.rejects(accounts.setAvatar(a, Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(100, 3)])), { status: 400, code: 'avatar-invalid' });
  await assert.rejects(accounts.setAvatar(a, Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(9 * 1024 * 1024)])), { status: 413, code: 'avatar-gif-too-big' });
});

test('avatar: маршрут GIF и выдача анимации по Accept', async () => {
  const express = require('express');
  const { db } = fakeDb();
  const accounts = createAccounts({ auth, db, webConfig: {}, clientIp: () => '1.2.3.4' });
  const app = express();
  accounts.register(app, express);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/account`;
  try {
    const put = await fetch(`${base}/avatar`, { method: 'PUT', headers: { Authorization: 'Bearer a', 'Content-Type': 'image/gif' }, body: await makeGif() });
    assert.strictEqual(put.status, 200);
    const { avatar } = await put.json();
    const anim = await fetch(`${base}/avatar/a?v=${avatar}`, { headers: { Accept: 'image/avif,image/webp,*/*' } });
    assert.strictEqual(anim.headers.get('content-type'), 'image/webp');
    assert.match(anim.headers.get('vary'), /Accept/i);
    assert.strictEqual(Buffer.from(await anim.arrayBuffer()).toString('latin1', 8, 12), 'WEBP');
    const stat = await fetch(`${base}/avatar/a?v=${avatar}&s=1`, { headers: { Accept: 'image/webp' } });
    assert.strictEqual(stat.headers.get('content-type'), 'image/jpeg');
    await stat.arrayBuffer();
    const old = await fetch(`${base}/avatar/a?v=${avatar}`, { headers: { Accept: 'image/png,*/*' } });
    assert.strictEqual(old.headers.get('content-type'), 'image/jpeg');
    await old.arrayBuffer();
    const huge = await fetch(`${base}/avatar`, { method: 'PUT', headers: { Authorization: 'Bearer a', 'Content-Type': 'image/gif' }, body: Buffer.alloc(9 * 1024 * 1024, 1) });
    assert.strictEqual(huge.status, 413);
    await huge.arrayBuffer();
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
