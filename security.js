'use strict';
// Заголовки безопасности и проверка Origin у WebSocket.
// CSP по умолчанию работает в режиме «только отчёт» (CSP_MODE=report-only): браузер ничего не блокирует,
// а нарушения показывает в консоли. Когда убедился, что вход и звонки работают, поставь на Render CSP_MODE=enforce.

const CSP_DIRECTIVES = {
  'default-src': ["'self'"],
  // Firebase Auth (compat) подтягивает свои скрипты с gstatic и apis.google.com.
  'script-src': ["'self'", 'https://www.gstatic.com', 'https://apis.google.com', 'https://www.google.com'],
  // Стили: в desktop-login.html есть встроенный <style>, поэтому 'unsafe-inline' только для стилей.
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'media-src': ["'self'", 'blob:', 'data:', 'mediastream:'],
  // wss:/ws: нужны для сигналинга; googleapis/firebaseapp — для входа; Metered/Cloudflare ходят только через сервер.
  'connect-src': ["'self'", 'wss:', 'ws://localhost:*', 'ws://127.0.0.1:*', 'https://*.googleapis.com', 'https://*.firebaseapp.com', 'https://*.firebaseio.com', 'https://www.gstatic.com'],
  // Окно входа Google/Firebase живёт во фрейме.
  'frame-src': ['https://*.firebaseapp.com', 'https://accounts.google.com', 'https://apis.google.com', 'https://www.google.com'],
  'worker-src': ["'self'", 'blob:'],
  'manifest-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  // desktop-login.html отправляет форму на временный сервер Windows-приложения на 127.0.0.1.
  'form-action': ["'self'", 'http://127.0.0.1:*'],
  'frame-ancestors': ["'none'"]
};

function buildCsp(directives = CSP_DIRECTIVES) {
  return Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

const PERMISSIONS_POLICY = [
  'microphone=(self)', 'camera=(self)', 'display-capture=(self)', 'fullscreen=(self)', 'picture-in-picture=(self)', 'autoplay=(self)',
  'geolocation=()', 'payment=()', 'usb=()', 'serial=()', 'bluetooth=()'
].join(', ');

function createSecurityHeaders(env = process.env) {
  const enforce = String(env.CSP_MODE || '').toLowerCase() === 'enforce';
  const cspName = enforce ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only';
  const csp = buildCsp();
  return function securityHeaders(req, res, next) {
    res.set(cspName, csp);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.set('Permissions-Policy', PERMISSIONS_POLICY);
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    // HSTS только если запрос пришёл по HTTPS (Render сообщает это в X-Forwarded-Proto).
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    if (proto === 'https' || req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
    next();
  };
}

// Браузер всегда присылает Origin при открытии WebSocket, и скрипт чужого сайта его подделать не может.
// Разрешаем: тот же хост, что в Host (сайт, Android/Windows/iOS-обёртки грузят сайт по тому же адресу),
// адреса из ALLOWED_ORIGINS (через запятую) и запросы без Origin (не браузер: тесты, скрипты).
function parseAllowedOrigins(raw) {
  return String(raw || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
}

function isOriginAllowed(originHeader, hostHeader, extra = []) {
  if (originHeader === undefined || originHeader === '') return true;
  let origin;
  try { origin = new URL(String(originHeader)); } catch { return false; }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return false;
  if (extra.includes(origin.origin.toLowerCase())) return true;
  return origin.host.toLowerCase() === String(hostHeader || '').trim().toLowerCase();
}

module.exports = { createSecurityHeaders, isOriginAllowed, parseAllowedOrigins, buildCsp, CSP_DIRECTIVES };
