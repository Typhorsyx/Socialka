'use strict';
// IP клиента за прокси (Render + Cloudflare). Левый адрес в X-Forwarded-For клиент может написать сам,
// поэтому берём заголовок Cloudflare (его перезаписывает прокси), а иначе адрес, добавленный доверенным прокси справа.
function getClientIp(req, hops = 1) {
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  const parts = String(req.headers['x-forwarded-for'] || '').split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length) return parts[Math.max(0, parts.length - hops)];
  return String(req.socket?.remoteAddress || '').trim() || 'unknown';
}

module.exports = { getClientIp };
