'use strict';
// Запуск: node --test test/google-login.test.js (Electron не нужен)
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { startGoogleLogin } = require('../electron/google-login');

const ORIGIN = 'https://socialka.example';

function post(port, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

// Запускает вход и возвращает порт и state из ссылки, которую приложение «открыло» в браузере.
function begin(options = {}) {
  let resolveUrl;
  const opened = new Promise((resolve) => { resolveUrl = resolve; });
  const login = startGoogleLogin({ appOrigin: ORIGIN, openExternal: (url) => resolveUrl(url), ...options });
  login.promise.catch(() => {}); // отклонение проверяем в самих тестах
  return { login, opened: opened.then((href) => { const url = new URL(href); return { url, port: Number(url.searchParams.get('port')), state: url.searchParams.get('state') }; }) };
}

const TOKEN = 't'.repeat(40);

test('открывает страницу входа на сайте и принимает токен с верным state', async () => {
  const { login, opened } = begin({ lang: 'ru' });
  const { url, port, state } = await opened;
  assert.strictEqual(url.origin, ORIGIN);
  assert.strictEqual(url.pathname, '/desktop-login.html');
  assert.strictEqual(url.searchParams.get('lang'), 'ru');
  assert.ok(port > 0 && state.length >= 24);
  const response = await post(port, '/callback', `state=${encodeURIComponent(state)}&token=${TOKEN}`, { Origin: ORIGIN });
  assert.strictEqual(response.status, 200);
  assert.match(response.text, /Вход выполнен/);
  assert.deepStrictEqual(await login.promise, { token: TOKEN });
});

test('неверный state, чужой Origin, не тот путь и слишком короткий токен отклоняются, ожидание продолжается', async () => {
  const { login, opened } = begin();
  const { port, state } = await opened;
  assert.strictEqual((await post(port, '/callback', `state=wrong&token=${TOKEN}`)).status, 400);
  assert.strictEqual((await post(port, '/callback', `state=${state}&token=${TOKEN}`, { Origin: 'https://evil.example' })).status, 403);
  assert.strictEqual((await post(port, '/other', `state=${state}&token=${TOKEN}`)).status, 404);
  assert.strictEqual((await post(port, '/callback', `state=${state}&token=short`)).status, 400);
  assert.strictEqual((await post(port, '/callback', `state=${state}&token=${'x'.repeat(10000)}`).catch(() => ({ status: 413 }))).status, 413);
  assert.strictEqual((await post(port, '/callback', `state=${state}&token=${TOKEN}`, { Host: `evil.example:${port}` })).status, 403);
  const ok = await post(port, '/callback', `state=${state}&token=${TOKEN}`);
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual(await login.promise, { token: TOKEN });
});

test('отмена и таймаут закрывают сервер и дают понятные коды', async () => {
  const first = begin();
  const { port } = await first.opened;
  first.login.cancel();
  await assert.rejects(first.login.promise, { code: 'cancelled' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert.rejects(post(port, '/callback', 'state=x&token=y'), /ECONNREFUSED|ECONNRESET/);

  const slow = begin({ timeoutMs: 80 });
  await slow.opened;
  await assert.rejects(slow.login.promise, { code: 'timeout' });
});

test('если браузер не открылся, вход завершается с open-failed', async () => {
  const login = startGoogleLogin({ appOrigin: ORIGIN, openExternal: () => { throw new Error('no browser'); } });
  await assert.rejects(login.promise, { code: 'open-failed' });
});
