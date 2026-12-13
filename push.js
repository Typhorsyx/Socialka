'use strict';

// Push-уведомления (пункт 5): FCM через firebase-admin. Токены устройств лежат в Firestore (коллекция pushTokens,
// документ = sha256 токена, так один токен принадлежит одному человеку). Клиент в базу не ходит: токен приходит
// по уже авторизованному сокету /ws/account. Пуш уходит, только если у человека нет активного окна приложения.
// В тексте нет кода комнаты и других секретов: только ник того, кто пишет, и короткая фраза на языке получателя.

const crypto = require('node:crypto');
const { createLimiter } = require('./accounts');

const TOKEN_RE = /^[A-Za-z0-9_:.-]{20,400}$/;
const LANGUAGES = ['uk', 'en', 'ru'];
const MAX_TOKENS_PER_USER = 5; // телефоны одного человека: старые токены вытесняются
const KIND_COOLDOWN_MS = 30000; // про одно и то же событие от одного человека не чаще раза в 30 секунд
const MAX_PER_HOUR = 30; // всего пушей одному получателю в час
const CHANNEL_ID = 'friends'; // канал создаёт приложение (public/push.js) и прописывает AndroidManifest
const INVITE_TTL_MS = 10 * 60 * 1000; // приглашение живёт 10 минут, позже доставлять его нет смысла
const DAY_MS = 24 * 60 * 60 * 1000;
const DEAD_TOKEN_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

const TEXTS = {
  'friend-request': {
    en: (nick) => `${nick} wants to add you as a friend`,
    uk: (nick) => `${nick} хоче додати вас у друзі`,
    ru: (nick) => `${nick} хочет добавить вас в друзья`
  },
  'friend-accepted': {
    en: (nick) => `You are now friends with ${nick}`,
    uk: (nick) => `Тепер ви друзі з ${nick}`,
    ru: (nick) => `Теперь вы друзья с ${nick}`
  },
  invite: {
    en: (nick) => `${nick} invited you to a voice room`,
    uk: (nick) => `${nick} запрошує вас до кімнати`,
    ru: (nick) => `${nick} приглашает вас в комнату`
  }
};
const TTL = { invite: INVITE_TTL_MS, 'friend-request': DAY_MS, 'friend-accepted': DAY_MS };

const cleanLog = (error) => String(error?.message || error).replace(/[\r\n]/g, ' ').slice(0, 120);

// db и messaging: объекты firebase-admin (firestore и messaging); в тестах подставляются заглушки.
function createPush({ db, messaging, now = Date.now }) {
  const tokens = () => db.collection('pushTokens');
  const docId = (token) => crypto.createHash('sha256').update(token).digest('hex');
  const allowPerHour = createLimiter(MAX_PER_HOUR, 60 * 60 * 1000, now);
  const lastSent = new Map(); // 'вид|от>кому' -> время последнего пуша

  async function tokensOf(uid) {
    const snap = await tokens().where('uid', '==', uid).get();
    return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }

  // Запоминает токен устройства за человеком. Возвращает false, если токен не похож на настоящий.
  async function register(uid, token, lang) {
    if (typeof uid !== 'string' || !uid || typeof token !== 'string' || !TOKEN_RE.test(token)) return false;
    const id = docId(token);
    const language = LANGUAGES.includes(lang) ? lang : 'en';
    const others = (await tokensOf(uid)).filter((row) => row.id !== id).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    while (others.length >= MAX_TOKENS_PER_USER) await tokens().doc(others.shift().id).delete();
    // set перезаписывает документ: если токен раньше был у другого аккаунта (на телефоне сменили вход), он переходит к новому.
    await tokens().doc(id).set({ uid, token, lang: language, platform: 'android', updatedAt: now() });
    return true;
  }

  // Убирает токен только у его владельца (человек вышел из аккаунта на этом устройстве).
  async function unregister(uid, token) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return false;
    const ref = tokens().doc(docId(token));
    const snap = await ref.get();
    if (!snap.exists || snap.data().uid !== uid) return false;
    await ref.delete();
    return true;
  }

  async function has(uid) {
    return (await tokensOf(uid)).length > 0;
  }

  // kind: friend-request | friend-accepted | invite. Возвращает, сколько устройств приняло пуш.
  async function notify(uid, kind, { nick, from }) {
    const texts = TEXTS[kind];
    if (!texts || !nick) return 0;
    const key = `${kind}|${from}>${uid}`;
    const last = lastSent.get(key);
    if (last !== undefined && now() - last < KIND_COOLDOWN_MS) return 0;
    const rows = await tokensOf(uid);
    if (!rows.length) return 0; // отправлять некуда: ни пауза, ни часовой лимит не тратятся
    if (!allowPerHour(uid)) return 0;
    lastSent.set(key, now());
    if (lastSent.size > 2000) for (const [oldKey, at] of lastSent) if (now() - at >= KIND_COOLDOWN_MS) lastSent.delete(oldKey);
    let sent = 0;
    for (const row of rows) {
      const language = LANGUAGES.includes(row.lang) ? row.lang : 'en';
      try {
        await messaging.send({
          token: row.token,
          notification: { title: 'Socialka', body: texts[language](nick) },
          data: { type: kind },
          android: { priority: 'high', ttl: TTL[kind], notification: { channelId: CHANNEL_ID, tag: `${kind}-${from}` } }
        });
        sent += 1;
      } catch (error) {
        if (DEAD_TOKEN_CODES.has(error?.code)) await tokens().doc(row.id).delete().catch(() => {});
        else console.log(`[push] send failed ${cleanLog(error)}`);
      }
    }
    return sent;
  }

  return { register, unregister, has, notify, tokensOf };
}

module.exports = { createPush, CHANNEL_ID, TEXTS };
