'use strict';

// Этап G3: вход через Google в Windows-приложении. Google не пускает во встроенные окна, поэтому вход идёт так:
// 1) приложение поднимает на 127.0.0.1 временный сервер и открывает системный браузер на /desktop-login.html;
// 2) человек входит через Google на сайте, сайт получает у сервера custom-токен Firebase;
// 3) страница отправляет токен формой (POST) на 127.0.0.1:порт/callback, приложение принимает его и закрывает сервер.
// Токен хранится только в памяти и никуда, кроме этого окна приложения, не уходит.
// Модуль не зависит от Electron, поэтому его можно проверять обычным node --test.

const http = require('http');
const { randomBytes, timingSafeEqual } = require('crypto');

const LANGS = new Set(['uk', 'en', 'ru']);
const MAX_BODY = 8192;

const DONE_TEXT = {
  uk: { title: 'Готово', text: 'Вхід виконано. Це вікно можна закрити й повернутися до Socialka.' },
  ru: { title: 'Готово', text: 'Вход выполнен. Это окно можно закрыть и вернуться в Socialka.' },
  en: { title: 'Done', text: 'You are signed in. You can close this tab and return to Socialka.' },
};

function donePage(lang) {
  const tx = DONE_TEXT[lang] || DONE_TEXT.en;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>Socialka</title><style>html{background:#17143a}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;color:#f0eefb}`
    + `main{max-width:360px;padding:28px;text-align:center}h1{margin:0 0 8px;font-size:22px}p{margin:0;color:#d3d0ea}</style></head>`
    + `<body><main><h1>${tx.title}</h1><p>${tx.text}</p></main></body></html>`;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function fail(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

// Возвращает { promise, cancel }. promise даёт { token } или отклоняется с error.code: 'cancelled', 'timeout', 'listen-failed', 'open-failed'.
function startGoogleLogin({ appOrigin, openExternal, lang = 'en', timeoutMs = 5 * 60 * 1000 }) {
  const state = randomBytes(24).toString('base64url');
  const language = LANGS.has(lang) ? lang : 'en';
  const server = http.createServer();
  let finished = false;
  let timer = null;
  let port = 0;
  let resolveFn;
  let rejectFn;

  const promise = new Promise((resolve, reject) => { resolveFn = resolve; rejectFn = reject; });

  function finish(error, value) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    // Дадим ответу уйти браузеру, потом закрываем соединения.
    const closer = setTimeout(() => { try { server.closeAllConnections?.(); } catch { /* уже закрыто */ } }, 500);
    closer.unref?.();
    try { server.close(); } catch { /* уже закрыто */ }
    if (error) rejectFn(error); else resolveFn(value);
  }

  function reply(res, status, body, type = 'text/plain; charset=utf-8') {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' });
    res.end(body);
  }

  server.on('request', (req, res) => {
    // Защита от DNS rebinding: принимаем только обращения по адресу локального сервера.
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return reply(res, 403, 'Forbidden');
    let pathname = '';
    try { pathname = new URL(req.url, 'http://127.0.0.1').pathname; } catch { return reply(res, 400, 'Bad request'); }
    if (pathname !== '/callback' || req.method !== 'POST') return reply(res, 404, 'Not found');
    // Форма уходит с нашего сайта, значит Origin совпадает с адресом приложения (если браузер его прислал).
    const origin = req.headers.origin;
    if (origin && origin !== 'null' && origin !== appOrigin) return reply(res, 403, 'Forbidden');

    let size = 0;
    const chunks = [];
    let aborted = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { aborted = true; reply(res, 413, 'Too large'); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('error', () => { /* соединение оборвано, ждём дальше */ });
    req.on('end', () => {
      if (aborted || finished) return;
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      const token = form.get('token') || '';
      if (!safeEqual(form.get('state') || '', state) || token.length < 20 || token.length > 4096) return reply(res, 400, 'Bad request');
      reply(res, 200, donePage(language), 'text/html; charset=utf-8');
      finish(null, { token });
    });
  });

  server.on('error', () => finish(fail('listen-failed', 'Could not start the local server')));
  server.listen(0, '127.0.0.1', () => {
    port = server.address().port;
    timer = setTimeout(() => finish(fail('timeout', 'Sign-in timed out')), timeoutMs);
    const url = new URL('/desktop-login.html', appOrigin);
    url.searchParams.set('port', String(port));
    url.searchParams.set('state', state);
    url.searchParams.set('lang', language);
    Promise.resolve().then(() => openExternal(url.href)).catch(() => finish(fail('open-failed', 'Could not open the browser')));
  });

  return { promise, cancel: () => finish(fail('cancelled', 'Cancelled')) };
}

module.exports = { startGoogleLogin };
