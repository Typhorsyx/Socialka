'use strict';
// TURN (Cloudflare Realtime): ключи берём на сервере, клиент получает только временные логин и пароль через /api/ice.
// Если TURN_KEY_ID и TURN_KEY_API_TOKEN не заданы или Cloudflare не отвечает, отдаём только STUN (как раньше).
const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

function validServers(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((item) => item && (typeof item.urls === 'string' || (Array.isArray(item.urls) && item.urls.length)));
}

function createIceProvider({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now, ttlSeconds = 86400, cacheMs = 3600000, timeoutMs = 5000 } = {}) {
  const keyId = String(env.TURN_KEY_ID || '').trim();
  const token = String(env.TURN_KEY_API_TOKEN || '').trim();
  const enabled = Boolean(keyId && token && typeof fetchImpl === 'function');
  let cached = null;
  let cachedAt = 0;
  let pending = null;

  async function fetchFresh() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: ttlSeconds }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`cloudflare turn status ${response.status}`);
      const body = await response.json();
      const servers = validServers(body?.iceServers);
      if (!servers.length) throw new Error('cloudflare turn returned no servers');
      return [...DEFAULT_ICE_SERVERS, ...servers];
    } finally { clearTimeout(timer); }
  }

  async function get() {
    if (!enabled) return { iceServers: DEFAULT_ICE_SERVERS, relay: false };
    if (cached && now() - cachedAt < cacheMs) return { iceServers: cached, relay: true };
    if (!pending) pending = fetchFresh().finally(() => { pending = null; });
    try {
      cached = await pending;
      cachedAt = now();
      return { iceServers: cached, relay: true };
    } catch (error) {
      console.warn(`[ice] ${error.message}`);
      if (cached) return { iceServers: cached, relay: true };
      return { iceServers: DEFAULT_ICE_SERVERS, relay: false };
    }
  }

  return { get, enabled };
}

module.exports = { createIceProvider, DEFAULT_ICE_SERVERS };
