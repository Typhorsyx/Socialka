'use strict';
// Ссылки-приглашения, которые открывают приложение: Android App Links (assetlinks.json) и socialka:// для Windows.
// Запуск: node --test test/invite-links.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const express = require('express');
const { parseFingerprints, buildAssetLinks, setupAppLinks, ANDROID_PACKAGE } = require('../applinks');
const { inviteCodeFromUrl, inviteCodeFromArgv } = require('../electron/invite-link');

const ROOT = path.join(__dirname, '..');
const HEX = 'AB'.repeat(32);
const COLONS = HEX.match(/../g).join(':');

test('parseFingerprints: с двоеточиями и без, в любом регистре, мусор и дубликаты отброшены', () => {
  assert.deepEqual(parseFingerprints(COLONS), [COLONS]);
  assert.deepEqual(parseFingerprints(HEX.toLowerCase()), [COLONS]);
  assert.deepEqual(parseFingerprints(`${COLONS}, ${'cd'.repeat(32)} ${HEX}`), [COLONS, 'CD:'.repeat(31) + 'CD']);
  assert.deepEqual(parseFingerprints('SHA256: abc'), []);
  assert.deepEqual(parseFingerprints('AB:CD'), []);
  assert.deepEqual(parseFingerprints(`${HEX}00`), []);
  assert.deepEqual(parseFingerprints(undefined), []);
});

test('buildAssetLinks: формат, который ждёт Google', () => {
  assert.deepEqual(buildAssetLinks([COLONS]), [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: 'com.typhorsyx.socialka', sha256_cert_fingerprints: [COLONS] }
  }]);
});

async function get(app, urlPath) {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    return await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: server.address().port, path: urlPath }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
    }).on('error', reject));
  } finally { server.close(); }
}

test('/.well-known/assetlinks.json: 404 без настройки, JSON с отпечатком', async () => {
  const off = express();
  assert.deepEqual(setupAppLinks(off, {}), []);
  assert.equal((await get(off, '/.well-known/assetlinks.json')).status, 404);

  const on = express();
  setupAppLinks(on, { ANDROID_CERT_SHA256: HEX.toLowerCase() });
  const res = await get(on, '/.well-known/assetlinks.json');
  assert.equal(res.status, 200);
  assert.match(res.type, /^application\/json/);
  assert.deepEqual(JSON.parse(res.body), buildAssetLinks([COLONS]));
});

test('настоящий server.js отдаёт assetlinks.json (маршрут стоит раньше express.static)', async () => {
  const port = 3800 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ANDROID_CERT_SHA256: COLONS } });
  try {
    await new Promise((resolve, reject) => { child.stdout.on('data', (d) => String(d).includes('listening') && resolve()); child.on('error', reject); setTimeout(() => reject(new Error('server did not start')), 8000); });
    const res = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/.well-known/assetlinks.json' }, (r) => {
      let body = '';
      r.on('data', (chunk) => { body += chunk; });
      r.on('end', () => resolve({ status: r.statusCode, body }));
    }).on('error', reject));
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body)[0].target.package_name, ANDROID_PACKAGE);
  } finally { child.kill(); }
});

test('inviteCodeFromUrl: socialka://join/КОД в разных видах', () => {
  assert.equal(inviteCodeFromUrl('socialka://join/ABC234'), 'ABC234');
  assert.equal(inviteCodeFromUrl('socialka://join/abc234/'), 'ABC234'); // Windows любит добавлять «/»
  assert.equal(inviteCodeFromUrl('SOCIALKA://JOIN/ABC234'), 'ABC234');
  assert.equal(inviteCodeFromUrl('socialka://join?room=k7q3hz'), 'K7Q3HZ');
});

test('inviteCodeFromUrl: чужое и подозрительное отвергается', () => {
  for (const bad of [
    '', null, undefined, 'ABC234', 'https://socialka.onrender.com/?room=ABC234',
    'socialka://open/ABC234', 'socialka://join', 'socialka://join/', 'socialka://join/AB', 'socialka://join/' + 'A'.repeat(17),
    'socialka://join/AB%20CD', 'socialka://join/../etc', 'socialka://join/ABC;calc', 'socialka://join/ABC"><script>',
    'socialka://evil.example/join/ABC234', 'javascript:alert(1)', 'file:///C:/Windows/system32/calc.exe'
  ]) assert.equal(inviteCodeFromUrl(bad), null, String(bad));
});

test('inviteCodeFromArgv: ссылка среди путей и флагов командной строки', () => {
  assert.equal(inviteCodeFromArgv(['C:\\Program Files\\Socialka\\Socialka.exe', '--minimized', 'socialka://join/ABC234/']), 'ABC234');
  assert.equal(inviteCodeFromArgv(['electron.exe', 'electron/main.js']), null);
  assert.equal(inviteCodeFromArgv(undefined), null);
});

test('Android: intent-filter App Links и MainActivity согласованы с capacitor.config.json', () => {
  const host = new URL(JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8')).server.url).host;
  const manifest = fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  const filter = manifest.match(/<intent-filter android:autoVerify="true">[\s\S]*?<\/intent-filter>/);
  assert.ok(filter, 'нет intent-filter с autoVerify');
  for (const needle of ['android.intent.action.VIEW', 'android.intent.category.BROWSABLE', 'android.intent.category.DEFAULT', 'android:scheme="https"', `android:host="${host}"`, 'android:path="/"']) {
    assert.ok(filter[0].includes(needle), `в фильтре нет ${needle}`);
  }
  const activity = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/typhorsyx/socialka/MainActivity.java'), 'utf8');
  assert.ok(activity.includes(`SERVER_URL = "https://${host}"`), 'SERVER_URL в MainActivity не совпадает с capacitor.config.json');
  assert.ok(manifest.includes(`package="${ANDROID_PACKAGE}"`) || JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8')).appId === ANDROID_PACKAGE, 'имя пакета не совпадает с assetlinks');
});

test('клиент: функция для оболочек и ссылка на приложение на месте', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert.ok(app.includes('window.socialkaOpenInvite = openInviteCode'));
  assert.ok(app.includes('window.socialkaDesktop.onInvite(openInviteCode)'));
  assert.ok(fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8').includes("'socialka:invite'"));
  assert.ok(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').includes('id="open-in-app"'));
});
