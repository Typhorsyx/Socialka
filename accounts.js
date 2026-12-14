'use strict';

// Аккаунты (этап A1). Firebase Authentication хранит почту и пароль, Firestore хранит профиль.
// Клиент в Firestore напрямую НЕ ходит (правила базы: всё закрыто): все операции идут через сервер,
// который проверяет Firebase ID-токен и пишет в базу через firebase-admin.
// Если переменные окружения не заданы, аккаунты просто выключены и приложение работает как раньше (гостевой вход).

const { getClientIp } = require('./clientip');
const { convertGif, isGif, AvatarGifError, GIF_MAX_INPUT_BYTES } = require('./avatar-gif');

const NICK_RE = /^[\p{L}\p{N}_.-]{3,20}$/u;
const RESERVED_NICKS = new Set(['admin', 'administrator', 'socialka', 'support', 'system', 'moderator', 'guest']);
// Аватарка: клиент сам уменьшает фото до 192x192 JPEG (обычно 8-20 КБ), сервер только проверяет, что это настоящий небольшой JPEG,
// и кладёт байты в документ users/{uid} (поля avatar и avatarAt). Отдаётся по GET /api/account/avatar/:uid?v=avatarAt.
const AVATAR_MAX_BYTES = 40 * 1024;
const AVATAR_MAX_SIDE = 256;
const AVATAR_MIN_SIDE = 16;
const AVATAR_CACHE_MS = 10 * 60 * 1000;
const AVATAR_CACHE_MAX = 150;
const AVATAR_CACHE_BYTES = 24 * 1024 * 1024; // анимированные аватарки тяжелее JPEG, поэтому кэш ограничен ещё и по байтам
// GIF-аватарка: клиент шлёт гифку (до 8 МБ), сервер делает из неё JPEG-кадр (поле avatar) и анимированный WebP (поле avatarAnim), см. avatar-gif.js.
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const WEB_CONFIG_KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'measurementId'];

// Возвращает { width, height }, если buffer похож на целый JPEG допустимого размера, иначе null.
function inspectJpeg(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32 || buffer.length > AVATAR_MAX_BYTES) return null;
  if (buffer[0] !== 0xFF || buffer[1] !== 0xD8 || buffer[2] !== 0xFF) return null;
  if (buffer[buffer.length - 2] !== 0xFF || buffer[buffer.length - 1] !== 0xD9) return null;
  let pos = 2;
  while (pos + 4 <= buffer.length) {
    if (buffer[pos] !== 0xFF) return null;
    const marker = buffer[pos + 1];
    if (marker === 0xFF) { pos += 1; continue; }
    if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { pos += 2; continue; }
    if (marker === 0xD9) return null;
    const length = buffer.readUInt16BE(pos + 2);
    if (length < 2) return null;
    const isFrame = marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
    if (isFrame) {
      if (pos + 9 > buffer.length) return null;
      const height = buffer.readUInt16BE(pos + 5);
      const width = buffer.readUInt16BE(pos + 7);
      if (width < AVATAR_MIN_SIDE || height < AVATAR_MIN_SIDE || width > AVATAR_MAX_SIDE || height > AVATAR_MAX_SIDE) return null;
      return { width, height };
    }
    pos += 2 + length;
  }
  return null;
}

class AccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// FIREBASE_WEB_CONFIG: можно вставить как JSON, так и как JS-объект из консоли Firebase (с ключами без кавычек).
function parseWebConfig(raw) {
  if (!raw) return null;
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { /* пробуем вытащить пары key: "value" */ }
  if (!parsed || typeof parsed !== 'object') {
    parsed = {};
    for (const match of String(raw).matchAll(/([A-Za-z]+)\s*:\s*["']([^"']*)["']/g)) parsed[match[1]] = match[2];
  }
  const config = {};
  for (const key of WEB_CONFIG_KEYS) if (typeof parsed[key] === 'string' && parsed[key]) config[key] = parsed[key];
  return config.apiKey && config.projectId && config.appId ? config : null;
}

// FIREBASE_SERVICE_ACCOUNT: JSON ключа сервисного аккаунта (или он же в base64).
function parseServiceAccount(raw) {
  if (!raw) return null;
  const text = String(raw).trim();
  for (const candidate of [text, () => Buffer.from(text, 'base64').toString('utf8')]) {
    try {
      const parsed = JSON.parse(typeof candidate === 'function' ? candidate() : candidate);
      if (parsed && parsed.private_key && parsed.client_email) return parsed;
    } catch { /* следующий вариант */ }
  }
  return null;
}

function normalizeNick(value) {
  const nick = String(value ?? '').normalize('NFC').trim();
  if (!NICK_RE.test(nick)) throw new AccountError(400, 'nick-invalid', 'Nickname must be 3 to 20 characters: letters, digits, dot, dash or underscore.');
  if (nick.startsWith('__') || RESERVED_NICKS.has(nick.toLowerCase())) throw new AccountError(400, 'nick-reserved', 'This nickname is not available.');
  return { nick, nickLower: nick.toLowerCase() };
}

function createLimiter(max, windowMs, now = Date.now) {
  const hits = new Map();
  return function allow(key) {
    const time = now();
    const recent = (hits.get(key) || []).filter((stamp) => time - stamp < windowMs);
    if (recent.length >= max) { hits.set(key, recent); return false; }
    recent.push(time);
    hits.set(key, recent);
    if (hits.size > 5000) for (const [mapKey, stamps] of hits) if (!stamps.some((stamp) => time - stamp < windowMs)) hits.delete(mapKey);
    return true;
  };
}

// auth и db: объекты firebase-admin (admin.auth(), admin.firestore()); в тестах подставляются заглушки.
function createAccounts({ auth, db, messaging = null, webConfig, now = Date.now, clientIp = (req) => getClientIp(req, Math.max(1, Number(process.env.TRUSTED_PROXY_HOPS) || 1)) }) {
  const meLimiter = createLimiter(120, 60000, now);
  const nickLimiter = createLimiter(12, 60000, now);
  const desktopLimiter = createLimiter(10, 60000, now);
  const avatarLimiter = createLimiter(8, 60000, now);
  const avatarUploadIpLimiter = createLimiter(30, 60000, now);
  const avatarReadLimiter = createLimiter(600, 60000, now);
  const deleteLimiter = createLimiter(3, 60000, now);
  const avatarCache = new Map(); // uid -> { at, bytes, cachedAt }; сервер один, поэтому кэш безопасен, плюс срок жизни 10 минут

  async function verifyToken(token) {
    if (!token) throw new AccountError(401, 'no-token', 'Sign in first.');
    try {
      const decoded = await auth.verifyIdToken(token);
      return { uid: decoded.uid, email: decoded.email || '', emailVerified: decoded.email_verified === true };
    } catch {
      throw new AccountError(401, 'bad-token', 'Your session has expired. Sign in again.');
    }
  }

  async function authenticate(req) {
    const header = String(req.headers.authorization || '');
    return verifyToken(header.startsWith('Bearer ') ? header.slice(7).trim() : '');
  }

  async function getProfile(user) {
    const snap = await db.collection('users').doc(user.uid).get();
    const data = snap.exists ? snap.data() : null;
    return { uid: user.uid, email: user.email, emailVerified: user.emailVerified, nick: data?.nick || null, avatar: data?.avatar ? (Number(data.avatarAt) || 1) : null };
  }

  function cacheAvatar(uid, at, bytes, anim = null) {
    avatarCache.delete(uid);
    avatarCache.set(uid, { at, bytes, anim, cachedAt: now() });
    let total = 0;
    for (const entry of avatarCache.values()) total += entry.bytes.length + (entry.anim ? entry.anim.length : 0);
    for (const key of avatarCache.keys()) {
      if (avatarCache.size <= AVATAR_CACHE_MAX && total <= AVATAR_CACHE_BYTES) break;
      if (key === uid) continue; // только что добавленную запись не выкидываем
      const old = avatarCache.get(key);
      total -= old.bytes.length + (old.anim ? old.anim.length : 0);
      avatarCache.delete(key);
    }
  }

  function notifyAvatar(uid, avatar) {
    try { api.onAvatarChange?.(uid, avatar); } catch (error) { console.log(`[account] avatar hook failed ${String(error.message).replace(/[\r\n]/g, ' ').slice(0, 100)}`); }
  }

  async function setAvatar(user, bytes) {
    if (!user.emailVerified) throw new AccountError(403, 'email-not-verified', 'Confirm your email first.');
    if (!avatarLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
    let still = bytes;
    let anim = null;
    if (isGif(bytes)) {
      try { ({ still, anim } = await convertGif(bytes)); } catch (error) {
        if (error instanceof AvatarGifError) throw new AccountError(error.code === 'avatar-gif-too-big' ? 413 : 400, error.code, 'This image cannot be used as a photo.');
        throw error;
      }
    }
    if (!inspectJpeg(still)) throw new AccountError(400, 'avatar-invalid', 'This image cannot be used as a photo.');
    const at = now();
    await db.collection('users').doc(user.uid).set({ avatar: Buffer.from(still), avatarAnim: anim ? Buffer.from(anim) : null, avatarAt: at }, { merge: true });
    cacheAvatar(user.uid, at, Buffer.from(still), anim ? Buffer.from(anim) : null);
    notifyAvatar(user.uid, at);
    return getProfile(user);
  }

  async function removeAvatar(user) {
    if (!user.emailVerified) throw new AccountError(403, 'email-not-verified', 'Confirm your email first.');
    if (!avatarLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
    await db.collection('users').doc(user.uid).set({ avatar: null, avatarAnim: null, avatarAt: null }, { merge: true });
    avatarCache.delete(user.uid);
    notifyAvatar(user.uid, null);
    return getProfile(user);
  }

  async function getAvatar(uid) {
    const hit = avatarCache.get(uid);
    if (hit && now() - hit.cachedAt < AVATAR_CACHE_MS) return hit;
    const snap = await db.collection('users').doc(uid).get();
    const data = snap.exists ? snap.data() : null;
    if (!data?.avatar) { avatarCache.delete(uid); return null; }
    const bytes = Buffer.isBuffer(data.avatar) ? data.avatar : Buffer.from(data.avatar);
    const at = Number(data.avatarAt) || 1;
    const anim = data.avatarAnim ? (Buffer.isBuffer(data.avatarAnim) ? data.avatarAnim : Buffer.from(data.avatarAnim)) : null;
    cacheAvatar(uid, at, bytes, anim);
    return { at, bytes, anim };
  }

  // Отдаёт аватарку пользователя uid (общий код для /api/account/avatar/:uid и для адреса аватарки в комнате, см. server.js).
  async function sendAvatar(req, res, uid) {
    if (!avatarReadLimiter(clientIp(req))) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
    if (!UID_RE.test(uid)) throw new AccountError(404, 'not-found', 'No photo.');
    const found = await getAvatar(uid);
    if (!found) throw new AccountError(404, 'not-found', 'No photo.');
    const current = String(req.query.v || '') === String(found.at);
    // Анимацию отдаём тем, кто умеет WebP (все современные браузеры и обёртки) и не просил статику (?s=1, «уменьшить движение»).
    const wantsAnim = Boolean(found.anim) && !req.query.s && /image\/webp/i.test(String(req.headers.accept || ''));
    res.set('Cache-Control', current ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.vary('Accept');
    res.type(wantsAnim ? 'image/webp' : 'image/jpeg').send(wantsAnim ? found.anim : found.bytes);
  }

  async function setNick(user, value) {
    if (!user.emailVerified) throw new AccountError(403, 'email-not-verified', 'Confirm your email first.');
    const { nick, nickLower } = normalizeNick(value);
    await db.runTransaction(async (tx) => {
      const nickRef = db.collection('nicks').doc(nickLower);
      const userRef = db.collection('users').doc(user.uid);
      const [nickSnap, userSnap] = await Promise.all([tx.get(nickRef), tx.get(userRef)]);
      if (nickSnap.exists && nickSnap.data().uid !== user.uid) throw new AccountError(409, 'nick-taken', 'This nickname is already taken.');
      const old = userSnap.exists ? userSnap.data() : null;
      if (old?.nickLower && old.nickLower !== nickLower) tx.delete(db.collection('nicks').doc(old.nickLower));
      tx.set(nickRef, { uid: user.uid });
      tx.set(userRef, { nick, nickLower, createdAt: old?.createdAt ?? now() }, { merge: true });
    });
    return getProfile(user);
  }

  // Удаление аккаунта: профиль, ник, друзья и заявки, push-токены, затем сама запись в Firebase Auth.
  // Порядок важен: Auth удаляем последним, поэтому при сбое посередине можно просто нажать «удалить» ещё раз.
  async function deleteAccount(user) {
    if (!deleteLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
    const userRef = db.collection('users').doc(user.uid);
    const userSnap = await userRef.get();
    const nickLower = userSnap.exists ? userSnap.data()?.nickLower : null;
    const removeAll = async (query) => { const snap = await query.get(); await Promise.all(snap.docs.map((doc) => doc.ref.delete())); };
    await removeAll(db.collection('friendships').where('users', 'array-contains', user.uid));
    await removeAll(db.collection('pushTokens').where('uid', '==', user.uid));
    if (nickLower) {
      const nickRef = db.collection('nicks').doc(nickLower);
      const nickSnap = await nickRef.get();
      if (nickSnap.exists && nickSnap.data().uid === user.uid) await nickRef.delete();
    }
    await userRef.delete();
    await auth.deleteUser(user.uid);
    avatarCache.delete(user.uid);
    try { api.onAccountDeleted?.(user.uid); } catch (error) { console.log(`[account] delete hook failed ${String(error.message).replace(/[\r\n]/g, ' ').slice(0, 100)}`); }
    console.log(`[account] deleted ${String(user.uid).slice(0, 8)}`);
  }

  // Этап G3: вход через Google в Windows-приложении. Окно Electron Google не пускает, поэтому человек входит в системном браузере
  // на странице /desktop-login.html, а сервер по его ID-токену выдаёт короткоживущий (до часа) custom-токен для приложения (signInWithCustomToken).
  // Токен выдаётся только тому, кто уже вошёл (проверяем ID-токен), и только для его собственного uid.
  async function desktopToken(user) {
    if (!user.emailVerified) throw new AccountError(403, 'email-not-verified', 'Confirm your email first.');
    if (!desktopLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
    return auth.createCustomToken(user.uid);
  }

  function register(app, express) {
    const router = express.Router();
    router.use(express.json({ limit: '2kb' }));
    router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    const wrap = (handler) => async (req, res, next) => {
      try { await handler(req, res, next); }
      catch (error) {
        if (error instanceof AccountError) return res.status(error.status).json({ error: error.code, message: error.message });
        console.log(`[account] error ${String(error.message).replace(/[\r\n]/g, ' ').slice(0, 160)}`);
        res.status(500).json({ error: 'server-error', message: 'Something went wrong. Try again.' });
      }
    };
    router.get('/config', (_req, res) => res.json({ enabled: true, firebase: webConfig }));
    router.get('/me', wrap(async (req, res) => {
      const user = await authenticate(req);
      if (!meLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
      res.json(await getProfile(user));
    }));
    router.post('/nick', wrap(async (req, res) => {
      const user = await authenticate(req);
      if (!nickLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
      res.json(await setNick(user, req.body?.nick));
    }));
    router.delete('/', wrap(async (req, res) => {
      const user = await authenticate(req);
      if (req.body?.confirm !== 'delete') throw new AccountError(400, 'confirm-required', 'Confirmation is required.');
      await deleteAccount(user);
      res.json({ ok: true });
    }));
    router.post('/desktop-token', wrap(async (req, res) => {
      const user = await authenticate(req);
      res.json({ token: await desktopToken(user) });
    }));
    // Аватарка. PUT принимает сам JPEG (не JSON), поэтому свой разборщик тела с лимитом 40 КБ.
    // Сначала лимит по IP и проверка токена, и только потом читаем тело: иначе аноним мог бы заливать до 8 МБ за запрос.
    const avatarGate = wrap(async (req, _res, next) => {
      if (!avatarUploadIpLimiter(clientIp(req))) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
      req.account = await authenticate(req);
      next();
    });
    router.put('/avatar', avatarGate, express.raw({ type: 'image/jpeg', limit: AVATAR_MAX_BYTES }), express.raw({ type: 'image/gif', limit: GIF_MAX_INPUT_BYTES }), wrap(async (req, res) => {
      const user = req.account;
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AccountError(400, 'avatar-invalid', 'This image cannot be used as a photo.');
      res.json(await setAvatar(user, req.body));
    }));
    router.delete('/avatar', wrap(async (req, res) => {
      const user = await authenticate(req);
      res.json(await removeAvatar(user));
    }));
    // Открытый адрес: <img> не умеет слать токен. Защита: uid длинный и неугадываемый (его видят только друзья и найденные по нику), плюс лимит по IP.
    router.get('/avatar/:uid', wrap(async (req, res) => sendAvatar(req, res, String(req.params.uid || ''))));
    // Ошибки разбора тела запроса (слишком большое, битый JSON) отдаём как JSON, а не как страницу Express.
    router.use((error, _req, res, next) => {
      if (res.headersSent) return next(error);
      if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'too-large' });
      return res.status(400).json({ error: 'bad-request' });
    });
    app.use('/api/account', router);
  }

  // onAvatarChange(uid, avatar): сюда сервер подключает рассылку друзьям (см. server.js).
  const api = { enabled: true, db, messaging, register, authenticate, verifyToken, getProfile, setNick, desktopToken, setAvatar, removeAvatar, getAvatar, sendAvatar, deleteAccount, onAvatarChange: null, onAccountDeleted: null };
  return api;
}

// firebase-admin 12+ даёт модульный API (firebase-admin/app, /auth, /firestore); старый admin.credential в 14-й версии убран.
// Сначала пробуем модульный API, затем старый (для старых версий пакета). Загрузчик можно подменить в тестах.
function loadFirebase() {
  let modular = null;
  try {
    const app = require('firebase-admin/app');
    const auth = require('firebase-admin/auth');
    const firestore = require('firebase-admin/firestore');
    let messaging = null;
    try { messaging = require('firebase-admin/messaging'); } catch (error) { if (error && error.code !== 'MODULE_NOT_FOUND') throw error; }
    modular = { app, auth, firestore, messaging };
  } catch (error) {
    if (error && error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  if (modular && typeof modular.app.cert === 'function' && typeof modular.app.initializeApp === 'function') {
    return {
      init: (serviceAccount) => {
        const app = modular.app.initializeApp({ credential: modular.app.cert(serviceAccount) });
        return { auth: modular.auth.getAuth(app), db: modular.firestore.getFirestore(app), messaging: modular.messaging ? modular.messaging.getMessaging(app) : null };
      },
    };
  }
  const admin = require('firebase-admin');
  if (!admin.credential || typeof admin.credential.cert !== 'function') throw new Error('unsupported firebase-admin version');
  return {
    init: (serviceAccount) => {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
      return { auth: admin.auth(), db: admin.firestore(), messaging: typeof admin.messaging === 'function' ? admin.messaging() : null };
    },
  };
}

// Подключает аккаунты к express-приложению. Без настроек отдаёт {enabled:false}, остальное приложение не трогает.
function setupAccounts(app, express, env = process.env, loader = loadFirebase) {
  const serviceAccount = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT);
  const webConfig = parseWebConfig(env.FIREBASE_WEB_CONFIG);
  const disable = (reason) => {
    console.log(`[account] disabled: ${reason}`);
    app.get('/api/account/config', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json({ enabled: false }); });
    return null;
  };
  if (!serviceAccount || !webConfig) return disable('set FIREBASE_SERVICE_ACCOUNT and FIREBASE_WEB_CONFIG');
  let firebase;
  try { firebase = loader(); }
  catch (error) {
    if (error && error.code === 'MODULE_NOT_FOUND') return disable('firebase-admin is not installed (npm install firebase-admin)');
    return disable(`load failed: ${String(error && error.message).slice(0, 160)}`);
  }
  try {
    const { auth, db, messaging } = firebase.init(serviceAccount);
    const accounts = createAccounts({ auth, db, messaging, webConfig });
    accounts.register(app, express);
    console.log(`[account] enabled, project ${webConfig.projectId}`);
    return accounts;
  } catch (error) {
    return disable(`init failed: ${String(error.message).slice(0, 160)}`);
  }
}

module.exports = { createLimiter, setupAccounts, createAccounts, parseWebConfig, parseServiceAccount, normalizeNick, inspectJpeg, AccountError };
